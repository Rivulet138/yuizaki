//go:build windows

package main

import (
	"fmt"
	"os/exec"
	"strings"
)

func installWindowsShortcut(install bool, root, executable string) error {
	// Give the checkout its own entry point without running a binary from it.
	// Use shell folders so redirected desktops and Start menus also work.
	ps := "$ErrorActionPreference='Stop';" +
		"$ws=New-Object -ComObject WScript.Shell;" +
		"$dirs=@('" + powershellQuote(root) + "',$ws.SpecialFolders.Item('Desktop'),$ws.SpecialFolders.Item('Programs'));" +
		"foreach($dir in $dirs){" +
		"if(-not $dir){throw 'Cannot resolve Desktop or Start menu folder'};" +
		"$path=Join-Path $dir 'Yuizaki Source.lnk';"
	if !install {
		ps += "if(Test-Path -LiteralPath $path -PathType Leaf){Remove-Item -LiteralPath $path};"
	} else {
		ps += "New-Item -ItemType Directory -Force -Path $dir | Out-Null;" +
			"$s=$ws.CreateShortcut($path);" +
			"$s.TargetPath='" + powershellQuote(executable) + "';" +
			"$s.WorkingDirectory='" + powershellQuote(root) + "';" +
			"$s.Arguments='start --pause-on-error';$s.Save();"
	}
	if output, err := exec.Command("powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps+"}").CombinedOutput(); err != nil {
		return fmt.Errorf("update Yuizaki Source shortcuts: %w: %s", err, strings.TrimSpace(string(output)))
	}
	if install {
		fmt.Println("[OK] Yuizaki Source shortcuts installed")
	} else {
		fmt.Println("[OK] Yuizaki Source shortcuts removed")
	}
	return nil
}

func powershellQuote(value string) string {
	return strings.ReplaceAll(value, "'", "''")
}

func installLinuxDesktopEntry(_ bool, _, _ string) error {
	return fmt.Errorf("Linux desktop entry helper is unavailable on Windows")
}
