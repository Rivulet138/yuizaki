# Yuizaki 性能优化记录

评估日期为 2026-12-31。本文记录本轮围绕首屏加载、面板切换、服务读取和启动等待完成的改动与证据。

## 本轮结果

| 指标 | 修改前基线 | 当前构建 | 结果 |
| --- | ---: | ---: | --- |
| 首屏 HTML 直接引用的 JS/CSS 文件 | 40 | 23 | 减少 17 个 |
| 首屏 HTML 直接引用资源字节数 | 1,638,969 | 907,765 | 下降约 44.6% |
| renderer 主入口 | 约 177 KB | 177,854 bytes | 保持在预算内 |
| Element Plus JS 入口依赖 | 约 124 KB | 123,638 bytes | 未扩大 |
| 定向 renderer 测试 | - | 150 tests passed | 通过 |
| Go 启动器测试 | - | `go test ./...` | 通过 |
| Python 定向测试 | - | 10 tests passed | 通过 |

首屏字节数统计基于当前 `electron/dist/renderer/index.html` 的直接 `script`、`modulepreload` 和 stylesheet 引用。它不代表所有后续路由资源，也不代表真实后端启动耗时。

## 已落地改动

### 语言资源按面板延迟加载

核心外壳、引导、导航、工作区和基础错误文案保留在首屏资源中。聊天、设置、记忆和高级管理面板文案通过 `loadMessagesForPanel` 在对应路由加载前注册。

涉及文件包括 `electron/src/renderer/i18n/index.ts`、`coreMessages.ts`、`message-types.ts`、`panelGroups/*.ts` 和 `navigation/modules.ts`。同一逻辑分组只维护一份 in-flight Promise，设置与 i18n 面板共享 settings 字典时不会重复合并三种语言表。

所有语言仍在同一面板资源中注册，因此切换中文、英文或日文不会再次下载同一面板的字典。面板字典加载失败时会清除进行中的状态，后续进入该面板可以重试。

### 面板组件预取

`electron/src/renderer/app/AppSidebar.vue` 在导航项获得焦点或鼠标经过时预取对应路由组件和文案资源。`electron/src/renderer/navigation/modules.ts` 对同一模块复用进行中的 Promise，避免快速切换产生重复下载。悬停或键盘聚焦的预取失败会被消费并记录，不再制造未处理 Promise rejection。

### 非聊天面板解除会话列表阻塞

`electron/src/renderer/app/orchestrators/useAppOrchestrator.ts` 对设置、记忆和系统面板继续刷新会话列表，但把它放到后台。聊天路由和带有明确会话 ID 的深链仍等待会话确认，避免破坏会话归属与历史加载。

### 启动器并行启动独立路径

`tools/yuizaki-launcher/supervisor.go` 在 Electron 控制服务启动期间并行执行数据库迁移和 Python 后端进程启动。控制服务就绪后再收集后端启动结果，之后继续现有后端和 MCP 就绪检查。

### 静态资源缓存

`electron/src/main/control-server.ts` 对内容哈希的 JS、CSS、图片和字体返回长期 immutable 缓存，运行时注入的 `index.html` 保持 `no-store`。

### 统计查询合并

`python/database/reporting_repository.py` 将消息数量和 token 总量合并为一次 SQL 聚合。针对 4,000 条消息的临时 SQLite 测量中，20 次读取的平均耗时从 0.987 ms 降到 0.644 ms。该结果只代表本地 SQLite 合成场景。

### 配置读取并发去重

`electron/src/renderer/state/settingsStore.ts` 将并发中的 `fetchSettings()` 调用合并为一个请求。壳层和聊天面板同时初始化时只保留一条 `/api/settings/` 请求，强制刷新仍可通过 `fetchSettings({ force: true })` 执行。新增 `settingsStore.test.ts` 覆盖该行为。

### Python 服务分波并行启动

`python/modules/system/service_manager.py` 按依赖关系分波启动服务。无依赖的数据库、TTS、ASR、SVC、OCR 初始化可以并行执行，LLM 仍等待 `generation_manager`。失败时保留原有回滚行为，日志额外记录服务总耗时和依赖关键路径耗时。

### 控制服务同步文件操作收口

`electron/src/main/control-server.ts` 缓存 renderer 根目录的 `realpath` 和 `index.html` 模板，静态请求从“存在检查 + 目录检查 + 多次 realpath/stat”收敛为单次 stat 加必要的路径安全校验。带哈希的资源继续使用 immutable 缓存，入口 HTML 仍然不缓存。

### 启动器缓存与构建入口修复

`tools/yuizaki-launcher/electron_build.go` 在旧构建状态文件完成一次内容校验后保存输入、输出文件的元数据指纹，后续启动使用轻量的大小和修改时间检查，避免每次启动重新读取整个源码和产物。

`tools/yuizaki-launcher/dependency_sync.go` 对 Node 和 Python 依赖增加元数据命中路径。依赖文件和已安装锁文件未变化时跳过重复的全量内容指纹和逐包校验，内容状态缺失或发生变化时仍回退到原有校验与修复流程。

`electron/package.json` 移除在当前 Node 22 环境下会导致 `.mts` 配置加载失败的 `--configLoader native` 参数，使 `npm run build:renderer` 和 launcher 的生产构建入口可用。

launcher 的 Electron 构建缓存现在把 `postcss.config.cjs` 和 `tailwind.config.js` 纳入失效条件。Python 依赖缓存会读取 `site-packages` 下 `.dist-info` 和 `.egg-info` 元数据的大小、修改时间和模式，避免安装包元数据变化时错误复用旧校验结果。设置面板的 fresh 配置读取也按面板实例合并并发请求，激活、可见性变化和重试不会同时发送重复的 `/api/settings/` 请求。

## 构建策略

`electron/vite.config.mts` 使用 `build.modulePreload.resolveDependencies` 过滤高级路由的初始 HTML 预加载项。路由真正打开时仍由原生 dynamic import 获取依赖。当前过滤仅作用于 HTML 入口，不改变路由模块本身的依赖关系。

`electron/scripts/audit-renderer-bundle.mjs` 现在读取 `RENDERER_DIST_DIR`，同时检查当前 HTML 入口资源总量、资源数量和当前主入口大小。这样可以避免把旧哈希文件误算到当前首屏。

## 已执行验证

- renderer TypeScript 检查通过
- `npm run build:renderer` 通过，Vite 生产构建约 3.5 秒
- 语言资源、路由契约和工作区编排定向测试通过
- renderer bundle audit 通过，当前构建为 907,765 bytes 和 23 个首屏资源
- 隔离 Chromium 静态页面加载检查通过，聊天和系统设置路由的代码分块没有失败请求
- `go test ./...` 通过
- `go vet ./...` 通过
- Python 服务管理器、统计读取、SVC 鉴权和 TTS 预览定向测试通过，Ruff 通过

隔离浏览器没有启动真实控制服务和 Python 后端，因此 API 404、CORS 和服务不可用提示属于该验证环境的预期结果，不能用来判断后端真实延迟。

## 外部资料和可借鉴点

### WProf

类型为 USENIX NSDI 2013 论文，发布日期为 2013-04-02。

来源链接为 [Demystifying Page Load Performance with WProf](https://www.usenix.org/conference/nsdi13/technical-sessions/presentation/wang_xiao)。

论文强调用依赖图和关键路径分析定位加载瓶颈，并指出同步 JavaScript 会阻塞解析。本仓库对应的落点是入口资源审计、面板字典延迟加载和 HTML modulepreload 过滤。适用边界是该论文研究浏览器页面，不能直接推出 Electron 主进程或 Python 后端的收益。

### Polaris

类型为 USENIX NSDI 2016 论文，发布日期为 2016-03-16。

来源链接为 [Polaris Faster Page Loads Using Fine-grained Dependency Tracking](https://www.usenix.org/conference/nsdi16/technical-sessions/presentation/netravali)。

论文展示了细粒度依赖追踪对网络和 CPU 调度的影响。本仓库采用了相同的关键路径思路，减少不属于当前入口的面板依赖预加载。论文的浏览器实验结果不能直接作为 Yuizaki 的实测结果。

### Cherry Studio 首屏延迟加载改造

类型为 GitHub 官方 Pull Request，访问日期为 2026-12-31。

来源链接为 [perf(renderer) consolidate first-paint lazy loading](https://github.com/CherryHQ/cherry-studio/pull/18405)。

该改造将 onboarding、provider 设置、Agent trace、导出和富文本运行时移动到使用时加载，并保留轻量交互壳。本仓库采用了同类边界，将面板文案和面板组件从首屏依赖中拆出，同时保持路由接口不变。其生产 A/B 数据属于 Cherry Studio 自身环境，不能外推到本仓库。

### Cherry Studio 关闭侧栏暂停数据订阅

类型为 GitHub 官方 Pull Request，访问日期为 2026-12-31。

来源链接为 [perf(translate) suspend inactive sidebars](https://github.com/CherryHQ/cherry-studio/pull/19880)。

该改造在侧栏关闭时暂停历史查询、语言查询和订阅。本仓库目前先处理了非聊天面板不等待会话列表，并保留后台刷新。后续可把设置面板中关闭的高级区域也接入 `enabled` 条件，前提是先确认它们没有承担全局状态恢复职责。

### AIRI Stage Tamagotchi

类型为 GitHub 官方开源项目文档，访问日期为 2026-12-31。

来源链接为 [AIRI Stage Tamagotchi README](https://github.com/moeru-ai/airi/blob/main/apps/stage-tamagotchi/README.md)。

AIRI 将桌宠渲染、共享角色领域、音频管线、运行时服务和可选集成分成不同包，并把桌面窗口的场景表面单独建模。本仓库当前已经拥有 renderer、main、Python 服务和 MCP 边界，本轮优化继续沿用现有边界，没有引入大规模重写。可借鉴项是后续把模型下载、运行时资源和桌面场景生命周期进一步拆成独立状态机。

### Vue Router 延迟路由加载

类型为官方技术文档，访问日期为 2026-12-31。

来源链接为 [Vue Router Lazy Loading Routes](https://router.vuejs.org/guide/advanced/lazy-loading.html)。

文档建议使用动态 import 让路由组件按需加载。本仓库已有动态路由，本轮补上了悬停和聚焦预取，并增加 Promise 复用，降低首次切换等待和重复请求。

### Vite modulePreload 依赖过滤

类型为官方 Vite 配置文档，访问日期为 2026-12-31。

来源链接为 [Vite build.modulePreload](https://vite.dev/config/build-options)。

文档提供 `resolveDependencies` 过滤 HTML 和 dynamic import 的预加载依赖。本仓库仅过滤高级路由在 HTML 入口的预加载项，路由打开时仍由 dynamic import 获取资源，并通过隔离浏览器检查代码分块加载。

## 后续验证重点

- 用真实 launcher 冷启动连续测量 5 次，记录 Electron 控制服务、Python migration、backend ping 和浏览器 DCL 的 p50、p95
- 在真实后端可用时测量设置、记忆、工具和聊天四条路由的首次进入与第二次进入
- 检查 `dist/renderer/assets` 中旧哈希文件对打包体积的影响。当前工作区仍保留历史生成文件，当前 `index.html` 不再引用它们
- 继续观察多工作区快速切换时会话后台刷新是否与现有 workspace 代次保护共同工作
