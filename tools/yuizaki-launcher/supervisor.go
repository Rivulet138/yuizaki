package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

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

type supervisorState struct {
	PID        int            `json:"pid"`
	RootDir    string         `json:"rootDir"`
	StartedAt  string         `json:"startedAt"`
	BackendURL string         `json:"backendUrl"`
	ControlURL string         `json:"controlUrl"`
	MCPURL     string         `json:"mcpUrl"`
	Services   map[string]int `json:"services"`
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
