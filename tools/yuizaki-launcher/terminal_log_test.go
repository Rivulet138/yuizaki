package main

import (
	"bytes"
	"os"
	"strings"
	"testing"
)

func TestTerminalShowsProgressButKeepsServiceDetailsInFile(t *testing.T) {
	hub, err := newLogHub(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer hub.Close()
	var console bytes.Buffer
	hub.terminal = &console
	hub.Log("launcher", "[1/4] 正在检查环境与依赖")
	hub.Detail("electron", "[Pet] visible=false")
	hub.Detail("backend", "WARNING: Japanese tokenizer diagnostic")
	hub.Log("launcher", "已就绪")
	log, err := os.ReadFile(hub.file.Name())
	if err != nil {
		t.Fatal(err)
	}
	for _, visible := range []string{"[1/4] 正在检查环境与依赖", "已就绪"} {
		if !strings.Contains(console.String(), visible) || !strings.Contains(string(log), visible) {
			t.Errorf("missing progress in console or file: %s", visible)
		}
	}
	for _, detail := range []string{"[Pet] visible=false", "WARNING: Japanese tokenizer diagnostic"} {
		if strings.Contains(console.String(), detail) || !strings.Contains(string(log), detail) {
			t.Errorf("detail must only go to the log file: %s", detail)
		}
	}
}
