package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"
)

const (
	defaultBackendPort  = "8001"
	defaultControlPort  = "38945"
	defaultRendererPort = "5173"
	defaultMCPPort      = "7777"
	defaultMCPEnabled   = false
)

type launcherConfig struct {
	rootDir           string
	pythonDir         string
	electronDir       string
	nodeMCPDir        string
	scriptsDir        string
	logDir            string
	stateDir          string
	statePath         string
	backendURL        string
	controlURL        string
	rendererOrigin    string
	rendererURL       string
	panelOpenURL      string
	mcpURL            string
	withMCP           bool
	devRenderer       bool
	noOpen            bool
	noShowPet         bool
	browserOnly       bool
	noQdrant          bool
	smoke             bool
	checkOnly         bool
	serverHost        string
	serverPort        string
	serverFallbacks   string
	controlPort       string
	controlFallbacks  string
	rendererPort      string
	renderFallbacks   string
	mcpPort           string
	token             string
	autoInstall       bool
	env               map[string]string
	mcpVaultURLPinned bool
	runtimeService    string
	runtimeVersion    string
	runtimeInstance   string
	runtimeGeneration string
	runtimeNonce      string
	logger            *logHub
}

type backendRuntimeIdentity struct {
	Service      string `json:"service"`
	Version      string `json:"version"`
	InstanceID   string `json:"instance_id"`
	Generation   string `json:"generation"`
	StartupNonce string `json:"startup_nonce"`
}

type backendPingResponse struct {
	Runtime *backendRuntimeIdentity `json:"runtime"`
}

type commandRunner struct {
	cfg      *launcherConfig
	mu       sync.Mutex
	services []*serviceProcess
}

type serviceProcess struct {
	name    string
	cmd     *exec.Cmd
	done    chan error
	stopped bool
}

type logHub struct {
	mu      sync.Mutex
	file    *os.File
	fileErr bool
	repeats map[string]*repeatedLog
}

type electronBuildState struct {
	InputFingerprint  string `json:"inputFingerprint"`
	OutputFingerprint string `json:"outputFingerprint"`
}

type supervisorState struct {
	PID        int            `json:"pid"`
	RootDir    string         `json:"rootDir"`
	StartedAt  string         `json:"startedAt"`
	BackendURL string         `json:"backendUrl"`
	ControlURL string         `json:"controlUrl"`
	MCPURL     string         `json:"mcpUrl"`
	Services   map[string]int `json:"services"`
}

type launcherAction string

const (
	actionStart          launcherAction = "start"
	actionSetup          launcherAction = "setup"
	actionStop           launcherAction = "stop"
	actionStatus         launcherAction = "status"
	actionLogs           launcherAction = "logs"
	actionInstallDesktop launcherAction = "install-desktop"
	actionRemoveDesktop  launcherAction = "remove-desktop"
)

func parseAction(args []string) (launcherAction, []string) {
	if len(args) == 0 {
		return actionStart, args
	}
	switch launcherAction(args[0]) {
	case actionStart, actionSetup, actionStop, actionStatus, actionLogs, actionInstallDesktop, actionRemoveDesktop:
		return launcherAction(args[0]), args[1:]
	default:
		return actionStart, args
	}
}

func resolveProjectRoot() (string, error) {
	exePath, err := os.Executable()
	if err != nil {
		return "", err
	}
	candidates := []string{filepath.Dir(exePath)}
	if cwd, cwdErr := os.Getwd(); cwdErr == nil {
		candidates = append(candidates, cwd)
	}
	for _, candidate := range candidates {
		current, absErr := filepath.Abs(candidate)
		if absErr != nil {
			continue
		}
		for {
			if _, statErr := os.Stat(filepath.Join(current, "electron", "package.json")); statErr == nil {
				return current, nil
			}
			parent := filepath.Dir(current)
			if parent == current {
				break
			}
			current = parent
		}
	}
	return "", fmt.Errorf("Yuizaki project root not found beside launcher or current directory")
}

func launcherStateDir(root string) string {
	if runtime.GOOS == "windows" {
		if base := strings.TrimSpace(os.Getenv("APPDATA")); base != "" {
			return filepath.Join(base, "Yuizaki")
		}
		return filepath.Join(root, ".yuizaki", "state")
	}
	if base := strings.TrimSpace(os.Getenv("XDG_STATE_HOME")); base != "" {
		return filepath.Join(base, "yuizaki")
	}
	if home, err := os.UserHomeDir(); err == nil {
		return filepath.Join(home, ".local", "state", "yuizaki")
	}
	return filepath.Join(root, ".yuizaki", "state")
}

func loadDotEnv(path string, values map[string]string) {
	file, err := os.Open(path)
	if err != nil {
		return
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		parts := strings.SplitN(line, "=", 2)
		if len(parts) != 2 {
			continue
		}
		key := strings.TrimSpace(parts[0])
		if key == "" {
			continue
		}
		value := strings.Trim(strings.TrimSpace(parts[1]), "\"'")
		if strings.TrimSpace(values[key]) == "" {
			values[key] = value
		}
	}
}

func main() {
	action, remaining := parseAction(os.Args[1:])
	if action != actionStart {
		var err error
		switch action {
		case actionSetup:
			err = runSetup(remaining)
		case actionStop:
			err = runStop()
		case actionStatus:
			err = runStatus()
		case actionLogs:
			err = runLogs(remaining)
		case actionInstallDesktop:
			err = runDesktopShortcut(true)
		case actionRemoveDesktop:
			err = runDesktopShortcut(false)
		default:
			err = fmt.Errorf("unknown launcher command: %s", action)
		}
		if err != nil {
			fmt.Fprintf(os.Stderr, "[launcher] %v\n", err)
			os.Exit(1)
		}
		return
	}
	os.Args = append([]string{os.Args[0]}, remaining...)
	cfg, err := newConfig()
	if err != nil {
		fmt.Fprintf(os.Stderr, "[launcher] %v\n", err)
		os.Exit(1)
	}
	defer cfg.logger.Close()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	runner := &commandRunner{cfg: cfg}
	go func() {
		<-ctx.Done()
		cfg.logger.Log("launcher", "正在关闭服务")
		runner.StopAll()
	}()

	if err := runner.Run(ctx); err != nil {
		cfg.logger.Log("launcher", "启动失败 · "+err.Error())
		runner.StopAll()
		os.Exit(1)
	}
}

func newConfig() (*launcherConfig, error) {
	rootDir, err := resolveProjectRoot()
	if err != nil {
		return nil, err
	}
	rootDir, err = filepath.Abs(rootDir)
	if err != nil {
		return nil, err
	}
	env := envMap()
	loadDotEnv(filepath.Join(rootDir, "python", ".env"), env)
	stateDir := launcherStateDir(rootDir)
	cfg := &launcherConfig{
		rootDir:           rootDir,
		pythonDir:         filepath.Join(rootDir, "python"),
		electronDir:       filepath.Join(rootDir, "electron"),
		nodeMCPDir:        filepath.Join(rootDir, "node-mcp"),
		scriptsDir:        filepath.Join(rootDir, "scripts"),
		logDir:            launcherLogDir(rootDir),
		stateDir:          stateDir,
		statePath:         filepath.Join(stateDir, "supervisor.json"),
		withMCP:           mcpEnabled(env),
		devRenderer:       envOrMap(env, "YUIZAKI_USE_VITE", "0") == "1",
		noQdrant:          !qdrantAutoStartEnabled(env),
		serverHost:        envOrMap(env, "SERVER_HOST", "127.0.0.1"),
		serverPort:        envOrMap(env, "SERVER_PORT", defaultBackendPort),
		serverFallbacks:   envOrMap(env, "SERVER_PORT_FALLBACKS", "8011,8012,8013,8014,8015,8021,8022"),
		controlPort:       envOrMap(env, "CONTROL_SERVER_PORT", defaultControlPort),
		controlFallbacks:  envOrMap(env, "CONTROL_SERVER_PORT_FALLBACKS", "38946,38947,38948,38949"),
		rendererPort:      envOrMap(env, "RENDERER_PORT", defaultRendererPort),
		renderFallbacks:   envOrMap(env, "RENDERER_PORT_FALLBACKS", "5174,5175,5176,5177"),
		mcpPort:           envOrMap(env, "MCP_PORT", defaultMCPPort),
		autoInstall:       true,
		env:               env,
		mcpVaultURLPinned: strings.TrimSpace(env["YUIZAKI_MCP_VAULT_URL"]) != "",
	}

	flagSet := flag.NewFlagSet(filepath.Base(os.Args[0]), flag.ExitOnError)
	flagSet.BoolVar(&cfg.withMCP, "with-mcp", cfg.withMCP, "start MCP service")
	flagSet.BoolVar(&cfg.noOpen, "no-open", false, "do not open the panel URL")
	flagSet.BoolVar(&cfg.noShowPet, "no-show-pet", false, "do not restore the desktop pet layer")
	flagSet.BoolVar(&cfg.browserOnly, "browser-only", true, "open the browser frontend without showing Electron windows")
	electronUI := flagSet.Bool("electron-ui", false, "show the Electron control panel and desktop pet")
	flagSet.BoolVar(&cfg.noQdrant, "no-qdrant", cfg.noQdrant, "skip Qdrant Docker auto-start")
	withQdrant := flagSet.Bool("with-qdrant", false, "start Qdrant Docker when memory backend needs it")
	flagSet.BoolVar(&cfg.smoke, "smoke", false, "run lightweight smoke checks after startup")
	flagSet.BoolVar(&cfg.checkOnly, "check", false, "run startup preflight checks only")
	noInstall := flagSet.Bool("no-install", false, "disable automatic dependency installation")
	noMCP := flagSet.Bool("no-mcp", false, "do not start MCP service")
	noDevRenderer := flagSet.Bool("no-dev-renderer", false, "serve built renderer through Electron control server")
	devRenderer := flagSet.Bool("dev-renderer", cfg.devRenderer, "start Vite dev renderer")
	if err := flagSet.Parse(os.Args[1:]); err != nil {
		return nil, err
	}
	if *noMCP {
		cfg.withMCP = false
	}
	if *noDevRenderer {
		cfg.devRenderer = false
	} else {
		cfg.devRenderer = *devRenderer
	}
	if *withQdrant {
		cfg.noQdrant = false
	}
	if *noInstall {
		cfg.autoInstall = false
	}
	if *electronUI {
		cfg.browserOnly = false
	}

	logger, err := newLogHub(cfg.logDir)
	if err != nil {
		cfg.logDir = fallbackLauncherLogDir(rootDir)
		logger, err = newLogHub(cfg.logDir)
		if err == nil {
			fmt.Fprintf(os.Stderr, "[日志] 已切换至可写目录 %s\n", cfg.logDir)
		}
	}
	if err != nil {
		fmt.Fprintf(os.Stderr, "[launcher] log file unavailable, continuing with terminal output: %v\n", err)
		logger = &logHub{}
	}
	cfg.logger = logger

	cfg.token = cfg.env["YUIZAKI_BACKEND_API_TOKEN"]
	if cfg.token == "" {
		token, err := generateToken()
		if err != nil {
			return nil, err
		}
		cfg.token = token
	}
	cfg.env["YUIZAKI_BACKEND_API_TOKEN"] = cfg.token
	// Electron and Python share the same host token so desktop-action routes
	// remain authorized when the launcher supervises Python externally.
	if strings.TrimSpace(cfg.env["YUIZAKI_HOST_DESKTOP_ACTION_TOKEN"]) == "" {
		hostToken, err := generateToken()
		if err != nil {
			return nil, err
		}
		cfg.env["YUIZAKI_HOST_DESKTOP_ACTION_TOKEN"] = hostToken
	}
	// The MCP secret vault lives in the Electron control server. Both sides
	// must agree on one secret and namespace, otherwise a supervised Python
	// falls back to its own plaintext store and the two runtimes diverge.
	if strings.TrimSpace(cfg.env["YUIZAKI_MCP_VAULT_TOKEN"]) == "" {
		vaultToken, err := generateToken()
		if err != nil {
			return nil, err
		}
		cfg.env["YUIZAKI_MCP_VAULT_TOKEN"] = vaultToken
	}
	if strings.TrimSpace(cfg.env["YUIZAKI_MCP_VAULT_NAMESPACE"]) == "" {
		cfg.env["YUIZAKI_MCP_VAULT_NAMESPACE"] = mcpVaultNamespace(rootDir, cfg.env["YUIZAKI_DATA_DIR"])
	}
	// Every supervised launch gets a fresh identity. This prevents a stale
	// process left on the preferred port from being mistaken for our backend.
	cfg.runtimeService = "yuizaki-python-backend"
	cfg.runtimeVersion = envOrMap(cfg.env, "YUIZAKI_RUNTIME_SERVICE_VERSION", "dev")
	cfg.runtimeInstance, err = randomHex(16)
	if err != nil {
		return nil, err
	}
	cfg.runtimeGeneration = fmt.Sprintf("%d", time.Now().UTC().UnixNano())
	cfg.runtimeNonce, err = randomHex(16)
	if err != nil {
		return nil, err
	}
	cfg.env["YUIZAKI_RUNTIME_SERVICE"] = cfg.runtimeService
	cfg.env["YUIZAKI_RUNTIME_SERVICE_VERSION"] = cfg.runtimeVersion
	cfg.env["YUIZAKI_RUNTIME_INSTANCE_ID"] = cfg.runtimeInstance
	cfg.env["YUIZAKI_RUNTIME_GENERATION"] = cfg.runtimeGeneration
	cfg.env["YUIZAKI_RUNTIME_STARTUP_NONCE"] = cfg.runtimeNonce
	cfg.env["YUIZAKI_SUPERVISOR"] = "1"
	cfg.env["APP_ENV"] = envOrMap(cfg.env, "APP_ENV", "development")
	cfg.env["ENV"] = envOrMap(cfg.env, "ENV", "development")
	cfg.env["NODE_ENV"] = envOrMap(cfg.env, "NODE_ENV", "development")
	cfg.env["SCHEMA_MIGRATION_MODE"] = envOrMap(cfg.env, "SCHEMA_MIGRATION_MODE", "bootstrap")
	cfg.env["SERVER_HOST"] = cfg.serverHost
	cfg.env["SERVER_BIND_HOST"] = envOrMap(cfg.env, "SERVER_BIND_HOST", "127.0.0.1")
	cfg.env["SERVER_DEBUG"] = envOrMap(cfg.env, "SERVER_DEBUG", "true")
	cfg.env["LOG_LEVEL"] = envOrMap(cfg.env, "LOG_LEVEL", "INFO")
	cfg.env["MAX_BACKEND_WAIT_SECONDS"] = envOrMap(cfg.env, "MAX_BACKEND_WAIT_SECONDS", "120")
	cfg.env["MAX_CONTROL_WAIT_SECONDS"] = envOrMap(cfg.env, "MAX_CONTROL_WAIT_SECONDS", "240")
	cfg.env["PYTHONUNBUFFERED"] = envOrMap(cfg.env, "PYTHONUNBUFFERED", "1")
	cfg.env["PYTHONIOENCODING"] = envOrMap(cfg.env, "PYTHONIOENCODING", "utf-8")
	cfg.env["DESKTOP_PET_SKIP_INTERNAL_PYTHON"] = "1"
	if cfg.browserOnly {
		cfg.env["YUIZAKI_BROWSER_ONLY"] = "1"
	} else {
		delete(cfg.env, "YUIZAKI_BROWSER_ONLY")
	}
	cfg.env["YUIZAKI_ELECTRON_ROOT"] = cfg.electronDir
	cfg.env["ELECTRON_RUN_AS_NODE"] = ""
	cfg.refreshURLs()

	return cfg, nil
}

func (r *commandRunner) Run(ctx context.Context) error {
	cfg := r.cfg
	cfg.logger.Log("launcher", "正在启动 Yuizaki")

	if err := r.ensureFirstRun(ctx); err != nil {
		return err
	}
	if err := r.preflight(ctx); err != nil {
		return err
	}
	if cfg.checkOnly {
		cfg.logger.Log("launcher", "启动预检查通过")
		return nil
	}
	if err := r.selectControlAndRendererPorts(ctx); err != nil {
		return err
	}
	if err := r.buildElectron(ctx); err != nil {
		return err
	}
	r.prepareModelCaches()
	if !cfg.noQdrant {
		if err := r.ensureQdrant(ctx); err != nil {
			return err
		}
	}
	backendAlreadyRunning, err := r.selectAndCheckBackend(ctx)
	if err != nil {
		return err
	}
	if cfg.devRenderer {
		if err := r.ensureRenderer(ctx); err != nil {
			return err
		}
	}
	if err := r.startElectron(ctx); err != nil {
		return err
	}
	if err := r.waitHTTP(ctx, "control", cfg.controlURL+"/api/health", nil, 240*time.Second); err != nil {
		return err
	}
	if cfg.withMCP {
		if err := r.ensureMCP(ctx); err != nil {
			cfg.logger.Log("mcp", "MCP 启动失败 · "+err.Error())
			cfg.withMCP = false
		}
	}
	if !backendAlreadyRunning {
		r.checkDatabaseMigrations(ctx)
		if err := r.startBackend(ctx); err != nil {
			return err
		}
		if err := r.waitHTTP(ctx, "backend", cfg.backendURL+"/api/ping", nil, 120*time.Second); err != nil {
			return err
		}
	} else {
		cfg.logger.Log("launcher", "已连接现有后端 "+cfg.backendURL)
	}
	if err := r.verifyControlBackend(ctx); err != nil {
		return err
	}
	if cfg.smoke {
		if err := r.smoke(ctx); err != nil {
			return err
		}
	}
	if !cfg.noShowPet && !cfg.browserOnly {
		if err := r.ensurePetVisible(ctx); err != nil {
			cfg.logger.Log("launcher", "桌宠恢复失败 · "+err.Error())
		}
		if cfg.smoke {
			if err := r.waitPetReady(ctx, 30*time.Second); err != nil {
				return err
			}
		}
	}
	if !cfg.noOpen {
		r.openPanel()
	}
	r.persistState()

	cfg.logger.Log("launcher", "已启动 "+cfg.rendererURL+"（Ctrl+C 退出）")

	return r.monitor(ctx)
}

func (r *commandRunner) ensureFirstRun(ctx context.Context) error {
	envPath := filepath.Join(r.cfg.pythonDir, ".env")
	if _, err := os.Stat(envPath); os.IsNotExist(err) && !r.cfg.checkOnly {
		templatePath := filepath.Join(r.cfg.pythonDir, ".env.example")
		if err := copyFile(templatePath, envPath); err != nil {
			return fmt.Errorf("create first-run configuration: %w", err)
		}
		r.cfg.logger.Log("setup", "已创建 Python 配置")
		if isInteractiveTerminal() {
			if err := runSetupWizardForRoot(r.cfg.rootDir); err != nil {
				return err
			}
		}
	}
	loadDotEnv(envPath, r.cfg.env)
	profile := pythonInstallProfile(r.cfg)
	if _, err := existingPythonRuntime(ctx, r.cfg.pythonDir, profile); err != nil {
		return err
	}
	if err := r.ensureNodeRuntime(ctx); err != nil {
		return err
	}
	return r.syncRuntimeDependencies(ctx, profile)
}

func runtimeDependenciesReady(cfg *launcherConfig) bool {
	electronPackage := filepath.Join(cfg.electronDir, "node_modules", "electron", "package.json")
	mcpPackage := filepath.Join(cfg.nodeMCPDir, "node_modules")
	pythonExecutable := filepath.Join(cfg.pythonDir, ".venv", "Scripts", "python.exe")
	if runtime.GOOS != "windows" {
		pythonExecutable = filepath.Join(cfg.pythonDir, ".venv", "bin", "python")
	}
	if _, err := os.Stat(electronPackage); err != nil {
		return false
	}
	if cfg.withMCP {
		if _, err := os.Stat(mcpPackage); err != nil {
			return false
		}
	}
	_, err := os.Stat(pythonExecutable)
	return err == nil
}

func isInteractiveTerminal() bool {
	info, err := os.Stdin.Stat()
	return err == nil && info.Mode()&os.ModeCharDevice != 0
}

func copyFile(source, target string) error {
	data, err := os.ReadFile(source)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	return os.WriteFile(target, data, 0o600)
}

func (r *commandRunner) preflight(ctx context.Context) error {
	for _, command := range []string{nodeExecutable(), "npm"} {
		if _, err := exec.LookPath(command); err != nil {
			return fmt.Errorf("required command %q is not available: %w", command, err)
		}
	}
	for _, path := range []string{
		filepath.Join(r.cfg.pythonDir, "app.py"),
		filepath.Join(r.cfg.pythonDir, ".env.example"),
		filepath.Join(r.cfg.electronDir, "package.json"),
		filepath.Join(r.cfg.electronDir, "src", "main", "index.ts"),
		filepath.Join(r.cfg.nodeMCPDir, "server.mjs"),
	} {
		if _, err := os.Stat(path); err != nil {
			return fmt.Errorf("required project file is missing: %s", path)
		}
	}
	if !runtimeDependenciesReady(r.cfg) {
		return fmt.Errorf("runtime dependencies are incomplete; rerun without --check to install them")
	}
	if _, err := existingPythonRuntime(ctx, r.cfg.pythonDir, pythonInstallProfile(r.cfg)); err != nil {
		return err
	}
	checkCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	python := exec.CommandContext(checkCtx, pythonExecutable(r.cfg.pythonDir), "-c", "import uvicorn, fastapi")
	python.Dir = r.cfg.pythonDir
	if output, err := python.CombinedOutput(); err != nil {
		return fmt.Errorf("Python runtime check failed; run setup to repair dependencies: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return r.checkElectronRuntime(ctx)
}

func (r *commandRunner) checkElectronRuntime(ctx context.Context) error {
	checkCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	electron := exec.CommandContext(checkCtx, nodeExecutable(), "-e", "const fs = require('fs'); const path = require('path'); const binary = require('electron'); if (typeof binary !== 'string' || !fs.existsSync(binary) || fs.readFileSync(path.join(path.dirname(require.resolve('electron')), 'dist', 'version'), 'utf8').trim().replace(/^v/, '') !== require('electron/package.json').version) throw new Error('Electron binary is missing or outdated')")
	electron.Dir = r.cfg.electronDir
	electron.Env = r.cfg.envList()
	configureChildProcess(electron)
	if output, err := electron.CombinedOutput(); err != nil {
		return fmt.Errorf("Electron runtime check failed; run setup to repair dependencies: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return nil
}

func (r *commandRunner) selectControlAndRendererPorts(ctx context.Context) error {
	controlPort, status, err := r.selectPort(ctx, "control", r.cfg.controlPort, r.cfg.controlFallbacks)
	if err != nil {
		return err
	}
	if status == "blocked" {
		return fmt.Errorf("control ports are occupied; preferred=%s", r.cfg.controlPort)
	}
	r.cfg.controlPort = controlPort
	if r.cfg.devRenderer {
		rendererPort, rendererStatus, err := r.selectPort(ctx, "renderer", r.cfg.rendererPort, r.cfg.renderFallbacks)
		if err != nil {
			return err
		}
		if rendererStatus == "blocked" {
			return fmt.Errorf("renderer ports are occupied; preferred=%s", r.cfg.rendererPort)
		}
		r.cfg.rendererPort = rendererPort
	}
	r.cfg.refreshURLs()
	return nil
}

func (r *commandRunner) selectAndCheckBackend(ctx context.Context) (bool, error) {
	ports := append([]string{r.cfg.serverPort}, strings.Split(r.cfg.serverFallbacks, ",")...)
	seen := map[string]bool{}
	for _, port := range ports {
		port = strings.TrimSpace(port)
		if port == "" || seen[port] {
			continue
		}
		seen[port] = true
		url := fmt.Sprintf("http://%s:%s/api/ping", r.cfg.serverHost, port)
		if r.httpOK(ctx, url, nil, 2*time.Second) {
			if r.backendIdentityMatches(ctx, url) {
				r.cfg.serverPort = port
				r.cfg.refreshURLs()
				return true, nil
			}
			r.cfg.logger.Log("launcher", fmt.Sprintf("Backend port %s is occupied by an unowned or stale instance; skipping", port))
			continue
		}
		listener, err := net.Listen("tcp", net.JoinHostPort(r.cfg.serverHost, port))
		if err == nil {
			_ = listener.Close()
			r.cfg.serverPort = port
			r.cfg.refreshURLs()
			return false, nil
		}
	}
	return false, fmt.Errorf("backend ports are occupied or owned by another runtime; preferred=%s", r.cfg.serverPort)
}

func (r *commandRunner) backendIdentityMatches(ctx context.Context, url string) bool {
	reqCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return false
	}
	var payload backendPingResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil || payload.Runtime == nil {
		return false
	}
	identity := payload.Runtime
	return identity.Service == r.cfg.runtimeService && identity.Version == r.cfg.runtimeVersion &&
		identity.InstanceID == r.cfg.runtimeInstance && identity.Generation == r.cfg.runtimeGeneration &&
		identity.StartupNonce == r.cfg.runtimeNonce
}

func (r *commandRunner) selectPort(ctx context.Context, mode, preferred, fallbacks string) (string, string, error) {
	ports := append([]string{preferred}, strings.Split(fallbacks, ",")...)
	seen := map[string]bool{}
	for _, port := range ports {
		port = strings.TrimSpace(port)
		if port == "" || seen[port] {
			continue
		}
		seen[port] = true
		healthPath := "/api/ping"
		switch mode {
		case "control":
			healthPath = "/api/health"
		case "mcp":
			healthPath = "/health"
		case "renderer":
			healthPath = "/"
		}
		if r.httpOK(ctx, fmt.Sprintf("http://%s:%s%s", r.cfg.serverHost, port, healthPath), nil, 2*time.Second) {
			return port, "healthy", nil
		}
		listener, err := net.Listen("tcp", net.JoinHostPort(r.cfg.serverHost, port))
		if err == nil {
			_ = listener.Close()
			return port, "available", nil
		}
	}
	return "", "blocked", fmt.Errorf("all %s ports are occupied", mode)
}

func (r *commandRunner) buildElectron(ctx context.Context) error {
	outputPath := filepath.Join(r.cfg.electronDir, "dist", "main", "index.js")
	outputs := []string{filepath.Join(r.cfg.electronDir, "dist", "main"), filepath.Join(r.cfg.electronDir, "dist", "preload"), filepath.Join(r.cfg.electronDir, "dist", "shared")}
	if !r.cfg.devRenderer {
		outputs = append(outputs, filepath.Join(r.cfg.electronDir, "dist", "renderer"))
	}
	statePath := filepath.Join(r.cfg.electronDir, "dist", ".launcher-build.json")
	inputs := []string{
		filepath.Join(r.cfg.electronDir, "src"),
		filepath.Join(r.cfg.electronDir, "package.json"),
		filepath.Join(r.cfg.electronDir, "package-lock.json"),
		filepath.Join(r.cfg.electronDir, "tsconfig.json"),
		filepath.Join(r.cfg.electronDir, "vite.config.mts"),
	}
	if buildIsCurrent(outputPath, statePath, inputs, outputs) {
		return nil
	}

	script := "build:electron"
	if !r.cfg.devRenderer {
		script = "build"
	}
	r.cfg.logger.Log("build", "正在更新应用")
	if err := r.runNpm(ctx, "build", script); err != nil {
		return err
	}
	r.cfg.logger.Log("build", "应用更新完成")
	inputFingerprint, inputErr := buildFingerprint(inputs)
	outputFingerprint, outputErr := buildFingerprint(outputs)
	if inputErr == nil && outputErr == nil {
		if err := writeBuildState(statePath, inputFingerprint, outputFingerprint); err != nil {
			r.cfg.logger.Log("build", "构建状态保存失败 · "+err.Error())
		}
	} else {
		r.cfg.logger.Log("build", "构建状态保存失败 · unable to fingerprint build inputs or outputs")
	}
	return nil
}

func buildIsCurrent(outputPath, statePath string, inputs, outputs []string) bool {
	if buildRequired(outputPath, inputs) {
		return false
	}
	inputFingerprint, inputErr := buildFingerprint(inputs)
	outputFingerprint, outputErr := buildFingerprint(outputs)
	return inputErr == nil && outputErr == nil && buildStateMatches(statePath, inputFingerprint, outputFingerprint)
}

func buildRequired(outputPath string, inputs []string) bool {
	outputInfo, err := os.Stat(outputPath)
	if err != nil {
		return true
	}
	for _, input := range inputs {
		err := filepath.WalkDir(input, func(_ string, entry os.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if entry.IsDir() {
				return nil
			}
			info, infoErr := entry.Info()
			if infoErr != nil {
				return infoErr
			}
			if !info.ModTime().Before(outputInfo.ModTime()) {
				return errors.New("build input is newer than output")
			}
			return nil
		})
		if err != nil {
			return true
		}
	}
	return false
}

func buildFingerprint(inputs []string) (string, error) {
	files := make([]string, 0)
	for _, input := range inputs {
		err := filepath.WalkDir(input, func(path string, entry os.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if !entry.IsDir() {
				files = append(files, path)
			}
			return nil
		})
		if err != nil {
			return "", err
		}
	}
	sort.Strings(files)
	hash := sha256.New()
	for _, path := range files {
		content, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		_, _ = io.WriteString(hash, filepath.ToSlash(path))
		_, _ = hash.Write([]byte{0})
		_, _ = hash.Write(content)
		_, _ = hash.Write([]byte{0})
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func buildStateMatches(statePath, inputFingerprint, outputFingerprint string) bool {
	content, err := os.ReadFile(statePath)
	if err != nil {
		return false
	}
	var state electronBuildState
	return json.Unmarshal(content, &state) == nil &&
		state.InputFingerprint == inputFingerprint &&
		state.OutputFingerprint == outputFingerprint
}

func writeBuildState(statePath, inputFingerprint, outputFingerprint string) error {
	content, err := json.Marshal(electronBuildState{
		InputFingerprint:  inputFingerprint,
		OutputFingerprint: outputFingerprint,
	})
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(statePath), 0o755); err != nil {
		return err
	}
	temporaryPath := statePath + ".tmp"
	if err := os.WriteFile(temporaryPath, append(content, '\n'), 0o644); err != nil {
		return err
	}
	if err := os.Remove(statePath); err != nil && !os.IsNotExist(err) {
		return err
	}
	return os.Rename(temporaryPath, statePath)
}

func (r *commandRunner) prepareModelCaches() {
	cacheDirs := []string{
		filepath.Join(r.cfg.pythonDir, ".cache", "huggingface"),
		filepath.Join(r.cfg.pythonDir, ".cache", "modelscope"),
		filepath.Join(r.cfg.pythonDir, ".cache", "GenieData", "GenieData"),
	}
	for _, dir := range cacheDirs {
		_ = os.MkdirAll(dir, 0o755)
	}
	r.cfg.env["HF_HOME"] = cacheDirs[0]
	r.cfg.env["SENTENCE_TRANSFORMERS_HOME"] = cacheDirs[0]
	r.cfg.env["MODELSCOPE_CACHE"] = cacheDirs[1]
	r.cfg.env["GENIE_DATA_DIR"] = cacheDirs[2]
}

func (r *commandRunner) ensureQdrant(ctx context.Context) error {
	if runtime.GOOS != "windows" {
		r.cfg.logger.Log("qdrant", "Qdrant auto-start is not managed by the Linux launcher; start the configured Docker service separately")
		return nil
	}
	return r.runLogged(ctx, "qdrant", r.cfg.rootDir, "powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", filepath.Join(r.cfg.scriptsDir, "ensure_qdrant_docker.ps1"), "-ProjectRoot", r.cfg.rootDir, "-SettingsPath", filepath.Join(r.cfg.pythonDir, "config", "settings.json"), "-EnvPath", filepath.Join(r.cfg.pythonDir, ".env"))
}

func (r *commandRunner) checkDatabaseMigrations(ctx context.Context) {
	pythonExe := pythonExecutable(r.cfg.pythonDir)
	err := r.runLogged(ctx, "migration-check", r.cfg.pythonDir, pythonExe, "migration_check.py")
	if err != nil {
		r.cfg.logger.Log("migration-check", "schema is not at Alembic head; backend runner will auto-migrate on startup")
	}
}

func (r *commandRunner) startBackend(ctx context.Context) error {
	if err := r.runLogged(ctx, "migration-bootstrap", r.cfg.pythonDir, pythonExecutable(r.cfg.pythonDir), "migration_bootstrap.py"); err != nil {
		return err
	}
	return r.startService(ctx, "backend", r.cfg.pythonDir, pythonExecutable(r.cfg.pythonDir), "-m", "uvicorn", "app:app", "--host", r.cfg.serverHost, "--port", r.cfg.serverPort, "--env-file", filepath.Join(r.cfg.pythonDir, ".env"), "--log-level", "info")
}

func (r *commandRunner) ensureMCP(ctx context.Context) error {
	if r.httpOK(ctx, r.cfg.mcpURL+"/health", nil, 3*time.Second) {
		r.cfg.logger.Log("mcp", "已连接现有 MCP 服务 "+r.cfg.mcpURL)
		return nil
	}
	if err := r.startService(ctx, "mcp", r.cfg.nodeMCPDir, nodeExecutable(), "server.mjs"); err != nil {
		return err
	}
	return r.waitHTTP(ctx, "mcp", r.cfg.mcpURL+"/health", nil, 120*time.Second)
}

func (r *commandRunner) ensureRenderer(ctx context.Context) error {
	if r.httpOK(ctx, r.cfg.rendererURL, nil, 2*time.Second) {
		r.cfg.logger.Log("renderer", "已连接现有界面 "+r.cfg.rendererURL)
		return nil
	}
	if err := r.startService(ctx, "renderer", r.cfg.electronDir, nodeExecutable(), filepath.Join(r.cfg.electronDir, "node_modules", "vite", "bin", "vite.js"), "--host", "127.0.0.1", "--port", r.cfg.rendererPort); err != nil {
		return err
	}
	return r.waitHTTP(ctx, "renderer", r.cfg.rendererURL, nil, 120*time.Second)
}

func (r *commandRunner) startElectron(ctx context.Context) error {
	return r.startService(ctx, "electron", r.cfg.electronDir, nodeExecutable(), filepath.Join(r.cfg.electronDir, "scripts", "run-electron.mjs"))
}

func pythonExecutable(pythonDir string) string {
	if runtime.GOOS == "windows" {
		return filepath.Join(pythonDir, ".venv", "Scripts", "python.exe")
	}
	return filepath.Join(pythonDir, ".venv", "bin", "python")
}

func nodeExecutable() string {
	if runtime.GOOS == "windows" {
		return "node.exe"
	}
	return "node"
}

func (r *commandRunner) verifyControlBackend(ctx context.Context) error {
	headers := r.authHeaders()
	return r.waitHTTP(ctx, "control-backend", r.cfg.controlURL+"/api/ping", headers, 45*time.Second)
}

func (r *commandRunner) smoke(ctx context.Context) error {
	headers := r.authHeaders()
	paths := []string{"/api/ping", "/health", "/api/readiness", "/api/companions", "/api/pet/state", "/api/pet/catalog"}
	for _, path := range paths {
		if path == "/api/readiness" {
			if err := r.checkReadiness(ctx, r.cfg.controlURL+path, headers); err != nil {
				return err
			}
			continue
		}
		if err := r.waitHTTP(ctx, "smoke", r.cfg.controlURL+path, headers, 30*time.Second); err != nil {
			return err
		}
	}
	return nil
}

func (r *commandRunner) checkReadiness(ctx context.Context, url string, headers map[string]string) error {
	requestCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(requestCtx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("readiness request failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("readiness request returned HTTP %d", resp.StatusCode)
	}
	var result struct {
		Ready  *bool `json:"ready"`
		Checks map[string]struct {
			OK       bool   `json:"ok"`
			Required bool   `json:"required"`
			Message  string `json:"message"`
		} `json:"checks"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&result); err != nil {
		return fmt.Errorf("invalid readiness response: %w", err)
	}
	if result.Ready == nil {
		return errors.New("invalid readiness response: ready is missing")
	}
	if !*result.Ready {
		var failed []string
		for name, check := range result.Checks {
			if check.Required && !check.OK {
				failed = append(failed, fmt.Sprintf("%s: %s", name, check.Message))
			}
		}
		sort.Strings(failed)
		if len(failed) == 0 {
			return errors.New("required capabilities are not ready")
		}
		return fmt.Errorf("required capabilities are not ready: %s", strings.Join(failed, "; "))
	}
	return nil
}

func (r *commandRunner) waitPetReady(ctx context.Context, timeout time.Duration) error {
	url := r.cfg.controlURL + "/api/pet/state"
	headers := r.authHeaders()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if r.petReady(ctx, url, headers, 5*time.Second) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(1 * time.Second):
		}
	}
	return fmt.Errorf("desktop pet renderer did not become ready within %s", timeout)
}

func (r *commandRunner) petReady(ctx context.Context, url string, headers map[string]string, timeout time.Duration) bool {
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return false
	}
	var state struct {
		Ready bool `json:"ready"`
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&state) == nil && state.Ready
}

func (r *commandRunner) ensurePetVisible(ctx context.Context) error {
	headers := r.authHeaders()
	posts := []struct {
		path string
		body map[string]any
	}{
		{"/api/pet/visibility", map[string]any{"visible": true}},
		{"/api/pet/opacity", map[string]any{"opacity": 1}},
		{"/api/pet/scale", map[string]any{"scale": 0.32}},
		{"/api/pet/dock", map[string]any{}},
	}
	for _, post := range posts {
		if err := r.postJSON(ctx, r.cfg.controlURL+post.path, headers, post.body, 8*time.Second); err != nil {
			return err
		}
	}
	return nil
}

func (r *commandRunner) openPanel() {
	if err := openURL(r.cfg.panelOpenURL); err != nil {
		r.cfg.logger.Log("launcher", "打开面板失败 · "+err.Error())
	}
}

func (r *commandRunner) monitor(ctx context.Context) error {
	done := make(chan string)
	r.mu.Lock()
	services := append([]*serviceProcess(nil), r.services...)
	r.mu.Unlock()
	for _, svc := range services {
		go func(service *serviceProcess) {
			err := <-service.done
			if err != nil {
				r.cfg.logger.Log(service.name, "进程退出 · "+err.Error())
			} else {
				r.cfg.logger.Log(service.name, "进程已退出")
			}
			done <- service.name
		}(svc)
	}
	for {
		select {
		case <-ctx.Done():
			return nil
		case name := <-done:
			if name == "electron" || name == "backend" || name == "renderer" {
				r.cfg.logger.Log("launcher", name+" 已停止，正在关闭服务")
				r.StopAll()
				return nil
			}
		}
	}
}

func (r *commandRunner) startService(ctx context.Context, name, workdir, exe string, args ...string) error {
	cmd := exec.CommandContext(ctx, exe, args...)
	cmd.Dir = workdir
	cmd.Env = r.cfg.envList()
	configureChildProcess(cmd)

	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	stderr, err := cmd.StderrPipe()
	if err != nil {
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	svc := &serviceProcess{name: name, cmd: cmd, done: make(chan error, 1)}
	r.mu.Lock()
	r.services = append(r.services, svc)
	r.mu.Unlock()
	r.cfg.logger.Log(name, "已启动")
	r.persistState()
	go r.stream(name, stdout)
	go r.stream(name, stderr)
	go func() {
		svc.done <- cmd.Wait()
	}()
	return nil
}

func (r *commandRunner) runLogged(ctx context.Context, name, workdir, exe string, args ...string) error {
	cmd := exec.CommandContext(ctx, exe, args...)
	cmd.Dir = workdir
	cmd.Env = r.cfg.envList()
	configureChildProcess(cmd)
	output, err := cmd.CombinedOutput()
	if err != nil {
		if detail := strings.TrimSpace(string(output)); detail != "" {
			r.cfg.logger.Log(name, detail)
		}
		return fmt.Errorf("%s failed: %w", name, err)
	}
	return nil
}

func (r *commandRunner) runNpm(ctx context.Context, name, script string) error {
	executable := "npm"
	if runtime.GOOS == "windows" {
		executable = "npm.cmd"
	}
	return r.runLogged(ctx, name, r.cfg.electronDir, executable, "run", script)
}

func (r *commandRunner) runCapture(ctx context.Context, name, workdir, exe string, args ...string) (string, error) {
	cmd := exec.CommandContext(ctx, exe, args...)
	cmd.Dir = workdir
	cmd.Env = r.cfg.envList()
	var output bytes.Buffer
	cmd.Stdout = &output
	cmd.Stderr = &output
	if err := cmd.Run(); err != nil {
		r.cfg.logger.Log(name, strings.TrimSpace(output.String()))
		return output.String(), fmt.Errorf("%s failed: %w", name, err)
	}
	return output.String(), nil
}

var successfulAccessLog = regexp.MustCompile(`^INFO:\s+\S+\s+-\s+"[A-Z]+\s+\S+\s+HTTP/\S+"\s+[23][0-9]{2}(?:\s|$)`)
var routinePythonLog = regexp.MustCompile(`^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3}\s+(?:INFO|DEBUG)\s+`)
var activityPythonLog = regexp.MustCompile(`^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3}\s+INFO\s+(?:(?:yuizaki\.activity|yuizaki\.svc|modules\.agent_plugins(?:\.\S+)?|routes\.i18n)\s+|yuizaki\s+(?:LLM client|Vision LLM|Dedicated vision LLM|TTS client|ASR |SenseVoice final ASR|SVC client|OCR client))`)

func formatPluginLog(line string) string {
	var entry struct {
		Event    string          `json:"event"`
		PluginID string          `json:"pluginId"`
		RouteID  string          `json:"routeId"`
		Detail   json.RawMessage `json:"detail"`
	}
	if json.Unmarshal([]byte(line), &entry) != nil || !strings.HasPrefix(entry.Event, "plugin.route.") {
		return line
	}
	message := fmt.Sprintf("[Plugin] %s / %s: %s", entry.PluginID, entry.RouteID, strings.TrimPrefix(entry.Event, "plugin.route."))
	var detail string
	if json.Unmarshal(entry.Detail, &detail) == nil && detail != "" {
		return message + " - " + detail
	}
	var timing struct {
		DurationMS *int `json:"durationMs"`
	}
	if json.Unmarshal(entry.Detail, &timing) == nil && timing.DurationMS != nil {
		return fmt.Sprintf("%s (%d ms)", message, *timing.DurationMS)
	}
	return message
}

func (r *commandRunner) stream(name string, reader io.Reader) {
	scanner := bufio.NewScanner(reader)
	scanner.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for scanner.Scan() {
		line := scanner.Text()
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if name == "backend" && (strings.HasPrefix(trimmed, "INFO:     Loading environment from ") || strings.HasPrefix(trimmed, "INFO:     Started server process ") || strings.HasPrefix(trimmed, "INFO:     Waiting for application startup.") || strings.HasPrefix(trimmed, "INFO:     Application startup complete.") || strings.HasPrefix(trimmed, "INFO:     Uvicorn running on ") || trimmed == "INFO:     connection open" || trimmed == "INFO:     connection closed" || strings.HasPrefix(trimmed, "INFO:") && strings.Contains(trimmed, "WebSocket /socket.io/") && strings.HasSuffix(trimmed, "[accepted]") || strings.HasPrefix(trimmed, "INFO  [alembic.") || strings.HasPrefix(trimmed, "Loading weights:")) {
			continue
		}
		if name == "electron" && (strings.HasPrefix(trimmed, "[ControlServer] listening at ") || strings.HasPrefix(trimmed, "[Live2DWindow] renderer loaded") || strings.HasPrefix(trimmed, "Python service is managed externally;") || strings.HasPrefix(trimmed, "[PetShortcuts]") && strings.Contains(trimmed, " shortcut registered:") || strings.HasPrefix(trimmed, "(yuizaki-app://")) {
			continue
		}
		if name == "mcp" && strings.HasPrefix(trimmed, "Playwright MCP server listening on ") {
			continue
		}
		if name == "backend" && (successfulAccessLog.MatchString(line) || (routinePythonLog.MatchString(line) && !activityPythonLog.MatchString(line))) {
			continue
		}
		if name == "electron" && (strings.HasPrefix(line, "[Live2DRenderer:info]") || strings.HasPrefix(line, "[Live2DRenderer:debug]")) {
			continue
		}
		if name == "electron" {
			line = formatPluginLog(line)
		}
		r.cfg.logger.Log(name, line)
	}
	if err := scanner.Err(); err != nil && !isBenignLogStreamClose(err) {
		r.cfg.logger.Log(name, "日志读取失败 · "+err.Error())
	}
}

func (r *commandRunner) StopAll() {
	r.mu.Lock()
	services := append([]*serviceProcess(nil), r.services...)
	r.mu.Unlock()
	for i := len(services) - 1; i >= 0; i-- {
		svc := services[i]
		if svc == nil || svc.cmd == nil || svc.cmd.Process == nil || svc.stopped {
			continue
		}
		svc.stopped = true
		_ = stopChildProcess(svc.cmd)
	}
	_ = os.Remove(r.cfg.statePath)
}

func (r *commandRunner) persistState() {
	state := supervisorState{
		PID:        os.Getpid(),
		RootDir:    r.cfg.rootDir,
		StartedAt:  time.Now().UTC().Format(time.RFC3339),
		BackendURL: r.cfg.backendURL,
		ControlURL: r.cfg.controlURL,
		MCPURL:     r.cfg.mcpURL,
		Services:   map[string]int{},
	}
	r.mu.Lock()
	for _, service := range r.services {
		if service != nil && service.cmd != nil && service.cmd.Process != nil && !service.stopped {
			state.Services[service.name] = service.cmd.Process.Pid
		}
	}
	r.mu.Unlock()
	if len(state.Services) == 0 {
		return
	}
	if err := os.MkdirAll(r.cfg.stateDir, 0o755); err != nil {
		r.cfg.logger.Log("launcher", "状态保存失败 · "+err.Error())
		return
	}
	data, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return
	}
	tmp := r.cfg.statePath + ".tmp"
	if err := os.WriteFile(tmp, append(data, '\n'), 0o600); err != nil {
		return
	}
	if err := os.Rename(tmp, r.cfg.statePath); err != nil {
		_ = os.Remove(tmp)
	}
}

func (r *commandRunner) waitHTTP(ctx context.Context, name, url string, headers map[string]string, timeout time.Duration) error {
	serviceName := name
	if name == "control" || name == "control-backend" || name == "smoke" {
		serviceName = "electron"
	}
	var service *serviceProcess
	r.mu.Lock()
	for i := len(r.services) - 1; i >= 0; i-- {
		if r.services[i].name == serviceName {
			service = r.services[i]
			break
		}
	}
	r.mu.Unlock()
	var exited <-chan error
	if service != nil {
		exited = service.done
	}
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		select {
		case err := <-exited:
			return fmt.Errorf("%s exited before %s became ready: %v", serviceName, name, err)
		default:
		}
		if r.httpOK(ctx, url, headers, 5*time.Second) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-exited:
			return fmt.Errorf("%s exited before %s became ready: %v", serviceName, name, err)
		case <-time.After(1 * time.Second):
		}
	}
	return fmt.Errorf("%s did not respond within %s: %s", name, timeout, url)
}

func (r *commandRunner) httpOK(ctx context.Context, url string, headers map[string]string, timeout time.Duration) bool {
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

func (r *commandRunner) postJSON(ctx context.Context, url string, headers map[string]string, body map[string]any, timeout time.Duration) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d from %s", resp.StatusCode, url)
	}
	return nil
}

func (r *commandRunner) authHeaders() map[string]string {
	token := r.cfg.token
	return map[string]string{
		"Authorization":             "Bearer " + token,
		"x-yuizaki-backend-token":   token,
		"x-yuizaki-supervisor-mode": "1",
	}
}

func (cfg *launcherConfig) refreshURLs() {
	cfg.backendURL = fmt.Sprintf("http://%s:%s", cfg.serverHost, cfg.serverPort)
	cfg.controlURL = fmt.Sprintf("http://%s:%s", cfg.serverHost, cfg.controlPort)
	cfg.rendererOrigin = fmt.Sprintf("http://localhost:%s", cfg.rendererPort)
	if cfg.devRenderer {
		cfg.rendererURL = cfg.rendererOrigin + "/"
		cfg.env["VITE_DEV_SERVER_URL"] = cfg.rendererOrigin
		cfg.env["YUIZAKI_USE_VITE"] = "1"
	} else {
		cfg.rendererURL = cfg.controlURL + "/"
		cfg.env["VITE_DEV_SERVER_URL"] = ""
		cfg.env["YUIZAKI_USE_VITE"] = "0"
	}
	cfg.panelOpenURL = cfg.rendererURL + "?browser_only=1#/w/default/chat"
	if cfg.token != "" {
		cfg.panelOpenURL = cfg.rendererURL + "?browser_only=1&control_token=" + cfg.token + "#/w/default/chat"
	}
	cfg.mcpURL = fmt.Sprintf("http://%s:%s", cfg.serverHost, cfg.mcpPort)
	if cfg.withMCP && strings.TrimSpace(cfg.env["YUIZAKI_BROWSER_MCP_URL"]) == "" && strings.TrimSpace(cfg.env["YUIZAKI_MCP_PLAYWRIGHT_URL"]) == "" {
		cfg.env["YUIZAKI_BROWSER_MCP_URL"] = cfg.mcpURL
	}
	cfg.env["SERVER_PORT"] = cfg.serverPort
	cfg.env["CONTROL_SERVER_PORT"] = cfg.controlPort
	cfg.env["RENDERER_PORT"] = cfg.rendererPort
	cfg.env["MCP_PORT"] = cfg.mcpPort
	cfg.env["BACKEND_URL"] = cfg.backendURL
	cfg.env["DESKTOP_PET_BACKEND_URL"] = cfg.backendURL
	cfg.env["VITE_YUIZAKI_API_ORIGIN"] = cfg.backendURL
	cfg.env["VITE_YUIZAKI_CONTROL_ORIGIN"] = cfg.controlURL
	cfg.env["RENDERER_ORIGIN"] = cfg.rendererOrigin
	cfg.env["PANEL_URL"] = cfg.controlURL + "/"
	if !cfg.mcpVaultURLPinned {
		cfg.env["YUIZAKI_MCP_VAULT_URL"] = cfg.controlURL + "/api/internal/mcp-config-vault"
	}
	if _, ok := cfg.env["YUIZAKI_ALLOWED_ORIGINS"]; !ok {
		cfg.env["YUIZAKI_ALLOWED_ORIGINS"] = fmt.Sprintf("http://127.0.0.1:%s,http://localhost:%s,http://127.0.0.1:%s,http://localhost:%s", cfg.controlPort, cfg.controlPort, cfg.rendererPort, cfg.rendererPort)
	}
}

func (cfg *launcherConfig) envList() []string {
	keys := make([]string, 0, len(cfg.env))
	for key := range cfg.env {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	result := make([]string, 0, len(keys))
	for _, key := range keys {
		result = append(result, key+"="+cfg.env[key])
	}
	return result
}

func newLogHub(logDir string) (*logHub, error) {
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		return nil, err
	}
	mainFile, err := os.OpenFile(filepath.Join(logDir, "supervisor.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return nil, err
	}
	return &logHub{file: mainFile}, nil
}

func (l *logHub) Log(source, message string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.logImportant(source, message)
}

func (l *logHub) Close() {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.flushRepeatedLogs(time.Now(), true)
	if l.file != nil {
		_ = l.file.Close()
	}
}

func generateToken() (string, error) {
	buf := make([]byte, 32)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return strings.TrimRight(base64.URLEncoding.EncodeToString(buf), "="), nil
}

func randomHex(size int) (string, error) {
	buf := make([]byte, size)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

// mcpVaultNamespace derives one stable namespace for the shared MCP vault.
// It mirrors the Python fallback (sha256 of the store path, first 32 hex
// characters) so an explicitly supervised Python and Electron address the
// same vault bucket even when their data directories differ.
func mcpVaultNamespace(rootDir, configuredDataDir string) string {
	dataDir := strings.TrimSpace(configuredDataDir)
	if dataDir == "" {
		dataDir = filepath.Join(rootDir, "python", "data")
	} else if !filepath.IsAbs(dataDir) {
		dataDir = filepath.Join(rootDir, "python", dataDir)
	}
	storePath, err := filepath.Abs(filepath.Join(dataDir, "mcp_servers.json"))
	if err != nil {
		storePath = filepath.Join(dataDir, "mcp_servers.json")
	}
	sum := sha256.Sum256([]byte(storePath))
	return hex.EncodeToString(sum[:])[:32]
}

func envMap() map[string]string {
	result := map[string]string{}
	for _, item := range os.Environ() {
		parts := strings.SplitN(item, "=", 2)
		if len(parts) == 2 {
			result[parts[0]] = parts[1]
		}
	}
	return result
}

func envOr(key, fallback string) string {
	value := strings.TrimSpace(os.Getenv(key))
	if value == "" {
		return fallback
	}
	return value
}

func envOrMap(values map[string]string, key, fallback string) string {
	value := strings.TrimSpace(values[key])
	if value == "" {
		return fallback
	}
	return value
}

func qdrantAutoStartEnabled(values map[string]string) bool {
	if setting := strings.TrimSpace(values["QDRANT_AUTO_START"]); setting != "" {
		return setting == "1" || strings.EqualFold(setting, "true")
	}
	return strings.EqualFold(strings.TrimSpace(values["MEMORY_BACKEND"]), "qdrant")
}

func mcpEnabled(values map[string]string) bool {
	if setting := strings.TrimSpace(values["YUIZAKI_WITH_MCP"]); setting != "" {
		return setting == "1" || strings.EqualFold(setting, "true")
	}
	return defaultMCPEnabled
}

func firstNonEmptyLine(value string) string {
	for _, line := range strings.Split(value, "\n") {
		line = strings.TrimSpace(line)
		if line != "" {
			return line
		}
	}
	return ""
}

func isBenignLogStreamClose(err error) bool {
	if err == nil {
		return true
	}
	message := strings.ToLower(err.Error())
	benignFragments := []string{
		"file already closed",
		"the pipe has been ended",
		"broken pipe",
		"read |0",
	}
	for _, fragment := range benignFragments {
		if strings.Contains(message, fragment) {
			return true
		}
	}
	return false
}

func runSetup(_ []string) error {
	root, err := resolveProjectRoot()
	if err != nil {
		return err
	}
	return runSetupWizardForRoot(root)
}

func runSetupWizardForRoot(root string) error {
	envPath := filepath.Join(root, "python", ".env")
	if _, err := os.Stat(envPath); os.IsNotExist(err) {
		if err := copyFile(filepath.Join(root, "python", ".env.example"), envPath); err != nil {
			return err
		}
	}
	values := map[string]string{}
	loadDotEnv(envPath, values)
	reader := bufio.NewReader(os.Stdin)
	fmt.Println("Yuizaki first-run setup")
	fmt.Println("Leave a value empty to keep the current setting.")
	values["LLM_PROVIDER"] = promptValue(reader, "LLM provider", values["LLM_PROVIDER"], "custom")
	values["LLM_BASE_URL"] = promptValue(reader, "API base URL", values["LLM_BASE_URL"], "")
	values["LLM_API_KEY"] = promptSecretValue(reader, values["LLM_API_KEY"])
	values["LLM_MODEL"] = promptValue(reader, "Chat model", values["LLM_MODEL"], "gpt-4o-mini")
	values["YUIZAKI_INSTALL_PROFILE"] = promptValue(reader, "Install profile (core/full)", values["YUIZAKI_INSTALL_PROFILE"], "core")
	return updateDotEnv(envPath, values)
}

func promptValue(reader *bufio.Reader, label, current, fallback string) string {
	display := current
	if display == "" {
		display = fallback
	}
	fmt.Printf("%s [%s]: ", label, display)
	line, err := reader.ReadString('\n')
	if err != nil && len(line) == 0 {
		return display
	}
	line = strings.TrimSpace(line)
	if line == "" {
		return display
	}
	return line
}

func promptSecretValue(reader *bufio.Reader, current string) string {
	display := ""
	if current != "" {
		display = "configured"
	}
	fmt.Printf("API key [%s]: ", display)
	line, err := reader.ReadString('\n')
	if err != nil && len(line) == 0 {
		return current
	}
	line = strings.TrimSpace(line)
	if line == "" {
		return current
	}
	return line
}

func updateDotEnv(path string, updates map[string]string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	lines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	seen := map[string]bool{}
	for index, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			continue
		}
		parts := strings.SplitN(trimmed, "=", 2)
		if len(parts) != 2 {
			continue
		}
		key := strings.TrimSpace(strings.TrimPrefix(parts[0], "export "))
		value, ok := updates[key]
		if !ok {
			continue
		}
		lines[index] = key + "=" + strings.ReplaceAll(value, "\n", "")
		seen[key] = true
	}
	for key, value := range updates {
		if !seen[key] && value != "" {
			lines = append(lines, key+"="+strings.ReplaceAll(value, "\n", ""))
		}
	}
	return os.WriteFile(path, []byte(strings.Join(lines, "\n")), 0o600)
}

func runStop() error {
	root, err := resolveProjectRoot()
	if err != nil {
		return err
	}
	statePath := filepath.Join(launcherStateDir(root), "supervisor.json")
	state, err := readSupervisorState(statePath)
	if os.IsNotExist(err) {
		fmt.Println("Yuizaki is not running.")
		return nil
	}
	if err != nil {
		return err
	}
	for name, pid := range state.Services {
		if err := stopPID(pid); err != nil {
			fmt.Printf("[WARN] %s pid %d: %v\n", name, pid, err)
		} else {
			fmt.Printf("[OK] stopped %s (pid %d)\n", name, pid)
		}
	}
	return os.Remove(statePath)
}

func runStatus() error {
	root, err := resolveProjectRoot()
	if err != nil {
		return err
	}
	statePath := filepath.Join(launcherStateDir(root), "supervisor.json")
	state, err := readSupervisorState(statePath)
	if os.IsNotExist(err) {
		fmt.Println("status: stopped")
		return nil
	}
	if err != nil {
		return err
	}
	controlOK := httpEndpointOK(state.ControlURL + "/api/health")
	backendOK := httpEndpointOK(state.BackendURL + "/api/ping")
	mcpOK := httpEndpointOK(state.MCPURL + "/health")
	_, mcpRequired := state.Services["mcp"]
	fmt.Printf("status: %s\n", map[bool]string{true: "running", false: "degraded"}[controlOK && backendOK && (!mcpRequired || mcpOK)])
	fmt.Printf("control: %s\nbackend: %s\nmcp: %s\n", state.ControlURL, state.BackendURL, state.MCPURL)
	for name, pid := range state.Services {
		fmt.Printf("service.%s: pid=%d\n", name, pid)
	}
	if !controlOK || !backendOK || (mcpRequired && !mcpOK) {
		return fmt.Errorf("one or more supervised endpoints are unavailable")
	}
	return nil
}

func readSupervisorState(path string) (supervisorState, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return supervisorState{}, err
	}
	var state supervisorState
	if err := json.Unmarshal(data, &state); err != nil {
		return supervisorState{}, err
	}
	return state, nil
}

func httpEndpointOK(url string) bool {
	client := http.Client{Timeout: 2 * time.Second}
	response, err := client.Get(url)
	if err != nil {
		return false
	}
	defer response.Body.Close()
	return response.StatusCode >= 200 && response.StatusCode < 300
}

func runLogs(args []string) error {
	root, err := resolveProjectRoot()
	if err != nil {
		return err
	}
	logPath := currentLauncherLog(root)
	data, err := os.ReadFile(logPath)
	if err != nil {
		return err
	}
	lines := strings.Split(strings.TrimRight(string(data), "\r\n"), "\n")
	start := 0
	if len(lines) > 200 {
		start = len(lines) - 200
	}
	follow := len(args) > 0 && (args[0] == "--follow" || args[0] == "-f")
	fmt.Println(strings.Join(lines[start:], "\n"))
	if !follow {
		return nil
	}
	file, err := os.Open(logPath)
	if err != nil {
		return err
	}
	defer file.Close()
	if _, err := file.Seek(0, io.SeekEnd); err != nil {
		return err
	}
	reader := bufio.NewReader(file)
	for {
		line, readErr := reader.ReadString('\n')
		if len(line) > 0 {
			fmt.Print(line)
		}
		if readErr != nil {
			time.Sleep(500 * time.Millisecond)
		}
	}
}

func runDesktopShortcut(install bool) error {
	root, err := resolveProjectRoot()
	if err != nil {
		return err
	}
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	if runtime.GOOS == "windows" {
		return installWindowsShortcut(install, root, executable)
	}
	return installLinuxDesktopEntry(install, root, executable)
}

func openURL(url string) error {
	if runtime.GOOS == "windows" {
		return exec.Command("rundll32.exe", "url.dll,FileProtocolHandler", url).Start()
	}
	return exec.Command("xdg-open", url).Start()
}

func init() {
	// The supervised launcher is intentionally cross-platform. Platform-specific
	// process-group and shortcut behavior lives in build-tagged helpers.
}
