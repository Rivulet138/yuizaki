package main

import (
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
	started := time.Now()
	cfg.logger.Log("launcher", "结崎 · Yuizaki")
	if cfg.logger.file != nil {
		cfg.logger.Log("launcher", "详细日志："+cfg.logger.file.Name())
	}
	cfg.logger.Log("launcher", "[1/4] 检查环境与依赖")
	if err := r.ensureFirstRun(ctx); err != nil {
		return fmt.Errorf("环境准备与依赖校验: %w", err)
	}
	if err := r.preflight(ctx); err != nil {
		return fmt.Errorf("启动预检: %w", err)
	}
	if cfg.checkOnly {
		cfg.logger.Log("launcher", "启动预检查通过（未构建界面、未迁移数据库、未启动服务）")
		return nil
	}
	cfg.logger.Log("launcher", "[2/4] 准备工作台")
	if err := r.selectControlAndRendererPorts(ctx); err != nil {
		return fmt.Errorf("控制服务或渲染器端口: %w", err)
	}
	if err := r.buildElectron(ctx); err != nil {
		return fmt.Errorf("界面构建: %w", err)
	}
	r.prepareModelCaches()
	if !cfg.noQdrant {
		if err := r.ensureQdrant(ctx); err != nil {
			return fmt.Errorf("Qdrant 启动: %w", err)
		}
	}
	backendAlreadyRunning, err := r.selectAndCheckBackend(ctx)
	if err != nil {
		return fmt.Errorf("后端端口: %w", err)
	}
	if cfg.devRenderer {
		if err := r.ensureRenderer(ctx); err != nil {
			return fmt.Errorf("Vite 渲染器: %w", err)
		}
	}
	// Database migration and Electron's control server are independent startup
	// paths. Run the migration in parallel with Electron boot so a slow SQLite
	// migration cannot extend the browser-facing startup critical path.
	backendStart := make(chan error, 1)
	if !backendAlreadyRunning {
		go func() { backendStart <- r.startBackend(ctx) }()
	}
	if err := r.startElectron(ctx); err != nil {
		if !backendAlreadyRunning {
			<-backendStart
		}
		return fmt.Errorf("Electron 进程启动: %w", err)
	}
	if err := r.waitHTTP(ctx, "control", cfg.controlURL+"/api/health", nil, 240*time.Second); err != nil {
		if !backendAlreadyRunning {
			<-backendStart
		}
		return fmt.Errorf("Electron 控制服务未就绪: %w", err)
	}
	cfg.logger.Log("launcher", "[3/4] 启动对话服务并检查连接")
	mcpStarted := false
	if cfg.withMCP {
		var err error
		mcpStarted, err = r.startMCP(ctx)
		if err != nil {
			cfg.logger.Detail("mcp", err.Error())
			cfg.logger.Log("mcp", "可选的浏览器工具未启动，其余功能继续启动。")
			cfg.withMCP = false
		}
	}
	if !backendAlreadyRunning {
		if err := <-backendStart; err != nil {
			return fmt.Errorf("数据库初始化或 Python 后端启动: %w", err)
		}
	}
	checks := make([]readinessCheck, 0, 2)
	if !backendAlreadyRunning {
		checks = append(checks, readinessCheck{name: "backend", wait: func(waitCtx context.Context) error {
			return r.waitHTTP(waitCtx, "backend", cfg.backendURL+"/api/ping", nil, 120*time.Second)
		}})
	} else {
		cfg.logger.Detail("launcher", "已连接现有后端 "+cfg.backendURL)
	}
	if mcpStarted {
		checks = append(checks, readinessCheck{name: "mcp", wait: func(waitCtx context.Context) error {
			return r.waitHTTP(waitCtx, "mcp", cfg.mcpURL+"/health", nil, 120*time.Second)
		}})
	}
	results := runReadinessChecks(ctx, checks...)
	if err := results["backend"]; err != nil {
		return fmt.Errorf("Python 后端未就绪: %w", err)
	}
	if err := results["mcp"]; mcpStarted && err != nil {
		cfg.logger.Detail("mcp", err.Error())
		cfg.logger.Log("mcp", "可选的浏览器工具未启动，其余功能继续启动。")
		cfg.withMCP = false
	}

	if err := r.verifyControlBackend(ctx); err != nil {
		return fmt.Errorf("控制服务到后端的连接: %w", err)
	}
	if cfg.smoke {
		if err := r.smoke(ctx); err != nil {
			return fmt.Errorf("接口冒烟验证: %w", err)
		}
	}
	if !cfg.noShowPet && !cfg.browserOnly {
		if err := r.ensurePetVisible(ctx); err != nil {
			cfg.logger.Log("launcher", "桌宠恢复失败 · "+err.Error())
		}
		if cfg.smoke {
			if err := r.waitPetReady(ctx, 30*time.Second); err != nil {
				return fmt.Errorf("桌宠渲染器未就绪: %w", err)
			}
		}
	}
	r.persistState()

	cfg.logger.Log("launcher", fmt.Sprintf("[4/4] 已就绪（用时 %.1f 秒）· 工作台：%s", time.Since(started).Seconds(), cfg.rendererURL))
	cfg.logger.Log("launcher", "按 Ctrl+C 停止服务。")
	if !cfg.noOpen {
		r.openPanel()
	}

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

func (r *commandRunner) startBackend(ctx context.Context) error {
	if err := r.runLogged(ctx, "migration-bootstrap", r.cfg.pythonDir, pythonExecutable(r.cfg.pythonDir), "migration_bootstrap.py"); err != nil {
		return err
	}
	return r.startService(ctx, "backend", r.cfg.pythonDir, pythonExecutable(r.cfg.pythonDir), "-m", "uvicorn", "app:app", "--host", r.cfg.serverHost, "--port", r.cfg.serverPort, "--env-file", filepath.Join(r.cfg.pythonDir, ".env"), "--log-level", "info")
}

func (r *commandRunner) startMCP(ctx context.Context) (bool, error) {
	if r.httpOK(ctx, r.cfg.mcpURL+"/health", nil, 3*time.Second) {
		r.cfg.logger.Log("mcp", "已连接现有 MCP 服务 "+r.cfg.mcpURL)
		return false, nil
	}
	if err := r.startService(ctx, "mcp", r.cfg.nodeMCPDir, nodeExecutable(), "server.mjs"); err != nil {
		return false, err
	}
	return true, nil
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
		r.cfg.logger.Detail("launcher", "打开面板失败 · "+err.Error())
		r.cfg.logger.Log("launcher", "未能自动打开浏览器，请手动访问上方工作台地址。")
	}
}

func (r *commandRunner) monitor(ctx context.Context) error {
	r.mu.Lock()
	services := append([]*serviceProcess(nil), r.services...)
	r.mu.Unlock()
	done := make(chan string, len(services))
	for _, svc := range services {
		go func(service *serviceProcess) {
			err := <-service.done
			if err != nil {
				r.cfg.logger.Detail(service.name, "进程退出 · "+err.Error())
			} else {
				r.cfg.logger.Detail(service.name, "进程已退出")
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
				if ctx.Err() != nil {
					return nil
				}
				r.cfg.logger.Log("launcher", serviceLabels[name]+"已停止，其余服务也将关闭。详情请查看日志。")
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
	r.cfg.logger.Detail(name, "进程已启动（等待就绪检查）")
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
			r.cfg.logger.Detail(name, detail)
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

type readinessCheck struct {
	name string
	wait func(context.Context) error
}

type readinessResult struct {
	name string
	err  error
}

func runReadinessChecks(ctx context.Context, checks ...readinessCheck) map[string]error {
	results := make(map[string]error, len(checks))
	if len(checks) == 0 {
		return results
	}
	resultCh := make(chan readinessResult, len(checks))
	for _, check := range checks {
		check := check
		go func() {
			resultCh <- readinessResult{name: check.name, err: check.wait(ctx)}
		}()
	}
	for range checks {
		result := <-resultCh
		results[result.name] = result.err
	}
	return results
}
