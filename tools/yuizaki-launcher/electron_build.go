package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
)

type electronBuildState struct {
	InputFingerprint  string `json:"inputFingerprint"`
	OutputFingerprint string `json:"outputFingerprint"`
	InputStatStamp    string `json:"inputStatStamp,omitempty"`
	OutputStatStamp   string `json:"outputStatStamp,omitempty"`
}

func (r *commandRunner) buildElectron(ctx context.Context) error {
	outputPath := filepath.Join(r.cfg.electronDir, "dist", "main", "index.js")
	outputs := []string{filepath.Join(r.cfg.electronDir, "dist", "main"), filepath.Join(r.cfg.electronDir, "dist", "preload"), filepath.Join(r.cfg.electronDir, "dist", "shared")}
	if !r.cfg.devRenderer {
		outputs = append(outputs, filepath.Join(r.cfg.electronDir, "dist", "renderer"))
	}
	statePath := filepath.Join(r.cfg.electronDir, "dist", ".launcher-build.json")
	inputs := []string{
		filepath.Join(r.cfg.electronDir, "src"),
		filepath.Join(r.cfg.electronDir, "package.json"),
		filepath.Join(r.cfg.electronDir, "package-lock.json"),
		filepath.Join(r.cfg.electronDir, "tsconfig.json"),
		filepath.Join(r.cfg.electronDir, "vite.config.mts"),
		filepath.Join(r.cfg.electronDir, "postcss.config.cjs"),
		filepath.Join(r.cfg.electronDir, "tailwind.config.js"),
	}
	if buildIsCurrent(outputPath, statePath, inputs, outputs) {
		return nil
	}

	script := "build:electron"
	if !r.cfg.devRenderer {
		script = "build"
	}
	r.cfg.logger.Detail("build", "正在重新构建界面")
	if err := r.runNpm(ctx, "build", script); err != nil {
		return err
	}
	r.cfg.logger.Detail("build", "界面构建完成")
	inputFingerprint, inputErr := buildFingerprint(inputs)
	outputFingerprint, outputErr := buildFingerprint(outputs)
	inputStatStamp, inputStatErr := buildStatStamp(inputs)
	outputStatStamp, outputStatErr := buildStatStamp(outputs)
	if inputErr == nil && outputErr == nil {
		if err := writeBuildStateWithStamps(statePath, inputFingerprint, outputFingerprint, inputStatStamp, outputStatStamp); err != nil {
			r.cfg.logger.Log("build", "构建状态保存失败 · "+err.Error())
		}
	} else if inputStatErr != nil || outputStatErr != nil {
		r.cfg.logger.Log("build", "构建状态保存失败 · unable to fingerprint build inputs or outputs")
	}
	return nil
}

func buildIsCurrent(outputPath, statePath string, inputs, outputs []string) bool {
	if buildRequired(outputPath, inputs) || !outputTreeExists(outputs) {
		return false
	}

	stateContent, err := os.ReadFile(statePath)
	if err == nil {
		var state electronBuildState
		if json.Unmarshal(stateContent, &state) == nil && state.InputStatStamp != "" && state.OutputStatStamp != "" {
			inputStamp, inputErr := buildStatStamp(inputs)
			outputStamp, outputErr := buildStatStamp(outputs)
			return inputErr == nil && outputErr == nil &&
				state.InputStatStamp == inputStamp && state.OutputStatStamp == outputStamp
		}
	}

	// Older launcher state files only contain content hashes. Validate them once
	// and upgrade the state so later launches only inspect metadata.
	inputFingerprint, inputErr := buildFingerprint(inputs)
	outputFingerprint, outputErr := buildFingerprint(outputs)
	if inputErr != nil || outputErr != nil || !buildStateMatches(statePath, inputFingerprint, outputFingerprint) {
		return false
	}
	inputStamp, inputStampErr := buildStatStamp(inputs)
	outputStamp, outputStampErr := buildStatStamp(outputs)
	if inputStampErr == nil && outputStampErr == nil {
		_ = writeBuildStateWithStamps(statePath, inputFingerprint, outputFingerprint, inputStamp, outputStamp)
	}
	return true
}

func outputTreeExists(outputs []string) bool {
	for _, output := range outputs {
		info, err := os.Stat(output)
		if err != nil || !info.IsDir() {
			return false
		}
	}
	return true
}

func buildStatStamp(paths []string) (string, error) {
	files := make([]string, 0)
	for _, root := range paths {
		err := filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if !entry.IsDir() {
				files = append(files, path)
			}
			return nil
		})
		if err != nil {
			return "", err
		}
	}
	sort.Strings(files)
	hash := sha256.New()
	for _, path := range files {
		info, err := os.Stat(path)
		if err != nil {
			return "", err
		}
		_, _ = fmt.Fprintf(hash, "%s\x00%d\x00%d\x00", filepath.ToSlash(path), info.Size(), info.ModTime().UnixNano())
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func buildRequired(outputPath string, inputs []string) bool {
	outputInfo, err := os.Stat(outputPath)
	if err != nil {
		return true
	}
	for _, input := range inputs {
		err := filepath.WalkDir(input, func(_ string, entry os.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if entry.IsDir() {
				return nil
			}
			info, infoErr := entry.Info()
			if infoErr != nil {
				return infoErr
			}
			if !info.ModTime().Before(outputInfo.ModTime()) {
				return errors.New("build input is newer than output")
			}
			return nil
		})
		if err != nil {
			return true
		}
	}
	return false
}

func buildFingerprint(inputs []string) (string, error) {
	files := make([]string, 0)
	for _, input := range inputs {
		err := filepath.WalkDir(input, func(path string, entry os.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if !entry.IsDir() {
				files = append(files, path)
			}
			return nil
		})
		if err != nil {
			return "", err
		}
	}
	sort.Strings(files)
	hash := sha256.New()
	for _, path := range files {
		content, err := os.ReadFile(path)
		if err != nil {
			return "", err
		}
		_, _ = io.WriteString(hash, filepath.ToSlash(path))
		_, _ = hash.Write([]byte{0})
		_, _ = hash.Write(content)
		_, _ = hash.Write([]byte{0})
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func buildStateMatches(statePath, inputFingerprint, outputFingerprint string) bool {
	content, err := os.ReadFile(statePath)
	if err != nil {
		return false
	}
	var state electronBuildState
	return json.Unmarshal(content, &state) == nil &&
		state.InputFingerprint == inputFingerprint &&
		state.OutputFingerprint == outputFingerprint
}

func writeBuildState(statePath, inputFingerprint, outputFingerprint string) error {
	return writeBuildStateWithStamps(statePath, inputFingerprint, outputFingerprint, "", "")
}

func writeBuildStateWithStamps(statePath, inputFingerprint, outputFingerprint, inputStatStamp, outputStatStamp string) error {
	content, err := json.Marshal(electronBuildState{
		InputFingerprint:  inputFingerprint,
		OutputFingerprint: outputFingerprint,
		InputStatStamp:    inputStatStamp,
		OutputStatStamp:   outputStatStamp,
	})
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(statePath), 0o755); err != nil {
		return err
	}
	temporaryPath := statePath + ".tmp"
	if err := os.WriteFile(temporaryPath, append(content, '\n'), 0o644); err != nil {
		return err
	}
	if err := os.Remove(statePath); err != nil && !os.IsNotExist(err) {
		return err
	}
	return os.Rename(temporaryPath, statePath)
}
