package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/ByronTudhope/voice-call-mcp/manager/release"
)

// Opt-in. Uses a private folder shared with Colima. All SIP ports and HTTP
// listeners bind to loopback. Never reads an existing installation.
func TestManagedInstallation(t *testing.T) {
	ref := os.Getenv("VOICE_TEST_IMAGE")
	if ref == "" {
		t.Skip("set VOICE_TEST_IMAGE to the locally built distribution image")
	}
	if !strings.HasPrefix(ref, "voice-call-mcp@sha256:") || !imageID.MatchString(strings.TrimPrefix(ref, "voice-call-mcp@")) {
		t.Fatal("expected a local voice-call-mcp image digest")
	}
	home, err := os.MkdirTemp(".", ".managed-test-")
	if err != nil {
		t.Fatal(err)
	}
	home, _ = filepath.Abs(home)
	t.Cleanup(func() {
		if err := os.RemoveAll(home); err != nil {
			t.Error(err)
		}
	})
	ctx, stop := context.WithCancel(context.Background())
	m := Manager{ctx: ctx, home: home}
	must := func(e error) {
		t.Helper()
		if e != nil {
			t.Fatal(e)
		}
	}
	engine, state := discover(ctx, Engine{})
	if state != "ready" {
		t.Fatal("start the test engine")
	}
	if _, e := engine.run(ctx, "image", "inspect", "--format", "{{.Id}}", ref); e != nil {
		t.Fatal("build the application first")
	}
	d, p, err := availablePorts()
	must(err)
	m.state = Installation{ID: secret(12), Token: secret(32), Dashboard: d, MCP: p, Engine: engine, Policy: Policy{Channel: release.Stable, Window: "02:00-03:00"}}
	must(m.save())
	daemon := Manager{ctx: ctx, home: home}
	ended := make(chan error, 1)
	go func() { ended <- daemon.serve() }()
	t.Cleanup(func() {
		stop()
		if e := <-ended; e != nil {
			t.Error(e)
		}
		m.ctx = context.Background()
		if e := m.load(); e == nil && m.state.ID != "" {
			if e = m.releaseContainers(); e != nil {
				t.Error(e)
			}
		}
	})
	v := release.Manifest{Version: "1.0.0", ManagerVersion: "0.0.0", BridgeImage: ref, AsteriskImage: release.AsteriskPin, AsteriskVersion: release.AsteriskVer, DataSchema: release.Compatibility{Schema: 8, CompatibleFrom: []int{0, 8}, AutomaticFrom: []int{8}}}
	o := InstallOptions{Progress: func(label string) { t.Log(label) }}
	must(m.provision(o, v))
	if m.provision(o, v) == nil {
		t.Fatal("a duplicate install succeeded")
	}
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar, Transport: &http.Transport{Proxy: nil}, Timeout: 120 * time.Second}
	post := func(action string, in map[string]any) map[string]any {
		t.Helper()
		if in == nil {
			in = map[string]any{}
		}
		in["action"] = action
		b, _ := json.Marshal(in)
		req, e := http.NewRequestWithContext(ctx, "POST", m.url()+"api", bytes.NewReader(b))
		must(e)
		req.Header.Set("Origin", strings.TrimSuffix(m.url(), "/"))
		req.Header.Set("Content-Type", "application/json")
		r, e := client.Do(req)
		must(e)
		defer r.Body.Close()
		var response map[string]any
		must(json.NewDecoder(io.LimitReader(r.Body, 4<<20)).Decode(&response))
		if r.StatusCode != 200 {
			t.Fatalf("%s (%d) %v", action, r.StatusCode, response["error"])
		}
		return response
	}
	u, err := url.Parse(m.setupURL())
	must(err)
	pass := secret(16)
	if post("dashboardSetup", nil)["openFromManager"] != true {
		t.Fatal("first setup requires a launch claim")
	}
	post("setupPassword", map[string]any{"claim": strings.TrimPrefix(u.Fragment, "setup="), "password": pass, "confirmation": pass})
	for i := 0; i < 30; i++ {
		if post("settings", nil)["manager"] != nil {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	settings := post("settings", nil)
	if settings["manager"] == nil {
		t.Fatal("manager did not connect")
	}
	if a, e := m.activity(); e != nil || !a.Idle || a.Schema != 8 {
		t.Fatalf("unexpected pre-PBX health %#v %v", a, e)
	}
	t.Log("First sign-in and empty application verified. Creating Asterisk.")
	post("createManagedPbx", map[string]any{"address": "127.0.0.1", "version": settings["deploymentVersion"], "confirm": true})
	must(m.load())
	if m.state.PBXID == "" {
		t.Fatal("missing phone server container")
	}
	post("testManagedPbx", nil)
	t.Log("Managed Asterisk audio verified.")
	post("restartManagedPbx", nil)
	post("repairManagedPbx", nil)
	must(m.load())
	hold, e := m.hold()
	must(e)
	err = m.verifyInstalled()
	hold()
	must(err)
	post("removeManagedPbx", map[string]any{"confirm": true})
	must(m.load())
	if m.state.PBXID != "" {
		t.Fatal("managed phone service still installed")
	}
	must(m.lifecycle("restart"))
	post("login", map[string]any{"password": pass})
	must(m.lifecycle("stop"))
	must(m.lifecycle("start"))
	must(m.lifecycle("repair"))
	post("login", map[string]any{"password": pass})
	if _, e = m.storage(); e != nil {
		t.Fatal(e)
	}
	must(m.uninstall(false))
	if !m.ownsFiles() {
		t.Fatal("uninstall lost data")
	}
	must(m.provision(o, v))
	post("login", map[string]any{"password": pass})
	must(m.uninstall(true))
	if _, err = os.Stat(m.path("files")); !os.IsNotExist(err) {
		t.Fatal("erase did not remove owned data")
	}
	t.Log("Restart, repair, retain, reinstall and erase verified.")
}
