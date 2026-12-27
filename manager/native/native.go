// Package native hands approved operations to the host operating system.
package native

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const appName = "Voice Call MCP"

func OpenBrowser(raw string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return errors.New("expected an HTTP or HTTPS dashboard address")
	}
	return openBrowser(u.String())
}

// ApplyUpdate hands a package already verified by the manager to the OS.
func ApplyUpdate(path string) error {
	return ApplySparkleUpdate(path, "")
}

// ApplySparkleUpdate supplies the appcast from the same verified manifest as
// the package. Platforms without Sparkle use their usual package installer.
func ApplySparkleUpdate(path, appcast string) error {
	file, err := filepath.Abs(path)
	if err != nil || path == "" {
		return errors.New("expected a verified package file")
	}
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
		return errors.New("expected a verified package file")
	}
	return applyUpdate(file, appcast)
}

// EnableStartup changes login registration while leaving the current service running.
func EnableStartup(enabled bool) error { return enableStartup(enabled) }

// StartupEnabled reports the host registration independently of engine state.
func StartupEnabled() bool { return startupEnabled() }

// ConfirmUninstall opens the host's confirmation dialog. The dialog owns consent.
func ConfirmUninstall() error { return confirmUninstall() }

// Uninstall removes native files after the core has completed confirmed cleanup.
func Uninstall() error { return uninstall() }

func launch(command string, args ...string) error {
	cmd := exec.Command(command, args...)
	prepareDetached(cmd)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("could not launch %s: %w", filepath.Base(command), err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

func run(command string, args ...string) error {
	if err := exec.Command(command, args...).Run(); err != nil {
		return fmt.Errorf("%s did not complete the request: %w", filepath.Base(command), err)
	}
	return nil
}

func wantedExtension(path, suffix string) bool {
	return strings.EqualFold(filepath.Ext(path), suffix)
}
