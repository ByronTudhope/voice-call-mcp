// Voice Call MCP host manager. Only this process controls the container engine.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"time"

	"github.com/ByronTudhope/voice-call-mcp/manager/release"
)

var managerVersion = "0.0.0"
var releaseKey string

const labelKey = "io.voice-call-mcp.installation"

type Images struct {
	App, PBX            string
	Version, PBXVersion string
	Schema              int
}
type Asset struct {
	Ref   string
	ID    string
	Owned bool
}
type Policy struct {
	Channel   release.Channel `json:"channel"`
	Automatic bool            `json:"automatic"`
	Window    string          `json:"window"`
}
type Installation struct {
	ID        string
	Engine    Engine
	Installed bool
	// Intentional stop survives login or a restart of the engine.
	Stopped        bool
	Address        string
	Dashboard      int
	MCP            int
	Media          int
	Token          string
	NetworkID      string
	AppID          string
	PBXID          string
	Current        Images
	Previous       Images
	Assets         []Asset
	Policy         Policy
	CheckedAt      time.Time
	Target         Images
	TargetManager  string
	ManagerHandoff string
	ResumeUpdate   bool
	ResumeManual   bool // Older handoffs default to the stricter automatic policy.
	ResumeStartup  bool
	HandoffAt      time.Time
	NextAttempt    time.Time
	LastResult     string
	Pending        *Operation
}
type Operation struct {
	Name     string
	Previous Images
	Resume   bool
}
type Manager struct {
	releaseDir    string
	setupRequired bool
	phoneState    string
	timezone      string
	ctx           context.Context
	home          string
	state         Installation
}

func secret(length int) string {
	b := make([]byte, length)
	if _, err := rand.Read(b); err != nil {
		panic("system random source unavailable")
	}
	return hex.EncodeToString(b)
}
func rootDir() (string, error) {
	if root := os.Getenv("VOICE_MANAGER_HOME"); root != "" {
		if !filepath.IsAbs(root) || filepath.Dir(root) == root {
			return "", errors.New("choose a private installation directory")
		}
		return filepath.Clean(root), nil
	}
	root, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(root, "Voice Call MCP"), nil
}
func (m *Manager) path(s ...string) string { return filepath.Join(append([]string{m.home}, s...)...) }
func (m *Manager) data(s ...string) string { return m.path(append([]string{"files", "data"}, s...)...) }
func (m *Manager) name(role string) string { return "voice-" + m.state.ID + "-" + role }
func (m *Manager) url() string             { return fmt.Sprintf("http://127.0.0.1:%d/", m.state.Dashboard) }
func (m *Manager) load() error {
	b, err := os.ReadFile(m.path("installation.json"))
	if errors.Is(err, os.ErrNotExist) {
		m.state = Installation{}
		return nil
	}
	if err != nil {
		return err
	}
	var s Installation
	if json.Unmarshal(b, &s) != nil || !validID.MatchString(s.ID) || len(s.Token) != 64 || s.Dashboard < 1024 || s.Dashboard > 65535 || s.MCP < 1024 || s.MCP > 65535 || (s.Media != 0 && (s.Media < 1024 || s.Media > 65535)) || !s.Engine.local() {
		return errors.New("cannot verify the installation record. Open Repair before making changes")
	}
	m.state = s
	return nil
}

var validID = regexp.MustCompile(`^[0-9a-f]{24}$`)

func (m *Manager) save() error {
	if !validID.MatchString(m.state.ID) {
		return errors.New("missing installation identity")
	}
	b, err := json.MarshalIndent(m.state, "", "  ")
	if err != nil {
		return err
	}
	return atomicWrite(m.path("installation.json"), b)
}
func atomicWrite(path string, b []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".pending-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if _, err = f.Write(b); err == nil {
		err = f.Sync()
	}
	if e := f.Close(); err == nil {
		err = e
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}
func privateDir(path string) error {
	if err := os.MkdirAll(path, 0700); err != nil {
		return err
	}
	info, err := os.Lstat(path)
	if err != nil || !info.IsDir() || runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0 {
		return errors.New("use a private folder accessible only to your account")
	}
	return nil
}
func (m *Manager) ownsFiles() bool {
	fi, err := os.Lstat(m.path("files"))
	if err != nil || !fi.IsDir() || !validID.MatchString(m.state.ID) {
		return false
	}
	b, err := os.ReadFile(m.path("files", ".installation"))
	return err == nil && string(b) == m.state.ID
}
func (m *Manager) initFiles() error {
	dir := m.path("files")
	if err := os.Mkdir(dir, 0700); err == nil {
		if err = atomicWrite(m.path("files", ".installation"), []byte(m.state.ID)); err != nil {
			return err
		}
	} else if !errors.Is(err, os.ErrExist) {
		return err
	}
	if !m.ownsFiles() {
		return errors.New("the data folder belongs to another installation")
	}
	for _, d := range []string{"config", "database", "data"} {
		if err := privateDir(m.path("files", d)); err != nil {
			return err
		}
	}
	return nil
}
func availablePorts() (int, int, int, error) {
	var sockets []net.Listener
	defer func() {
		for _, l := range sockets {
			l.Close()
		}
	}()
	for _, p := range []int{8789, 8790, 9099} {
		l, e := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", p))
		if e != nil {
			l, e = net.Listen("tcp4", "127.0.0.1:0")
		}
		if e != nil {
			return 0, 0, 0, errors.New("no free port for Voice Call MCP")
		}
		sockets = append(sockets, l)
	}
	return sockets[0].Addr().(*net.TCPAddr).Port, sockets[1].Addr().(*net.TCPAddr).Port, sockets[2].Addr().(*net.TCPAddr).Port, nil
}
func (m *Manager) withLock(fn func() error) error {
	releaseLock, err := lock(m.path(".operation"))
	if err != nil {
		return errors.New("another operation is in progress. Please try again shortly")
	}
	defer releaseLock()
	if err = m.load(); err != nil {
		return err
	}
	return fn()
}
func (m *Manager) label() string { return labelKey + "=" + m.state.ID }
