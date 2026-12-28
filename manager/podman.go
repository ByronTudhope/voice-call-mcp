package main

import (
	"context"
	"errors"
	"fmt"
	"os/exec"
	"runtime"
	"strings"
)

const podmanDownload = "https://github.com/containers/podman/releases/latest/download/podman-installer-windows-" + runtime.GOARCH + ".msi"

// SYSTEM_HYPERVISOR_DETAIL_INFORMATION contains seven sets of four registers.
type hypervisorDetails [7][4]uint32

func (d hypervisorDetails) canCreatePartitions() bool {
	// Hyper-V TLFS: Hv#1 interface, then CreatePartitions in HvFeatures EBX.
	// A guest can see the hypervisor without permission to create a VM.
	return d[1][0] == 0x31237648 && d[3][1]&1 != 0
}

func (v *Status) checkPodmanSetup(virtualization bool) {
	missing := v.EngineState == "missing"
	if !missing && !(v.EngineState == "stopped" && v.Engine == "Podman") {
		return
	}
	if missing && virtualization {
		v.PodmanDownload = podmanDownload
	}
	if err := podmanPrerequisites(virtualization, missing); err != nil {
		v.EngineState = "unavailable"
		v.Message = strings.TrimSuffix(err.Error(), " "+podmanDownload)
	}
}

func podmanPrerequisites(virtualization, install bool) error {
	if !virtualization {
		return errors.New("Windows cannot access hardware virtualization. Enable virtualization in firmware or request nested virtualization for this VM. Podman needs WSL 2 or Hyper-V.")
	}
	if install {
		if _, err := exec.LookPath("winget"); err != nil {
			return errors.New("WinGet isn't available. Install Podman manually, then quit and reopen Voice Call MCP. " + podmanDownload)
		}
	}
	return nil
}

func wingetFailure(code uint32) error {
	switch code {
	case 1625, 0x80070659:
		return errors.New("Windows policy blocked the Podman installer. Ask your administrator to approve Podman.")
	case 0x80070005:
		return errors.New("Windows denied WinGet access. Ask your administrator for help or install Podman manually. " + podmanDownload)
	default:
		return fmt.Errorf("WinGet failed (0x%08X). Install Podman manually, then quit and reopen Voice Call MCP. %s", code, podmanDownload)
	}
}

func setupWindowsPodman(ctx context.Context, install, fresh bool, run func(*exec.Cmd) (string, error)) error {
	if install {
		_, err := run(exec.CommandContext(ctx, "winget", "install", "--id", "Podman.CLI", "--exact", "--source", "winget"))
		if err != nil {
			var exit *exec.ExitError
			if errors.As(err, &exit) {
				return wingetFailure(uint32(exit.ExitCode()))
			}
			return errors.New("WinGet could not start. Install Podman manually, then quit and reopen Voice Call MCP. " + podmanDownload)
		}
	}
	// A manual MSI installation may have installed the CLI without creating a machine.
	if fresh {
		names, err := run(exec.CommandContext(ctx, "podman", "machine", "list", "--format", "{{.Name}}"))
		if err != nil {
			if errors.Is(err, exec.ErrNotFound) {
				return errors.New("Podman is not on PATH. Quit and reopen Voice Call MCP after installing Podman.")
			}
			return errors.New("Cannot list Podman machines. Run podman machine list to check your installation.")
		}
		if strings.TrimSpace(names) == "" {
			if _, err := run(exec.CommandContext(ctx, "podman", "machine", "init")); err != nil {
				return errors.New("Could not create the Podman machine. Check WSL 2 or Hyper-V, then run podman machine init.")
			}
		}
	}
	if _, err := run(exec.CommandContext(ctx, "podman", "machine", "start")); err != nil {
		return errors.New("Could not start the Podman machine. Check WSL 2 or Hyper-V, then run podman machine start.")
	}
	return nil
}
