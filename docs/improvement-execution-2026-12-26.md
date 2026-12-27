# 全面改进实施记录

## 目标与当前基线

保留桌宠、对话、语音、长期记忆和受控任务执行的核心产品价值，修复已确认缺陷，精简没有实际调用价值的依赖及边缘集成，并核验可用的依赖升级。基线为 e392269 的当前工作树，开始时已有 115 个修改或未跟踪路径，不还原这些改动。

## 清理计划

1. 先复现并锁定设置回滚、聊天元数据、凭据存储和启动器默认值行为。
2. 修复 TTS Patch 契约和记忆引用投影，减少跨入口重复元数据解析。
3. 核对 Electron 异步凭据和设置回归，保留有意义的断言。
4. 依据实际导入、构建及运行路径识别无用依赖，查询官方 registry 后实施兼容升级。
5. 检查通用桌面操作就绪状态与可用工具声明，避免无宿主能力被当作可执行工具。
6. 补多语言理解及完整用户任务验证，复用既有结构，不引入平行运行框架。
7. 执行定向测试、全套测试、类型检查、lint、构建、依赖锁一致性与离线启动检查。

## 回退与兼容边界

历史动作协议和已有配置的兼容处理需要明确测试。掩盖失败的静默默认、重复投影和无消费者包装优先修复。操作系统权限、用户拒绝与可选服务不可用均保留显式错误。新增依赖只在实际功能需要且现有依赖不能满足时考虑。

## 并行范围

- 后端设置模型与其测试。
- Electron 凭据、设置与系统路由回归。
- 只读依赖核查。
- 主执行负责聊天元数据、启动器、依赖变更整合与整体验证。

## 验收与记录

各修改先运行相关回归，然后统一验证。不得将尚未验证的实机语音、GUI、跨平台和付费模型效果标为完成。独立审查与最终验证结果后续记录。


## 本轮执行结果（2026-12-26）

### 已完成的修复与清理

- 统一 `python/modules/agent/message_metadata.py` 的可见消息元数据归一化，并让 `runtime.py` 与 `socket_server.py` 共用，覆盖嵌套工具步骤、当前 `memory_trace` 和历史 `memory_citation`。
- 修复 TTS 设置 patch 的回滚字段契约，补充 Electron 凭据与设置异步存取回归。
- 将 node-mcp 的 MCP 依赖更新到 Playwright 1.65.1，并移除项目未直接调用的顶层 `proxy-addr` 声明。Express 仍保留其传递依赖。
- 移除 Python 运行时清单和四个平台锁中没有第一方调用证据的 `aiofiles` 直接声明，新增 `test_requirements_lock.py` 防止回归。未卸载共享虚拟环境中的已安装包。
- 修正备份恢复目标父路径校验在 Windows 8.3 短路径下的误报，同时继续拒绝真实符号链接/junction。
- 收紧中英文日文定时与视觉意图规则，普通叙述和日文拒绝语不会创建定时计划或授权截图。
- 修正 workspace runtime migration 测试对旧 head 的过期写死断言，新增历史 schema 升级、重复升级、回滚和数据保留回归。迁移代码本身未改动。
- Electron 依赖锁完成干净 `npm ci` 验证，基于当前 `package.json` 的锁更新不涉及新增依赖。

### 验证证据

- Python 全量：`1594 passed, 2 skipped`。
- Python 定向新增/核心链路：`34 passed`，Socket/runtime/voice 投影组合：`40 passed`，迁移与 persona/bootstrap 组合：`44 passed`。
- `python -B python/scripts/check_requirements_lock.py`：8 份锁文件通过。
- `check_installed_lock.py --lock requirements-lock-windows.txt`：通过。
- Python `pip check`：无 broken requirements。
- 相关 Python Pyright：0 errors, 0 warnings。
- Electron 全量单元测试：81 files, 853 tests passed。
- Electron `npm ci --ignore-scripts --no-audit --no-fund`、`npm run type-check`、`npm run lint`、`npm run build`、`npm run start:check`：通过。构建仅保留 Vite 对非 module Live2D script 的既有提示。
- node-mcp：干净 `npm ci`、11 项 Node 测试全部通过。
- Go launcher：`go test ./...` 通过，使用模块要求的自动 toolchain。
- `git diff --check`：通过。

### 仍未完成或无法在当前环境证明的事项

- 尚未运行真实 GPU/麦克风/摄像头/桌面窗口交互和跨平台打包安装烟测。
- `torchvision`、`torchaudio`、`Pillow` 等边缘/传递依赖只完成调用审计，没有在本轮删除。
- 本轮没有执行 major 版本升级，Python 二进制模型栈保持原有版本约束。
- 工作区在本轮开始前已有大量未提交修改和未跟踪文件，最终状态包含这些既有改动，未执行清理或回退。


## 后续改进补充（2026-12-26）

- 动态 MCP 工具改为未知副作用、每次调用需新确认，并禁止持久化允许授权。权限回复绑定原始工具和作用域，避免客户端字段扩大授权边界。Playwright 别名只有在服务启用且清单实际提供工具时才进入模型 schema。
- ToolRegistry 的广告视图使用 fail-closed 可用性检查，桌面工具和能力快照共用当前宿主就绪状态。
- 删除宠物控制解析器中确认无调用的默认动作辅助逻辑和未使用局部变量。文档检查器支持 `file.py:line[:column]` 证据链接，未修改历史文档。
- 清理提示词、工具、记忆、治理、宠物和设置页面的硬编码中文 UI 文本，补齐三语消息键。国际化库存当前为 4,090 个 locale keys，硬编码 CJK 为 7 行，均属于持久化协议 token 或源码兼容匹配词/注释边界。
- 新增授权、可用性、解析器和文档检查回归。依赖方面沿用已完成的 Electron/npm、node-mcp Playwright 更新及 Python `aiofiles` 清理，没有新增依赖或卸载共享环境包。
