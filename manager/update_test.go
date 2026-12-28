package main

import (
	"strings"
	"testing"
	"time"

	"github.com/ByronTudhope/voice-call-mcp/manager/release"
)

func TestUpdatePolicySurvivesManagerHandoff(t *testing.T) {
	for _, tc := range []struct {
		name              string
		resume, automatic bool
	}{
		{"scheduled", true, true},
		{"manual", true, false},
		{"manager only", false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := Manager{home: t.TempDir(), state: Installation{
				ID: secret(12), Token: secret(32), Installed: true, Dashboard: 8789, MCP: 8790,
				Engine: Engine{Binary: "podman"}, Current: Images{Version: "1.0.0", Schema: 7},
				Policy: Policy{Channel: release.Stable, Automatic: true, Window: "23:00-01:00"},
			}}
			if err := m.recordHandoff("1.1.0", tc.resume, tc.automatic); err != nil {
				t.Fatal(err)
			}
			restarted := Manager{home: m.home, timezone: "UTC"}
			if err := restarted.load(); err != nil {
				t.Fatal(err)
			}
			if restarted.state.ManagerHandoff != "1.1.0" || restarted.state.ResumeUpdate != tc.resume {
				t.Fatal("lost handoff state")
			}
			// Simulate successful native startup, before the remaining images are applied.
			restarted.state.ManagerHandoff = ""
			if restarted.automaticMaintenance() != (tc.automatic || !tc.resume) {
				t.Fatal("incorrect update mode after restart")
			}
			inside := time.Date(2026, 1, 1, 0, 30, 0, 0, time.UTC)
			if !restarted.needsMaintenanceAt(inside) {
				t.Fatal("expected maintenance inside overnight window")
			}
			if restarted.needsMaintenanceAt(inside.Add(30*time.Minute)) != (tc.resume && !tc.automatic) {
				t.Fatal("only a manual continuation may run after the window closes")
			}
			restarted.state.Policy.Automatic = false
			if restarted.needsMaintenance() != (tc.resume && !tc.automatic) {
				t.Fatal("only a manual continuation may ignore disabled scheduling")
			}
			if tc.automatic {
				v := release.Manifest{Version: "1.1.0", DataSchema: release.Compatibility{Schema: 8, CompatibleFrom: []int{7, 8}, AutomaticFrom: []int{8}}}
				err := restarted.updateImages(v, "all", restarted.automaticMaintenance())
				if err == nil || !strings.Contains(err.Error(), "manual update") {
					t.Fatalf("expected manual migration requirement, got %v", err)
				}
			}
		})
	}
}
