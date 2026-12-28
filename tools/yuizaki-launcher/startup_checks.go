package main

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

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
	// ensureFirstRun already validates the Python version and Electron binary
	// during dependency sync. Only probe the backend imports here.
	checkCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	python := exec.CommandContext(checkCtx, pythonExecutable(r.cfg.pythonDir), "-c", "import uvicorn, fastapi")
	python.Dir = r.cfg.pythonDir
	if output, err := python.CombinedOutput(); err != nil {
		return fmt.Errorf("Python runtime check failed; run setup to repair dependencies: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return nil
}

func (r *commandRunner) checkElectronRuntime(ctx context.Context) error {
	checkCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	// Importing the Electron package may download the runtime if it is missing.
	electron := exec.CommandContext(checkCtx, nodeExecutable(), "-e", `
const fs = require('fs')
const path = require('path')
const dir = path.dirname(require.resolve('electron'))
const dist = path.join(dir, 'dist')
const target = fs.readFileSync(path.join(dir, 'path.txt'), 'utf8').trim()
if (!target) throw new Error('Electron binary name is missing')
const binary = path.join(process.env.ELECTRON_OVERRIDE_DIST_PATH || dist, target)
const version = fs.readFileSync(path.join(dist, 'version'), 'utf8').trim().replace(/^v/, '')
if (!fs.statSync(binary).isFile() || version !== require('electron/package.json').version) {
	throw new Error('Electron binary is missing or outdated')
}`)
	electron.Dir = r.cfg.electronDir
	electron.Env = r.cfg.envList()
	configureChildProcess(electron)
	if output, err := electron.CombinedOutput(); err != nil {
		return fmt.Errorf("Electron runtime check failed; run setup to repair dependencies: %w: %s", err, strings.TrimSpace(string(output)))
	}
	return nil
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
