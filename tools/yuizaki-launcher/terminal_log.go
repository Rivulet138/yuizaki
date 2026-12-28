package main

import (
	"fmt"
	"os"
	"path/filepath"
	"time"
)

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

var serviceLabels = map[string]string{
	"launcher": "启动器", "setup": "环境", "build": "构建", "backend": "对话服务",
	"electron": "桌面服务", "renderer": "界面", "mcp": "MCP", "migration-bootstrap": "数据库",
}

func (l *logHub) writeLog(source, message string, visible bool) {
	now := time.Now().Format("15:04:05")
	if visible && l.terminal != nil {
		fmt.Fprintf(l.terminal, "[%s] %s\n", now, firstNonEmptyLine(message))
	}
	if l.file == nil {
		return
	}
	if label := serviceLabels[source]; label != "" {
		source = label
	}
	line := fmt.Sprintf("[%s] [%s] %s", now, source, message)
	if _, err := l.file.WriteString(line + "\n"); err != nil && !l.fileErr {
		l.fileErr = true
		fmt.Fprintf(os.Stderr, "[日志] 写入失败，详细原因 %v\n", err)
	}
}
