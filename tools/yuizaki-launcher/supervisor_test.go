package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestStartMCPDoesNotWaitForReadiness(t *testing.T) {
	if _, err := exec.LookPath(nodeExecutable()); err != nil {
		t.Skip("Node.js is unavailable")
	}
	var ready atomic.Bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if !ready.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
	}))
	defer server.Close()

	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "server.mjs"), []byte("setInterval(() => {}, 1000)\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	runner := &commandRunner{cfg: &launcherConfig{
		mcpURL: server.URL, nodeMCPDir: dir, stateDir: dir,
		statePath: filepath.Join(dir, "supervisor.json"), logger: &logHub{}, env: envMap(),
	}}
	defer runner.StopAll()
	started, err := runner.startMCP(ctx)
	if err != nil || !started {
		t.Fatalf("startMCP = %v, %v", started, err)
	}
	ready.Store(true)
	if err := runner.waitHTTP(ctx, "mcp", server.URL+"/health", nil, time.Second); err != nil {
		t.Fatal(err)
	}
}

func TestRunReadinessChecksRunsIndependentWaitsInParallel(t *testing.T) {
	started := make(chan struct{}, 2)
	start := time.Now()
	results := runReadinessChecks(context.Background(),
		readinessCheck{name: "backend", wait: func(context.Context) error {
			started <- struct{}{}
			time.Sleep(180 * time.Millisecond)
			return nil
		}},
		readinessCheck{name: "mcp", wait: func(context.Context) error {
			started <- struct{}{}
			time.Sleep(180 * time.Millisecond)
			return nil
		}},
	)
	elapsed := time.Since(start)
	if len(started) != 2 {
		t.Fatalf("started %d readiness checks, want 2", len(started))
	}
	if results["backend"] != nil || results["mcp"] != nil {
		t.Fatalf("readiness results = %#v, want both nil", results)
	}
	if elapsed >= 320*time.Millisecond {
		t.Fatalf("independent readiness checks took %s, want parallel execution", elapsed)
	}
	t.Logf("parallel readiness checks took %s", elapsed)
}
