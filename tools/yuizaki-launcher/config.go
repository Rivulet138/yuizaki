package main

import (
	"bufio"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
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
	pauseOnError      bool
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

func newConfig(args []string, output io.Writer, pauseByDefault bool) (*launcherConfig, error) {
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
		pauseOnError:      pauseByDefault,
		env:               env,
		mcpVaultURLPinned: strings.TrimSpace(env["YUIZAKI_MCP_VAULT_URL"]) != "",
	}

	if err := parseStartOptions(cfg, args, output); err != nil {
		return nil, &launcherUsageError{err}
	}

	logger, err := newLogHub(cfg.logDir)
	if err != nil {
		primaryErr := err
		cfg.logDir = fallbackLauncherLogDir(rootDir)
		logger, err = newLogHub(cfg.logDir)
		if err == nil {
			fmt.Fprintf(os.Stderr, "[日志] 主日志不可写（%v），已切换至 %s\n", primaryErr, cfg.logDir)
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

func parseStartOptions(cfg *launcherConfig, args []string, output io.Writer) error {
	flags := flag.NewFlagSet("start", flag.ContinueOnError)
	flags.SetOutput(output)
	flags.Usage = func() {
		fmt.Fprintln(output, "Usage: YuizakiLauncher [start [OPTIONS] | setup | status | stop | logs [-f] | install-desktop | remove-desktop | help]")
		fmt.Fprintln(output, "setup configures python/.env; start can install dependencies, build the UI and start services.")
		fmt.Fprintln(output, "\nStart options:")
		flags.PrintDefaults()
	}
	flags.BoolVar(&cfg.browserOnly, "browser-only", true, "use browser UI (default); Electron still runs the control service")
	electronUI := flags.Bool("electron-ui", false, "enable native windows and restore the desktop pet; browser still opens unless --no-open")
	flags.BoolVar(&cfg.noOpen, "no-open", false, "do not open the browser automatically")
	flags.BoolVar(&cfg.noShowPet, "no-show-pet", false, "skip launcher pet restoration; Electron may still restore saved visibility")
	flags.BoolVar(&cfg.checkOnly, "check", false, "check dependencies only; do not install, build, migrate or start services")
	flags.BoolVar(&cfg.smoke, "smoke", false, "start services and check API readiness; in desktop mode also check the restored pet")
	noInstall := flags.Bool("no-install", false, "disable automatic dependency installation, not builds or migrations")
	flags.BoolVar(&cfg.pauseOnError, "pause-on-error", cfg.pauseOnError, "wait for Enter on startup failure if stdin is a terminal")
	flags.BoolVar(&cfg.withMCP, "with-mcp", cfg.withMCP, "enable the optional local Playwright MCP sidecar")
	noMCP := flags.Bool("no-mcp", false, "disable the local MCP sidecar, overriding --with-mcp")
	flags.BoolVar(&cfg.noQdrant, "no-qdrant", cfg.noQdrant, "skip Docker auto-start without changing the memory configuration")
	withQdrant := flags.Bool("with-qdrant", false, "request Qdrant Docker auto-start on Windows, overriding --no-qdrant")
	flags.BoolVar(&cfg.devRenderer, "dev-renderer", cfg.devRenderer, "serve the renderer from the local Vite development server")
	noDevRenderer := flags.Bool("no-dev-renderer", false, "serve built assets, overriding --dev-renderer")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("unexpected start argument: %q", flags.Arg(0))
	}
	cfg.withMCP = cfg.withMCP && !*noMCP
	cfg.devRenderer = cfg.devRenderer && !*noDevRenderer
	cfg.noQdrant = cfg.noQdrant && !*withQdrant
	cfg.autoInstall = cfg.autoInstall && !*noInstall
	cfg.browserOnly = cfg.browserOnly && !*electronUI
	return nil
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
