package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"os/exec"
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
	d, p, media, err := availablePorts()
	must(err)
	m.state = Installation{ID: secret(12), Token: secret(32), Dashboard: d, MCP: p, Media: media, Engine: engine, Policy: Policy{Channel: release.Stable, Window: "02:00-03:00"}}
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
	if os.Getenv("VOICE_TEST_PHONES") == "1" {
		sipPassword := secret(16)
		for _, number := range []string{"3101", "3102"} {
			rev := post("settings", nil)["system"].(map[string]any)["revision"]
			post("saveEquipment", map[string]any{"collection": "extensions", "revision": rev,
				"values": map[string]any{"name": "Test phone " + number, "number": number, "providerId": "", "username": "", "password": sipPassword, "owner": false, "dialExternal": false, "dialAssistant": number == "3101", "callable": true, "localOnly": false}})
		}
		post("saveSettings", map[string]any{"changes": map[string]string{"VOICEMAIL_EXTENSION": "3199"}})
		post("applyPhones", map[string]any{"version": post("settings", nil)["deploymentVersion"]})
		must(m.load())
		dialplan, e := engine.run(ctx, "exec", m.state.PBXID, "asterisk", "-rx", "dialplan show 3199@from-internal")
		must(e)
		if !strings.Contains(dialplan, "Stasis(grok-bridge,voicemail)") {
			t.Fatal("Asterisk did not load the direct voicemail extension")
		}
		// Supply greeting audio inside this disposable installation only.
		_, e = engine.run(ctx, "exec", "-d", m.state.AppID, "node", "src/mock-grok.ts")
		must(e)
		testCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
		defer cancel()
		phones := exec.CommandContext(testCtx, "node", "../bridge/test/managed-phones.ts")
		phones.Env = append(os.Environ(), "VOICE_TEST_SIP_SECRET="+sipPassword)
		output, e := phones.StdoutPipe()
		must(e)
		stdin, e := phones.StdinPipe()
		must(e)
		var diagnostics bytes.Buffer
		phones.Stderr = &diagnostics
		must(phones.Start())
		scanner := bufio.NewScanner(output)
		active := false
		for scanner.Scan() {
			line := scanner.Text()
			if line == "ACTIVE" {
				active = true
				before := m.state.AppID
				if e := m.switchImages(m.state.Current); e == nil || m.state.AppID != before {
					t.Fatal("update failed to defer during a call")
				}
				_, e = io.WriteString(stdin, "continue\n")
				must(e)
			} else if strings.HasPrefix(line, "Received distinct") {
				t.Log(line)
			}
		}
		if e = phones.Wait(); e != nil || !active {
			t.Fatalf("phone test failed: %v %s", e, strings.ReplaceAll(diagnostics.String(), sipPassword, "[hidden]"))
		}
		t.Log("Two registered phones exchanged audio. A live phone call blocked maintenance.")
	}
	if second := os.Getenv("VOICE_TEST_UPDATE"); second != "" {
		if !strings.HasPrefix(second, "voice-call-mcp@sha256:") || !imageID.MatchString(strings.TrimPrefix(second, "voice-call-mcp@")) || second == ref {
			t.Fatal("build a second test application")
		}
		if _, e := m.image(second); e != nil {
			t.Fatal("missing second test image")
		}
		candidate := v
		candidate.BridgeImage = second
		candidate.Version = "1.0.1"
		candidate.DataSchema.Schema = 9 // The fixture still reports 8, which must trigger recovery.
		oldPBX := m.state.PBXID
		testUpdate := func(manifest release.Manifest) error {
			return m.withLock(func() error { return m.updateImages(manifest, "all", false) })
		}
		if err = testUpdate(candidate); err == nil || !strings.Contains(err.Error(), "restored the previous version") {
			t.Fatalf("expected recovery after schema mismatch, got %v", err)
		}
		if _, err = os.Stat(m.recovery()); !os.IsNotExist(err) {
			t.Fatal("recovery copy left after successful rollback")
		}
		post("login", map[string]any{"password": pass})
		candidate.DataSchema.Schema = 8
		must(testUpdate(candidate))
		if oldPBX != m.state.PBXID || m.state.Previous.App != ref {
			t.Fatal("app update replaced PBX or lost previous image")
		}
		v.Version = "1.0.2"
		must(testUpdate(v))
		if m.state.Previous.App != second {
			t.Fatal("wrong rollback image")
		}
		post("login", map[string]any{"password": pass})
		t.Log("Recovered a failed upgrade and applied two idle updates without replacing Asterisk.")
	}
	for i := 0; i < 30; i++ {
		manager, _ := post("settings", nil)["manager"].(map[string]any)
		if manager["connected"] == true && manager["busy"] == nil {
			break
		}
		time.Sleep(180 * time.Millisecond)
	}
	post("manageInstallation", map[string]any{"request": map[string]any{"command": "storage"}})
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
	original := m.state.Engine
	m.state.Engine.Endpoint = "unix://" + m.path("missing.sock")
	if m.uninstall(false) == nil || !m.ownsFiles() {
		t.Fatal("removal while offline must preserve data")
	}
	m.state.Engine = original
	exportFile := filepath.Join(t.TempDir(), "release-test.age")
	archivePassword := secret(16)
	must(m.export(exportFile, archivePassword))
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
	t.Log("Restart, repair, offline deferral, retain, reinstall and erase verified.")
	m.state = Installation{ID: secret(12), Token: secret(32), Dashboard: d, MCP: p, Media: media, Engine: engine, Policy: Policy{Channel: release.Stable, Window: "01:30-02:00"}}
	must(m.provision(InstallOptions{Source: exportFile, Passphrase: archivePassword}, v))
	post("login", map[string]any{"password": pass})
	must(m.uninstall(true))
	if _, e := os.Stat(exportFile); e != nil {
		t.Fatal("user export removed during uninstall")
	}
	t.Log("Encrypted export restored into a separate installation with its sign-in intact.")
}
