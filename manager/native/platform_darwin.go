package native

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
)

const (
	macBundle = "/Applications/Voice Call MCP.app"
	macLogin  = "com.voicecallmcp.login"
	macDaemon = "com.voicecallmcp.manager"
)

func openBrowser(address string) error { return launch(exec.Command("/usr/bin/open", address)) }

func applyUpdate(file, appcast string) error {
	if !wantedExtension(file, ".pkg") {
		return errors.New("expected a macOS package")
	}
	bundle, err := installedMacBundle()
	if err != nil {
		return err
	}
	framework := filepath.Join(bundle, "Contents", "Frameworks", "Sparkle.framework", "Sparkle")
	if _, err := os.Stat(framework); appcast != "" && err == nil {
		if _, err := SparklePackageURL(file, appcast); err != nil {
			return err
		}
		helper := exec.Command("/Applications/Voice Call MCP.app/Contents/MacOS/voice-call-sparkle-handoff", file, appcast)
		if info, err := os.Lstat(helper.Path); err == nil && info.Mode().IsRegular() {
			return launch(helper)
		}
	}
	return launch(exec.Command("/usr/bin/open", "-a", "Installer", file))
}

func installedMacBundle() (string, error) {
	executable, err := os.Executable()
	if err == nil {
		executable, err = filepath.EvalSymlinks(executable)
	}
	if err != nil || executable != filepath.Join(macBundle, "Contents", "MacOS", "voice-call-manager") {
		return "", errors.New("open Voice Call MCP from the Applications folder")
	}
	return macBundle, nil
}

func loginPlist() (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(home, "Library", "LaunchAgents", macLogin+".plist"), nil
}

func loginPlistContent(bundle string) []byte {
	var escaped bytes.Buffer
	_ = xml.EscapeText(&escaped, []byte(bundle))
	return []byte(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>` + macLogin + `</string>
<key>ProgramArguments</key><array><string>/usr/bin/open</string><string>-g</string><string>-a</string><string>` + escaped.String() + `</string><string>--args</string><string>--login</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
`)
}

func startupEnabled() bool {
	file, err := loginPlist()
	if err != nil {
		return false
	}
	info, err := os.Lstat(file)
	if err != nil || !info.Mode().IsRegular() || info.Size() > 4096 {
		return false
	}
	data, err := os.ReadFile(file)
	return err == nil && bytes.Equal(data, loginPlistContent(macBundle))
}

func enableStartup(enabled bool) error {
	file, err := loginPlist()
	if err != nil {
		return err
	}
	_, present := os.Lstat(file)
	if present == nil && !startupEnabled() {
		return errors.New("another login item already uses the Voice Call MCP registration path")
	}
	if present != nil && !errors.Is(present, os.ErrNotExist) {
		return present
	}
	if !enabled {
		if present != nil {
			return nil
		}
		if err := os.Remove(file); err != nil {
			return err
		}
		// A previously loaded menu job may still exist in this login session.
		_ = run(exec.Command("/bin/launchctl", "bootout", "gui/"+strconv.Itoa(os.Getuid())+"/"+macLogin))
		return nil
	}
	bundle, err := installedMacBundle()
	if err != nil {
		return err
	}
	if present == nil {
		return nil
	}
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		return err
	}
	w, err := os.OpenFile(file, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	_, writeErr := w.Write(loginPlistContent(bundle))
	if err := errors.Join(writeErr, w.Close()); err != nil {
		_ = os.Remove(file)
		return err
	}
	return nil
}

func confirmUninstall() error {
	bundle, err := installedMacBundle()
	if err != nil {
		return err
	}
	return launch(exec.Command("/usr/bin/open", "-a", bundle, "voicecallmcp://uninstall"))
}

func uninstall() error {
	bundle, err := installedMacBundle()
	if err != nil {
		return err
	}
	if err := enableStartup(false); err != nil {
		return err
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	trash := filepath.Join(home, ".Trash")
	info, err := os.Lstat(trash)
	if err != nil || !info.IsDir() || info.Mode().Perm()&0077 != 0 {
		return errors.New("the app can be moved to Trash in Finder after cleanup")
	}
	// Reserve a unique name on the same volume without overwriting a prior item.
	folder, err := os.MkdirTemp(trash, "Voice Call MCP-")
	if err != nil {
		return fmt.Errorf("move Voice Call MCP to Trash in Finder: %w", err)
	}
	if err := os.Rename(bundle, filepath.Join(folder, appName+".app")); err != nil {
		_ = os.Remove(folder)
		return fmt.Errorf("move Voice Call MCP to Trash in Finder: %w", err)
	}
	return launch(exec.Command("/bin/sh", "-c", `sleep 1; exec /bin/launchctl bootout "$1"`, "voice-call-mcp", "gui/"+strconv.Itoa(os.Getuid())+"/"+macDaemon))
}
