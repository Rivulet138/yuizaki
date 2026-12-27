package main

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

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
