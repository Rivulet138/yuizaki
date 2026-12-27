package main

import (
	"context"
	"fmt"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	action, remaining := parseAction(os.Args[1:])
	if action != actionStart {
		var err error
		switch action {
		case actionSetup:
			err = runSetup(remaining)
		case actionStop:
			err = runStop()
		case actionStatus:
			err = runStatus()
		case actionLogs:
			err = runLogs(remaining)
		case actionInstallDesktop:
			err = runDesktopShortcut(true)
		case actionRemoveDesktop:
			err = runDesktopShortcut(false)
		default:
			err = fmt.Errorf("unknown launcher command: %s", action)
		}
		if err != nil {
			fmt.Fprintf(os.Stderr, "[launcher] %v\n", err)
			os.Exit(1)
		}
		return
	}
	os.Args = append([]string{os.Args[0]}, remaining...)
	cfg, err := newConfig()
	if err != nil {
		fmt.Fprintf(os.Stderr, "[launcher] %v\n", err)
		os.Exit(1)
	}
	defer cfg.logger.Close()

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	runner := &commandRunner{cfg: cfg}
	go func() {
		<-ctx.Done()
		cfg.logger.Log("launcher", "正在关闭服务")
		runner.StopAll()
	}()

	if err := runner.Run(ctx); err != nil {
		cfg.logger.Log("launcher", "启动失败 · "+err.Error())
		runner.StopAll()
		os.Exit(1)
	}
}

func init() {
	// The supervised launcher is intentionally cross-platform. Platform-specific
	// process-group and shortcut behavior lives in build-tagged helpers.
}
