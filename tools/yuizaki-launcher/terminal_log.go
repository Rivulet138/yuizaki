package main

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

type repeatedLog struct {
	source  string
	message string
	since   time.Time
	count   int
}

func launcherLogDir(root string) string {
	return filepath.Join(root, "logs", "dev")
}

func fallbackLauncherLogDir(root string) string {
	return filepath.Join(root, ".runtime", "logs")
}

func currentLauncherLog(root string) string {
	path := filepath.Join(launcherLogDir(root), "supervisor.log")
	fallback := filepath.Join(fallbackLauncherLogDir(root), "supervisor.log")
	primaryInfo, primaryErr := os.Stat(path)
	fallbackInfo, fallbackErr := os.Stat(fallback)
	if fallbackErr == nil && (primaryErr != nil || fallbackInfo.ModTime().After(primaryInfo.ModTime())) {
		return fallback
	}
	return path
}

var pythonLogPrefix = regexp.MustCompile(`^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2},\d{3}\s+(DEBUG|INFO|WARNING|WARNI|ERROR|CRITICAL)\s+\S+\s+`)

func (l *logHub) logImportant(source, message string) {
	if prefix := pythonLogPrefix.FindStringSubmatch(message); len(prefix) > 1 {
		message = strings.TrimPrefix(message, prefix[0])
		switch prefix[1] {
		case "WARNING", "WARNI":
			message = "警告 · " + message
		case "ERROR", "CRITICAL":
			message = "错误 · " + message
		}
	}
	message = strings.TrimSpace(message)
	if message == "" {
		return
	}
	now := time.Now()
	l.flushRepeatedLogs(now, false)
	lower := strings.ToLower(message)
	isFailure := strings.Contains(lower, "error") || strings.Contains(lower, "failed") || strings.Contains(lower, "warning") || strings.Contains(message, "失败") || strings.Contains(message, "异常") || strings.Contains(message, "警告") || strings.Contains(message, "错误")
	if isFailure {
		key := source + "\x00" + message
		if previous := l.repeats[key]; previous != nil {
			previous.count++
			return
		}
		if l.repeats == nil {
			l.repeats = make(map[string]*repeatedLog)
		}
		if len(l.repeats) < 128 {
			l.repeats[key] = &repeatedLog{source: source, message: message, since: now}
		}
	}
	l.writeLine(source, message)
}

func (l *logHub) flushRepeatedLogs(now time.Time, all bool) {
	for key, entry := range l.repeats {
		if !all && now.Sub(entry.since) < 15*time.Second {
			continue
		}
		if entry.count > 0 {
			l.writeLine(entry.source, fmt.Sprintf("同一问题又出现 %d 次 · %s", entry.count, entry.message))
		}
		delete(l.repeats, key)
	}
}

func (l *logHub) writeLine(source, message string) {
	labels := map[string]string{"launcher": "启动器", "setup": "依赖", "build": "构建", "backend": "后端", "electron": "桌面端", "renderer": "界面", "mcp": "MCP"}
	if label := labels[source]; label != "" {
		source = label
	}
	line := fmt.Sprintf("[%s] [%s] %s", time.Now().Format("15:04:05"), source, message)
	fmt.Println(line)
	if l.file == nil {
		return
	}
	if _, err := l.file.WriteString(line + "\n"); err != nil && !l.fileErr {
		l.fileErr = true
		fmt.Fprintf(os.Stderr, "[日志] 写入失败，详细原因 %v\n", err)
	}
}
