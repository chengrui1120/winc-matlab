//go:build windows

// Winc extracts the launcher into <plugin>/.winc-bin/. The JavaScript and
// MATLAB sources stay in the plugin directory, alongside plugin.json.
package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"syscall"
)

func main() {
	exe, err := os.Executable()
	if err != nil {
		fmt.Fprintln(os.Stderr, "winc-matlab: cannot locate launcher:", err)
		os.Exit(1)
	}
	root := filepath.Dir(filepath.Dir(exe))
	// The grid may bind shortcuts only while a Winc window has focus. With
	// this launcher in between, Node's parent is no longer the Winc process.
	cmd := exec.Command("node.exe", filepath.Join(root, "main.cjs"),
		"--winc-host-pid="+strconv.Itoa(os.Getppid()))
	cmd.Dir = root
	// Pass the original handles through unchanged. Winc owns the RPC stream.
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if err := cmd.Run(); err != nil {
		if exit, ok := err.(*exec.ExitError); ok {
			os.Exit(exit.ExitCode())
		}
		fmt.Fprintln(os.Stderr, "winc-matlab: cannot start Node.js. Check node.exe on PATH:", err)
		os.Exit(1)
	}
}
