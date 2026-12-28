package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/ByronTudhope/voice-call-mcp/manager/release"
)

type InstallOptions struct {
	Channel       release.Channel
	Source        string
	InstallEngine bool
	StartEngine   bool
	Passphrase    string
	Progress      func(string)
}

func (o InstallOptions) stage(label string) {
	if o.Progress != nil {
		o.Progress(label)
	}
}
func (m *Manager) install(options InstallOptions) error {
	if m.state.Installed {
		return errors.New("Voice Call MCP is already installed. Open the dashboard or choose Repair")
	}
	ctx, cancel := context.WithCancel(m.ctx)
	original := m.ctx
	m.ctx = ctx
	defer func() { m.ctx = original; cancel() }()
	marker := m.path(".cancel-install")
	os.Remove(marker)
	go func() {
		tick := time.NewTicker(400 * time.Millisecond)
		defer tick.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-tick.C:
				if _, err := os.Stat(marker); err == nil {
					os.Remove(marker)
					cancel()
					return
				}
			}
		}
	}()
	options.stage("Checking your container engine…")
	e, state := discover(ctx, m.state.Engine)
	if state == "missing" && options.InstallEngine || state == "stopped" && options.StartEngine {
		options.stage("Preparing the container engine…")
		if err := engineSetup(ctx, e, state == "missing"); err != nil {
			return err
		}
		e, state = discover(ctx, m.state.Engine)
	}
	if state != "ready" {
		if state == "unavailable" {
			return errors.New("check the permissions and version of your local container engine, then retry")
		}
		return errors.New("start a compatible local container engine and retry")
	}
	if space, err := diskFree(m.home); err != nil || space < 1<<30 {
		return errors.New("free at least 1 GB on the installation disk and try again")
	}
	if m.state.ID != "" && options.Source != "" {
		return errors.New("this installation already has data. Reinstall to use it")
	}
	if m.state.ID == "" {
		d, mcp, media, err := availablePorts()
		if err != nil {
			return err
		}
		m.state = Installation{ID: secret(12), Token: secret(32), Engine: e, Dashboard: d, MCP: mcp, Media: media,
			Policy: Policy{Channel: options.Channel, Window: "03:00-04:00"}}
	}
	options.stage("Verifying the release…")
	signed, err := m.fetch(m.state.Policy.Channel)
	if err != nil {
		return err
	}
	manifest := signed.Manifest()
	if v, err := release.CompareVersions(managerVersion, manifest.ManagerVersion); err != nil || v < 0 {
		return errors.New("install the latest Voice Call MCP manager before continuing")
	}
	return m.provision(options, manifest)
}

func imagesFor(v release.Manifest) Images {
	return Images{App: v.BridgeImage, PBX: v.AsteriskImage, Version: v.Version, PBXVersion: v.AsteriskVersion, Schema: v.DataSchema.Schema}
}
func (m *Manager) provision(options InstallOptions, v release.Manifest) (err error) {
	if m.state.Installed {
		return errors.New("already installed")
	}
	if err = m.ensureEngine(); err != nil {
		return err
	}
	retained := m.ownsFiles()
	if retained && m.state.Current.Schema > 0 && !v.DataSchema.CanRead(m.state.Current.Schema) {
		return errors.New("use a release compatible with the retained data")
	}
	if m.state.Pending != nil && m.state.Pending.Name != "Installing" {
		return errors.New("finish recovery before installing again")
	}
	if m.state.Pending != nil {
		if err = m.rollbackInstall(m.state.Pending.Resume); err != nil {
			return err
		}
		retained = m.ownsFiles()
	}
	m.state.Pending = &Operation{Name: "Installing", Previous: m.state.Current, Resume: retained}
	if err = m.save(); err != nil {
		return err
	}
	defer func() {
		if err == nil || m.state.Installed {
			return
		}
		backup := m.ctx
		ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
		m.ctx = ctx
		if e := m.rollbackInstall(retained); e != nil {
			err = fmt.Errorf("%w. Reopen the installer to finish cleanup", err)
		}
		m.ctx = backup
		cancel()
	}()
	options.stage("Downloading Voice Call MCP…")
	if err = m.pull(v.BridgeImage); err != nil {
		return err
	}
	if retained && m.state.Current.Schema != v.DataSchema.Schema {
		if err = m.snapshot(); err != nil {
			return err
		}
	}
	m.state.Current = imagesFor(v)
	options.stage("Preparing private storage…")
	if err = m.initFiles(); err != nil {
		return err
	}
	if options.Source != "" {
		options.stage("Verifying the selected data…")
		if err = m.importData(options, v.DataSchema.CompatibleFrom); err != nil {
			return err
		}
	}
	options.stage("Starting Voice Call MCP…")
	if err = m.createApp(); err != nil {
		return err
	}
	if m.state.Address != "" {
		options.stage("Reconnecting the phone server…")
		if err = m.pull(v.AsteriskImage); err != nil {
			return err
		}
		if err = m.createPBX(); err != nil {
			return err
		}
	}
	options.stage("Checking the dashboard…")
	if err = m.waitReady(m.state.Address != ""); err != nil {
		return err
	}
	if err = m.ctx.Err(); err != nil {
		return err
	}
	m.state.Installed = true
	m.state.Stopped = false
	m.state.Pending = nil
	m.state.LastResult = "Installation complete."
	if err = m.save(); err != nil {
		return err
	}
	return m.clearRecovery()
}
func (m *Manager) rollbackInstall(keep bool) error {
	if err := m.releaseContainers(); err != nil {
		return err
	}
	if m.state.Pending != nil {
		if keep && m.state.Current.Schema != m.state.Pending.Previous.Schema {
			if err := m.restoreSnapshot(); err != nil {
				return err
			}
		}
		m.state.Current = m.state.Pending.Previous
	}
	m.state.Installed = false
	if !keep && m.ownsFiles() {
		if err := os.RemoveAll(m.path("files")); err != nil {
			return err
		}
	}
	if err := m.clean(false); err != nil {
		return err
	}
	if !keep {
		return os.Remove(m.path("installation.json"))
	}
	m.state.Pending = nil
	if err := m.save(); err != nil {
		return err
	}
	return m.clearRecovery()
}
func (m *Manager) releaseContainers() error {
	for _, role := range []string{"pbx", "app"} {
		if err := m.stopContainer(role, true); err != nil {
			return err
		}
	}
	if m.state.NetworkID != "" {
		if err := m.verifyNetwork(); err != nil {
			ids, e := m.engine("network", "ls", "-q", "--filter", "id="+m.state.NetworkID)
			if e != nil || ids != "" {
				return err
			}
		} else if _, err := m.engine("network", "rm", m.state.NetworkID); err != nil {
			return err
		}
		m.state.NetworkID = ""
	}
	return m.save()
}
func (m *Manager) importData(options InstallOptions, compatible []int) error {
	source, err := filepath.Abs(options.Source)
	if err != nil {
		return err
	}
	fi, err := os.Lstat(source)
	if err != nil {
		return err
	}
	if fi.Mode().IsRegular() {
		return m.restoreArchive(source, options.Passphrase, compatible...)
	}
	if !fi.IsDir() || strings.Contains(source, ",") {
		return errors.New("select a stopped Voice Call MCP installation or encrypted export")
	}
	real, err := filepath.EvalSymlinks(source)
	if err != nil {
		return err
	}
	relative, _ := filepath.Rel(real, m.home)
	if relative == "." || !strings.HasPrefix(relative, "..") {
		return errors.New("choose a source separate from this installation")
	}
	if _, err := os.Stat(filepath.Join(source, ".update-status.sock")); err == nil {
		return errors.New("stop the previous instance before importing")
	}
	uid, gid := identity()
	args := []string{"run", "--rm", "--network", "none", "--label", m.label(), "--user", uid + ":" + gid,
		"--mount", "type=bind,source=" + real + ",destination=/source,readonly",
		"--mount", "type=bind,source=" + m.path("files") + ",destination=/import", m.asset(m.state.Current.App).ID,
		"node", "src/import-installation.ts", "--source", "/source", "--target", "/import/data", "--accept-source-credentials"}
	if _, err = m.engine(args...); err != nil {
		return errors.New("could not import this installation. Stop the source, verify its files and retry")
	}
	return nil
}
func (m *Manager) waitReady(pbx bool) error {
	for i := 0; i < 45; i++ {
		if m.ctx.Err() != nil {
			return m.ctx.Err()
		}
		if _, err := m.exchange(m.summary(), nil, true); err == nil {
			if !pbx {
				return nil
			}
			if s, err := m.activity(); err == nil && s.ARI {
				return nil
			}
		}
		time.Sleep(600 * time.Millisecond)
	}
	return errors.New("Voice Call MCP did not reconnect. Check the engine and port settings, then use Repair")
}

type Activity struct {
	Idle, ARI, Locked bool
	Schema            int
}

const readActivity = `const s=require('node:net').connect('/tmp/.update-status.sock');s.setTimeout(4000,()=>process.exit(1));s.pipe(process.stdout);s.on('error',()=>process.exit(1));`

func (m *Manager) activity() (Activity, error) {
	var state Activity
	text, err := m.engine("exec", m.state.AppID, "node", "-e", readActivity)
	if err != nil || json.Unmarshal([]byte(text), &state) != nil {
		return state, errors.New("cannot verify the call status. Wait for the service to reconnect")
	}
	return state, nil
}
func (m *Manager) hold() (func(), error) {
	if !m.ownsFiles() {
		return nil, errors.New("cannot confirm data ownership")
	}
	if err := m.ensureEngine(); err != nil {
		return nil, err
	}
	// Creating the marker in the private bind mount makes the bridge reject new
	// calls before checking both Asterisk and bridge activity.
	marker := m.data(".update-maintenance")
	f, err := os.OpenFile(marker, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	// All host operations already hold the OS process lock. An existing
	// marker can only be reclaimed if this installation wrote it before a crash.
	if errors.Is(err, os.ErrExist) && (m.state.Pending == nil || m.state.Pending.Name == "Removing") {
		markerID, readErr := os.ReadFile(marker)
		if readErr != nil || string(markerID) != "manager:"+m.state.ID {
			return nil, errors.New("finish the pending phone changes before continuing")
		}
		err = nil
	} else if err != nil {
		return nil, errors.New("finish the pending installation or recovery first")
	} else {
		_, err = f.WriteString("manager:" + m.state.ID)
		f.Close()
	}
	release := func() {
		if data, readErr := os.ReadFile(marker); readErr == nil && string(data) == "manager:"+m.state.ID {
			os.Remove(marker)
		}
	}
	if err != nil {
		release()
		return nil, err
	}
	state, err := m.container("app")
	if err != nil {
		release()
		return nil, err
	}
	if state == "running" {
		status, err := m.activity()
		if err != nil || !status.Locked || !status.Idle {
			release()
			return nil, errors.New("waiting for calls to end and the phone server to reconnect")
		}
	}
	if err := m.checkPBXIdle(); err != nil {
		release()
		return nil, err
	}
	// Direct extension calls do not pass through the bridge. Close the Asterisk
	// dialplan gate before the final channel check, including on a PBX-only update.
	if m.state.PBXID != "" {
		if state, e := m.container("pbx"); e != nil {
			release()
			return nil, e
		} else if state == "running" {
			if e = m.setAdmission("closed"); e != nil {
				release()
				return nil, e
			}
			unlock := release
			release = func() {
				unlock()
				if m.state.Installed && !m.state.Stopped && m.state.PBXID != "" {
					if status, e := m.activity(); e == nil && status.ARI && !status.Locked {
						_ = m.setAdmission("open")
					}
				}
			}
			if e = m.checkPBXIdle(); e != nil {
				release()
				return nil, e
			}
		}
	}
	return release, nil
}
func (m *Manager) lifecycle(action string) error {
	if action == "repair" && m.state.Pending != nil {
		return m.recover()
	}
	if !m.state.Installed {
		return errors.New("install Voice Call MCP first")
	}
	if !m.ownsFiles() {
		return errors.New("check the installation folder before continuing")
	}
	if err := m.ensureEngine(); err != nil {
		return err
	}
	if m.state.Pending != nil {
		return errors.New("a previous operation needs repair")
	}
	if action != "start" {
		unlock, err := m.hold()
		if err != nil {
			return err
		}
		defer unlock()
		if action == "stop" {
			m.state.Stopped = true
			if err = m.save(); err != nil {
				return err
			}
		}
		for _, role := range []string{"pbx", "app"} {
			if err = m.stopContainer(role, action == "repair"); err != nil {
				return err
			}
		}
		if action == "stop" {
			return m.save()
		}
	}
	if err := m.startInstalled(); err != nil {
		return err
	}
	m.state.Stopped = false
	m.state.LastResult = "Voice Call MCP is running."
	return m.save()
}
func (m *Manager) startInstalled() error {
	for _, role := range []string{"app", "pbx"} {
		if role == "pbx" && m.state.Address == "" {
			continue
		}
		state, err := m.container(role)
		if err != nil {
			return err
		}
		switch state {
		case "absent":
			image := m.state.Current.App
			if role == "pbx" {
				image = m.state.Current.PBX
			}
			if _, err = m.image(image); err != nil {
				if err = m.pull(image); err != nil {
					return err
				}
			}
			if role == "app" {
				err = m.createApp()
			} else {
				err = m.createPBX()
			}
		case "running":
		default:
			err = m.startContainer(role)
		}
		if err != nil {
			return err
		}
	}
	return m.waitReady(m.state.Address != "")
}
