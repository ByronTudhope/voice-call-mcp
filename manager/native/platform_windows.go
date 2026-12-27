package native

import (
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/registry"
)

const (
	windowsTray     = "VoiceCallMCP.exe"
	startupKey      = `Software\Microsoft\Windows\CurrentVersion\Run`
	startupName     = "VoiceCallMCP"
	installationKey = `Software\VoiceCallMCP`
)

var productCode = regexp.MustCompile(`^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$`)

// Use Windows associations for the dashboard and absolute, verified paths
// for the installed tray app and Windows Installer.
func openWindows(target string, args ...string) error {
	file, err := windows.UTF16PtrFromString(target)
	if err != nil {
		return err
	}
	params, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(args))
	if err != nil {
		return err
	}
	return windows.ShellExecute(0, nil, file, params, nil, windows.SW_SHOWNORMAL)
}

func windowsInstaller(action, target string) error {
	dir, err := windows.GetSystemDirectory()
	if err != nil {
		return err
	}
	return openWindows(filepath.Join(dir, "msiexec.exe"), action, target, "/passive", "/norestart")
}

func openBrowser(address string) error {
	return openWindows(address)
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
	return windowsInstaller("/i", path)
}

func registryValue(path, name string) (string, bool) {
	key, err := registry.OpenKey(registry.CURRENT_USER, path, registry.QUERY_VALUE)
	if err != nil {
		return "", false
	}
	defer key.Close()
	value, kind, err := key.GetStringValue(name)
	return value, err == nil && kind == registry.SZ
}

func loginCommand(tray string) string { return `"` + tray + `" --login` }

func startupEnabled() bool {
	value, present := registryValue(startupKey, startupName)
	return present && strings.EqualFold(value, loginCommand(filepath.Join(windowsInstallDir(), windowsTray)))
}

func enableStartup(enabled bool) error {
	tray, err := installedWindowsTray()
	if err != nil {
		return err
	}
	key, err := registry.OpenKey(registry.CURRENT_USER, startupKey, registry.QUERY_VALUE|registry.SET_VALUE)
	if errors.Is(err, registry.ErrNotExist) {
		if !enabled {
			return nil
		}
		key, _, err = registry.CreateKey(registry.CURRENT_USER, startupKey, registry.QUERY_VALUE|registry.SET_VALUE)
	}
	if err != nil {
		return err
	}
	defer key.Close()
	value, kind, err := key.GetStringValue(startupName)
	if err != nil && !errors.Is(err, registry.ErrNotExist) {
		return err
	}
	if err == nil && (kind != registry.SZ || !strings.EqualFold(value, loginCommand(tray))) {
		return errors.New("another startup item already uses the Voice Call MCP registration name")
	}
	if enabled {
		return key.SetStringValue(startupName, loginCommand(tray))
	}
	if err == nil {
		return key.DeleteValue(startupName)
	}
	return nil
}

func confirmUninstall() error {
	tray, err := installedWindowsTray()
	if err != nil {
		return err
	}
	return openWindows(tray, "--uninstall")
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
	return windowsInstaller("/x", code)
}
