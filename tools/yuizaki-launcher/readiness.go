package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"sort"
	"strings"
	"time"
)

type backendRuntimeIdentity struct {
	Service      string `json:"service"`
	Version      string `json:"version"`
	InstanceID   string `json:"instance_id"`
	Generation   string `json:"generation"`
	StartupNonce string `json:"startup_nonce"`
}

type backendPingResponse struct {
	Runtime *backendRuntimeIdentity `json:"runtime"`
}

func (r *commandRunner) selectControlAndRendererPorts(ctx context.Context) error {
	controlPort, status, err := r.selectPort(ctx, "control", r.cfg.controlPort, r.cfg.controlFallbacks)
	if err != nil {
		return err
	}
	if status == "blocked" {
		return fmt.Errorf("control ports are occupied; preferred=%s", r.cfg.controlPort)
	}
	r.cfg.controlPort = controlPort
	if r.cfg.devRenderer {
		rendererPort, rendererStatus, err := r.selectPort(ctx, "renderer", r.cfg.rendererPort, r.cfg.renderFallbacks)
		if err != nil {
			return err
		}
		if rendererStatus == "blocked" {
			return fmt.Errorf("renderer ports are occupied; preferred=%s", r.cfg.rendererPort)
		}
		r.cfg.rendererPort = rendererPort
	}
	r.cfg.refreshURLs()
	return nil
}

func (r *commandRunner) selectAndCheckBackend(ctx context.Context) (bool, error) {
	ports := append([]string{r.cfg.serverPort}, strings.Split(r.cfg.serverFallbacks, ",")...)
	seen := map[string]bool{}
	for _, port := range ports {
		port = strings.TrimSpace(port)
		if port == "" || seen[port] {
			continue
		}
		seen[port] = true
		url := fmt.Sprintf("http://%s:%s/api/ping", r.cfg.serverHost, port)
		if r.httpOK(ctx, url, nil, 2*time.Second) {
			if r.backendIdentityMatches(ctx, url) {
				r.cfg.serverPort = port
				r.cfg.refreshURLs()
				return true, nil
			}
			r.cfg.logger.Log("launcher", fmt.Sprintf("Backend port %s is occupied by an unowned or stale instance; skipping", port))
			continue
		}
		listener, err := net.Listen("tcp", net.JoinHostPort(r.cfg.serverHost, port))
		if err == nil {
			_ = listener.Close()
			r.cfg.serverPort = port
			r.cfg.refreshURLs()
			return false, nil
		}
	}
	return false, fmt.Errorf("backend ports are occupied or owned by another runtime; preferred=%s", r.cfg.serverPort)
}

func (r *commandRunner) backendIdentityMatches(ctx context.Context, url string) bool {
	reqCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return false
	}
	var payload backendPingResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil || payload.Runtime == nil {
		return false
	}
	identity := payload.Runtime
	return identity.Service == r.cfg.runtimeService && identity.Version == r.cfg.runtimeVersion &&
		identity.InstanceID == r.cfg.runtimeInstance && identity.Generation == r.cfg.runtimeGeneration &&
		identity.StartupNonce == r.cfg.runtimeNonce
}

func (r *commandRunner) selectPort(ctx context.Context, mode, preferred, fallbacks string) (string, string, error) {
	ports := append([]string{preferred}, strings.Split(fallbacks, ",")...)
	seen := map[string]bool{}
	for _, port := range ports {
		port = strings.TrimSpace(port)
		if port == "" || seen[port] {
			continue
		}
		seen[port] = true
		healthPath := "/api/ping"
		switch mode {
		case "control":
			healthPath = "/api/health"
		case "mcp":
			healthPath = "/health"
		case "renderer":
			healthPath = "/"
		}
		if r.httpOK(ctx, fmt.Sprintf("http://%s:%s%s", r.cfg.serverHost, port, healthPath), nil, 2*time.Second) {
			return port, "healthy", nil
		}
		listener, err := net.Listen("tcp", net.JoinHostPort(r.cfg.serverHost, port))
		if err == nil {
			_ = listener.Close()
			return port, "available", nil
		}
	}
	return "", "blocked", fmt.Errorf("all %s ports are occupied", mode)
}

func (r *commandRunner) verifyControlBackend(ctx context.Context) error {
	headers := r.authHeaders()
	return r.waitHTTP(ctx, "control-backend", r.cfg.controlURL+"/api/ping", headers, 45*time.Second)
}

func (r *commandRunner) smoke(ctx context.Context) error {
	headers := r.authHeaders()
	paths := []string{"/api/ping", "/health", "/api/readiness", "/api/companions", "/api/pet/state", "/api/pet/catalog"}
	for _, path := range paths {
		if path == "/api/readiness" {
			if err := r.checkReadiness(ctx, r.cfg.controlURL+path, headers); err != nil {
				return err
			}
			continue
		}
		if err := r.waitHTTP(ctx, "smoke", r.cfg.controlURL+path, headers, 30*time.Second); err != nil {
			return err
		}
	}
	return nil
}

func (r *commandRunner) checkReadiness(ctx context.Context, url string, headers map[string]string) error {
	requestCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(requestCtx, http.MethodGet, url, nil)
	if err != nil {
		return err
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("readiness request failed: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("readiness request returned HTTP %d", resp.StatusCode)
	}
	var result struct {
		Ready  *bool `json:"ready"`
		Checks map[string]struct {
			OK       bool   `json:"ok"`
			Required bool   `json:"required"`
			Message  string `json:"message"`
		} `json:"checks"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&result); err != nil {
		return fmt.Errorf("invalid readiness response: %w", err)
	}
	if result.Ready == nil {
		return errors.New("invalid readiness response: ready is missing")
	}
	if !*result.Ready {
		var failed []string
		for name, check := range result.Checks {
			if check.Required && !check.OK {
				failed = append(failed, fmt.Sprintf("%s: %s", name, check.Message))
			}
		}
		sort.Strings(failed)
		if len(failed) == 0 {
			return errors.New("required capabilities are not ready")
		}
		return fmt.Errorf("required capabilities are not ready: %s", strings.Join(failed, "; "))
	}
	return nil
}

func (r *commandRunner) waitPetReady(ctx context.Context, timeout time.Duration) error {
	url := r.cfg.controlURL + "/api/pet/state"
	headers := r.authHeaders()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if r.petReady(ctx, url, headers, 5*time.Second) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(1 * time.Second):
		}
	}
	return fmt.Errorf("desktop pet renderer did not become ready within %s", timeout)
}

func (r *commandRunner) petReady(ctx context.Context, url string, headers map[string]string, timeout time.Duration) bool {
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return false
	}
	var state struct {
		Ready bool `json:"ready"`
	}
	return json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&state) == nil && state.Ready
}

func (r *commandRunner) ensurePetVisible(ctx context.Context) error {
	headers := r.authHeaders()
	posts := []struct {
		path string
		body map[string]any
	}{
		{"/api/pet/visibility", map[string]any{"visible": true}},
		{"/api/pet/opacity", map[string]any{"opacity": 1}},
		{"/api/pet/scale", map[string]any{"scale": 0.32}},
		{"/api/pet/dock", map[string]any{}},
	}
	for _, post := range posts {
		if err := r.postJSON(ctx, r.cfg.controlURL+post.path, headers, post.body, 8*time.Second); err != nil {
			return err
		}
	}
	return nil
}

func (r *commandRunner) waitHTTP(ctx context.Context, name, url string, headers map[string]string, timeout time.Duration) error {
	serviceName := name
	if name == "control" || name == "control-backend" || name == "smoke" {
		serviceName = "electron"
	}
	var service *serviceProcess
	r.mu.Lock()
	for i := len(r.services) - 1; i >= 0; i-- {
		if r.services[i].name == serviceName {
			service = r.services[i]
			break
		}
	}
	r.mu.Unlock()
	var exited <-chan error
	if service != nil {
		exited = service.done
	}
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		select {
		case err := <-exited:
			return fmt.Errorf("%s exited before %s became ready: %v", serviceName, name, err)
		default:
		}
		if r.httpOK(ctx, url, headers, 5*time.Second) {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-exited:
			return fmt.Errorf("%s exited before %s became ready: %v", serviceName, name, err)
		case <-time.After(200 * time.Millisecond):
		}
	}
	return fmt.Errorf("%s did not respond within %s: %s", name, timeout, url)
}

func (r *commandRunner) httpOK(ctx context.Context, url string, headers map[string]string, timeout time.Duration) bool {
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	return resp.StatusCode >= 200 && resp.StatusCode < 300
}

func (r *commandRunner) postJSON(ctx context.Context, url string, headers map[string]string, body map[string]any, timeout time.Duration) error {
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, url, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("HTTP %d from %s", resp.StatusCode, url)
	}
	return nil
}

func (r *commandRunner) authHeaders() map[string]string {
	token := r.cfg.token
	return map[string]string{
		"Authorization":             "Bearer " + token,
		"x-yuizaki-backend-token":   token,
		"x-yuizaki-supervisor-mode": "1",
	}
}

func httpEndpointOK(url string) bool {
	client := http.Client{Timeout: 2 * time.Second}
	response, err := client.Get(url)
	if err != nil {
		return false
	}
	defer response.Body.Close()
	return response.StatusCode >= 200 && response.StatusCode < 300
}
