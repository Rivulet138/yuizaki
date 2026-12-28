# 面板收口与状态归属

原则：同一写操作只保留一个入口；同一状态在多处展示时复用判定，不把不同数据对象并成一个健康灯。跨场景的快捷入口可以保留，但不能再维护一套表单、轮询或执行链路。

左侧栏在对话与其他面板中始终可用。保留对话、记忆、设置三个一级入口；「全部面板」直达角色、工具、插件、治理、追踪和诊断等已有页面，「当前工作区」打开同一个工作区抽屉。窄屏保留文字标签。快捷入口不复制功能页，歌声转换仍在设置中，部署仍在诊断与资源内。

## 参考的同类项目

| 项目证据 | 在本仓库的落点 |
| --- | --- |
| [Open-LLM-VTuber：Web 界面](https://github.com/Open-LLM-VTuber/open-llm-vtuber.github.io/blob/main/i18n/en/docusaurus-plugin-content-docs/current/user-guide/frontend/web.md) 将 ASR 和形象配置与对话中的麦克风、打断控制分开。 | 不把语音配置复制进对话区；服务自检与实际设备测试分开，SVC 配置、检测、转换放在同一处。 |
| [Project AIRI：设计准则](https://github.com/moeru-ai/airi/blob/main/DESIGN.md) 区分桌宠舞台和配置页面，强调清晰标签、可见状态。 | 保持三个一级导航；运行状态、历史探测、资源快照按任务分区，只有需要时加载。 |
| [Cherry Studio：MCP 与外部工具](https://github.com/CherryHQ/cherry-studio/blob/main/docs/website/content/i18n/english/advanced-basic/mcp/README.md) 在设置管理服务器，使用时面向 Agent 和工具权限。 | MCP 服务配置归治理，工具页保留能力信息和管理链接；不将调用筛选、服务器配置和任务追踪一并放到日常入口。 |

## 归属与验证边界

| 对象 | 主入口 | 要保留的边界 |
| --- | --- | --- |
| 记忆存储与嵌入配置 | [设置](../electron/src/renderer/domains/settings/components/SettingsMemorySection.vue) | SQLite、内存、Qdrant 仍可配置。 |
| 索引状态、任务重建、取消与恢复 | [记忆页及维护逻辑](../electron/src/renderer/domains/memory/composables/useMemoryIndex.ts) | 普通记忆列表不读全局索引状态。进维护抽屉再读；已知重建继续跟踪。主存储文档数不显示为“已索引”。 |
| 歌声转换 | [设置 → 歌声转换（SVC）](../electron/src/renderer/domains/settings/components/SettingsSvcSection.vue) | 保留服务配置、发现、检测、文件转换、试听；移除独立页面，不新增兼容跳转。 |
| 应用显示语言 | [系统设置](../electron/src/renderer/domains/settings/views/SettingsPanel.vue) | 首次引导仍可选语言；语言诊断面板不写入应用设置。 |
| 后端语言与翻译键 | [语言诊断](../electron/src/renderer/domains/i18n/views/I18nPanel.vue) | Python 的当前语言存放在 `ContextVar`，不能把 POST 的回执当作跨请求状态。预览用显式词典语言，词典内容展开时才读取。后端 API 未改。 |
| 实时运行状态与排障 | [诊断与资源](../electron/src/renderer/domains/system/views/InfrastructurePanel.vue) | 运行卡显示即时结果；诊断记录标记逐项采样时间。主进程拒绝并发扫描或启动，不隐式取消其他面板。手动启动不附带模型探测；语音服务检查只查 ASR/TTS，真实设备单独测试。 |
| MCP、消息桥与 Agent 插件管理 | [Agent 治理](../electron/src/renderer/domains/system/views/AgentGovernancePanel.vue) | MCP 状态归 MCP 标签；Agent 插件页不再拉 MCP 和桌面插件来做横向计数。QQ 扫码轮询只在消息桥标签可见时运行，未确认投递仍可恢复。 |
| 工具、技能与直播 | [工具页](../electron/src/renderer/domains/tools/views/ToolPanel.vue) | 以能力目录为默认标签，保留来源、风险、审批筛选。用直达链接替代 MCP、插件故障卡；直播审计读取失败仍跨标签可见，并可定向重试。 |
| 工具执行历史、任务、调度 | [Agent 追踪](../electron/src/renderer/domains/system/views/AgentTracePanel.vue) | 按标签刷新；调度只请求任务清单。追踪步骤保留脱敏失败原因，导出保留关联任务证据。概览失败显示错误而非默认零值。 |
| 标签选中与深链 | [工具、治理、追踪共享的导航逻辑](../electron/src/renderer/navigation/usePanelView.ts) | 标签选择写入路由，界面和链接使用同一状态，支持浏览器前进、后退；桌面“打开面板”直接打开对话，不保留已移除的路由。 |
| 工作区与跨区会话 | [根级路由协调器](../electron/src/renderer/app/orchestrators/useAppOrchestrator.ts) | 后端确认后才提交本地工作区，跨区打开会话不另发激活请求。激活失败回到最近确认的路由并提供重试；同一个角色跨区时只刷新关系表现。 |
| 角色状态与行为 | [角色记忆页](../electron/src/renderer/domains/memory/views/PersonaMemoryPanel.vue) · [心跳快照](../python/modules/system/runtime_companion_endpoints.py) | 角色状态和角色行为按工作区、角色归属读取，调度器是否运行明确标为全局状态。加载失败不显示为停止或空历史，旧作用域结果不允许回放。 |
| 角色语音覆盖 | [语音生成入口](../python/socket_server_tts.py) | 全局 TTS 设置是默认值。Socket.IO 普通、流式及插件发起的朗读按本轮工作区解析角色覆盖，不向全局设置写回；独立实时语音仍由自己的提供商配置控制。过去写入的全局值无法安全区分来源，不自动覆盖。 |
| 主动陪伴反馈 | [工作区抽屉的主动陪伴区](../electron/src/renderer/app/components/ProactiveSettingsSection.vue) | 读当前工作区最近已送达且有效的持久记录。切换、到期或失败清空旧目标；失败可重试，与没有记录分开显示。反馈统计仅在高级区展开时读取，不参与后台投递授权。 |

不将本轮已有运行、日志、任务、审批、插件权限或后端数据能力当作重复项删除。

技能推荐目录和后端编排目录仍分开：后端快照缺少前端推荐分类、适配度和可本地化的说明。强行共用会让离线推荐依赖后端，不能用同 ID 证明两者职责相同。
