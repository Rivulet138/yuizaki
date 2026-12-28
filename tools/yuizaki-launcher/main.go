package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
)

func main() {
	os.Exit(runLauncher(os.Args[1:], os.Stdout, os.Stderr))
}

type launcherUsageError struct{ error }

func runLauncher(args []string, output, errorOutput io.Writer) int {
	action, remaining := parseAction(args)
	if len(remaining) == 1 && (remaining[0] == "--help" || remaining[0] == "-h") || len(args) == 1 && args[0] == "help" {
		_ = parseStartOptions(&launcherConfig{autoInstall: true}, []string{"--help"}, output)
		return 0
	}
	if action == actionStart && len(remaining) > 0 && !strings.HasPrefix(remaining[0], "-") {
		fmt.Fprintf(errorOutput, "[launcher] unexpected command or argument %q; use --help\n", remaining[0])
		return 2
	}
	if action != actionStart {
		if len(remaining) != 0 && !(action == actionLogs && len(remaining) == 1 && (remaining[0] == "-f" || remaining[0] == "--follow")) {
			fmt.Fprintf(errorOutput, "[launcher] unexpected %s argument %q; use --help\n", action, remaining[0])
			return 2
		}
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
			fmt.Fprintf(errorOutput, "[launcher] %v\n", err)
			return 1
		}
		return 0
	}
	pauseByDefault := runtime.GOOS == "windows" && len(args) == 0
	cfg, err := newConfig(remaining, errorOutput, pauseByDefault)
	if err != nil {
		var usageErr *launcherUsageError
		if errors.As(err, &usageErr) {
			fmt.Fprintf(errorOutput, "[launcher] %v; use --help\n", err)
			return 2
		}
		fmt.Fprintf(errorOutput, "[launcher] %v\n", err)
		pauseAfterFailure(pauseByDefault, errorOutput)
		return 1
	}
	defer cfg.logger.Close()
	cfg.logger.terminal = output

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	runner := &commandRunner{cfg: cfg}
	if err := runner.Run(ctx); err != nil {
		if ctx.Err() != nil {
			cfg.logger.Log("launcher", "已取消启动")
			runner.StopAll()
			return 0
		}
		cfg.logger.Log("launcher", "启动器无法继续 · "+err.Error())
		if cfg.logger.file != nil {
			fmt.Fprintln(errorOutput, "详细日志："+cfg.logger.file.Name())
		}
		runner.StopAll()
		pauseAfterFailure(cfg.pauseOnError, errorOutput)
		return 1
	}
	if ctx.Err() != nil {
		cfg.logger.Log("launcher", "正在关闭服务")
		runner.StopAll()
	}
	return 0
}

func pauseAfterFailure(enabled bool, output io.Writer) {
	if enabled && isInteractiveTerminal() {
		fmt.Fprintln(output, "按 Enter 关闭 / Press Enter to close.")
		_, _ = bufio.NewReader(os.Stdin).ReadString('\n')
	}
}
