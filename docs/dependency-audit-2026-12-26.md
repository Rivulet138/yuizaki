# 依赖升级与可删除依赖审查

审查日期为 2026-12-26，时区为 UTC+08:00。项目路径为 `E:\yuizaki`。

## 结论与证据边界

本报告记录只读审查时的工作树快照。审查期间没有升级、卸载或修改依赖。保存本报告是后续获得授权的唯一文件写入。工作树原有的修改和未跟踪文件均予以保留。

优先处理项如下。

- `aiofiles` 在项目 Python 源码中没有发现静态导入、动态导入或调用，是清理直接声明的高置信度候选。
- `node-mcp` 的 `proxy-addr` 没有项目直接调用。Express 仍然需要该包，因此只建议清理顶层声明。
- `torchvision`、`torchaudio` 没有发现项目直接调用。它们属于待验证删除候选，尚未完成移除后的模型加载与音频功能烟测。
- `Pillow` 没有项目直接导入，但 OCR 的传递依赖明确需要它。是否删除顶层版本约束需要独立评估，不能等同于卸载包。
- TypeScript、NumPy、RapidOCR 和 PyTorch 存在下述兼容边界，不能机械同步全部 `latest`。
- Go 系统工具链是旧版本，但主执行最新证据已确认模块自动 toolchain 实际使用 `1.27.4` 且 Go 测试通过。Go 不再列为当前阻塞。

这里的“未发现调用”指检查过的第一方源码证据，不保证第三方库、外部插件或未纳入仓库的扩展永远不会使用该包。“升级候选”表示 registry 与公开依赖约束支持继续验证，没有宣称升级后功能已经通过测试。

## Registry 访问日期与实际来源

所有 registry 版本数据均于本地 2026-12-26 通过只读 HTTP GET 获取。首批 npm/PyPI 响应的 HTTP `Date` 为 `Fri, 25 Dec 2026 17:29:41 GMT`，对应本地 `2026-12-26 01:29:41 +08:00`。UTC 日期和本地日期相差一天是时区转换结果。

数据来源如下。

- npm 官方 Registry 的包版本元数据。读取 `/latest` 的 `version`、`engines`、`peerDependencies`、`dependencies`、`license` 和 `deprecated`，并检查清单下限版本端点。本文目标版本均为当时返回的非预发布版本。
- PyPI 官方 JSON API。读取 `info.version`、`requires_python`、`requires_dist`、发布文件及 `yanked`。表中 Python 最新版本的发布文件未标记为 yanked。
- PyTorch 官方 CPU wheel index。确认 `torch 2.16.0+cpu` 实际有文件，未由 PyPI 的无后缀版本推断 CPU 构建存在。
- Go 官方发布 JSON。返回 `go1.27.5` 为稳定版，`go1.28rc1` 为非稳定版。

可复核的实际端点包括以下链接。

- [npm electron 元数据](https://registry.npmjs.org/electron/latest)
- [npm TypeScript 元数据](https://registry.npmjs.org/typescript/latest)
- [npm typescript-eslint 元数据](https://registry.npmjs.org/typescript-eslint/latest)
- [PyPI NumPy 元数据](https://pypi.org/pypi/numpy/json)
- [PyPI NumPy 2.4.6 元数据](https://pypi.org/pypi/numpy/2.4.6/json)
- [PyPI RapidOCR 1.4.4 元数据](https://pypi.org/pypi/rapidocr-onnxruntime/1.4.4/json)
- [PyPI Genie TTS 2.0.2 元数据](https://pypi.org/pypi/genie-tts/2.0.2/json)
- [PyPI sentence-transformers 6.3.0 元数据](https://pypi.org/pypi/sentence-transformers/6.3.0/json)
- [PyTorch CPU torch wheel index](https://download.pytorch.org/whl/cpu/torch/)
- [Go 官方发布 JSON](https://go.dev/dl/?mode=json&include=all)

Registry 的 `latest` 以后可能改变。下表保留本次返回的版本，不把链接后续变化当作本次结果。

## 已证无项目调用的直接依赖

| 包与范围 | 本地证据 | 建议及限制 |
| --- | --- | --- |
| `aiofiles`，Python core/full manifests 和相应 locks | 在排除 `.venv`、模型缓存后的第一方 Python 源码中，没有包名引用、静态导入或动态导入。文件传输使用 `StaticFiles`、`UploadFile`，已检查的音频写入使用 `asyncio.to_thread` 和 `Path.write_bytes`。位置包括 `python/app.py:792`、`python/routes/ai_api.py:140`、`python/modules/tts/openai_compatible.py:185` | 清理直接声明和相应锁条目。保留已安装环境，不执行卸载。删除后的验证仍需执行 |
| `proxy-addr`，`node-mcp/package.json` | `node-mcp/server.mjs` 导入 Express、Playwright、`node:dns/promises` 和 `node:net`，未引用 `proxy-addr`。`node-mcp/package-lock.json` 的 Express 节点仍要求 `proxy-addr` | 可清理顶层直接声明。保留 Express 的传递依赖，不能强制从依赖树排除。官方依据为 [Express 5.3.0 元数据](https://registry.npmjs.org/express/5.3.0) |
| `torchvision`，full requirements/locks | 第一方 Python 源码未发现引用。当前 [sentence-transformers 6.3.0](https://pypi.org/pypi/sentence-transformers/6.3.0/json) 的基础依赖包含 `torch`，未包含 `torchvision` | 候选。删除后仍需验证实际 embedding 模型、Transformers 可选组件和外部服务边界 |
| `torchaudio`，full requirements/locks | 第一方 Python 源码未发现引用。当前 ASR/TTS 入口位于 `python/modules/asr/sensevoice.py` 和 `python/modules/tts/synthesizer.py`，实际调用 Sherpa、Genie TTS | 候选。尚无删除后的模型加载和音频烟测证据。[包元数据](https://pypi.org/pypi/torchaudio/2.11.1/json) |
| `Pillow`，顶层直接约束 | 未发现第一方 `PIL` 导入，但 [RapidOCR 1.2.3 元数据](https://pypi.org/pypi/rapidocr-onnxruntime/1.2.3/json) 要求 `Pillow` | 暂缓自动删除。清理顶层声明会减少显式版本约束，OCR 仍然需要传递安装该包 |

不能根据上述扫描删除 `torch`。`sentence-transformers` 明确要求 `torch>=2.2`，而项目的 `+cpu` 固定版本还负责约束安装来源和构建类型。

## 应保留的实际使用项

| 依赖或依赖组 | 导入、动态调用或消费位置 |
| --- | --- |
| `vue`、`vue-router`、`pinia` | `electron/src/renderer/main.ts`、`router.ts`、多个 stores 和界面组件 |
| `element-plus`、`@element-plus/icons-vue` | `electron/src/renderer/app/AppShell.vue:105`、`AppSidebar.vue:83` 与 `:85`、`AppTopbar.vue` 等 |
| `axios` | `electron/src/main/python.ts:4`、`:167`、`:246`、`:260`、`:284`，用于后端健康检查和配置请求 |
| `socket.io-client` | `electron/src/renderer/net/socketClient.ts:6` |
| `easy-live2d`、`pixi.js` | `electron/src/renderer/pet-model-runtime.ts:1-2` 和 `pet-renderer*.ts` |
| `three`、`@pixiv/three-vrm` | `electron/src/renderer/runtime/vrm-runtime-adapter.ts:1-3` |
| `uiohook-napi` | `electron/src/main/mouse-ptt-controller.ts:4`、`:6`、`:24`，包含动态加载 |
| `yauzl` | `electron/src/main/pet-model-catalog.ts:4`、`:114`、`:137` |
| `express`、`playwright` | `node-mcp/server.mjs:7-8` |
| `uvicorn` | `python/app.py:857-858`，函数内启动入口 |
| `python-multipart` | `python/routes/ai_api.py:14`、`:731-733`，使用 `File`、`Form`、`UploadFile` |
| `python-socketio` | `python/socket_server.py:281`、`:600`、`:606`，动态加载及 ASGI 服务 |
| `websocket-client` | `python/modules/system/stream_runtime.py:33`、`:140`、`:192`，以及 `twitch_connection.py:17`、`:265` |
| `sqlalchemy`、`alembic` | `python/database/models.py`、`python/migration_bootstrap.py`、`python/alembic/env.py` |
| `numpy` | `python/modules/memory/reranker.py` 和 memory/ASR 相关代码 |
| `rapidocr-onnxruntime` | `python/modules/ocr/recognizer.py:64` 动态加载 |
| `sherpa-onnx` | `python/modules/asr/sensevoice.py:602`、`:749` 及模型下载验证脚本 |
| `genie-tts` | `python/modules/tts/synthesizer.py:390`、`:404`、`:410`，`python/scripts/prefetch_genie_tts.py:164` |
| `huggingface-hub` | `python/scripts/prefetch_embedding_model.py:54`、`prefetch_genie_tts.py:151` |
| `qdrant-client` | `python/modules/memory/vector_client.py:73-75` 动态加载 |
| `sentence-transformers` | `python/modules/memory/reranker.py:53`、`vector_store.py:326-327` |
| `tiktoken` | `python/modules/llm/context_window.py:99-100` 动态加载 |

OBS/Twitch 的 `websocket-client` 属于边缘功能依赖，但仍有实际调用。是否移除该功能需要独立确认产品范围，当前不能认定为无用依赖。Live2D 与 VRM 也各有独立使用入口，当前证据不支持把它们判定为重复实现。

## npm 升级候选

以下“当前”来自审查时 `package-lock.json` 的实际解析版本，避免把 manifest 范围下限当作已安装版本。所有候选均需要升级后重新验证，本轮未安装目标版本。

### electron 运行依赖

| 包 | 当前 lock | registry 稳定版 | 建议与来源 |
| --- | --- | --- | --- |
| `@element-plus/icons-vue` | 2.3.2 | 2.3.2 | 保持。[元数据](https://registry.npmjs.org/%40element-plus%2Ficons-vue/latest) |
| `@pixiv/three-vrm` | 3.6.0 | 3.7.0 | 与 Three 组验证，peer 为 `three>=0.137`。[元数据](https://registry.npmjs.org/%40pixiv%2Fthree-vrm/latest) |
| `axios` | 1.21.1 | 1.23.0 | 升级候选，健康检查和凭据重载需验证。[元数据](https://registry.npmjs.org/axios/latest) |
| `easy-live2d` | 1.2.0 | 1.3.0 | 升级候选，要求 Node `^18 || >=20`，需 Live2D 烟测。[元数据](https://registry.npmjs.org/easy-live2d/latest) |
| `element-plus` | 2.14.9 | 2.14.10 | 升级候选，Vue peer `^3.3.7` 当前满足。[元数据](https://registry.npmjs.org/element-plus/latest) |
| `pinia` | 4.1.0 | 4.1.1 | 升级候选，Vue peer `^3.5.11` 当前满足。[元数据](https://registry.npmjs.org/pinia/latest) |
| `pixi.js` | 8.23.0 | 8.24.0 | 需宠物渲染与资源生命周期测试。[元数据](https://registry.npmjs.org/pixi.js/latest) |
| `socket.io-client` | 4.8.4 | 4.8.4 | lock 已为稳定版，无需修改 manifest 来实现升级。[元数据](https://registry.npmjs.org/socket.io-client/latest) |
| `three` | 0.187.0 | 0.188.0 | 与类型包、VRM 组验证。当前 `^0.187.0` 不包含 `0.188.0`，需要显式修改范围。[元数据](https://registry.npmjs.org/three/latest) |
| `uiohook-napi` | 1.5.5 | 1.5.5 | 保留，涉及原生输入钩子。[元数据](https://registry.npmjs.org/uiohook-napi/latest) |
| `vue` | 3.5.46 | 3.5.48 | 升级候选。[元数据](https://registry.npmjs.org/vue/latest) |
| `vue-router` | 5.5.3 | 5.7.7 | 核验启用的可选集成 peer。Vue、Vite、Pinia 的已声明版本范围满足元数据中对应约束。[元数据](https://registry.npmjs.org/vue-router/latest) |
| `yauzl` | 3.4.0 | 3.4.0 | 保留，模型导入使用中。[元数据](https://registry.npmjs.org/yauzl/latest) |

### electron 开发依赖

| 包 | 当前 lock | registry 稳定版 | 建议与来源 |
| --- | --- | --- | --- |
| `@eslint/js` | 10.0.1 | 10.0.1 | 保持。[元数据](https://registry.npmjs.org/%40eslint%2Fjs/latest) |
| `@tailwindcss/postcss` | 4.3.5 | 4.3.5 | 保持，`electron/postcss.config.cjs` 使用。[元数据](https://registry.npmjs.org/%40tailwindcss%2Fpostcss/latest) |
| `@types/node` | 26.6.11 | 26.6.12 | 补丁候选，类型版本仍需与实际运行 API 对齐。[元数据](https://registry.npmjs.org/%40types%2Fnode/latest) |
| `@types/three` | 0.187.0 | 0.188.0 | 随 Three 成组更新。[元数据](https://registry.npmjs.org/%40types%2Fthree/latest) |
| `@types/yauzl` | 3.4.0 | 3.4.0 | 保持。[元数据](https://registry.npmjs.org/%40types%2Fyauzl/latest) |
| `@vitejs/plugin-vue` | 6.0.11 | 6.1.2 | Vite 8 在 peer 范围内。[元数据](https://registry.npmjs.org/%40vitejs%2Fplugin-vue/latest) |
| `autoprefixer` | 10.7.1 | 10.7.1 | 保持，PostCSS 配置直接使用，未证明可删除。[元数据](https://registry.npmjs.org/autoprefixer/latest) |
| `concurrently` | 10.0.7 | 10.1.0 | Node 最低要求 22，项目 engines 满足。[元数据](https://registry.npmjs.org/concurrently/latest) |
| `electron` | 45.5.0 | 45.8.2 | 同主版本候选，安装器 Node 要求 `>=22.12.0`，仍需桌面与原生钩子烟测。[元数据](https://registry.npmjs.org/electron/latest) |
| `electron-builder` | 26.18.0 | 26.18.0 | 保持。[元数据](https://registry.npmjs.org/electron-builder/latest) |
| `eslint` | 10.16.0 | 10.17.0 | 升级候选。[元数据](https://registry.npmjs.org/eslint/latest) |
| `eslint-plugin-vue` | 10.12.1 | 10.14.0 | 与 parser 同步，peer 要求 `vue-eslint-parser ^10.5.1`。[元数据](https://registry.npmjs.org/eslint-plugin-vue/latest) |
| `globals` | 17.14.0 | 17.15.1 | 升级候选，ESLint 配置使用。[元数据](https://registry.npmjs.org/globals/latest) |
| `postcss` | 8.5.34 | 8.5.35 | 补丁候选。[元数据](https://registry.npmjs.org/postcss/latest) |
| `prettier` | 3.10.1 | 3.10.3 | 补丁候选。[元数据](https://registry.npmjs.org/prettier/latest) |
| `tailwindcss` | 4.3.5 | 4.3.5 | 保持。[元数据](https://registry.npmjs.org/tailwindcss/latest) |
| `typescript` | 6.0.3 | 7.1.2 | 暂不跨主版本，受 ESLint peer 限制。[元数据](https://registry.npmjs.org/typescript/latest) |
| `typescript-eslint` | 8.74.0 | 8.77.0 | 候选，TypeScript peer 为 `>=4.8.4 <6.1.0`。[元数据](https://registry.npmjs.org/typescript-eslint/latest) |
| `typescript-native` | 7.0.2 | 7.1.2 | 实际为 `npm:typescript` alias，独立评估主进程编译。[目标包元数据](https://registry.npmjs.org/typescript/latest) |
| `vite` | 8.4.0 | 8.4.6 | 补丁候选。[元数据](https://registry.npmjs.org/vite/latest) |
| `vitest` | 5.1.2 | 5.1.2 | 保持。[元数据](https://registry.npmjs.org/vitest/latest) |
| `vue-eslint-parser` | 10.4.2 | 10.5.1 | 随 Vue ESLint 插件更新。[元数据](https://registry.npmjs.org/vue-eslint-parser/latest) |
| `vue-tsc` | 3.3.14 | 3.4.4 | 候选，需运行现有 renderer 类型检查。[元数据](https://registry.npmjs.org/vue-tsc/latest) |
| `wait-on` | 9.5.1 | 9.5.1 | lock 已为稳定版，是否为无调用工具尚无充分证据。[元数据](https://registry.npmjs.org/wait-on/latest) |

`typescript` 与 `typescript-native` 不能仅以名称相似认定重复。`electron/package.json` 的主进程构建和检查使用 alias，renderer 的 `vue-tsc` 及 ESLint 消费普通 TypeScript。将普通 TypeScript 升到 `7.1.2` 会超出当前 `typescript-eslint` peer 范围。

### Overrides

| 项目 | 当前 override | registry 稳定版 | 建议及来源 |
| --- | --- | --- | --- |
| `global-agent` | 4.1.3 | 4.1.11 | 单独评估传递依赖与打包兼容。[元数据](https://registry.npmjs.org/global-agent/latest) |
| `http-cache-semantics` | 4.3.0 | 4.3.0 | 保持。[元数据](https://registry.npmjs.org/http-cache-semantics/latest) |
| `shell-quote` | 1.12.0 | 1.12.0 | 保持。[元数据](https://registry.npmjs.org/shell-quote/latest) |
| `@electron/asar` | 4.3.1 | 4.3.4 | 候选，需要打包验证。[元数据](https://registry.npmjs.org/%40electron%2Fasar/latest) |
| `@electron/universal` | 3.0.6 | 3.0.6 | 保持。[元数据](https://registry.npmjs.org/%40electron%2Funiversal/latest) |
| `glob@>=9` | 14.0.3 | 15.0.12 | 跨主版本，暂不机械覆盖。[元数据](https://registry.npmjs.org/glob/latest) |
| `minimatch` | 11.0.4 | 11.0.23 | 候选，需要安全回归和调用方验证。[元数据](https://registry.npmjs.org/minimatch/latest) |
| `ejs` 下的 `jake` | 13.0.3 | 13.0.3 | 保持。[元数据](https://registry.npmjs.org/jake/latest) |

本轮没有逐个追溯 override 引入原因，没有执行完整漏洞库核查，因此不宣称这些版本没有安全漏洞，也不建议直接删除 overrides。

### Node MCP 与工具 MCP

`node-mcp` 的 Express 为 `5.3.0`，registry 稳定版相同。Playwright 从 lock `1.65.1` 到 registry `1.66.1` 为升级候选，要求 Node `>=20`，还需要真实浏览器执行验证。[Express 元数据](https://registry.npmjs.org/express/latest)，[Playwright 元数据](https://registry.npmjs.org/playwright/latest)。

`node-mcp/server.test.mjs` 包含 HTTP 健康检查、工具清单、URL/私有地址拦截和 SSE 测试。它不能替代真实 Chromium 工具执行烟测。

`tools/yuizaki-mcp/package.json` 没有第三方依赖，`server.mjs` 导入 Node 内置模块，没有对应的包升级任务。

## Python 升级与保留建议

以下当前版本来自 full 平台 lock。core 锁中相同名称的版本与之对应。Python 开发与测试依赖的 registry 全量升级核验尚未完成，不将它们列为已验证升级项。

| 包 | 当前 lock | registry 稳定版 | 建议与来源 |
| --- | --- | --- | --- |
| `fastapi` | 0.165.0 | 0.168.5 | 候选，Python `>=3.11`。[元数据](https://pypi.org/pypi/fastapi/json) |
| `pydantic` | 2.14.4 | 2.14.4 | 保持。[元数据](https://pypi.org/pypi/pydantic/json) |
| `uvicorn[standard]` | 0.55.0 | 0.58.0 | 候选，Python `>=3.11`。[元数据](https://pypi.org/pypi/uvicorn/json) |
| `httpx` | 0.29.0 | 0.29.0 | 保持。[元数据](https://pypi.org/pypi/httpx/json) |
| `aiofiles` | 25.1.0 | 25.1.0 | 清理直接声明候选。[元数据](https://pypi.org/pypi/aiofiles/json) |
| `python-multipart` | 0.0.34 | 0.0.37 | 候选，Python `>=3.11`。[元数据](https://pypi.org/pypi/python-multipart/json) |
| `python-socketio` | 5.18.1 | 5.20.0 | 候选。[元数据](https://pypi.org/pypi/python-socketio/json) |
| `websocket-client` | 1.9.2 | 1.9.2 | 保持，OBS/Twitch 有调用。[元数据](https://pypi.org/pypi/websocket-client/json) |
| `sqlalchemy` | 2.1.9 | 2.1.10 | 候选，Python `>=3.11`。[元数据](https://pypi.org/pypi/sqlalchemy/json) |
| `alembic` | 1.20.1 | 1.20.1 | 保持。[元数据](https://pypi.org/pypi/alembic/json) |
| `numpy` | 2.4.6 | 2.5.5 | 支持 Python 3.11 时保持 2.4.6。[元数据](https://pypi.org/pypi/numpy/json) |
| `Pillow` | 13.0.0 | 13.0.0 | 当前稳定版，OCR 传递需要。[元数据](https://pypi.org/pypi/Pillow/json) |
| `torch` | 2.15.0+cpu | 2.16.0，CPU index 有 2.16.0+cpu | 二进制升级待模型烟测。[元数据](https://pypi.org/pypi/torch/json)，[CPU index](https://download.pytorch.org/whl/cpu/torch/) |
| `torchvision` | 0.29.2+cpu | PyPI 0.29.2 | 删除候选，未证明移除后功能。[元数据](https://pypi.org/pypi/torchvision/json) |
| `torchaudio` | 2.11.1+cpu | PyPI 2.11.1 | 删除候选，未证明移除后功能。[元数据](https://pypi.org/pypi/torchaudio/json) |
| `sherpa-onnx` | 2.0.3 | 2.0.4 | 候选，其 core 依赖要求相同版本 2.0.4。[元数据](https://pypi.org/pypi/sherpa-onnx/2.0.4/json) |
| `rapidocr-onnxruntime` | 1.2.3 | 1.4.4 | 受 Python `<3.13` 限制，不能全平台直接更新。[元数据](https://pypi.org/pypi/rapidocr-onnxruntime/json) |
| `genie-tts` | 2.0.2 | 2.0.2 | 保持。[元数据](https://pypi.org/pypi/genie-tts/json) |
| `huggingface-hub` | 2.5.0 | 2.8.0 | 候选，需模型预取验证。[元数据](https://pypi.org/pypi/huggingface-hub/json) |
| `qdrant-client` | 1.20.0 | 1.21.0 | 候选，需 memory API 与服务端兼容验证。[元数据](https://pypi.org/pypi/qdrant-client/json) |
| `sentence-transformers` | 6.3.0 | 6.3.0 | 保持。[元数据](https://pypi.org/pypi/sentence-transformers/json) |
| `tiktoken` | 0.14.0 | 0.14.0 | 保持。[元数据](https://pypi.org/pypi/tiktoken/json) |

### Python 兼容限制

1. `requirements.txt` 声明 full 支持 CPython 3.11–3.13，`requirements-core.txt` 声明 core 支持 3.11–3.14。不同 profile 的支持范围应分别验证。
2. NumPy `2.5.5` 要求 Python `>=3.12`。保留 Python 3.11 支持时应保持 `2.4.6`，其官方元数据要求 `>=3.11`。
3. RapidOCR `1.4.4` 要求 Python `>=3.6,<3.13`。现有 `1.2.3` 的元数据没有该上限，但缺少上限本身不能证明 Python 3.13/3.14 运行兼容。此前说“保持 1.2.3 即支持 3.13”是不充分结论，需要真实测试。
4. Genie TTS `2.0.2` 精确要求 `onnxruntime==1.22.1`。即使 PyPI ONNX Runtime 最新为 `1.32.0`，也不能独立升级该传递依赖。
5. `sentence-transformers 6.3.0` 要求 `transformers>=5,<6`、`huggingface-hub>=1.3,<3`、`torch>=2.2`。这只能证明依赖声明范围相容，不能证明每个模型的运行行为相容。
6. CPU wheel 的存在与 pip 元数据满足并不足以证明 PyTorch 相关 ABI、可选模型后端和音频行为兼容。本轮没有执行升级后的二进制烟测。
7. Python lock 文件仅固定直接包，没有完整固定所有传递依赖及哈希。不能据此承诺不同机器的安装结果完全可复现。

## Go 的最新状态

`tools/yuizaki-launcher/go.mod` 在审查快照中只有模块名和 `go 1.27.4`，没有第三方 `require`，因此没有可删除的 Go 外部模块声明。

- 系统 `go version` 返回 `go1.26.2 windows/amd64`。
- 此前本专员设置 `GOTOOLCHAIN=local` 后执行 `go list -mod=readonly ./...` 和 `go mod tidy -diff`，得到低于模块最低版本的报错。该结果只证明强制系统工具链不能工作。
- 主执行随后提供更新证据，模块目录自动 toolchain 实际可使用 Go `1.27.4`，且 Go tests 已通过。
- 按更新证据，当前应记录为“系统 Go 旧，模块自动 toolchain 实际可用 1.27.4，Go 测试通过”。不能继续把 Go 版本列为当前阻塞。
- Go 测试通过的证据归属主执行，本专员没有重新运行该次测试，也没有收到测试数量和完整日志，因此不编造这些细节。
- 官方发布接口当时返回稳定版 `1.27.5`。这属于后续工具链评估信息，本轮没有升级 Go。

## 现有锁定、同步和验证工具

### npm 与运行时打包

- 两个 npm 工程各有 `package-lock.json`。
- `electron/package.json` 有 `test:unit`、`lint`、`type-check`、`build` 等验证入口。
- `electron/scripts/prepare-package-runtime.mjs` 会写入打包运行时目录，因此只读审查没有运行它。
- `electron/scripts/check-package-runtime.mjs` 检查打包运行时需要的文件。
- `electron/scripts/check-renderer-types.mjs` 使用 `vue-tsc` 检查 renderer，并有类型基线机制。类型检查通过应结合基线理解，不能直接宣称没有既有错误。
- `electron/scripts/dependency-security.test.ts`、`typescript-toolchain.test.ts` 是现有专项测试入口，本轮仅发现它们，没有宣称已执行通过。
- 已检查的清单和升级引用中未发现项目专用自动更新命令。该观察不等同于对全部隐藏配置做过完整排查。

### Python

- 范围清单为 `requirements-core.txt`、`requirements.txt`、`requirements-dev.txt`、`requirements-test.txt`。
- 有 core/full/dev/test 的 Windows、Linux 共八份 lock。
- `python/scripts/check_requirements_lock.py` 检查递归 `-r` 包含、直接包名称集合、精确 pin 和原始 `==` 声明一致性。
- 该脚本没有通用校验范围 pin 是否落在 manifest 的不等式范围内，也不解析完整传递依赖图。不能把它的通过结果当成 resolver 或平台兼容性证明。
- `python/scripts/check_installed_lock.py` 用于已安装环境对照。
- launcher 的 `tools/yuizaki-launcher/dependency_sync.go` 依据 profile 和平台选择 lock，安装后运行 `pip check` 与已安装锁校验。自动同步负责安装既定锁版本，没有证据说明它会自动选择 registry 新版本。

## 已运行验证与未覆盖部分

| 验证 | 结果与范围 |
| --- | --- |
| 两个 npm 工程的 `npm ls --depth=0 --package-lock-only --json --ignore-scripts` | 已通过，证明读取的 lock 顶层解析情况，不验证升级后安装或运行 |
| 当前 Python 虚拟环境 `pip check` | 已通过，输出 `No broken requirements found`，针对原有已安装环境 |
| `python -B python/scripts/check_requirements_lock.py` | 2026-12-26 保存报告前重新执行通过，输出 `Dependency lock validation passed (8 files; direct pins match manifests).` |
| Go tests | 主执行提供的最新证据为模块自动 toolchain Go 1.27.4 下通过，完整日志和测试数量未在本专员上下文提供 |
| 第一方包名、静态导入及动态加载搜索 | 已完成主要运行依赖检查，结果见调用表和删除候选表 |
| 升级后的测试、真实模型与 Chromium 烟测 | 未执行，本轮没有安装或升级 |
| 删除 `aiofiles` 后的回归测试 | 未执行，尚未由本专员修改 requirements 或测试 |
| Python 开发/测试包完整 registry 矩阵、上游逐版本发布说明、完整漏洞库核查 | 未完成，不将其包装成已审查结论 |

## aiofiles 清理的执行交接

本轮新增授权要求仅清理 `aiofiles`，不升级任何 Python 包，也不卸载已安装环境包。本专员的开发者角色边界要求把实现交给主执行的 `executor`，因此只保存报告并运行只读锁校验基线，没有修改 requirements、locks 或测试文件。

执行范围应保持如下边界。

- 只删除四类 requirements 源清单及八份平台 lock 中实际出现的 `aiofiles` 直接声明。通过 `-r` 继承的文件无需添加抵消规则。
- 保留当前其他包版本和其他执行者的已有修改。
- 在现有锁验证测试位置增加“所有 requirements 清单和锁不再声明规范化包名 aiofiles”的回归约束。具体测试文件由主执行定位，本文没有虚构文件路径。
- 用户同时要求回归测试，若现有测试位于 requirements/lock 以外，应由主执行明确分配该测试文件写入权，不能擅自修改其他 Python 源码。
- 按用户要求先运行现有锁校验和相关测试，再清理，最后运行锁校验和回归测试。当前仅完成锁校验基线，尚未完成相关测试基线。
- 不执行 `pip uninstall`、安装或更新命令。已安装环境含有 `aiofiles` 并不影响声明清理的验证目标。

停止条件为该执行切片完成后，清单扫描不再出现 `aiofiles` 声明，现有锁校验与新增回归通过，且 diff 仅包含授权的清单、locks 和指定测试文件。当前执行状态仍需主执行汇总，本文不将待办宣称为已完成。
