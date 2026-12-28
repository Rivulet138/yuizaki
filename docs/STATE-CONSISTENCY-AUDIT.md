# 前后端状态一致性排查

排查路径：路由缓存 → 面板数据所有者 → HTTP/IPC → 后端作用域与写入确认。保留既有功能和权限边界，不新增轮询或兼容入口。

修复顺序：

1. 让部署面板和应用壳读取同一份 Control/Python 存活状态；配置就绪、依赖健康和实时连接另列。
2. 隔离读取就绪与手动扫描的状态；恢复缓存面板时重新取数，避免把失败的刷新或旧响应显示为当前状态。
3. 对权限和角色写入验证成功确认、迟到响应与跨工作区时的状态边界。
4. 用延迟响应、缓存激活和并发检查做定向回归，记录真实环境尚未验证的边界。

## 已确认并处理

| 范围 | 原因与影响 | 修改和证据 |
| --- | --- | --- |
| 应用壳、启动和停止 | Shell 和部署分别请求相同存活接口，等待时间和渲染状态不同。停后端时，操作前发出的请求可能迟到并显示仍在线。 | [System Store](../electron/src/renderer/stores/systemStore.ts) 统一写入 Control/Python 存活结果；启停后强制启动新一代读回；[部署页](../electron/src/renderer/domains/deploy/views/DeployPanel.vue) 直接消费共享状态，离线不继续展示上次依赖和聊天就绪。 |
| 首启、运行诊断、部署 | Python `GET /api/readiness` 原先调用诊断会话的 `run()`；`_start_task()` 会取消前一任务并替换 `runId`，并发打开部署或执行 Launcher 检查可打断手动诊断。 | [只读就绪计算](../python/modules/system/runtime_endpoints.py) 复用 [有时间上限的单条探测](../python/modules/system/onboarding_readiness.py)，不持有或改变诊断会话。单项证据带实际检查时间；[运行诊断](../electron/src/renderer/domains/onboarding/components/RuntimeReadiness.vue) 区分历史结果和当前离线。[并发回归](../python/tests/test_readiness_state_isolation.py) 稳定复现并验证。 |
| 基础设施、任务与追踪 | [AppShell](../electron/src/renderer/app/AppShell.vue) 缓存页面，基础设施主读与追踪原先只在挂载时读取。切回时高级接口快照可能是新的，主卡和任务仍是旧的；失败项目还可能保留旧值。 | [基础设施](../electron/src/renderer/domains/system/views/InfrastructurePanel.vue) 与 [任务/追踪](../electron/src/renderer/domains/system/views/AgentTracePanel.vue) 在缓存重新激活时读回。[高级接口快照](../electron/src/renderer/domains/system/composables/useInfrastructureApiSnapshots.ts) 清空失败项；诊断导出重新读，不把缓存和新采样视为同一份状态。历史导出和工作区统计显式传当前窗口的工作区，避免使用另一窗口所选的后端默认值。隐藏桌宠是界面操作，不是服务失败。 |
| 模型配置与运行状态 | 读取设置会使先发的运行状态请求失效，却又让该请求保持加载态，挡住回到设置后的刷新。LLM 客户端初始化完成、但从未验证连接时，曾显示「上游已连通」。 | [设置域](../electron/src/renderer/domains/settings/composables/useSettingsDomain.ts) 失效旧的运行读；[模型状态投影](../electron/src/renderer/domains/settings/llmRuntimePresentation.ts) 用一处代码生成标签和颜色，只在有明确成功结果时标绿。 |
| 权限和审计 | 读权限与撤销/清空各用独立请求序列；先发的 GET 后返回时会覆盖写入结果。 | [治理状态域](../electron/src/renderer/domains/system/composables/useSystemDomain.ts) 在操作确认后重新向后端读取权限；旧读不能覆盖。不改后端授权规则。 |
| 工作区、角色、形象和关系 | 同一窗口快速切场景会并发写后端进程级 active workspace。角色绑定写失败仍切本地角色；较早的关系请求也可能应用到刚切换的角色。 | [Workspace Store](../electron/src/renderer/stores/workspaceStore.ts) 排序后端激活写入；[角色桥接](../electron/src/renderer/app/composables/useCompanionRuntimeBridge.ts) 只消费已确认绑定，检查关系快照的工作区和角色 ID，并丢弃已退出场景的结果。 |
| 聊天历史、会话消息数 | 截断仅数前端已加载的消息；编辑重发用旧数组下标且没看发送结果，可能重发错误对象或错误报成功。 | [聊天 Store](../electron/src/renderer/stores/chatStore.ts) 使用 [数据库接口](../python/routes/database_api.py) 返回的删除数；[消息操作](../electron/src/renderer/domains/chat/composables/useMessageActions.ts) 用消息身份找重发目标，区分「仅保存」与「发送已被客户端通道接受」。不把通道接受当成模型生成完成。 |

## 已核对的状态边界

- **服务存活不等于可对话。** Control `/api/health` 是控制服务存活；Python `/api/ping` 是 Python 存活；`/health` 是依赖健康；`/api/readiness` 检查配置的文本模型；Socket 连接和权限是独立信号。桌面控制诊断不代表模型可用。[Control 路由](../electron/src/main/http/routes/system-runtime-routes.ts) · [Python 路由](../python/routes/system_api.py)。
- **工具、插件、MCP、消息桥、SVC。** [工具页](../electron/src/renderer/domains/tools/views/ToolPanel.vue) 回到前台时重读并失效旧请求；[治理页](../electron/src/renderer/domains/system/views/AgentGovernancePanel.vue) 按活动标签获取数据，连接器账户、探测与投递按连接器分开跟踪；[设置内的 SVC](../electron/src/renderer/domains/settings/components/SettingsSvcSection.vue) 区分当前配置和已有转换结果。未实测 OBS、消息桥外部账号、MCP 服务器或 SVC 提供商。
- **记忆与主动行为。** [记忆面板](../electron/src/renderer/domains/memory/views/MemoryPanel.vue) 已在切换查询范围和缓存失活时失效旧读取；会话/工作区范围与全局索引状态不是同一个指标。[主动行为接口](../python/modules/system/runtime_companion_endpoints.py) 对活动设置和记录使用显式工作区。[实时语音桥](../electron/src/renderer/app/composables/useVoiceConversationBridge.ts) 校验工作区、会话和打断代次，未接真实设备复验。

## 仍存在的限制与后续处理

1. **多窗口/多标签同时编辑：** [Python](../python/modules/system/active_workspace_state.py) 仍只有进程级当前工作区，单窗口串行只能解决本窗口的乱序。建议把面向面板的关系/追踪等读接口按显式工作区查，保持全局桌宠只由明确的前台控制者驱动；跨窗口配置更新则需要后端修订号或失效事件。需要 Web 与 Electron 两端同时测试，不能宣称已消除所有跨窗口冲突。
2. **依赖、配置应用和诊断时效：** 全量诊断、设备授权、Provider 连接仍是某次检查结果；没有后台实时监测所有外部接入。需要用同一次启停/切换的状态时间与修订号作验收，不能以各卡片都显示绿色为验收。
3. **下次实机最小验收：** 保持一个后台 Python 服务，用 Electron 和 Web 分别选择两个工作区；模拟另一个窗口写入，再切回设置、记忆、治理和追踪。另验在手动诊断期间展开部署、停后端后切页、并发撤销权限和保存角色失败。确认现有提示能准确区分实时、已落盘、已应用、最后一次采样与读取失败。

## 验证记录

- Electron：18 个定向测试文件，280 项通过。覆盖缓存重新激活、启停后回读、迟到请求、权限、工作区、角色、设置、诊断、对话、记忆、工具与语音桥接。权限撤销被旧 GET 覆盖、基础设施切回不刷新已先复现失败，再验证修复。
- Python：4 个定向测试文件，22 项通过。就绪 GET 抢占手动扫描的用例已先复现失败，再验证修复。
- 主进程及渲染进程 TypeScript 类型检查、改动文件 ESLint、Python 改动文件 Ruff 和 basedpyright 通过。未执行全量套件、GitHub Actions 或真实双窗口与外部服务联调。
