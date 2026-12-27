package main

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"time"
)

type pythonRuntimeInfo struct {
	Major          int  `json:"major"`
	Minor          int  `json:"minor"`
	Patch          int  `json:"patch"`
	GenieInstalled bool `json:"genieInstalled"`
}

func pythonInstallProfile(cfg *launcherConfig) string {
	if strings.EqualFold(strings.TrimSpace(cfg.env["YUIZAKI_INSTALL_PROFILE"]), "full") {
		return "full"
	}
	return "core"
}

func inspectPythonRuntime(ctx context.Context, command string, args []string) (pythonRuntimeInfo, error) {
	const probe = `import json, sys
from importlib.metadata import PackageNotFoundError, distribution
try:
    distribution("genie-tts")
    genie_installed = True
except PackageNotFoundError:
    genie_installed = False
print(json.dumps({"major": sys.version_info.major, "minor": sys.version_info.minor, "patch": sys.version_info.micro, "genieInstalled": genie_installed}))`
	probeCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	probeArgs := append(append([]string{}, args...), "-c", probe)
	cmd := exec.CommandContext(probeCtx, command, probeArgs...)
	configureChildProcess(cmd)
	output, err := cmd.Output()
	if err != nil {
		return pythonRuntimeInfo{}, fmt.Errorf("inspect Python runtime: %w", err)
	}
	var info pythonRuntimeInfo
	if err := json.Unmarshal(output, &info); err != nil {
		return info, fmt.Errorf("read Python runtime version: %w", err)
	}
	return info, nil
}

func validatePythonRuntime(info pythonRuntimeInfo, profile string) error {
	maxMinor := 14
	full := profile == "full" || info.GenieInstalled
	if full {
		maxMinor = 13
	}
	if info.Major == 3 && info.Minor >= 11 && info.Minor <= maxMinor {
		return nil
	}
	if full {
		return fmt.Errorf("Python 3.11 to 3.13 is required for Genie TTS; found %d.%d.%d. Genie TTS requires onnxruntime==1.22.1, whose wheels support Python through 3.13", info.Major, info.Minor, info.Patch)
	}
	return fmt.Errorf("Python 3.11 to 3.14 is required for the core profile; found %d.%d.%d", info.Major, info.Minor, info.Patch)
}

func existingPythonRuntime(ctx context.Context, pythonDir, profile string) (bool, error) {
	pythonExe := pythonExecutable(pythonDir)
	if _, err := os.Stat(pythonExe); err != nil {
		if os.IsNotExist(err) {
			return false, nil
		}
		return false, fmt.Errorf("inspect existing Python environment: %w", err)
	}
	info, err := inspectPythonRuntime(ctx, pythonExe, nil)
	if err != nil {
		return true, fmt.Errorf("existing Python environment %s: %w", pythonExe, err)
	}
	if err := validatePythonRuntime(info, profile); err != nil {
		return true, fmt.Errorf("existing Python environment %s: %w", pythonExe, err)
	}
	return true, nil
}

func pythonBootstrapCommand(ctx context.Context, pythonDir, profile string) (string, []string, error) {
	if exists, err := existingPythonRuntime(ctx, pythonDir, profile); exists || err != nil {
		return pythonExecutable(pythonDir), nil, err
	}
	type candidate struct {
		command string
		args    []string
	}
	var candidates []candidate
	maxMinor := 14
	if profile == "full" {
		maxMinor = 13
	}
	for minor := maxMinor; minor >= 11; minor-- {
		version := fmt.Sprintf("3.%d", minor)
		if runtime.GOOS == "windows" {
			candidates = append(candidates, candidate{"py", []string{"-" + version}})
		}
		candidates = append(candidates, candidate{"python" + version, nil})
	}
	candidates = append(candidates, candidate{"python3", nil}, candidate{"python", nil})
	var selected candidate
	selectedMinor := 0
	for _, candidate := range candidates {
		if err := ctx.Err(); err != nil {
			return "", nil, err
		}
		if _, err := exec.LookPath(candidate.command); err != nil {
			continue
		}
		info, err := inspectPythonRuntime(ctx, candidate.command, candidate.args)
		if err != nil {
			continue
		}
		// Global packages are isolated from the environment created with -m venv.
		info.GenieInstalled = false
		if validatePythonRuntime(info, profile) != nil || info.Minor <= selectedMinor {
			continue
		}
		selected = candidate
		selectedMinor = info.Minor
		if selectedMinor == maxMinor {
			break
		}
	}
	if selectedMinor == 0 {
		if profile == "full" {
			return "", nil, fmt.Errorf("Python 3.11 to 3.13 is required for the full profile because Genie TTS requires onnxruntime==1.22.1; no compatible installed interpreter was found")
		}
		return "", nil, fmt.Errorf("Python 3.11 to 3.14 is required for the core profile; no compatible installed interpreter was found")
	}
	return selected.command, selected.args, nil
}
