package native

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const (
	linuxManager = "/usr/lib/voice-call-mcp/voice-call-manager"
	linuxUnit    = "voice-call-manager.service"
	linuxPackage = "voice-call-manager"
)

func openBrowser(address string) error { return launch(exec.Command("xdg-open", address)) }

func installedLinuxManager() error {
	path, err := os.Executable()
	if err == nil {
		path, err = filepath.EvalSymlinks(path)
	}
	if err != nil || path != linuxManager {
		return errors.New("use the installed Voice Call MCP DEB or RPM to manage native files")
	}
	return nil
}

func applyUpdate(path, _ string) error {
	if err := installedLinuxManager(); err != nil {
		return err
	}
	command, err := packageTool()
	if err != nil {
		return err
	}
	var arguments []string
	switch {
	case command == "/usr/bin/dpkg" && wantedExtension(path, ".deb"):
		arguments = []string{"--install", path}
	case command == "/usr/bin/rpm" && wantedExtension(path, ".rpm"):
		arguments = []string{"--upgrade", path}
	default:
		return errors.New("the selected package does not match this installation")
	}

	command, arguments, err = privilegedPackageCommand(command, arguments)
	if err != nil {
		return err
	}
	// Restart the host process after the transaction, including after rollback.
	// The user service remains independent of the bridge and PBX containers.
	const relaunch = `
"$@"
result=$?
/usr/bin/systemctl --user daemon-reload
/usr/bin/systemctl --user start voice-call-manager.service
exit "$result"
`
	return launch(exec.Command("/bin/sh", append([]string{"-c", relaunch, "voice-call-mcp", command}, arguments...)...))
}

func packageTool() (string, error) {
	output, err := exec.Command("/usr/bin/dpkg-query", "-W", "-f=${db:Status-Status}", linuxPackage).Output()
	if err == nil && strings.TrimSpace(string(output)) == "installed" {
		return "/usr/bin/dpkg", nil
	}
	if err := exec.Command("/usr/bin/rpm", "-q", linuxPackage).Run(); err == nil {
		return "/usr/bin/rpm", nil
	}
	return "", errors.New("the operating system does not report an installed Voice Call MCP package")
}

func privilegedPackageCommand(command string, arguments []string) (string, []string, error) {
	if os.Geteuid() == 0 {
		return command, arguments, nil
	}
	if _, err := os.Stat("/usr/bin/pkexec"); err != nil {
		return "", nil, errors.New("install or remove the native package with your system package manager")
	}
	return "/usr/bin/pkexec", append([]string{command}, arguments...), nil
}

func startupEnabled() bool {
	return exec.Command("/usr/bin/systemctl", "--user", "is-enabled", "--quiet", linuxUnit).Run() == nil
}

func enableStartup(enabled bool) error {
	if enabled {
		if err := installedLinuxManager(); err != nil {
			return err
		}
		return run(exec.Command("/usr/bin/systemctl", "--user", "enable", linuxUnit))
	}
	if !startupEnabled() {
		return nil
	}
	return run(exec.Command("/usr/bin/systemctl", "--user", "disable", linuxUnit))
}

func confirmUninstall() error {
	if err := installedLinuxManager(); err != nil {
		return err
	}
	if os.Getenv("DISPLAY") == "" && os.Getenv("WAYLAND_DISPLAY") == "" {
		return errors.New("a desktop session is required to display uninstall confirmation")
	}
	return launch(exec.Command("/usr/bin/voice-call-mcp", "--uninstall"))
}

func uninstall() error {
	if err := installedLinuxManager(); err != nil {
		return err
	}
	command, err := packageTool()
	if err != nil {
		return err
	}
	verb := "--remove"
	if command == "/usr/bin/rpm" {
		verb = "--erase"
	}
	command, arguments, err := privilegedPackageCommand(command, []string{verb, linuxPackage})
	if err != nil {
		return err
	}
	if err := enableStartup(false); err != nil {
		return err
	}
	switch command {
	case "/usr/bin/dpkg":
		return launch(exec.Command("/usr/bin/dpkg", arguments...))
	case "/usr/bin/rpm":
		return launch(exec.Command("/usr/bin/rpm", arguments...))
	case "/usr/bin/pkexec":
		return launch(exec.Command("/usr/bin/pkexec", arguments...))
	default:
		return errors.New("unsupported package manager")
	}
}
