package main

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"testing"

	"github.com/ByronTudhope/voice-call-mcp/manager/release"
)

func TestSetupChannel(t *testing.T) {
	previous := managerVersion
	defer func() { managerVersion = previous }()
	m := Manager{home: t.TempDir()}
	for version, want := range map[string]string{
		"0.2.0": "stable", "0.2.0+beta.1": "stable", "0.2.0-beta.1": "beta",
		"0.2.0-dev.3": "development", "v0.2.0-development.2": "development",
	} {
		managerVersion = version
		if got := m.status(true).Channel; got != want {
			t.Errorf("%s selected %s, want %s", version, got, want)
		}
	}
	managerVersion = "0.2.0-beta.1"
	m.state.Policy.Channel = release.Stable
	if got := m.status(true).Channel; got != "stable" {
		t.Fatalf("saved channel replaced by %s", got)
	}
}

func TestHyperVPodmanSetup(t *testing.T) {
	var details hypervisorDetails
	details[1][0] = 0x31237648 // Hv#1
	details[3][1] = 2
	if details.canCreatePartitions() {
		t.Fatal("guest without CreatePartitions accepted")
	}
	details[3][1] |= 1
	status := Status{EngineState: "stopped", Engine: "Podman"}
	status.checkPodmanSetup(details.canCreatePartitions())
	if status.EngineState != "stopped" {
		t.Fatal("Hyper-V host blocked from starting Podman")
	}
	details[1][0] = 0
	if details.canCreatePartitions() {
		t.Fatal("unrelated hypervisor flags accepted")
	}
}

func TestWindowsPodmanPrerequisites(t *testing.T) {
	t.Setenv("PATH", t.TempDir())
	status := Status{EngineState: "missing"}
	status.checkPodmanSetup(false)
	if status.EngineState != "unavailable" || !strings.Contains(status.Message, "nested virtualization") || status.PodmanDownload != "" {
		t.Fatal("unsupported VM must explain virtualization before offering an installer")
	}
	status = Status{EngineState: "missing"}
	status.checkPodmanSetup(true)
	if status.EngineState != "unavailable" || !strings.Contains(status.Message, "WinGet") || status.PodmanDownload != podmanDownload {
		t.Fatal("missing WinGet must offer the manual MSI")
	}
	if err := podmanPrerequisites(true, false); err != nil {
		t.Fatal("manual installation should not need WinGet", err)
	}
	status = Status{EngineState: "ready", Engine: "Podman"}
	status.checkPodmanSetup(false)
	if status.EngineState != "ready" {
		t.Fatal("working engine blocked")
	}
}

func TestWinGetFailure(t *testing.T) {
	for code, want := range map[uint32]string{
		1625: "Windows policy", 0x80070659: "Windows policy",
		0x80070005: "denied WinGet access", 0x80001234: "0x80001234",
	} {
		if got := safeMessage(wingetFailure(code)); !strings.Contains(got, want) {
			t.Errorf("0x%08X: %s", code, got)
		}
	}
}

func TestWindowsPodmanSetup(t *testing.T) {
	for _, tc := range []struct {
		name                          string
		install                       bool
		machines, fail, want, message string
	}{
		{"automatic", true, "", "", "install list init start", ""},
		{"manual", false, "", "", "list init start", ""},
		{"existing", false, "podman-machine-default", "", "list start", ""},
		{"failed WinGet", true, "", "install", "install", podmanDownload},
		{"failed list", false, "", "list", "list", "podman machine list"},
		{"failed init", false, "", "init", "list init", "podman machine init"},
		{"failed start", false, "", "start", "list init start", "podman machine start"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var steps []string
			err := setupWindowsPodman(context.Background(), tc.install, true, func(cmd *exec.Cmd) (string, error) {
				step := cmd.Args[2]
				if cmd.Args[0] == "winget" {
					step = cmd.Args[1]
					if cmd.Args[3] != "Podman.CLI" {
						t.Fatal(cmd.Args)
					}
				}
				steps = append(steps, step)
				if step == tc.fail {
					return "", errors.New("private command output")
				}
				return tc.machines, nil
			})
			if strings.Join(steps, " ") != tc.want {
				t.Fatalf("got %v, want %s", steps, tc.want)
			}
			if (err == nil) != (tc.fail == "") || err != nil && (!strings.Contains(safeMessage(err), tc.message) || strings.Contains(err.Error(), "private")) {
				t.Fatalf("unexpected error: %v", err)
			}
		})
	}
}

func TestColimaSetupPrerequisites(t *testing.T) {
	for _, tc := range []struct {
		name, engine, state string
		support             uint32
		err                 error
		want                string
	}{
		{"supported Mac", "", "missing", 1, nil, ""},
		{"VM without nested virtualization", "", "missing", 0, nil, "nested virtualization"},
		{"stopped profile", "Colima", "stopped", 0, nil, "nested virtualization"},
		{"supported profile", "Colima", "stopped", 1, nil, ""},
		{"failed probe", "", "missing", 0, errors.New("sysctl failed"), "sysctl kern.hv_support"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			status := Status{Engine: tc.engine, EngineState: tc.state}
			status.checkColimaSetup(func() (uint32, error) { return tc.support, tc.err })
			if tc.want == "" {
				if status.EngineState != tc.state || status.Message != "" {
					t.Fatalf("unexpected setup block: %+v", status)
				}
			} else if status.EngineState != "unavailable" || !strings.Contains(status.Message, tc.want) {
				t.Fatalf("expected guidance about %q, got %+v", tc.want, status)
			}
		})
	}
}

func TestColimaCheckSkipsRunningAndOtherEngines(t *testing.T) {
	for _, status := range []Status{
		{Engine: "Colima", EngineState: "ready"},
		{Engine: "Podman", EngineState: "stopped"},
		{Engine: "Docker Engine", EngineState: "unavailable"},
	} {
		status.checkColimaSetup(func() (uint32, error) {
			t.Fatalf("unexpected Colima check for %s (%s)", status.Engine, status.EngineState)
			return 0, nil
		})
	}
}
