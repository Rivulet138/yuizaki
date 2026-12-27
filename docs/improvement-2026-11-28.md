# 仓库取证与改进报告

本轮审计编号为 2026-11-28，基线提交为 `e3922694fe5aec997368077e044ca02aade4bb6a`。证据文件统一使用该审计编号，最终检查结果见下文。

## 目标、范围与取证方法

围绕性能与延迟、实际功能和前端文案开展检查。浏览器整体基础色调与透明度作为验收约束。改动依据当前代码、失败复现、回归测试和隔离浏览器验证确定。

仓库架构覆盖 Go launcher、Electron host、Vue renderer、FastAPI 与 Socket.IO，以及可选的 node-mcp、Qdrant 和模型 Provider。阅读现有架构与历史审计后，重新检查当前实现和调用入口，历史结论须有当前证据才能作为本轮缺陷。参考仓库资料见 [架构](ARCHITECTURE.md)、[后端审计](audit-2026-11-09-backend.md)、[记忆审计](audit-2026-11-09-memory.md)、[面板性能审查](review-panel-performance-2026-11-10.md) 和 [面板审计](panel-audit-2026-11-11.md)。

取证采用以下方法。

- 对预取、正式召回、音频 partial、流式 TTS、聊天渲染、附件和国际化入口追踪调用关系。
- 在修复前注入预取失败、取消、身份不匹配，以及 TTS 状态查询失败，保存失败日志。
- 加入针对已复现问题的回归测试，再执行后端、前端全套测试和静态检查。
- 使用基线源码和当前源码在同一进程内进行受控计时，保存原始样本。
- 启动隔离 Python 后端和 Vite，通过 headless Chromium 验证聊天行为及面板入口。使用独立数据库和设置目录。
- 比对 CSS 哈希、Vue 样式块和 class/style 属性，并记录浏览器 computed styles。

## 问题、措施与效果

| 问题及证据 | 已实施措施 | 预期效果 | 已验证结果 |
| --- | --- | --- | --- |
| 预取只按 socket 消费，缓存缺少聊天 session 校验。相同 socket 可取到前一会话记忆 | 请求与缓存绑定 session、workspace、query 和 token budget。ASR partial 传递真实聊天 session | 会话切换和预算变化时使用当前请求的正式召回 | session 命中与失配、四种 pending 失配回归通过 |
| 身份不匹配的 pending 预取仍进入约 120ms 等待 | 等待前校验请求，失配立即取消并返回 miss | 消除无用等待，尽早进入正式召回 | 四类失配局部 median 从 122.677–136.047ms 降至 0.004–0.056ms |
| 预取异常导致正式召回调用次数为 0。后台预取取消会传播到前台 | 可选预取失败、超时和自身取消返回 miss。前台调用者主动取消继续传播 | 预热失败后仍可召回，并保留前台停止语义 | 实际协调器失败、超时清理、前后台取消归属和旧回调签名测试通过 |
| 启动新预取时可保留旧缓存，迟到任务存在覆盖风险 | 调度时清理旧缓存，写缓存前验证当前任务身份 | 结果对应最新预取任务 | 缓存替换及生命周期回归通过 |
| 历史消息模板在每次流式 delta 时重复执行 Markdown 渲染 | 将历史 HTML 纳入 `presentedMessages` computed | 降低流式更新的重复文本解析 | 真实模板测试中，100 条历史消息初次解析 100 次，20 次 delta 的历史额外解析为 0，基线额外解析为 2000 次 |
| 三个 watcher 在文本、ASR 或消息变化时强制跳底 | 合并 watcher，依据用户是否正在阅读历史决定跟随，主动发送时跳底 | 阅读历史时保持位置，底部继续跟随流式输出 | 单测及浏览器通过，阅读位置前后均为 138px，恢复跟随后底部间距为 0px |
| 代码块先经过正文格式化，缩进被 trim，字面星号、链接和换行被改写 | 转义后暂存代码片段，正文格式化完成后恢复 | 保留代码字面内容、缩进和换行 | fenced/inline code、占位符冲突、HTML 转义及安全链接回归通过 |
| 附件提示声称支持图片，而该入口实际只读取文本或代码文件 | 同步修订中、英、日三语的按钮、拖放和上下文提示 | 用户根据真实能力选择文件 | 文本附件接受、图片拒绝、标签准确的浏览器场景通过 |
| 国际化面板使用 `el-empty` 时缺少组件导入，浏览器报告 unresolved component | 补齐 `ElEmpty` 及对应组件样式导入 | 空结果时正确呈现空态 | 空数据浏览器测试通过，最终 unresolvedComponents 为空 |
| 流式 TTS 查询目标语言失败时，异常分支使用未赋值的 `target_language`，导致二次 `UnboundLocalError` | 在 try 前初始化目标语言提示，日志使用通用 TTS 描述 | 状态查询失败时发送可关联当前生成的错误 | 通过真实注册的 `agent:chat` 入口注入失败，收到一个 `TTS_TRANSLATION_ERROR`，session、request、generation、turn、epoch 均正确 |
| 动态 FastAPI 路由迭代结果被静态类型检查推导为 object | 对完整兼容分支结果作 `Iterable[Any]` 类型声明，补充嵌套 router 前缀回归 | 路由清单通过静态检查并保留兼容入口 | 路由测试通过，basedpyright 为 0 errors |

修复前的预取复现记录包括 `foreground_calls=0`、可选预取取消导致前台取消、无关预取约 122.5ms 等待，以及缓存返回 previous-session memory。TTS 失败记录包含 `UnboundLocalError` 且错误事件列表为空。原始记录见 [后端失败日志](../artifacts/audit-2026-11-28-backend-red.log)、[前端失败日志](../artifacts/audit-2026-11-28-frontend-red.log)、[TTS 失败日志](../artifacts/audit-2026-11-28-tts-red.log)。

## 局部性能测量

每种失配对基线和工作树各采集 12 次样本。后台预取被控制为 pending，测量 `take_retrieval_prefetch` 的消费耗时。单位为毫秒，p95 使用 nearest-rank，12 个样本时取最大值。

| 失配维度 | 基线 median | 当前 median | 基线 p95 | 当前 p95 |
| --- | --- | --- | --- | --- |
| session | 122.677 | 0.0041 | 124.732 | 0.0110 |
| workspace | 129.100 | 0.0055 | 166.654 | 0.0141 |
| query | 136.047 | 0.0559 | 182.857 | 0.1200 |
| token budget | 128.740 | 0.0097 | 143.265 | 0.0172 |

该结果证明无关 pending 预取的等待被消除。真实模型 TTFT、Provider 网络时间、音频设备延迟及长时间渲染帧率仍需在目标运行环境测量。小样本 p95 用于描述本次受控实验。统计方法已由保留的 raw samples 重算并同步摘要，计时样本来自同一次实验。复现脚本与完整数据见 [脚本](../artifacts/audit-2026-11-28-evidence.py)、[JSON 原始样本与样式证据](../artifacts/audit-2026-11-28-evidence.json) 和 [统计摘要](../artifacts/audit-2026-11-28-evidence.log)。

前端收益以解析调用次数验收。100 条历史消息、20 次独立 delta 时消除 2000 次历史 Markdown 重复解析。测试同时验证原地编辑、会话替换和当前流式内容更新，覆盖缓存失效要求。浏览器绘制耗时及 CPU 百分比仍待专门测量。

## 前端文案

| 键 | 简体中文 | English | 日本語 |
| --- | --- | --- | --- |
| `chat.upload.drop` | 松手添加文本文件 | Drop to add text files | ドロップしてテキストファイルを追加 |
| `chat.tool.attach` | 添加文本文件 | Add text files | テキストファイルを追加 |
| `chat.quickPanel.addContext` | 添加文本或代码文件作为对话上下文 | Add text or code files as conversation context | テキストやコードファイルを会話のコンテキストに追加 |

三语各有 3865 个键，缺键、孤立键、占位符不匹配和空值均为 0。全量 inventory 在 HEAD 和工作树具有相同统计结果。文案改动针对已查实的附件能力与提示冲突。

## 浏览器外观约束核验

8 个受 Git 跟踪的 renderer CSS 文件经换行归一化后的 SHA256 对照全部通过。3 个修改的 Vue 文件，其 style blocks 和 class/style 属性对照全部通过。新增的 Element Plus empty 样式用于恢复空态组件，选择器限定在 `.el-empty` 系列。

浏览器快照中 body 背景为 `rgb(248, 250, 252)`，opacity 为 `1`。`#app`、main、聊天工作区、消息容器和 assistant 气泡的背景为透明，opacity 为 `1`，backdropFilter 为 `none`。这些 computed styles 是当前运行快照，结合源码样式对照用于验收基础色调与透明度约束。

截图分别覆盖 1440×900 与 900×700。证据见 [浏览器结果](../artifacts/audit-2026-11-28-browser.json)、[桌面截图](../artifacts/audit-2026-11-28-browser-desktop.png)、[窄窗口截图](../artifacts/audit-2026-11-28-browser-compact.png) 和 [DOM 快照](../artifacts/audit-2026-11-28-browser-dom.html)。

## 功能验证矩阵

| 范围 | 方法 | 结果与覆盖边界 |
| --- | --- | --- |
| 预取与正式召回 | 协调器及 ContextStage 回归，四维失配、失败、超时、取消、旧签名 | 12 项新增参数化测试通过，包含前台取消传播 |
| 聊天 Markdown 与流式历史渲染 | 单元测试、实际 SFC 模板、自定义 Vue renderer | 历史解析复用、编辑和会话替换通过 |
| 阅读位置、底部跟随、附件 | 单元测试与真实 Chromium | 20 次 delta、ASR、消息追加、文本附件和图片拒绝通过 |
| TTS 异常路径 | 真实 handler 注册入口，内存 Socket.IO 夹具，Provider 状态失败注入 | 错误事件及生成身份通过 |
| HTTP 路由清单 | 嵌套 APIRouter 前缀测试与类型检查 | 测试通过 |
| 记忆召回 | 仓库本地合成 replay | 6/6，recall_at_k 和 abstention_pass_rate 为 1.0，scope/lifecycle leakage case count 为 0 |
| 流式协议、connector、voice | 仓库本地合成契约脚本 | 分别为 6/6、4/4、3/3 |
| 14 个面板入口及国际化空态 | 隔离 Python 后端、Vite、合成 Pinia 聊天数据、headless Chromium | 共 19 个场景通过，pageErrors 与 unresolvedComponents 为空 |
| Electron host 专属能力 | 本次浏览器 control_origin 指向 Python 后端 | pet、plugin list、env-check、diagnostics、backup、logs 等请求出现 404，完整宿主功能仍待 Electron 环境验收 |
| 真实模型、真实音频、Live2D/VRM 长时运行、Linux | 需要目标 Provider、设备和平台 | 本轮验证覆盖本地逻辑、构建与合成契约，以上目标环境验收待补 |

浏览器使用 SQLite memory，关闭 Qdrant auto-start 与 reranker。测试启动的进程已清理，隔离数据保存在本轮 artifacts 目录。可复现过程见 [浏览器脚本](../artifacts/audit-2026-11-28-browser.py)、[后端日志](../artifacts/audit-2026-11-28-browser-backend.log) 和 [Vite 日志](../artifacts/audit-2026-11-28-browser-vite.log)。

## 最终验证

Python 使用仓库 venv 3.13.2。前端最终检查使用 Codex bundled Node 24.22.3，满足仓库 engines。系统默认 Node 22.14.0 低于该要求。

| 检查 | 命令或入口 | 结果 | 证据 |
| --- | --- | --- | --- |
| Python 全套 | `PYTHONPATH=python python -m pytest -q`，PowerShell 中以 `$env:PYTHONPATH='python'` 设置 | 1542 passed，2 skipped，116.76s | [日志](../artifacts/audit-2026-11-28-python-final.log) |
| 前端全套 | electron 下 `npm run test:unit` | 81 files，853 passed，27.22s | [日志](../artifacts/audit-2026-11-28-frontend-final.log) |
| 前端类型 | `npm run type-check` | 通过，renderer 0 errors | [日志](../artifacts/audit-2026-11-28-frontend-types.log) |
| 前端 lint | `npm run lint` | 通过 | [日志](../artifacts/audit-2026-11-28-lint.log) |
| 构建与 bundle audit | `npm run build` | 通过，main 267103 bytes，icon 36531，Element Plus JS 150093，CSS 87811 | [日志](../artifacts/audit-2026-11-28-build.log) |
| Python 类型 | 仓库 venv 的 basedpyright | 0 errors，2 warnings | [日志](../artifacts/audit-2026-11-28-python-types.log) |
| Python 编译 | `python -m compileall -q python/app.py python/socket_server.py python/modules python/routes python/socket_handlers python/tests` | 通过 | [日志](../artifacts/audit-2026-11-28-compile.log) |
| 资源锁 | `python scripts/check_resources.py` | 通过 | [日志](../artifacts/audit-2026-11-28-resources.log) |
| 记忆 replay | `python scripts/memory_retrieval_check.py` | 6/6 | [日志](../artifacts/audit-2026-11-28-memory.log) |
| 流式契约 | `python scripts/stream_staging_check.py` | 6/6 | [日志](../artifacts/audit-2026-11-28-stream.log) |
| connector 契约 | `python scripts/connector_staging_check.py` | 4/4 | [日志](../artifacts/audit-2026-11-28-connector.log) |
| voice 契约 | `python scripts/voice_comfort_check.py` | 3/3 | [日志](../artifacts/audit-2026-11-28-voice.log) |
| 全量国际化预算 | `python scripts/i18n_inventory.py --max-cjk 7` | 失败，21 个文件有 211 行硬编码 CJK，预算为 7。HEAD 对照统计相同 | [日志](../artifacts/audit-2026-11-28-i18n.log) |
| 全量文档链接 | `python scripts/check_docs.py` | 失败，历史路由审计中的 205 个本机带行号路径被识别为缺失文件 | [日志](../artifacts/audit-2026-11-28-docs.log) |

两项 Python warnings 位于 `python/modules/pet_control/parser.py`，分别为既有未使用变量 `motion_group_schema` 和未使用函数 `_ensure_default_emotion_motion`。文档链接与国际化全量门禁仍需专项修复。本报告 51 个本地链接已通过检查，目标缺失数为 0，结果见 [报告链接检查](../artifacts/audit-2026-11-28-report-links.log)。`git diff --check` 通过，记录见 [git diff 检查](../artifacts/audit-2026-11-28-diff-check.log)。

## 外部官方资料、论文与 GitHub 取证

外部资料用于核对机制与验证方法。性能结论以本仓库实验为依据。Context7 本轮返回 Invalid API key，资料核验改用官方文档、论文页面和上游 GitHub。

| 来源 | 本轮采用的结论与适用范围 |
| --- | --- |
| Python 3.13 asyncio 官方文档 | 取消后执行清理，调用者取消应传播。`wait_for`、`shield` 和 `to_thread` 的边界决定预取失败与前台取消须分别处理。取消等待协程后，底层线程仍可能完成，故写缓存时还须校验任务身份 |
| Vue 官方性能指南 | computed 缓存可减少历史派生值的重复工作，响应式依赖变化须正确失效。通过原地编辑与会话切换测试验证 |
| Vue KeepAlive 官方文档 | 缓存实例有独立生命周期，面板入口验证需考虑激活与停用。本轮未新增 KeepAlive 策略 |
| LoCoMo，ACL 2024，作者 GitHub 固定提交 | 长期对话记忆需要质量与时间、作用域相关验证，作为保留记忆 replay 的依据。发布基准为从早期 50 段中筛选的 10 段，本地六案例 replay 覆盖范围见上表 |
| Lost in the Middle，固定论文版本 v3 | 上下文长度和信息位置会影响利用质量，token budget 应纳入预取身份。本轮保留现有检索质量门禁，并未开展该论文完整实验复现 |
| python-socketio 上游固定源码 | 同连接并发发送的 packet 顺序需关注，作为保留流式顺序契约验证的依据 |

官方与原始来源如下。

- [Python asyncio task、取消、shield、wait_for 与 to_thread](https://docs.python.org/3.13/library/asyncio-task.html)
- [Vue computed stability](https://vuejs.org/guide/best-practices/performance.html#computed-stability)
- [Vue KeepAlive 生命周期](https://vuejs.org/guide/built-ins/keep-alive.html#lifecycle-of-cached-instance)
- [Evaluating Very Long-Term Conversational Memory of LLM Agents，ACL 2024](https://aclanthology.org/2024.acl-long.747/)
- [LoCoMo 作者项目固定提交](https://github.com/snap-research/locomo/blob/3eb6f2c585f5e1699204e3c3bdf7adc5c28cb376/README.MD#L6-L24)
- [Lost in the Middle，arXiv v3](https://arxiv.org/abs/2307.03172v3)
- [python-socketio AsyncServer 固定源码](https://github.com/miguelgrinberg/python-socketio/blob/bfabc02828c30f5eb050805a9231ea3ca7f2010d/src/socketio/async_server.py#L168-L174)

## 改动文件清单

后端实现共 6 个文件。

- [context_prefetch.py](../python/modules/agent/context_prefetch.py)
- [context_stage.py](../python/modules/agent/context_stage.py)
- [pipeline.py](../python/modules/agent/pipeline.py)
- [audio.py](../python/socket_handlers/audio.py)
- [socket_server.py](../python/socket_server.py)
- [route_manifest.py](../python/route_manifest.py)

前端实现共 5 个文件。

- [ChatMessageList.vue](../electron/src/renderer/domains/chat/components/ChatMessageList.vue)
- [ChatPanel.vue](../electron/src/renderer/domains/chat/views/ChatPanel.vue)
- [I18nPanel.vue](../electron/src/renderer/domains/i18n/views/I18nPanel.vue)
- [chatMessages.ts](../electron/src/renderer/i18n/chatMessages.ts)
- [markdown.ts](../electron/src/renderer/utils/markdown.ts)

测试共 6 个文件。

- [test_retrieval_prefetch_lifecycle.py](../python/tests/test_retrieval_prefetch_lifecycle.py)
- [test_tts_translation.py](../python/tests/test_tts_translation.py)
- [test_route_manifest.py](../python/tests/test_route_manifest.py)
- [ChatMessageList.rendering.test.ts](../electron/src/renderer/domains/chat/components/ChatMessageList.rendering.test.ts)
- [ChatPanel.async.test.ts](../electron/src/renderer/domains/chat/views/ChatPanel.async.test.ts)
- [markdown.test.ts](../electron/src/renderer/utils/markdown.test.ts)

取证附属产物包括本报告、上述 scripts、JSON、日志、截图与隔离运行数据。实现采用现有检索管线、Vue computed 和既有测试设施。主要简化为集中维护预取身份、合并聊天滚动 watcher、复用历史 HTML 派生结果。
