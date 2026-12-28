package main

import (
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
)

type logHub struct {
	mu       sync.Mutex
	file     *os.File
	terminal io.Writer
	fileErr  bool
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
		r.cfg.logger.Detail(name, line)
	}
	if err := scanner.Err(); err != nil && !isBenignLogStreamClose(err) {
		r.cfg.logger.Detail(name, "日志读取失败 · "+err.Error())
	}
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
	l.writeLog(source, message, true)
}

func (l *logHub) Detail(source, message string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.writeLog(source, message, false)
}

func (l *logHub) Close() {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.file != nil {
		_ = l.file.Close()
	}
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
