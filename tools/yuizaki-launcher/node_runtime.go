package main

import (
	"archive/tar"
	"archive/zip"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

const bundledNodeVersion = "24.22.3"
const supportedNodeRange = "^22.22.2 || ^24.15.0 || >=26.0.0"

// Official https://nodejs.org/dist/v24.22.3/SHASUMS256.txt.
var nodeArchiveChecksums = map[string]string{
	"win-x64.zip":         "e612af99f626ab415ea225af6bce5c971feb448cb5cae250bb1c3fa50c5f7d9f",
	"win-arm64.zip":       "b3cc74a295b39d4f273271e96f58c06dd2b35757ca12abec64c7d0598b434f14",
	"linux-x64.tar.gz":    "061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2",
	"linux-arm64.tar.gz":  "261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8",
	"darwin-x64.tar.gz":   "977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7",
	"darwin-arm64.tar.gz": "ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd",
}

func nodeRuntimeBin(directory string) string {
	if runtime.GOOS == "windows" {
		return directory
	}
	return filepath.Join(directory, "bin")
}

func compatibleNode(ctx context.Context, executable, binDir string) bool {
	versionCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(versionCtx, executable, "--version")
	configureChildProcess(cmd)
	output, err := cmd.Output()
	if err != nil || !supportedNodeVersion(string(output)) {
		return false
	}
	npm := "npm"
	if runtime.GOOS == "windows" {
		npm = "npm.cmd"
	}
	info, err := os.Stat(filepath.Join(binDir, npm))
	return err == nil && !info.IsDir()
}

func supportedNodeVersion(version string) bool {
	parts := strings.Split(strings.TrimPrefix(strings.TrimSpace(version), "v"), ".")
	if len(parts) != 3 {
		return false
	}
	major, majorErr := strconv.Atoi(parts[0])
	minor, minorErr := strconv.Atoi(parts[1])
	patch, patchErr := strconv.Atoi(parts[2])
	if majorErr != nil || minorErr != nil || patchErr != nil || minor < 0 || patch < 0 {
		return false
	}
	return major == 22 && (minor > 22 || minor == 22 && patch >= 2) ||
		major == 24 && minor >= 15 || major >= 26
}

func (r *commandRunner) useNodeRuntime(binDir string) error {
	value := binDir + string(os.PathListSeparator) + os.Getenv("PATH")
	if err := os.Setenv("PATH", value); err != nil {
		return err
	}
	// Windows environment keys are case-insensitive, but Go map keys are not.
	for key := range r.cfg.env {
		if key == "PATH" || runtime.GOOS == "windows" && strings.EqualFold(key, "PATH") {
			delete(r.cfg.env, key)
		}
	}
	r.cfg.env["PATH"] = value
	return nil
}

func (r *commandRunner) ensureNodeRuntime(ctx context.Context) error {
	directory := filepath.Join(r.cfg.rootDir, "tools", "yuizaki-launcher", ".node-runtime")
	binDir := nodeRuntimeBin(directory)
	if compatibleNode(ctx, filepath.Join(binDir, nodeExecutable()), binDir) {
		return r.useNodeRuntime(binDir)
	}
	if executable, err := exec.LookPath(nodeExecutable()); err == nil && compatibleNode(ctx, executable, filepath.Dir(executable)) {
		return nil
	}
	if !r.cfg.autoInstall || r.cfg.checkOnly {
		return fmt.Errorf("Node.js %s with npm is required; start without --no-install or --check to prepare Node.js automatically", supportedNodeRange)
	}
	installationLock, err := lockNodeInstallation(ctx, directory)
	if err != nil {
		return err
	}
	defer installationLock.Close()
	// A launcher that held the lock may already have installed this runtime.
	if compatibleNode(ctx, filepath.Join(binDir, nodeExecutable()), binDir) {
		return r.useNodeRuntime(binDir)
	}
	platform := runtime.GOOS
	if platform == "windows" {
		platform = "win"
	}
	architecture := runtime.GOARCH
	if architecture == "amd64" {
		architecture = "x64"
	}
	suffix := platform + "-" + architecture + ".tar.gz"
	if platform == "win" {
		suffix = platform + "-" + architecture + ".zip"
	}
	checksum, supported := nodeArchiveChecksums[suffix]
	if !supported {
		return fmt.Errorf("automatic Node.js installation is unavailable for %s/%s; install Node.js %s with npm", runtime.GOOS, runtime.GOARCH, supportedNodeRange)
	}
	r.cfg.logger.Log("setup", "Preparing Node.js "+bundledNodeVersion+"...")
	parent := filepath.Dir(directory)
	staging, err := os.MkdirTemp(parent, ".node-install-")
	if err != nil {
		return err
	}
	cleanupStaging := true
	defer func() {
		if cleanupStaging {
			_ = os.RemoveAll(staging)
		}
	}()
	archiveName := "node-v" + bundledNodeVersion + "-" + suffix
	archivePath := filepath.Join(staging, archiveName)
	if err := downloadNodeArchive(ctx, archivePath, archiveName, checksum); err != nil {
		return err
	}
	extracted := filepath.Join(staging, "node-v"+bundledNodeVersion+"-"+platform+"-"+architecture)
	if err := extractNodeArchive(archivePath, staging); err != nil {
		return fmt.Errorf("extract Node.js: %w", err)
	}
	preparedBin := nodeRuntimeBin(extracted)
	if !compatibleNode(ctx, filepath.Join(preparedBin, nodeExecutable()), preparedBin) {
		return fmt.Errorf("downloaded Node.js runtime could not start")
	}
	// Publish only a complete runtime and restore the old one if publication fails.
	if _, err := os.Stat(directory); err == nil {
		backup := filepath.Join(staging, "previous-runtime")
		if err := os.Rename(directory, backup); err != nil {
			return fmt.Errorf("replace incompatible Node.js runtime: %w", err)
		}
		if err := os.Rename(extracted, directory); err != nil {
			if restoreErr := os.Rename(backup, directory); restoreErr != nil {
				// Keep the recovery directory when rollback cannot finish.
				cleanupStaging = false
				return fmt.Errorf("publish Node.js: %w; restore runtime: %v", err, restoreErr)
			}
			return err
		}
	} else if err := os.Rename(extracted, directory); err != nil {
		return err
	}
	r.cfg.logger.Log("setup", "Node.js "+bundledNodeVersion+" ready")
	return r.useNodeRuntime(binDir)
}

func lockNodeInstallation(ctx context.Context, directory string) (net.Listener, error) {
	parent, err := filepath.EvalSymlinks(filepath.Dir(directory))
	if err != nil {
		return nil, fmt.Errorf("resolve Node.js installation directory: %w", err)
	}
	if runtime.GOOS == "windows" {
		parent = strings.ToLower(parent)
	}
	hash := sha256.Sum256([]byte(parent))
	port := 49152 + (int(hash[0])<<8|int(hash[1]))%16384
	address := net.JoinHostPort("127.0.0.1", strconv.Itoa(port))
	waitCtx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	ticker := time.NewTicker(500 * time.Millisecond)
	defer ticker.Stop()
	for {
		// The OS releases this mutex on both normal exit and process crashes.
		listener, listenErr := net.Listen("tcp4", address)
		if listenErr == nil {
			return listener, nil
		}
		select {
		case <-waitCtx.Done():
			return nil, fmt.Errorf("wait for Node.js installation lock: %w (%v)", waitCtx.Err(), listenErr)
		case <-ticker.C:
		}
	}
}

func downloadNodeArchive(ctx context.Context, destination, archiveName, checksum string) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://nodejs.org/dist/v"+bundledNodeVersion+"/"+archiveName, nil)
	if err != nil {
		return err
	}
	client := &http.Client{Timeout: 10 * time.Minute}
	response, err := client.Do(request)
	if err != nil {
		return fmt.Errorf("download Node.js: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("download Node.js: HTTP %d", response.StatusCode)
	}
	file, err := os.Create(destination)
	if err != nil {
		return err
	}
	hash := sha256.New()
	_, copyErr := io.Copy(io.MultiWriter(file, hash), response.Body)
	closeErr := file.Close()
	if copyErr != nil {
		return copyErr
	}
	if closeErr != nil {
		return closeErr
	}
	if hex.EncodeToString(hash.Sum(nil)) != checksum {
		return fmt.Errorf("Node.js archive SHA-256 verification failed")
	}
	return nil
}

func extractNodeArchive(archivePath, destination string) error {
	if strings.HasSuffix(archivePath, ".zip") {
		reader, err := zip.OpenReader(archivePath)
		if err != nil {
			return err
		}
		defer reader.Close()
		for _, entry := range reader.File {
			if entry.FileInfo().IsDir() {
				continue
			}
			source, err := entry.Open()
			if err != nil {
				return err
			}
			err = extractNodeFile(destination, entry.Name, entry.Mode(), source)
			source.Close()
			if err != nil {
				return err
			}
		}
		return nil
	}
	file, err := os.Open(archivePath)
	if err != nil {
		return err
	}
	defer file.Close()
	compressed, err := gzip.NewReader(file)
	if err != nil {
		return err
	}
	defer compressed.Close()
	reader := tar.NewReader(compressed)
	for {
		header, err := reader.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return err
		}
		if header.Typeflag == tar.TypeSymlink {
			target := filepath.Join(destination, filepath.FromSlash(header.Name))
			if !filepath.IsLocal(header.Name) || !filepath.IsLocal(filepath.Join(filepath.Dir(header.Name), header.Linkname)) {
				return fmt.Errorf("invalid Node.js archive symlink")
			}
			if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
				return err
			}
			if err := os.Symlink(header.Linkname, target); err != nil {
				return err
			}
		} else if header.Typeflag == tar.TypeReg {
			if err := extractNodeFile(destination, header.Name, os.FileMode(header.Mode), reader); err != nil {
				return err
			}
		}
	}
}

func extractNodeFile(destination, name string, mode os.FileMode, source io.Reader) error {
	if !filepath.IsLocal(name) {
		return fmt.Errorf("invalid Node.js archive path")
	}
	target := filepath.Join(destination, filepath.FromSlash(name))
	if err := os.MkdirAll(filepath.Dir(target), 0o755); err != nil {
		return err
	}
	file, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, mode.Perm())
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(file, source)
	closeErr := file.Close()
	if copyErr != nil {
		return copyErr
	}
	return closeErr
}
