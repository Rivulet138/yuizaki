# Yuizaki 产品精简清单

盘点基线：`ca82ac2`。本轮以「桌宠常驻不打扰；需要时能立即对话、静音、控制形象；知道并能修改它记住了什么、允许它做什么」为取舍依据。本清单覆盖桌面和 Web 入口、设置、对话、后台、启动与打包；没有真实留存、使用频次或性能样本，不将「低频推断」当成使用数据。

## 同类 GitHub 项目

| 项目 | 可核查的做法 | 对 Yuizaki 的启发 |
|---|---|---|
| [AIRI Releases](https://github.com/moeru-ai/airi/releases) | 对话视图围绕角色和会话组织；桌面 Controls Island 集中在一个折叠菜单。 | 对话、角色、历史优先；不把工具平台做成桌宠的第二个默认入口。 |
| [Open-LLM-VTuber 模式说明](https://github.com/Open-LLM-VTuber/open-llm-vtuber.github.io/blob/main/i18n/en/docusaurus-plugin-content-docs/current/user-guide/frontend/mode.md) | 窗口与桌宠模式共用设置、状态和连接。 | 保留同一会话状态和语音打断；区分使用场景，不复制配置入口。 |
| [koaibo](https://github.com/kobitz/koaibo) | 普通桌宠不需要 AI 设置；助手模式、云 AI 和高成本模型资源可选。 | 保留桌宠显示与恢复作为本地操作；模型和集成失败不应挡住形象和设置入口。 |
| [Local AI Companion](https://github.com/LiiLk/Local-AI-Companion) | 默认路径集中在本地语音、Live2D 和持久记忆；把多模态和替代 TTS 列为次要。 | 模型和语音设置先放连接与验证，ASR/SVC Provider 细节、预热和性能数据后置。 |
| [eSheep](https://github.com/Adrianotiger/desktopPet) | 传统桌宠聚焦常驻、动作和多屏，不承担通用工具平台的职责。 | 保留显示、穿透恢复和退出；不把部署、审计和连接器当作快捷菜单的首要动作。 |

上述对照基于项目文档及发布说明，不代表实测交互质量、启动速度或用户偏好。没有复制外部代码或依赖。

## 已完成：入口和默认流程

| 能力 / 原入口 | 现位置与处置 | 代码证据 |
|---|---|---|
| 对话、记忆、系统设置 | 固定为三个一级入口，移除边栏的高级展开和单独的工作区按钮。普通对话页不再被启动时的旧面板记录覆盖；明确的链接仍有效。 | [边栏](../electron/src/renderer/app/AppSidebar.vue)、[路由壳](../electron/src/renderer/app/AppShell.vue)、[导航分组](../electron/src/renderer/navigation/sidebarNavigation.ts) |
| 主题、语言、切换角色 | 主题和应用语言收回系统设置；非对话顶栏只在有多个角色时显示切换器。保留可用的通知与窗口按钮。 | [顶栏](../electron/src/renderer/app/AppTopbar.vue)、[系统设置](../electron/src/renderer/domains/settings/views/SettingsPanel.vue) |
| 桌宠控制、人格设定、权限审计、当前工作区 | 从 Settings 的系统页进入。形象仍可由桌宠快捷菜单进入；权限页默认先显示权限规则与审计，不再先弹出连接器管理。 | [常用设置入口](../electron/src/renderer/navigation/CompanionSettingsLinks.vue)、[权限页](../electron/src/renderer/domains/system/views/AgentGovernancePanel.vue) |
| 工作区 LLM 档案／模型覆盖、插件预设、MCP／工具／记忆范围摘要 | 集中到工作区抽屉的折叠区，展开才查档案和插件，两者加载与错误状态互不阻塞。主动提醒与免打扰控制不随辅助配置折叠。 | [工作区抽屉](../electron/src/renderer/app/WorkspaceDrawer.vue)、[主动提醒设置](../electron/src/renderer/app/components/ProactiveSettingsSection.vue) |
| 主动提醒与免打扰 | 开关、免打扰、安静时段及处理当前提醒仍直接可见；提醒频率、数据保留、反馈统计、上下文重建与删除移入可展开组。不改变服务端策略或失败时的默认拒绝行为。 | [面板](../electron/src/renderer/app/components/ProactiveSettingsSection.vue)、[策略与读回](../electron/src/renderer/app/composables/useProactiveControls.ts) |
| 首次启动与运行诊断 | 首屏只处理文本就绪：开始对话，或根据状态启动本地服务、配置模型及检查文本。首次启动专用界面不再重新打开。完整扫描、失败重试、原始详情统一到设置 → 高级 → 运行诊断与资源，TTS 试听在设置 → TTS，麦克风与扬声器检测保留在运行诊断。启动后端只检查文本必需项，保存模型仅在待应用版本确认后测一次。 | [引导页](../electron/src/renderer/domains/onboarding/views/OnboardingGate.vue)、[运行诊断](../electron/src/renderer/domains/onboarding/components/RuntimeReadiness.vue)、[语音自检](../electron/src/renderer/domains/onboarding/components/VoiceSelfCheck.vue)、[主进程](../electron/src/main/onboarding-readiness-coordinator.ts)、[Python 探测和依赖](../python/modules/system/onboarding_readiness.py) |
| 语音播报开关、录音、打断 | 对话场景增加独立的播放静音，覆盖普通 TTS 和实时语音输出；在文字和沉浸语音模式均可使用。它仅作用于当前窗口的播放，重开窗口时重置，不改变麦克风、语音路由或 TTS 配置。工作区不再放置语音回复配置的重复入口。 | [对话场景](../electron/src/renderer/app/BrowserStageView.vue)、[播放静音](../electron/src/renderer/audio/playback-mute.ts)、[普通播放](../electron/src/renderer/audio/player.ts)、[实时播放](../electron/src/renderer/audio/realtime-voice-connection-lifecycle.ts) |
| 输入框展开、对话上下文工具、主题和设置快捷项 | 展开输入框移入 More；移除 More 内重复的停止、主题和系统设置入口。保留附件、会话历史、快速短语、复制、清上下文、独立形象入口和显式 Stop。 | [More](../electron/src/renderer/domains/chat/components/ChatActionsMenu.vue)、[输入工具定义](../electron/src/renderer/domains/chat/composables/useComposerToolRegistry.ts) |
| 转写 / 播放之外的语音服务、访问令牌、摘要、记忆索引、模型资源、原始配置 | 设置默认显示系统、模型、语音三组；ASR、SVC、访问、摘要、索引、资源、原始配置等折叠。模型与语音的连接、试用仍可直接进入。保留 `section` 深链接、读回错误和重试；不自动改写配置。 | [设置生命周期](../electron/src/renderer/domains/settings/composables/useSettingsPanelLifecycle.ts)、[服务状态与重试](../electron/src/renderer/domains/settings/composables/useSettingsRuntimeStatus.ts) |
| 设置页运行状态缺失 | 模拟响应缺少 `sections` 时，原本可能抛错并中断设置页渲染；在状态入库前归一化为空检查项，不把未知服务状态标为已应用，也不清除重试失败。 | [状态归一化](../electron/src/renderer/domains/settings/composables/useSettingsDomain.ts)、[回归](../electron/src/renderer/domains/settings/composables/useSettingsDomain.test.ts) |
| 本地工具、插件管理、Agent 追踪、行为记录、服务与资源、翻译诊断 | 集中到设置高级区并保有懒加载页面。普通语言切换与翻译键诊断分离；记忆检查和编辑仍在一级入口。 | [高级设置入口](../electron/src/renderer/navigation/AdvancedSettingsLinks.vue)、[懒加载页面](../electron/src/renderer/navigation/modules.ts) |
| 权限、消息连接器、MCP、扩展各标签加载 | 默认用权限数据。当用户切换标签时再取对应数据；保留已知队列的投递恢复。没有改变授权、验证或审计策略。 | [治理页面](../electron/src/renderer/domains/system/views/AgentGovernancePanel.vue) |
| 托盘和桌宠快捷菜单 | 聊天、显示、穿透恢复、语音、设置与退出保留；拖动、停靠、重新加载集中，重复的快捷菜单操作收回控制入口。 | [托盘](../electron/src/main/tray.ts)、[桌宠快捷菜单](../electron/src/renderer/pet-quick-menu-controller.ts) |
| 独立部署页壳、重复诊断卡片与旧链接 | 删除部署包装、重复运行清单、重复供应商卡片、旧 `/deploy` 与 `/companion` 专用转发。运行诊断页按需打开「运行状态与排障」，保留进程启停、分层健康、手动检查记录、API 文档和启动命令；供应商明细仍在运维诊断导出内。 | [路由](../electron/src/renderer/router.ts)、[诊断与资源页](../electron/src/renderer/domains/system/views/InfrastructurePanel.vue)、[部署内容](../electron/src/renderer/domains/deploy/views/DeployPanel.vue)、[诊断数据](../electron/src/renderer/domains/system/composables/useInfrastructureDiagnostics.ts) |
| 未接入的全局角色编辑弹窗和旧界面文案 | 仓库应用代码中无打开此全局弹窗的调用方，删除其表单、状态和专用译文，以及废弃的高级侧栏、抽屉快捷项和重复治理概况文案。保留当前桌宠形象控制和人格编辑。 | [全局弹层](../electron/src/renderer/app/components/dialogs/GlobalDialogs.vue)、[弹层状态](../electron/src/renderer/stores/dialogStore.ts)、[形象面板](../electron/src/renderer/domains/pet/views/PetControlPanel.vue)、[人格编辑](../electron/src/renderer/domains/prompt/views/PromptPanel.vue) |
| 连接器空转指标写盘 | 健康空扫描只更新即时指标，不写磁盘；仍扫描和恢复在途租约，遇到待处理记录或从异常恢复时照常持久化。 | [恢复控制器](../python/routes/connector_recovery.py)、[回归用例](../python/tests/test_connector_recovery_controller.py) |
| 既有拆分遗留 | 修正桌宠长按依赖类型、VRM 模型创建和释放边界、看向目标时缺失的数值约束函数、工具类型导入。更新已移位的直播本地化和任务取消回归，使其调用真实模块或监听真实事件，不依赖旧页面私有变量。 | [桌宠交互](../electron/src/renderer/pet-renderer-window-interaction.ts)、[VRM 适配器](../electron/src/renderer/runtime/vrm-runtime-adapter.ts)、[工具面板总览](../electron/src/renderer/domains/tools/composables/useToolPanelOverview.ts)、[本地化回归](../electron/src/renderer/i18n/prompt-tool-runtime-regression.test.ts)、[任务取消回归](../electron/src/renderer/domains/system/views/AgentTracePanel.test.ts) |

## 必须保留的能力与取证

**用户确认下列能力都是需要的功能。** 不作为退役、拆包或禁用候选；保留分发、已有配置、数据、权限与恢复。这里只精简查找路径、重复 UI 和已证实的空转。连接器、MCP、扩展、直播、技能、计划任务从 [设置高级区](../electron/src/renderer/navigation/AdvancedSettingsLinks.vue) 可直接进入对应子页，不需要再从其他页试找。未读取用户的私人设置或数据。

| 能力 | 保留与界面组织 | 取证 |
|---|---|---|
| OBS / Twitch IRC、直播事件审核、直播草稿与审批 | **完整保留**；设置 → 高级 → 直播，直达操作和恢复页。 | 已启用的草稿消费者才轮询；独立配置与状态，生成链路依赖 TurnService。见 [直播界面](../electron/src/renderer/domains/tools/views/ToolPanel.vue)、[直播运行时](../python/modules/system/stream_runtime.py)、[草稿与消费者](../python/modules/system/stream_drafts.py)。 |
| Telegram、Discord、QQ、微信个人桥、QQ 托管安装及扫码 | **完整保留原启用状态、配置和恢复**；设置 → 高级 → 连接器。 | 有实时接入、授权、会话与持久化投递契约；即使全关也可能留有在途记录。见 [管理界面](../electron/src/renderer/domains/system/views/AgentGovernancePanel.vue)、[连接器 API](../python/routes/connector_api.py)、[投递恢复](../python/routes/connector_recovery.py)。 |
| 连接器后台恢复扫描（SQLite） | **优先减后台工作**：扫描需覆盖重启后的旧租约、动态启用和在途投递；健康空扫描现在不写指标文件，但查库尚未降频。 | 当前应用正常组装会启动 worker，不能直接用「当前全关闭」跳过恢复。见 [组装](../python/app.py)、[控制器](../python/routes/connector_recovery.py)。 |
| 内置浏览器 Node MCP sidecar、Python MCP 和 Yuizaki MCP stdio bridge | **保持现有分发与装配**；设置 → 高级 → MCP 直达服务管理。 | Node sidecar 默认不开，但仍随包分发；stdio bridge 与 Agent 的 MCP 客户端是不同用途。见 [打包](../electron/scripts/prepare-package-runtime.mjs)、[启动器](../tools/yuizaki-launcher/config.go)、[stdio bridge](../tools/yuizaki-mcp/server.mjs)。 |
| DSH 编码委托、插件商店式管理、导入 SKILL.md、工具绑定 | **高级扩展，按需加载**；先分开对话的基础能力和外部进程委托。 | Python 插件可参与对话提示词；Electron 插件也提供形象来源。不要用一条禁插件开关破坏形象或已有能力。见 [插件管理](../python/modules/agent_plugins/manager.py)、[技能执行](../python/modules/agent/skill_runtime.py)、[Electron 组装](../electron/src/main/index.ts)。 |
| 高级工具、MCP 服务管理、计算机使用／桌面动作 | **按任务显式开启**；不进主导航，授权提示、撤销和操作结果必须保留。 | 工具与请求级上下文、桌面权限耦合；默认关闭的桌面动作不同于用户主动授权截图。见 [Agent 组装](../python/modules/agent/runtime.py)、[桌面动作](../python/modules/agent/desktop_actions.py)、[计算机使用](../python/modules/agent/computer_use.py)。 |
| 自动主动性、行为记录、情绪／关系指标、人格编辑原始字段 | **完整保留**；把免打扰、主动性和角色放在常用位置，诊断与细粒度指标集中到行为记录。 | 心跳也负责过期，关系状态已供形象行为消费；不能以隐藏记录面板等同关闭后台。见 [心跳](../python/modules/system/heartbeat.py)、[实时表现桥接](../electron/src/renderer/app/composables/useCompanionRuntimeBridge.ts)。 |
| 定时任务、任务列表、Agent 追踪、治理审计 | **保留能力与既有管理界面**：设置 → 高级 → 计划任务直达创建、启停与运行反馈；普通追踪仍默认显示任务列表。 | 调度与 Socket 工具刷新耦合，不宜直接删掉调度器。见 [追踪](../electron/src/renderer/domains/system/views/AgentTracePanel.vue)、[任务管理](../electron/src/renderer/domains/system/views/ScheduleManagementPanel.vue)、[调度启动](../python/socket_server_plugin_runtime.py)。 |
| 工作区档案/多角色、生成参数、模型重试与回退链、视觉独立 Provider | **保留按需**；基础使用只有一个默认配置，角色和对话不用反复设置。 | 已有显式覆盖和回退语义；应保留卡片和用户设置，不批量重置。见 [设置](../electron/src/renderer/domains/settings/views/SettingsPanel.vue)、[工作区](../electron/src/shared/workspace.ts)。 |
| ASR 多 Provider、Genie 音色预热、SoulX SVC、独立模型资源 | **保留按需**；普通语音只讲录音、播放与测试；资源下载、兼容性和引擎指标不进默认流程。 | SVC 是外部服务客户端，不是普通播报的必需项；核心与完整安装档案不同。见 [SVC 客户端](../python/modules/svc/converter.py)、[依赖档案](../python/requirements.txt)。 |
| 系统设置 → TTS | Genie TTS 保留角色与模型、参考音频与文本和三列推理设置，修改自动保存。保留角色检测、刷新状态、预热和运行详情；目录应指向 `tts_models`，不是公共 GenieData 缓存。 | 「合成并播放声音」使用保存并生效的 TTS 配置生成试听片段，在浏览器播放。移除自动填入、重置当前提供商及重复的语音自检。设备与质量选项只保存偏好，当前引擎不据此切换。 |
| Qdrant、向量嵌入、索引重建、摘要精调 | **保留向量后端、配置与重建**；记忆读写、纠错和删除保留在一级入口。 | 可选索引与记忆主数据职责不同。见 [后端工厂](../python/modules/memory/backend_factory.py)、[记忆页](../electron/src/renderer/domains/memory/views/MemoryPanel.vue)。 |
| 运行诊断、语言键查询、原始配置历史／回滚、日志与 API 文档 | **高级或按故障显示**；需要时从失败状态直接进入，避免在正常使用中重复弹出健康状态。 | 保留本地化、授权恢复、配置撤回和排障；部署命令不进聊天。见 [语言诊断](../electron/src/renderer/domains/i18n/views/I18nPanel.vue)、[管理员配置](../electron/src/renderer/domains/settings/composables/useSettingsAdmin.ts)。 |
| Go Launcher 重复迁移检查、启动时全量就绪探测、音频缓存 janitor、客户端快照轮询 | **减少不必要的启动和空闲工作**。先测初启与二启，再统一迁移责任；后台轮询按可见性、已启用功能或事件触发。 | Electron 独立启动也依赖 ASGI schema enforcement；快照、outbox 和音频清理仍服务正常对话及重启恢复。见 [Launcher](../tools/yuizaki-launcher/supervisor.go)、[就绪协调](../electron/src/main/onboarding-readiness-coordinator.ts)、[缓存清理](../python/modules/system/cache_janitor.py)、[快照桥接](../electron/src/renderer/app/composables/useCompanionRuntimeBridge.ts)。 |
| 对话分支、翻译、联网搜索、快捷短语、上下文边界、附件和音频调试 | **保留实用的显式动作，非主任务逐步披露**；优先关注输入、发送、打断。 | 已做 More 去重；并未获得这些操作的使用率。附件、历史和错误恢复不应按低频清除。见 [聊天视图](../electron/src/renderer/domains/chat/views/ChatPanel.vue)、[输入工具](../electron/src/renderer/domains/chat/composables/useComposerToolRegistry.ts)。 |

## 后续优先级与验收

二次精简已删除重复的可选扫描、旧运行引导入口与重复部署投影，不用兼容路由或事件重建它们。保留 Web/Electron 两种使用方式、手动授权与已记录检查结果。

1. **P0：验证舒服且可控。** 标准窗口和窄窗口检查只出现三个一级入口；一次操作静音和恢复；聊天与记忆能互相返回；穿透时能从托盘恢复；不连扩展也能查看已记住权限。权限询问、撤销、错误重试和现用功能的深链必须保留。
2. **P1：减少看不见的等待。** 先记录「冷启动到可输入」「无连接器的空闲 SQLite/写盘」「隐藏窗口空闲轮询」；分别治理连接器 worker、Launcher 迁移和首启就绪探测剩余开销。不能以隐藏页面代替这些指标，也不凭估算宣称变快。
3. **P2：验证已保留的扩展好找且可用。** 按直播、消息桥、MCP、插件/技能、额外语音、向量记忆及调度分别核对入口、配置读回、运行反馈与失败恢复。默认、已启用、离线均不能靠隐藏入口或删组件解决。

## 本轮验证与边界

- Electron 27 个定向测试文件共 328 项通过；Python 连接器恢复 6 项通过。
- Electron 主进程和渲染进程类型检查、改动文件 ESLint、渲染构建以及 Python 改动文件 Ruff / basedpyright 通过。
- Edge 模拟后端：宽窄窗口均只有三个一级入口；播报静音按钮可切换；SVC 深链接有效，返回普通设置及时恢复系统页；治理页从缓存重新打开时先显示权限。普通 TTS 与实时语音的输出元素静音另有定向测试。
- 收尾引导、计划任务、高级入口、主动性策略和反馈相关的 8 个定向测试文件共 74 项通过。模拟浏览器的旧状态响应还暴露了无 `sections` 导致设置页抛错，已通过定向回归覆盖，不把模拟故障当成线上故障统计。
- 二次精简最终定向验证：7 个 Vitest 文件共 118 项通过，覆盖启动就绪、控制入口、首次启动、设置、运行诊断、部署和导航；主进程与渲染进程类型检查以及 77 个改动文件的 ESLint 检查通过。
- 未跑全量测试或 GitHub Actions；未实测真实麦克风、扬声器或供应商连接，也未测安装包大小、安装后的冷启动耗时或空闲 SQLite 活动。
