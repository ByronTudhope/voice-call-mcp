package main

import (
	"strings"
	"testing"

	"github.com/ByronTudhope/voice-call-mcp/manager/release"
)

func TestPodmanAsteriskBootstrap(t *testing.T) {
	var m Manager
	m.state.Engine.Binary = "podman"
	if m.imageRef(release.AsteriskPin) != "docker.io/"+release.AsteriskPin {
		t.Fatal("Podman needs a fully qualified Asterisk image with the signed digest")
	}
	for _, role := range []string{"pbx", "app"} {
		args := strings.Join(m.baseArgs(role), " ")
		if !strings.Contains(args, "--userns=keep-id") || strings.Contains(args, "--user 0:0") != (role == "pbx") {
			t.Fatalf("unexpected Podman user mapping for %s", role)
		}
	}
}
