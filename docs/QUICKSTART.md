# 快速开始 / Quickstart

本页针对源码工作区。**Yuizaki Source** 快捷方式启动当前工作区，不是 Windows 安装包，也不是安装后的 `Yuizaki.exe`。打包见 [配置](CONFIGURATION.md#packaging--打包)。

This guide is for source checkouts. The **Yuizaki Source** shortcut runs the checkout, not the Windows installer or the packaged `Yuizaki.exe`. See [Packaging](CONFIGURATION.md#packaging--打包).

## 环境 / Requirements

- Windows 10/11 x64 或 x86_64 Linux 图形桌面 / Windows 10/11 x64 or an x86_64 Linux desktop.
- Python 3.11–3.14（`core` 优先 3.14）；含 Genie TTS 的 `full` 使用 3.11–3.13。 / Python 3.11–3.14 for `core` (3.14 preferred), or 3.11–3.13 for `full` with Genie TTS.
- Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`、npm；Go 1.27+ 仅用于编译 Launcher。 / Node.js and npm; Go 1.27+ for launcher builds only.

## 构建与启动 / Build and start

Windows 请从普通 PowerShell 执行。该命令把启动器构建到当前用户的 `%LOCALAPPDATA%\Programs\YuizakiSourceLauncher`，并在仓库根目录、桌面和开始菜单创建 **Yuizaki Source** 快捷方式；不会安装 Electron 或 Python 依赖。工作区移动或启动器源码更新后，重新执行安装命令。

On Windows, use a regular PowerShell session. The command builds a per-user launcher and creates shortcuts in the checkout root, on the desktop, and in the Start menu without installing Electron or Python dependencies. Rerun it after moving the checkout or updating launcher source.

```powershell
cd electron
npm run install:launcher:win
cd ..
$launcher = Join-Path $env:LOCALAPPDATA 'Programs\YuizakiSourceLauncher\YuizakiLauncher.exe'
& $launcher setup
# 双击仓库根目录的 Yuizaki Source.lnk，或从仓库根目录运行：
& $launcher start
```

```bash
cd electron
npm run prepare:launcher:linux
cd ..
./YuizakiLauncher setup
./YuizakiLauncher start
```

`setup` 只配置 `python/.env` 中的 LLM 与 `core` / `full`，不安装依赖。正常 `start` 才按需创建 `python/.venv`、校验或同步依赖并构建界面。Electron 控制服务先就绪，启动器才继续启动 Python；如果需要启动新后端，先进行数据库 bootstrap。无可信迁移版本的已有数据库会阻止启动。

`setup` configures the LLM and `core` or `full` in `python/.env`; it does not install dependencies. Normal `start` creates the venv, syncs packages and builds the UI as needed. Electron's control service must be ready before Python starts. A new backend goes through database bootstrap; an existing database without a trusted migration revision stops startup.

启动进度只显示在终端。Electron 控制服务和对话后端就绪后，浏览器直接打开工作台。在聊天输入框点「语音输入」即可录音，不需要切换模式。`start --electron-ui` 启用原生窗口与桌宠恢复；不希望自动打开浏览器时用 `start --electron-ui --no-open`，从托盘打开原生面板。

Startup progress stays in the terminal. Once the Electron control service and chat backend are ready, the browser opens the workspace directly. Use **Voice input** in the chat composer to record without switching modes. `start --electron-ui` enables native windows and pet restoration; use `--no-open` to open the native panel from the tray without launching a browser.

## 首次验收 / First-run checks

1. 依赖齐全后可单独执行 `start --check`。它不是启动测试：不会构建界面、迁移数据库、启动服务或验证窗口。 / Once dependencies exist, `start --check` can validate them without building, migrating, starting services or checking windows.
2. 完整启动后等待 `[4/4] 已就绪`。另开终端运行 `status` 检查端点。`start --smoke` 可额外探测接口就绪，仍不等于实际交互验收。 / Wait for `[4/4] 已就绪` and run `status` in another terminal. `start --smoke` adds readiness probes, not a replacement for interactive checks.
3. 打开对话页，实际发一条消息并确认收到完整回复。桌面模式另验模型显示和动画；语音资源在 **设置 → 资源** 按需安装。 / Send a message in the chat page and verify a complete reply. Check pet visibility and animation in desktop mode. Install voice assets separately in **Settings → Resources**.

## 启动器命令 / Launcher commands

| 命令 / Command | 作用 / Purpose |
| --- | --- |
| `help` / `start --help` | 查看命令和参数 / Show commands and options |
| `setup` | 配置 `.env`，不安装依赖 / Configure `.env` without installing dependencies |
| `start`（可省略 / optional） | 准备依赖、按需构建，启动并监管服务 / Prepare dependencies, build as needed and supervise services |
| `status` | 查看保存的服务进程和端点探测状态，不验证界面或聊天 / Show saved service PIDs and endpoint probe status, not UI or chat readiness |
| `stop` | 停止记录的监管服务 / Stop recorded supervised services |
| `logs [-f]` | 查看最近日志或持续跟踪 / Show or follow the latest log |
| `install-desktop` / `remove-desktop` | 创建或移除本机快捷方式。Windows 安装时优先使用上方 npm 命令。 / Manage local shortcuts. On Windows prefer the npm install command above. |

| `start` 参数 / Option | 实际行为 / Behavior |
| --- | --- |
| `--check` | 预检，不安装、不构建、不迁移、不启动。与 `--smoke` 同用时只预检。 / Preflight only; no install, build, migration or service startup. Takes precedence over `--smoke`. |
| `--smoke` | 正常启动后检查 API 和 readiness；桌面模式恢复桌宠时另检查其就绪。 / Check API readiness and, if desktop mode restores the pet, verify pet readiness. |
| `--no-install` | 不自动安装或修复依赖；不跳过构建或数据库迁移。 / Disable dependency install and repair, not builds or database migrations. |
| `--browser-only` / `--electron-ui` | 默认浏览器模式仍运行 Electron。`--electron-ui` 启用桌面窗口并优先。 / Browser mode still runs Electron. `--electron-ui` enables desktop windows and takes precedence. |
| `--no-open` | 不主动打开系统浏览器；不关闭托盘或桌宠。 / Suppress the browser launch, not the tray or pet. |
| `--no-show-pet` | 跳过启动器的桌宠显示、缩放和停靠操作，不覆盖 Electron 保存的可见性。 / Skip launcher pet visibility, scale and docking actions; does not override saved Electron visibility. |
| `--dev-renderer` / `--no-dev-renderer` | Vite 开发服务或构建产物；默认使用后者，可用 `YUIZAKI_USE_VITE=1` 改变默认，`--no-dev-renderer` 优先。 / Use Vite or built assets; the default is built assets unless `YUIZAKI_USE_VITE=1`. `--no-dev-renderer` takes precedence. |
| `--with-mcp` / `--no-mcp` | 可选本地 Playwright MCP，默认关闭；可用 `YUIZAKI_WITH_MCP=1` 启用，`--no-mcp` 优先。工具权限由应用另行控制。 / Optional local Playwright MCP, off unless enabled via the flag or `YUIZAKI_WITH_MCP=1`. `--no-mcp` takes precedence. Tool permissions are separate. |
| `--with-qdrant` / `--no-qdrant` | Windows 下允许或跳过 Qdrant Docker 自动启动，`--with-qdrant` 优先；不切换记忆后端。Linux 自行启动已配置的服务。 / Allow or skip Windows Qdrant Docker auto-start; `--with-qdrant` takes precedence. Does not switch memory backends. Run the configured service separately on Linux. |
| `--pause-on-error` | 启动失败后等待 Enter（仅交互终端）。Windows 无参数启动和新建 Windows 快捷方式默认启用；脚本用显式 `start`。 / Wait for Enter after startup failure in interactive terminals. Enabled on no-argument Windows launches and newly created Windows shortcuts. Use explicit `start` in scripts. |

## 故障处理 / Troubleshooting

启动终端只显示进度、就绪地址和需要注意的问题。桌宠状态、插件和语音组件等诊断优先写 `logs/dev/supervisor.log`，不可写时回退到 `.runtime/logs/supervisor.log`。双击退出时，从仓库根目录打开 PowerShell，用已安装的启动器查看具体阶段和最近日志。分享之前请脱敏。

The terminal shows startup progress, the workspace address, and actionable problems. Diagnostics such as pet, plugin, and voice messages go to `logs/dev/supervisor.log`, or `.runtime/logs/supervisor.log` if needed. If double-clicking exits, use PowerShell from the checkout root to get the failing stage and recent logs. Redact before sharing.

```powershell
$launcher = Join-Path $env:LOCALAPPDATA 'Programs\YuizakiSourceLauncher\YuizakiLauncher.exe'
& $launcher start
& $launcher logs
```

- **依赖或虚拟环境缺失 / Missing runtime:** 用不带 `--check`、`--no-install` 的 `start` 准备环境。 / Use `start` without either flag.
- **`EPERM` / `Access is denied`:** 先区分依赖同步与界面构建。检查报错路径是否可写，以及是否有另一项安装或构建占用文件。 / Identify the failing stage, then check write access and concurrent installs or builds.
- **Windows `0x80000003`、控制服务未就绪 / Electron exits before readiness:** 退出码本身不能定位根因。若 `icacls .\YuizakiLauncher.exe` 显示 Low 完整性标签，请从普通 PowerShell 运行 `npm run install:launcher:win`（工作目录为 `electron`），之后在仓库根目录双击 **Yuizaki Source**，而不是双击同目录的 EXE 构建产物。无需修改工作区 ACL 或关闭 Electron 沙盒。浏览器模式仍依赖同一个控制服务；`--check` 通过也不代表应用已启动。 / If the checkout executable has a Low integrity label, install the launcher and double-click **Yuizaki Source** in the checkout root instead of running the EXE there. Keep the workspace ACL and the Electron sandbox intact. Browser mode and preflight do not bypass the Electron runtime.
- **端口或迁移 / Ports or migrations:** 查看报错中的端口、持有进程或数据库状态。不要删库或手动改 `alembic_version`。 / Inspect the reported port, owning process or schema state; do not delete the database or edit `alembic_version` manually.
- **界面已打开但无回复、桌宠或语音 / UI opens but chat, pet or audio is missing:** 分别检查 Provider、桌宠资源和音频设备。 / Check the provider, avatar assets or audio devices independently.

开发者可在已安装 Go 的普通开发环境中，从 `tools/yuizaki-launcher` 目录运行 `go run . start` 对照源码启动。源码与 EXE 的结果要分别记录，不要用其中一个替代另一个。 / With Go installed, developers can compare a source launch by running `go run . start` in `tools/yuizaki-launcher`. Record the source and EXE results separately.

更多见 [配置](CONFIGURATION.md) 和 [Linux 说明](LINUX.md)。 / See [Configuration](CONFIGURATION.md) and [Linux notes](LINUX.md).
