package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type dependencyStamp struct {
	Source        string `json:"source"`
	Installed     string `json:"installed"`
	SourceStat    string `json:"sourceStat,omitempty"`
	InstalledStat string `json:"installedStat,omitempty"`
}

func dependencyFingerprint(paths ...string) (string, error) {
	hash := sha256.New()
	for _, path := range paths {
		info, err := os.Stat(path)
		if err != nil {
			return "", err
		}
		fmt.Fprintf(hash, "%s\x00%d\x00%d\x00", filepath.Base(path), info.Size(), info.ModTime().UnixNano())
		if info.IsDir() {
			entries, err := os.ReadDir(path)
			if err != nil {
				return "", err
			}
			for _, entry := range entries {
				if strings.HasSuffix(entry.Name(), ".dist-info") {
					fmt.Fprintln(hash, entry.Name())
				}
			}
			continue
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		hash.Write(data)
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func matchingDependencyStamp(path, source, installed string) bool {
	data, err := os.ReadFile(path)
	if err != nil || source == "" || installed == "" {
		return false
	}
	var stamp dependencyStamp
	return json.Unmarshal(data, &stamp) == nil && stamp.Source == source && stamp.Installed == installed
}

func dependencyStatStamp(paths ...string) (string, error) {
	hash := sha256.New()
	for _, path := range paths {
		info, err := os.Stat(path)
		if err != nil {
			return "", err
		}
		writeDependencyStat(hash, path, info)
		if !info.IsDir() {
			continue
		}
		err = filepath.WalkDir(path, func(current string, entry os.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if current == path || entry.IsDir() || !isDependencyMetadataFile(current) {
				return nil
			}
			metadataInfo, statErr := entry.Info()
			if statErr != nil {
				return statErr
			}
			writeDependencyStat(hash, current, metadataInfo)
			return nil
		})
		if err != nil {
			return "", err
		}
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func writeDependencyStat(hash interface{ Write([]byte) (int, error) }, path string, info os.FileInfo) {
	_, _ = fmt.Fprintf(hash, "%s\x00%d\x00%d\x00%d\x00", filepath.ToSlash(path), info.Size(), info.ModTime().UnixNano(), info.Mode())
}

func isDependencyMetadataFile(path string) bool {
	for _, part := range strings.Split(filepath.ToSlash(path), "/") {
		if strings.HasSuffix(part, ".dist-info") || strings.HasSuffix(part, ".egg-info") {
			return true
		}
	}
	return false
}

func matchingDependencyStatStamp(path, sourceStat, installedStat string) bool {
	if sourceStat == "" || installedStat == "" {
		return false
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	var stamp dependencyStamp
	return json.Unmarshal(data, &stamp) == nil &&
		stamp.SourceStat == sourceStat && stamp.InstalledStat == installedStat
}

func saveDependencyStamp(path, source, installed string, statStamps ...string) error {
	stamp := dependencyStamp{Source: source, Installed: installed}
	if len(statStamps) >= 2 {
		stamp.SourceStat, stamp.InstalledStat = statStamps[0], statStamps[1]
	}
	data, err := json.Marshal(stamp)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".dependency-*")
	if err != nil {
		return err
	}
	temporary := file.Name()
	defer os.Remove(temporary)
	_, writeErr := file.Write(data)
	closeErr := file.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(temporary, path)
}

func (r *commandRunner) syncRuntimeDependencies(ctx context.Context, profile string) error {
	// Serialize repairs of this checkout. The listener is released on crashes.
	lock, err := lockNodeInstallation(ctx, filepath.Join(r.cfg.rootDir, ".dependency-install"))
	if err != nil {
		return err
	}
	defer lock.Close()
	if err := r.syncNodeDependencies(ctx, "桌面端", r.cfg.electronDir); err != nil {
		return err
	}
	if r.cfg.withMCP {
		if err := r.syncNodeDependencies(ctx, "MCP", r.cfg.nodeMCPDir); err != nil {
			return err
		}
	}
	return r.syncPythonDependencies(ctx, profile)
}

func (r *commandRunner) syncNodeDependencies(ctx context.Context, name, directory string) error {
	sourcePaths := []string{filepath.Join(directory, "package.json"), filepath.Join(directory, "package-lock.json")}
	modules := filepath.Join(directory, "node_modules")
	installedPath := filepath.Join(modules, ".package-lock.json")
	stampPath := filepath.Join(r.cfg.rootDir, ".runtime", "dependency-state", filepath.Base(directory)+".json")
	sourceStat, _ := dependencyStatStamp(sourcePaths...)
	installedStat, _ := dependencyStatStamp(installedPath)
	if matchingDependencyStatStamp(stampPath, sourceStat, installedStat) {
		return nil
	}
	if !nodeManifestMatchesLock(directory) {
		return fmt.Errorf("%s的 package.json 与 package-lock.json 不一致，请先同步依赖锁文件", name)
	}
	source, err := dependencyFingerprint(sourcePaths...)
	if err != nil {
		return fmt.Errorf("读取%s依赖锁文件失败: %w", name, err)
	}
	installed, _ := dependencyFingerprint(installedPath)
	matches := nodeDependenciesMatch(directory)
	if !matches {
		if !r.cfg.autoInstall || r.cfg.checkOnly {
			return fmt.Errorf("%s依赖与锁文件不一致，请正常启动以自动同步", name)
		}
		r.cfg.logger.Log("setup", "正在同步"+name+"依赖")
		npm := "npm"
		if runtime.GOOS == "windows" {
			npm = "npm.cmd"
		}
		if err := r.runLogged(ctx, "install-node", directory, npm, "ci", "--no-audit", "--no-fund"); err != nil {
			return err
		}
		if !nodeDependenciesMatch(directory) {
			return fmt.Errorf("%s安装完成但与锁文件仍不一致", name)
		}
	}
	if directory == r.cfg.electronDir {
		if err := r.checkElectronRuntime(ctx); err != nil {
			if !r.cfg.autoInstall || r.cfg.checkOnly {
				return err
			}
			r.cfg.logger.Log("setup", "正在修复桌面端运行时")
			if err := r.runLogged(ctx, "install-electron", directory, nodeExecutable(), filepath.Join("node_modules", "electron", "install.js")); err != nil {
				return err
			}
			if err := r.checkElectronRuntime(ctx); err != nil {
				return err
			}
		}
	}
	if matchingDependencyStamp(stampPath, source, installed) && matches {
		return nil
	}
	if !r.cfg.checkOnly && r.cfg.autoInstall {
		installed, err = dependencyFingerprint(installedPath)
		if err != nil {
			return err
		}
		sourceStat, _ = dependencyStatStamp(sourcePaths...)
		installedStat, _ = dependencyStatStamp(installedPath)
		return saveDependencyStamp(stampPath, source, installed, sourceStat, installedStat)
	}
	return nil
}

type nodeManifestDependencies struct {
	Dependencies         map[string]string `json:"dependencies"`
	DevDependencies      map[string]string `json:"devDependencies"`
	OptionalDependencies map[string]string `json:"optionalDependencies"`
}

func nodeManifestMatchesLock(directory string) bool {
	manifestData, err := os.ReadFile(filepath.Join(directory, "package.json"))
	if err != nil {
		return false
	}
	lockData, err := os.ReadFile(filepath.Join(directory, "package-lock.json"))
	if err != nil {
		return false
	}
	var manifest nodeManifestDependencies
	var lock struct {
		Packages map[string]nodeManifestDependencies `json:"packages"`
	}
	if json.Unmarshal(manifestData, &manifest) != nil || json.Unmarshal(lockData, &lock) != nil {
		return false
	}
	root, exists := lock.Packages[""]
	return exists && maps.Equal(manifest.Dependencies, root.Dependencies) &&
		maps.Equal(manifest.DevDependencies, root.DevDependencies) &&
		maps.Equal(manifest.OptionalDependencies, root.OptionalDependencies)
}

type nodeLockPackage struct {
	Version  string   `json:"version"`
	Optional bool     `json:"optional"`
	OS       []string `json:"os"`
	CPU      []string `json:"cpu"`
}

func matchesNodePlatform(allowed []string, actual string) bool {
	hasPositive, matches := false, false
	for _, value := range allowed {
		if value == "!"+actual {
			return false
		}
		if !strings.HasPrefix(value, "!") {
			hasPositive = true
			matches = matches || value == actual || value == "any"
		}
	}
	return !hasPositive || matches
}

func nodeDependenciesMatch(directory string) bool {
	data, err := os.ReadFile(filepath.Join(directory, "package-lock.json"))
	if err != nil {
		return false
	}
	var lock struct {
		Packages map[string]nodeLockPackage `json:"packages"`
	}
	if json.Unmarshal(data, &lock) != nil || len(lock.Packages) == 0 {
		return false
	}
	platform, architecture := runtime.GOOS, runtime.GOARCH
	if platform == "windows" {
		platform = "win32"
	}
	if architecture == "amd64" {
		architecture = "x64"
	}
	for relative, pkg := range lock.Packages {
		if relative == "" || !matchesNodePlatform(pkg.OS, platform) || !matchesNodePlatform(pkg.CPU, architecture) {
			continue
		}
		data, err := os.ReadFile(filepath.Join(directory, filepath.FromSlash(relative), "package.json"))
		if os.IsNotExist(err) && pkg.Optional {
			continue
		}
		var installed struct {
			Version string `json:"version"`
		}
		if err != nil || json.Unmarshal(data, &installed) != nil || installed.Version != pkg.Version {
			return false
		}
	}
	return true
}

func (r *commandRunner) syncPythonDependencies(ctx context.Context, profile string) error {
	lockName := "requirements-core-lock-linux.txt"
	if runtime.GOOS == "windows" {
		lockName = "requirements-core-lock-windows.txt"
	}
	if profile == "full" {
		lockName = strings.Replace(lockName, "core-", "", 1)
	}
	lockPath := filepath.Join(r.cfg.pythonDir, lockName)
	sourcePaths := []string{lockPath, filepath.Join(r.cfg.pythonDir, "scripts", "check_installed_lock.py"), filepath.Join(r.cfg.pythonDir, "scripts", "check_requirements_lock.py")}
	venv := filepath.Join(r.cfg.pythonDir, ".venv")
	stampPath := filepath.Join(r.cfg.rootDir, ".runtime", "dependency-state", "python.json")
	sites, _ := filepath.Glob(filepath.Join(venv, "lib", "python*", "site-packages"))
	if runtime.GOOS == "windows" {
		sites = []string{filepath.Join(venv, "Lib", "site-packages")}
	}
	installedPaths := append([]string{filepath.Join(venv, "pyvenv.cfg")}, sites...)
	sourceStat, _ := dependencyStatStamp(sourcePaths...)
	installedStat, _ := dependencyStatStamp(installedPaths...)
	if matchingDependencyStatStamp(stampPath, sourceStat, installedStat) {
		return nil
	}
	source, err := dependencyFingerprint(sourcePaths...)
	if err != nil {
		return err
	}
	installed, _ := dependencyFingerprint(installedPaths...)
	if matchingDependencyStamp(stampPath, source, installed) {
		return nil
	}
	python := pythonExecutable(r.cfg.pythonDir)
	verify := func() error {
		probeCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
		defer cancel()
		cmd := exec.CommandContext(probeCtx, python, "scripts/check_installed_lock.py", "--lock", lockName)
		cmd.Dir, cmd.Env = r.cfg.pythonDir, r.cfg.envList()
		configureChildProcess(cmd)
		output, err := cmd.CombinedOutput()
		if err != nil {
			return fmt.Errorf("%w: %s", err, strings.TrimSpace(string(output)))
		}
		return nil
	}
	if verificationErr := verify(); verificationErr != nil {
		if !r.cfg.autoInstall || r.cfg.checkOnly {
			return fmt.Errorf("Python依赖与%s不一致，请正常启动以自动同步: %w", lockName, verificationErr)
		}
		r.cfg.logger.Log("setup", "正在同步Python依赖（"+profile+"）")
		command, args, err := pythonBootstrapCommand(ctx, r.cfg.pythonDir, profile)
		if err != nil {
			return err
		}
		if _, err := os.Stat(python); os.IsNotExist(err) {
			args = append(append([]string{}, args...), "-m", "venv", venv)
			if err := r.runLogged(ctx, "install-python-venv", r.cfg.pythonDir, command, args...); err != nil {
				return err
			}
		}
		if err := r.runLogged(ctx, "install-python-lock", r.cfg.pythonDir, python, "-m", "pip", "install", "-r", lockPath); err != nil {
			return err
		}
		if err := r.runLogged(ctx, "install-python-check", r.cfg.pythonDir, python, "-m", "pip", "check"); err != nil {
			return err
		}
		if err := verify(); err != nil {
			return fmt.Errorf("Python依赖同步后核对失败: %w", err)
		}
	}
	if !r.cfg.checkOnly && r.cfg.autoInstall {
		// Discover the site-packages directory again after creating a new venv.
		if runtime.GOOS != "windows" {
			sites, _ = filepath.Glob(filepath.Join(venv, "lib", "python*", "site-packages"))
			installedPaths = append([]string{filepath.Join(venv, "pyvenv.cfg")}, sites...)
		}
		installed, err = dependencyFingerprint(installedPaths...)
		if err != nil {
			return err
		}
		sourceStat, _ = dependencyStatStamp(sourcePaths...)
		installedStat, _ = dependencyStatStamp(installedPaths...)
		return saveDependencyStamp(stampPath, source, installed, sourceStat, installedStat)
	}
	return nil
}
