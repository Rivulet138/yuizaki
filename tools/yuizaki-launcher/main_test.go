package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestParseActionKeepsStartFlags(t *testing.T) {
	action, args := parseAction([]string{"--check", "--no-install"})
	if action != actionStart || len(args) != 2 || args[0] != "--check" {
		t.Fatalf("unexpected default action: %s %#v", action, args)
	}
	action, args = parseAction([]string{"status"})
	if action != actionStatus || len(args) != 0 {
		t.Fatalf("unexpected status action: %s %#v", action, args)
	}
}

func TestLauncherHelpDoesNotRequireCheckout(t *testing.T) {
	for _, args := range [][]string{{"--help"}, {"start", "--help"}, {"setup", "--help"}, {"help"}} {
		var output bytes.Buffer
		if code := runLauncher(args, &output, &output); code != 0 {
			t.Fatalf("help %v returned %d: %s", args, code, output.String())
		}
		for _, text := range []string{"Usage:", "setup", "logs", "check", "smoke", "electron-ui", "pause-on-error"} {
			if !strings.Contains(output.String(), text) {
				t.Errorf("help %v missing %q", args, text)
			}
		}
	}
}

func TestLauncherRejectsUnexpectedArgumentsBeforeStarting(t *testing.T) {
	for _, args := range [][]string{{"stats"}, {"start", "unexpected"}, {"setup", "unexpected"}, {"logs", "unexpected"}} {
		var output bytes.Buffer
		if code := runLauncher(args, &output, &output); code != 2 || !strings.Contains(output.String(), "unexpected") && !strings.Contains(output.String(), "stats") {
			t.Fatalf("invalid arguments %v returned %d: %s", args, code, output.String())
		}
	}
}

func TestStartOptionsKeepExistingModeAndTogglePrecedence(t *testing.T) {
	var output bytes.Buffer
	defaults := launcherConfig{}
	if err := parseStartOptions(&defaults, nil, &output); err != nil || !defaults.browserOnly {
		t.Fatalf("no-argument start must default to browser mode: %v", err)
	}
	cfg := launcherConfig{autoInstall: true, noQdrant: true}
	args := []string{"--electron-ui", "--browser-only", "--with-mcp", "--no-mcp", "--dev-renderer", "--no-dev-renderer", "--with-qdrant", "--no-install", "--pause-on-error"}
	if err := parseStartOptions(&cfg, args, &output); err != nil {
		t.Fatal(err)
	}
	if cfg.browserOnly || cfg.withMCP || cfg.devRenderer || cfg.noQdrant || cfg.autoInstall || !cfg.pauseOnError {
		t.Fatalf("unexpected option combination: %+v", cfg)
	}
}

func TestUpdateDotEnvPreservesCommentsAndUpdatesKeys(t *testing.T) {
	path := filepath.Join(t.TempDir(), ".env")
	if err := os.WriteFile(path, []byte("# keep\nLLM_MODEL=old\nOTHER=value\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := updateDotEnv(path, map[string]string{"LLM_MODEL": "new-model", "LLM_API_KEY": "secret"}); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	content := string(data)
	if !strings.Contains(content, "# keep") || !strings.Contains(content, "LLM_MODEL=new-model") || !strings.Contains(content, "LLM_API_KEY=secret") {
		t.Fatalf("unexpected .env content: %s", content)
	}
}

func TestSupervisorStateRoundTrip(t *testing.T) {
	path := filepath.Join(t.TempDir(), "supervisor.json")
	original := supervisorState{PID: 42, RootDir: "root", Services: map[string]int{"backend": 99}}
	data, err := json.Marshal(original)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
	loaded, err := readSupervisorState(path)
	if err != nil || loaded.PID != 42 || loaded.Services["backend"] != 99 {
		t.Fatalf("unexpected state: %#v (%v)", loaded, err)
	}
}

func TestBuildRequired(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	output := filepath.Join(root, "dist", "main", "index.js")
	source := filepath.Join(root, "src", "main", "index.ts")
	mustWriteFile(t, output)
	mustWriteFile(t, source)

	base := time.Now().Add(-time.Minute)
	mustChtimes(t, source, base)
	mustChtimes(t, output, base.Add(time.Second))
	if buildRequired(output, []string{filepath.Join(root, "src")}) {
		t.Fatal("expected current build output to be reused")
	}

	mustChtimes(t, source, base.Add(2*time.Second))
	if !buildRequired(output, []string{filepath.Join(root, "src")}) {
		t.Fatal("expected newer source to require a rebuild")
	}
}

func TestQdrantAutoStartDefaultsToMemoryBackend(t *testing.T) {
	if qdrantAutoStartEnabled(map[string]string{"MEMORY_BACKEND": "sqlite"}) {
		t.Fatal("sqlite memory must not auto-start Qdrant")
	}
	if !qdrantAutoStartEnabled(map[string]string{"MEMORY_BACKEND": "qdrant"}) {
		t.Fatal("qdrant memory backend should opt into Qdrant auto-start")
	}
	if qdrantAutoStartEnabled(map[string]string{"MEMORY_BACKEND": "qdrant", "QDRANT_AUTO_START": "0"}) {
		t.Fatal("explicit QDRANT_AUTO_START=0 must disable auto-start")
	}
}

func TestMCPIsOptionalByDefault(t *testing.T) {
	if mcpEnabled(map[string]string{}) {
		t.Fatal("the launcher must start MCP by default")
	}
	if !mcpEnabled(map[string]string{"YUIZAKI_WITH_MCP": "1"}) {
		t.Fatal("YUIZAKI_WITH_MCP=1 must opt into MCP startup")
	}
	if mcpEnabled(map[string]string{"YUIZAKI_WITH_MCP": "0"}) {
		t.Fatal("YUIZAKI_WITH_MCP=0 must disable MCP startup")
	}
}

func TestPetReadyRequiresSuccessfulReadyState(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name       string
		statusCode int
		body       string
		want       bool
	}{
		{name: "ready", statusCode: http.StatusOK, body: `{"ready":true}`, want: true},
		{name: "not ready", statusCode: http.StatusOK, body: `{"ready":false}`},
		{name: "invalid response", statusCode: http.StatusOK, body: `not-json`},
		{name: "request failed", statusCode: http.StatusServiceUnavailable, body: `{"ready":true}`},
	}

	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(test.statusCode)
				_, _ = w.Write([]byte(test.body))
			}))
			defer server.Close()

			runner := &commandRunner{}
			if got := runner.petReady(context.Background(), server.URL, nil, time.Second); got != test.want {
				t.Fatalf("petReady() = %v, want %v", got, test.want)
			}
		})
	}
}

func TestBackendIdentityMatchesAllFields(t *testing.T) {
	t.Parallel()
	cfg := &launcherConfig{runtimeService: "yuizaki-python-backend", runtimeVersion: "dev", runtimeInstance: "instance-a", runtimeGeneration: "42", runtimeNonce: "nonce-a"}
	runner := &commandRunner{cfg: cfg}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if req.URL.Path != "/api/ping" {
			t.Fatalf("unexpected path: %s", req.URL.Path)
		}
		_, _ = w.Write([]byte(`{"ok":true,"runtime":{"service":"yuizaki-python-backend","version":"dev","instance_id":"instance-a","generation":"42","startup_nonce":"nonce-a"}}`))
	}))
	defer server.Close()
	if !runner.backendIdentityMatches(context.Background(), server.URL+"/api/ping") {
		t.Fatal("matching runtime identity should be accepted")
	}
	cfg.runtimeNonce = "stale"
	if runner.backendIdentityMatches(context.Background(), server.URL+"/api/ping") {
		t.Fatal("stale startup nonce must be rejected")
	}
}

func TestBackendIdentityMissingFailsClosed(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))
	defer server.Close()
	runner := &commandRunner{cfg: &launcherConfig{runtimeService: "service", runtimeVersion: "dev", runtimeInstance: "id", runtimeGeneration: "1", runtimeNonce: "nonce"}}
	if runner.backendIdentityMatches(context.Background(), server.URL+"/api/ping") {
		t.Fatal("missing identity must fail closed")
	}
}

func TestBuildRequiredWhenOutputIsMissing(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	if !buildRequired(filepath.Join(root, "dist", "main", "index.js"), []string{filepath.Join(root, "src")}) {
		t.Fatal("expected a missing output to require a rebuild")
	}
}

func TestDependencyStatStampIncludesInstalledPackageMetadata(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	sitePackages := filepath.Join(root, "site-packages")
	metadata := filepath.Join(sitePackages, "demo-1.0.dist-info", "METADATA")
	mustWriteFile(t, metadata)
	first, err := dependencyStatStamp(sitePackages)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(metadata, []byte("changed"), 0o644); err != nil {
		t.Fatal(err)
	}
	mustChtimes(t, metadata, time.Now().Add(time.Minute))
	second, err := dependencyStatStamp(sitePackages)
	if err != nil {
		t.Fatal(err)
	}
	if first == second {
		t.Fatal("expected installed package metadata changes to invalidate the dependency stamp")
	}
}

func TestBuildFingerprintChangesWithContent(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	input := filepath.Join(root, "src", "main", "index.ts")
	mustWriteFile(t, input)
	first, err := buildFingerprint([]string{filepath.Join(root, "src")})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(input, []byte("changed"), 0o644); err != nil {
		t.Fatal(err)
	}
	second, err := buildFingerprint([]string{filepath.Join(root, "src")})
	if err != nil {
		t.Fatal(err)
	}
	if first == second {
		t.Fatal("expected content changes to invalidate the build fingerprint")
	}
}

func TestBuildStateRoundTripAndReplacement(t *testing.T) {
	t.Parallel()

	statePath := filepath.Join(t.TempDir(), "dist", ".launcher-main-build.json")
	if err := writeBuildState(statePath, "input-first", "output-first"); err != nil {
		t.Fatal(err)
	}
	if !buildStateMatches(statePath, "input-first", "output-first") {
		t.Fatal("expected the persisted build state to match")
	}
	if err := writeBuildState(statePath, "input-second", "output-second"); err != nil {
		t.Fatal(err)
	}
	if !buildStateMatches(statePath, "input-second", "output-second") ||
		buildStateMatches(statePath, "input-first", "output-first") {
		t.Fatal("expected the build state to be replaced")
	}
}

func TestBuildIsCurrentRejectsMissingOrModifiedOutputs(t *testing.T) {
	t.Parallel()

	root := t.TempDir()
	input := filepath.Join(root, "src", "main", "index.ts")
	entry := filepath.Join(root, "dist", "main", "index.js")
	preload := filepath.Join(root, "dist", "preload", "index.js")
	statePath := filepath.Join(root, "dist", ".launcher-main-build.json")
	inputs := []string{filepath.Join(root, "src")}
	outputs := []string{filepath.Join(root, "dist", "main"), filepath.Join(root, "dist", "preload")}
	mustWriteFile(t, input)
	mustWriteFile(t, entry)
	mustWriteFile(t, preload)

	base := time.Now().Add(-time.Minute)
	mustChtimes(t, input, base)
	mustChtimes(t, entry, base.Add(time.Second))
	inputFingerprint, err := buildFingerprint(inputs)
	if err != nil {
		t.Fatal(err)
	}
	outputFingerprint, err := buildFingerprint(outputs)
	if err != nil {
		t.Fatal(err)
	}
	if err := writeBuildState(statePath, inputFingerprint, outputFingerprint); err != nil {
		t.Fatal(err)
	}
	if !buildIsCurrent(entry, statePath, inputs, outputs) {
		t.Fatal("expected an intact output tree to be current")
	}

	if err := os.Remove(preload); err != nil {
		t.Fatal(err)
	}
	if buildIsCurrent(entry, statePath, inputs, outputs) {
		t.Fatal("expected a missing non-entry output to require a rebuild")
	}

	if err := os.WriteFile(preload, []byte("modified"), 0o644); err != nil {
		t.Fatal(err)
	}
	if buildIsCurrent(entry, statePath, inputs, outputs) {
		t.Fatal("expected modified output content to require a rebuild")
	}
}

func mustWriteFile(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("test"), 0o644); err != nil {
		t.Fatal(err)
	}
}

func mustChtimes(t *testing.T, path string, timestamp time.Time) {
	t.Helper()
	if err := os.Chtimes(path, timestamp, timestamp); err != nil {
		t.Fatal(err)
	}
}

func TestMCPVaultNamespaceIsStableAndBounded(t *testing.T) {
	first := mcpVaultNamespace(`E:\yuizaki`, "")
	second := mcpVaultNamespace(`E:\yuizaki`, "")
	if first != second {
		t.Fatalf("namespace must be stable: %q != %q", first, second)
	}
	if len(first) != 32 {
		t.Fatalf("namespace must be 32 hex characters, got %d", len(first))
	}
	for _, char := range first {
		if !strings.ContainsRune("0123456789abcdef", char) {
			t.Fatalf("namespace must be lowercase hex, got %q", first)
		}
	}
	custom := mcpVaultNamespace(`E:\yuizaki`, filepath.Join(`E:\yuizaki`, "custom-data"))
	if custom == first {
		t.Fatal("configured data directory must derive a separate namespace")
	}
}

func TestRefreshURLsSharesTheMCPVaultCoordinates(t *testing.T) {
	cfg := &launcherConfig{
		env:          map[string]string{},
		serverHost:   "127.0.0.1",
		serverPort:   "8001",
		controlPort:  "38945",
		rendererPort: "5173",
		mcpPort:      "7777",
	}
	cfg.refreshURLs()
	if got := cfg.env["YUIZAKI_MCP_VAULT_URL"]; got != "http://127.0.0.1:38945/api/internal/mcp-config-vault" {
		t.Fatalf("unexpected vault url: %q", got)
	}

	// A fallback control port must move the vault url with it.
	cfg.controlPort = "38946"
	cfg.refreshURLs()
	if got := cfg.env["YUIZAKI_MCP_VAULT_URL"]; got != "http://127.0.0.1:38946/api/internal/mcp-config-vault" {
		t.Fatalf("vault url did not follow the selected port: %q", got)
	}
}

func TestPinnedMCPVaultURLIsNotOverwritten(t *testing.T) {
	cfg := &launcherConfig{
		env:               map[string]string{"YUIZAKI_MCP_VAULT_URL": "http://127.0.0.1:9999/custom"},
		serverHost:        "127.0.0.1",
		serverPort:        "8001",
		controlPort:       "38945",
		rendererPort:      "5173",
		mcpPort:           "7777",
		mcpVaultURLPinned: true,
	}
	cfg.refreshURLs()
	if got := cfg.env["YUIZAKI_MCP_VAULT_URL"]; got != "http://127.0.0.1:9999/custom" {
		t.Fatalf("pinned vault url was overwritten: %q", got)
	}
}
