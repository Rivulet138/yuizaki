# 快速开始 / Quickstart

从源码启动 Yuizaki。先验证文字对话，再启用语音、视觉、Qdrant 和连接器。

Start Yuizaki from source. Verify text chat first, then enable voice, vision, Qdrant, and connectors.

## 环境 / Requirements

- Windows 10/11 x64 或 x86_64 Linux 图形桌面 / Windows 10/11 x64 or x86_64 Linux desktop
- Python 3.11–3.14（core 优先 3.14；full/Genie TTS 使用 3.11–3.13） / Python 3.11–3.14 for core, preferably 3.14; Python 3.11–3.13 for full/Genie TTS
- Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`、npm / Node.js `^22.22.2 || ^24.15.0 || >=26.0.0` and npm
- Go 1.27+（构建 Launcher / for launcher builds）

Launcher 会创建并管理 `python/.venv`，创建时优先选择当前安装配置支持的较新 Python。Genie TTS 固定依赖的 ONNX Runtime 1.22.1 尚无 Python 3.14 wheel，因此 `full` 使用 Python 3.11–3.13。

The launcher creates and manages `python/.venv`, preferring the newest installed Python supported by the selected profile. Full installations use Python 3.11–3.13 because Genie TTS pins ONNX Runtime 1.22.1, which has no Python 3.14 wheel.

## 构建 Launcher / Build the launcher

根目录启动器由 `electron` 生成：

Build the root launcher from `electron`:

```powershell
cd electron
npm ci
npm run prepare:launcher
cd ..
```

生成 `YuizakiLauncher.exe` 或 `YuizakiLauncher`，位于仓库根目录。 / This creates `YuizakiLauncher.exe` or `YuizakiLauncher` in the repository root.

## 启动 / Start

```powershell
.\YuizakiLauncher.exe setup
.\YuizakiLauncher.exe start --check
.\YuizakiLauncher.exe start
```

`setup` 创建 `python/.env` 并配置 LLM；`--check` 只检查，不启动服务。默认打开浏览器对话页；需要 Electron 控制面板和桌宠时加 `--electron-ui`。

MCP 默认不启动。需要浏览器自动化工具时加 `--with-mcp`（或设置 `YUIZAKI_WITH_MCP=1`），`--no-mcp` 显式保持关闭。

`setup` creates `python/.env` and configures the LLM; `--check` validates without starting services. The default opens the browser chat; add `--electron-ui` for the Electron control panel and pet window.

MCP starts disabled. Add `--with-mcp` (or set `YUIZAKI_WITH_MCP=1`) for browser-automation tools; `--no-mcp` keeps it off explicitly.

启动前 Launcher 会执行数据库 bootstrap。空库会创建到当前 Alembic head，旧库会从可信 revision 升级并校验 schema；无法确认 revision 的已有数据库会阻止启动，而不会猜测迁移路径。迁移 head 会从仓库动态读取，因此升级后不需要手动修改日期或 revision 配置。

Before backend traffic starts, the launcher runs the database bootstrap. Empty databases are created at the current Alembic head; databases with a trusted revision are upgraded and checked. Existing databases without a trusted revision stop startup instead of being guessed. The head is discovered from the repository, so upgrades do not require manually changing a date or revision setting.

Linux： / Linux:

```bash
cd electron
npm ci
npm run prepare:launcher:linux
cd ..
chmod +x YuizakiLauncher
./YuizakiLauncher setup
./YuizakiLauncher start --check
./YuizakiLauncher start
```

## 首次验收 / First-run checks

1. 确认对话页和 Live2D/VRM 模型显示。 / Confirm the chat page and Live2D/VRM model render.
2. 配置 LLM provider、endpoint 和 model。 / Configure the LLM provider, endpoint, and model.
3. 发送文字消息并收到最终响应。 / Send a text message and receive a terminal response.
4. 在 **设置 → 资源** 下载 Sherpa、Embedding 和 Genie 资源；Genie 使用 **Genie TTS 资源 → 预取 Genie 资源**。角色包可从 [Genie character models Release](https://github.com/Rivulet138/yuizaki/releases/tag/genie-models-2026-10-02) 下载。 / In **Settings → Resources**, download Sherpa, Embedding, and Genie assets; use **Genie TTS Assets → Prefetch Genie Assets**. Character bundles are available from the linked release.
5. 再启用语音、视觉、工具、MCP 或连接器。 / Then enable voice, vision, tools, MCP, or connectors.

## Launcher 命令 / Launcher commands

| 命令 / Command | 作用 / Purpose |
| --- | --- |
| `setup` | 初始化配置与依赖 / Initialize configuration and dependencies |
| `start` | 启动并监管服务 / Start and supervise services |
| `status` | 查看进程和端点 / Show processes and endpoints |
| `stop` | 停止服务 / Stop services |
| `logs [-f]` | 查看或跟踪日志 / View or follow logs |
| `install-desktop` | 安装桌面快捷方式 / Install desktop shortcuts |
| `remove-desktop` | 删除桌面快捷方式 / Remove desktop shortcuts |

常用参数：`--check`、`--smoke`、`--with-mcp`/`--no-mcp`、`--with-qdrant`/`--no-qdrant`、`--no-install`、`--dev-renderer`/`--no-dev-renderer`、`--browser-only`、`--no-open`、`--no-show-pet`、`--electron-ui`。Qdrant 的 Docker 自动启动由 Windows Launcher 管理；Linux 需要自行启动配置的 Docker 服务。

Common flags: `--check`, `--smoke`, `--with-mcp`/`--no-mcp`, `--with-qdrant`/`--no-qdrant`, `--no-install`, `--dev-renderer`/`--no-dev-renderer`, `--browser-only`, `--no-open`, `--no-show-pet`, and `--electron-ui`. Docker auto-start for Qdrant is managed by the Windows launcher; on Linux start the configured Docker service yourself.

## 故障处理 / Troubleshooting

- Launcher 缺失：在 `electron` 执行 `npm run prepare:launcher:*`。 / Missing launcher: run `npm run prepare:launcher:*` in `electron`.
- 虚拟环境缺失：重新执行 `setup`，不要使用 `--no-install`。 / Missing virtual environment: run `setup` again without `--no-install`.
- LLM 无响应：检查 `LLM_BASE_URL`、`LLM_API_KEY`、`LLM_MODEL`。 / No LLM response: check `LLM_BASE_URL`, `LLM_API_KEY`, and `LLM_MODEL`.
- 端口冲突：修改 `.env` 中的端口变量。 / Port conflict: change the port variables in `.env`.
- 数据库迁移失败：保存错误日志，确认数据库不是被其他进程占用；不要手动删除或修改 `alembic_version`。已有表但没有可信 revision 时，需要根据数据来源完成一次明确迁移。 / Migration failure: keep the error log and make sure another process is not holding the database; do not edit `alembic_version` manually. An existing schema without a trusted revision requires an explicit migration based on its data source.
- 桌宠空白或无声音：检查模型路径、设备、权限和 Electron 日志。 / Blank pet or no audio: check asset paths, devices, permissions, and Electron logs.
- Wayland 桌面动作受限：使用 X11 或保留应用内窗口交互。 / Restricted Wayland actions: use X11 or keep interactions inside the app window.

完整设置见 [CONFIGURATION.md](CONFIGURATION.md)，Linux 限制见 [LINUX.md](LINUX.md)。 / See [CONFIGURATION.md](CONFIGURATION.md) for settings and [LINUX.md](LINUX.md) for Linux limitations.
