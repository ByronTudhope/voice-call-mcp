package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"time"
	_ "time/tzdata"

	"github.com/ByronTudhope/voice-call-mcp/manager/native"
	"github.com/ByronTudhope/voice-call-mcp/manager/release"
)

var hours = regexp.MustCompile(`^(?:[01][0-9]|2[0-3]):[0-5][0-9]-(?:[01][0-9]|2[0-3]):[0-5][0-9]$`)

func (p Policy) valid() bool {
	return (p.Channel == release.Stable || p.Channel == release.Beta || p.Channel == release.Development) && hours.MatchString(p.Window) && p.Window[:5] != p.Window[6:]
}
func (p Policy) contains(now time.Time) bool {
	if !p.valid() {
		return false
	}
	from, to, current := p.Window[:5], p.Window[6:], now.Format("15:04")
	if from > to {
		return current >= from || current < to
	}
	return current >= from && current < to
}
func (m *Manager) fetch(channel release.Channel) (release.Verified, error) {
	key, err := base64.StdEncoding.DecodeString(releaseKey)
	if err != nil || len(key) != ed25519.PublicKeySize {
		return release.Verified{}, errors.New("use an installer with the release verification key")
	}
	client := release.Client{Repository: release.DefaultRepo, PublicKey: ed25519.PublicKey(key)}
	if m.releaseDir != "" {
		var version string
		if m.state.ResumeUpdate {
			version = m.state.Target.Version
		}
		return client.ReadBundle(m.releaseDir, channel, version)
	}
	ctx, cancel := context.WithTimeout(m.ctx, 90*time.Second)
	defer cancel()
	if m.state.ResumeUpdate && m.state.Target.Version != "" {
		return client.FetchVersion(ctx, channel, m.state.Target.Version)
	}
	return client.Fetch(ctx, channel)
}
func newer(candidate, installed string) bool {
	n, err := release.CompareVersions(candidate, installed)
	return err == nil && n > 0
}
func (m *Manager) hasUpdate() bool {
	s := m.state
	return newer(s.TargetManager, managerVersion) || newer(s.Target.Version, s.Current.Version) ||
		s.Address != "" && newer(s.Target.PBXVersion, s.Current.PBXVersion)
}
func (m *Manager) resetCheck() {
	m.state.CheckedAt = time.Time{}
	m.state.Target = Images{}
	m.state.TargetManager = ""
	m.clearResume()
	m.state.NextAttempt = time.Time{}
}
func (m *Manager) recordCheck(v release.Manifest) error {
	m.state.CheckedAt = time.Now().UTC()
	m.state.Target = imagesFor(v)
	m.state.TargetManager = v.ManagerVersion
	m.state.LastResult = "Up to date."
	if m.hasUpdate() {
		m.state.LastResult = "An update is available."
	}
	return m.save()
}
func (m *Manager) checkUpdate() error {
	if !m.state.Installed {
		return errors.New("install Voice Call MCP first")
	}
	signed, err := m.fetch(m.state.Policy.Channel)
	if err != nil {
		return err
	}
	return m.recordCheck(signed.Manifest())
}
func (m *Manager) clearResume() {
	m.state.ResumeUpdate = false
	m.state.ResumeManual = false
}

func (m *Manager) automaticMaintenance() bool {
	return !m.state.ResumeUpdate || !m.state.ResumeManual
}

func (m *Manager) inUpdateWindow(now time.Time) bool {
	if !m.state.Policy.Automatic || m.timezone == "" {
		return false
	}
	zone, err := time.LoadLocation(m.timezone)
	return err == nil && m.state.Policy.contains(now.In(zone))
}

func (m *Manager) needsMaintenance() bool {
	return m.needsMaintenanceAt(time.Now())
}

func (m *Manager) needsMaintenanceAt(now time.Time) bool {
	s := m.state
	if s.Stopped || !s.Installed {
		return false
	}
	if s.Pending != nil {
		// The process may have stopped between replacing a container and
		// verifying it. Installation and removal still require explicit consent.
		return s.Pending.Name == "Updating"
	}
	if s.ManagerHandoff != "" {
		return managerVersion == s.ManagerHandoff || now.Sub(s.HandoffAt) > 30*time.Minute
	}
	if now.Before(s.NextAttempt) {
		return false
	}
	return !m.automaticMaintenance() || m.inUpdateWindow(now)
}
func (m *Manager) scheduled() error {
	if !m.needsMaintenance() {
		return nil
	}
	if m.state.Pending != nil {
		return m.recover()
	}
	if m.state.ManagerHandoff != "" {
		if m.state.ManagerHandoff != managerVersion {
			m.state.ManagerHandoff = ""
			m.clearResume()
			m.state.NextAttempt = time.Now().Add(24 * time.Hour)
			m.state.LastResult = "Manager update was not completed. Retry from Software updates."
			return m.save()
		}
		if err := m.ensureEngine(); err != nil {
			return err
		}
		if err := m.waitReady(m.state.Address != ""); err != nil {
			return err
		}
		if m.state.ResumeStartup && !native.StartupEnabled() {
			if err := native.EnableStartup(true); err != nil {
				return err
			}
		}
		m.state.ManagerHandoff = ""
		m.state.LastResult = "Manager updated."
		// The pre-handoff retry delay must not hide the next eligible window.
		m.state.NextAttempt = time.Time{}
		if err := m.save(); err != nil {
			return err
		}
		if err := m.cleanDownloads(); err != nil {
			return err
		}
		if !m.state.ResumeUpdate {
			return nil
		}
	}
	auto := m.automaticMaintenance()
	if auto && !m.inUpdateWindow(time.Now()) {
		return nil
	}
	m.state.NextAttempt = time.Now().Add(12 * time.Hour)
	if err := m.save(); err != nil {
		return err
	}
	err := m.update("all", auto)
	if err != nil && m.state.Pending == nil {
		m.state.LastResult = safeMessage(err)
		m.state.NextAttempt = time.Now().Add(15 * time.Minute)
		if !auto {
			m.clearResume()
		}
		if e := m.save(); e != nil {
			return e
		}
	}
	return err
}
func managerFormat() string {
	switch runtime.GOOS {
	case "darwin":
		return "pkg"
	case "windows":
		return "msi"
	}
	if _, err := exec.LookPath("dpkg"); err == nil {
		return "deb"
	}
	return "rpm"
}
func (m *Manager) recordHandoff(version string, resume, automatic bool) error {
	m.state.ManagerHandoff = version
	m.state.ResumeStartup = native.StartupEnabled()
	m.state.ResumeUpdate = resume
	m.state.ResumeManual = resume && !automatic
	m.state.HandoffAt = time.Now()
	m.state.LastResult = "Finish the manager update in the system installer."
	return m.save()
}

func (m *Manager) handoff(signed release.Verified, resume, automatic bool) error {
	if err := m.ensureEngine(); err != nil {
		return err
	}
	format := managerFormat()
	item, err := signed.Package(runtime.GOOS, runtime.GOARCH, format)
	if err != nil {
		return err
	}
	if err = privateDir(m.path("downloads")); err != nil {
		return err
	}
	path := m.path("downloads", item.Name)
	if err = signed.DownloadPackageFormat(m.ctx, nil, runtime.GOOS, runtime.GOARCH, format, path); err != nil {
		return err
	}
	if automatic && !m.inUpdateWindow(time.Now()) {
		return errors.New("waiting for the next maintenance window")
	}
	// Phone media traverses the host relay. Only hand off a replacement when idle.
	releaseCall, err := m.hold()
	if err != nil {
		return err
	}
	defer releaseCall()
	if err = m.recordHandoff(signed.Manifest().ManagerVersion, resume, automatic); err != nil {
		return err
	}
	if err = native.ApplySparkleUpdate(path, item.SparkleFeed); err != nil {
		m.state.ManagerHandoff = ""
		m.clearResume()
		m.state.LastResult = "Could not open the installer. Retry the update."
		if e := m.save(); e != nil {
			return e
		}
		return err
	}
	return nil
}
func (m *Manager) update(component string, automatic bool) error {
	if !m.state.Installed || m.state.Stopped || m.state.Pending != nil {
		return errors.New("start or repair Voice Call MCP before updating")
	}
	if component != "all" && component != "app" && component != "manager" && component != "pbx" {
		return errors.New("choose an installed component")
	}
	signed, err := m.fetch(m.state.Policy.Channel)
	if err != nil {
		return err
	}
	v := signed.Manifest()
	if m.state.ResumeUpdate && imagesFor(v) != m.state.Target {
		return errors.New("the approved release changed. Check for updates again")
	}
	if !automatic && m.state.Target.Version != "" && imagesFor(v) != m.state.Target {
		if err = m.recordCheck(v); err != nil {
			return err
		}
		return errors.New("a newer release is available. Review it before updating")
	}
	if err = m.recordCheck(v); err != nil {
		return err
	}
	if newer(v.ManagerVersion, managerVersion) {
		if component != "all" && component != "manager" {
			return errors.New("update the manager first")
		}
		return m.handoff(signed, component == "all", automatic)
	}
	if component == "manager" {
		return nil
	}
	m.clearResume()
	if err = m.save(); err != nil {
		return err
	}
	return m.updateImages(v, component, automatic)
}
func (m *Manager) updateImages(v release.Manifest, component string, automatic bool) error {
	current := m.state.Current
	next := current
	if component != "pbx" && newer(v.Version, current.Version) {
		if !v.DataSchema.CanRead(current.Schema) {
			return errors.New("this release cannot read the installed database")
		}
		if automatic && !v.DataSchema.CanAutomaticallyUpdate(current.Schema) {
			return errors.New("a manual update is required for this database")
		}
		next.App = v.BridgeImage
		next.Version = v.Version
		next.Schema = v.DataSchema.Schema
	}
	if component != "app" && newer(v.AsteriskVersion, current.PBXVersion) {
		if strings.SplitN(v.AsteriskVersion, ".", 2)[0] != strings.SplitN(current.PBXVersion, ".", 2)[0] {
			return errors.New("this phone server requires a separate major version upgrade")
		}
		next.PBX = v.AsteriskImage
		next.PBXVersion = v.AsteriskVersion
	}
	if next == current {
		return nil
	}
	if err := m.ensureEngine(); err != nil {
		return err
	}
	if next.App != current.App {
		if err := m.pull(next.App); err != nil {
			return err
		}
	}
	if next.PBX != current.PBX && m.state.Address != "" {
		if err := m.pull(next.PBX); err != nil {
			return err
		}
	}
	if automatic && !m.inUpdateWindow(time.Now()) {
		return errors.New("waiting for the next maintenance window")
	}
	return m.switchImages(next)
}
func (m *Manager) switchImages(next Images) error {
	previous := m.state.Current
	releaseCall, err := m.hold()
	if err != nil {
		return err
	}
	defer func() {
		if m.state.Pending == nil {
			releaseCall()
		}
	}()
	s, err := m.activity()
	if err != nil || !s.Idle || !s.Locked || s.Schema != previous.Schema {
		return errors.New("cannot confirm the current database and call status")
	}
	if err = m.checkPBXIdle(); err != nil {
		return err
	}
	m.state.Pending = &Operation{Name: "Updating", Previous: previous}
	if err = m.save(); err != nil {
		m.state.Pending = nil
		return err
	}
	if err = m.replace(next); err != nil {
		if e := m.recover(); e != nil {
			return fmt.Errorf("update stopped. Open Repair to recover the previous version. %w", e)
		}
		return fmt.Errorf("restored the previous version. %w", err)
	}
	if next.App != previous.App {
		m.state.Previous.App = previous.App
		m.state.Previous.Version = previous.Version
		m.state.Previous.Schema = previous.Schema
	}
	if next.PBX != previous.PBX && m.state.Address != "" {
		m.state.Previous.PBX = previous.PBX
		m.state.Previous.PBXVersion = previous.PBXVersion
	}
	m.state.Pending = nil
	m.state.LastResult = "Update complete."
	if err = m.save(); err != nil {
		return err
	}
	if err = m.clearRecovery(); err != nil {
		return err
	}
	return m.clean(false)
}
func (m *Manager) replace(next Images) error {
	app := next.App != m.state.Current.App
	pbx := m.state.Address != "" && next.PBX != m.state.Current.PBX
	// Podman assigns a new bridge address on replacement. Refresh
	// Asterisk's media connection while calls are paused.
	refreshPBX := app && !pbx && m.state.Address != "" && m.state.Engine.Binary == "podman"
	if pbx || refreshPBX {
		if err := m.stopContainer("pbx", pbx); err != nil {
			return err
		}
	}
	if app {
		if err := m.stopContainer("app", true); err != nil {
			return err
		}
		if next.Schema != m.state.Current.Schema {
			if err := m.snapshot(); err != nil {
				return err
			}
		}
	}
	m.state.Current = next
	if err := m.save(); err != nil {
		return err
	}
	if app {
		if err := m.createApp(); err != nil {
			return err
		}
	}
	if pbx {
		if err := m.createPBX(); err != nil {
			return err
		}
	} else if refreshPBX {
		if err := m.startContainer("pbx"); err != nil {
			return err
		}
	}
	return m.verifyInstalled()
}
func (m *Manager) verifyInstalled() error {
	if err := m.waitReady(m.state.Address != ""); err != nil {
		return err
	}
	s, err := m.activity()
	if err != nil || s.Schema != m.state.Current.Schema || !s.Locked || !s.Idle {
		return errors.New("the new service failed the database or call check")
	}
	if m.state.Address != "" {
		if _, err = m.send(m.summary(), nil, true, true); err != nil {
			return errors.New("the phone server failed its version or two-way audio check")
		}
	}
	return nil
}
