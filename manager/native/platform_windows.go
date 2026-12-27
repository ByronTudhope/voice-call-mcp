package native

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
)

const (
	windowsTray     = "VoiceCallMCP.exe"
	startupKey      = `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
	startupName     = "VoiceCallMCP"
	installationKey = `HKCU\Software\VoiceCallMCP`
)

var productCode = regexp.MustCompile(`^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$`)

func systemTool(name string) string {
	return filepath.Join(os.Getenv("SystemRoot"), "System32", name)
}

func openBrowser(address string) error {
	return launch(systemTool("rundll32.exe"), "url.dll,FileProtocolHandler", address)
}

func windowsInstallDir() string {
	return filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", appName)
}

func installedWindowsTray() (string, error) {
	dir := windowsInstallDir()
	exe, err := os.Executable()
	if err == nil {
		exe, err = filepath.EvalSymlinks(exe)
	}
	if err != nil || !filepath.IsAbs(dir) || !strings.EqualFold(exe, filepath.Join(dir, "voice-call-manager.exe")) {
		return "", errors.New("open the installed Voice Call MCP application")
	}
	tray := filepath.Join(dir, windowsTray)
	info, err := os.Lstat(tray)
	if err != nil || !info.Mode().IsRegular() {
		return "", errors.New("the native application is missing; run the signed installer to repair it")
	}
	return tray, nil
}

func applyUpdate(path, _ string) error {
	if !wantedExtension(path, ".msi") {
		return errors.New("expected a Windows Installer package")
	}
	if _, err := installedWindowsTray(); err != nil {
		return err
	}
	return launch(systemTool("msiexec.exe"), "/i", path, "/passive", "/norestart")
}

func registryValue(key, name string) (string, bool) {
	output, err := exec.Command(systemTool("reg.exe"), "query", key, "/v", name).Output()
	if err != nil {
		return "", false
	}
	for _, line := range strings.Split(string(output), "\n") {
		before, after, found := strings.Cut(line, "REG_SZ")
		if found && strings.EqualFold(strings.TrimSpace(before), name) {
			return strings.TrimSpace(after), true
		}
	}
	return "", false
}

func loginCommand(tray string) string { return `"` + tray + `" --login` }

func startupEnabled() bool {
	value, present := registryValue(startupKey, startupName)
	return present && strings.EqualFold(value, loginCommand(filepath.Join(windowsInstallDir(), windowsTray)))
}

func enableStartup(enabled bool) error {
	value, present := registryValue(startupKey, startupName)
	if !enabled && !present {
		return nil
	}
	tray, err := installedWindowsTray()
	if err != nil {
		return err
	}
	if present && !strings.EqualFold(value, loginCommand(tray)) {
		return errors.New("another startup item already uses the Voice Call MCP registration name")
	}
	if enabled {
		return run(systemTool("reg.exe"), "add", startupKey, "/v", startupName, "/t", "REG_SZ", "/d", loginCommand(tray), "/f")
	}
	return run(systemTool("reg.exe"), "delete", startupKey, "/v", startupName, "/f")
}

func confirmUninstall() error {
	tray, err := installedWindowsTray()
	if err != nil {
		return err
	}
	return launch(tray, "--uninstall")
}

func uninstall() error {
	if _, err := installedWindowsTray(); err != nil {
		return err
	}
	code, present := registryValue(installationKey, "ProductCode")
	if !present || !productCode.MatchString(code) {
		return errors.New("remove Voice Call MCP from Windows Installed apps")
	}
	if err := enableStartup(false); err != nil {
		return err
	}
	return launch(systemTool("msiexec.exe"), "/x", code, "/passive", "/norestart")
}
