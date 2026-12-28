package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"syscall"

	"github.com/ByronTudhope/voice-call-mcp/manager/native"
	"github.com/ByronTudhope/voice-call-mcp/manager/release"
)

// Use the same release rules for the CLI and all three first-run pickers.
func defaultChannel(version string) release.Channel {
	for _, channel := range []release.Channel{release.Beta, release.Development} {
		if release.ValidateChannelVersion(channel, strings.TrimPrefix(version, "v")) == nil {
			return channel
		}
	}
	return release.Stable
}

// The graphical installer and OS package hooks share this command surface.
// Never print the installation key or the one-time browser claim.
type Status struct {
	PodmanDownload  string `json:"podmanDownload,omitempty"`
	Channel         string `json:"channel"`
	Installed       bool   `json:"installed"`
	Running         bool   `json:"running"`
	State           string `json:"state"`
	Engine          string `json:"engine"`
	EngineState     string `json:"engineState"`
	Version         string `json:"version"`
	Dashboard       string `json:"dashboard"`
	Message         string `json:"message"`
	Startup         bool   `json:"startup"`
	UpdateAvailable bool   `json:"updateAvailable"`
	Retained        bool   `json:"retained"`
	DataPath        string `json:"dataPath,omitempty"`
	DataBytes       int64  `json:"dataBytes"`
	Checkout        string `json:"checkout,omitempty"`
	PhoneState      string `json:"phoneState,omitempty"`
	Diagnostics     string `json:"diagnostics,omitempty"`
}

func (m *Manager) status(offline bool) Status {
	s := m.state
	v := Status{Installed: s.Installed, State: "absent", Engine: s.Engine.Name, EngineState: "unavailable", Version: managerVersion,
		Startup: native.StartupEnabled(), Message: s.LastResult, UpdateAvailable: m.hasUpdate(), Retained: !s.Installed && m.ownsFiles()}
	v.Channel = string(s.Policy.Channel)
	if v.Channel == "" {
		v.Channel = string(defaultChannel(managerVersion))
	}
	if m.ownsFiles() {
		v.DataPath = m.path("files")
		v.DataBytes = dirBytes(v.DataPath)
	}
	if !s.Installed && !v.Retained && !offline {
		v.Checkout = checkout()
	}
	if !offline {
		engine, state := discover(m.ctx, s.Engine)
		v.Engine = engine.Name
		v.EngineState = state
	}
	if s.Installed {
		v.Version = s.Current.Version
		v.Dashboard = m.url()
		v.State = "unhealthy"
		if s.Stopped {
			v.State = "stopped"
		} else if !offline && v.EngineState == "ready" {
			if _, err := m.exchange(m.summary(), nil, true); err == nil {
				v.Running = true
				v.State = "running"
				v.PhoneState = m.phoneState
				if m.phoneState == "disconnected" {
					v.Message = "Phone server disconnected. Open Phone server/PBX to check the connection."
				}
				if s.Address != "" && !hasAddress(s.Address) {
					v.Message = "Select a new device network address under Phone server/PBX."
				}
			}
		}
	}
	if !offline {
		switch v.EngineState {
		case "unavailable":
			v.Message = "Open the selected engine and allow access for this account, then retry."
		case "stopped":
			v.Message = "Start " + v.Engine + " to reconnect."
		case "ready":
			if v.State == "unhealthy" {
				v.Message = "The dashboard is unavailable. Choose Repair to reconnect."
			}
		}
	}
	if runtime.GOOS == "darwin" && !offline && !s.Installed {
		v.checkColimaSetup(macVirtualization)
	}
	if runtime.GOOS == "windows" && !offline && !s.Installed {
		v.checkPodmanSetup(windowsVirtualization())
	}
	if s.Pending != nil {
		v.Message = s.Pending.Name + ". Choose Repair if interrupted."
	}
	return v
}

func (v *Status) checkColimaSetup(probe func() (uint32, error)) {
	if v.EngineState != "missing" && (v.Engine != "Colima" || v.EngineState == "ready") {
		return
	}
	if err := colimaPrerequisite(probe()); err != nil {
		v.EngineState = "unavailable"
		v.Message = err.Error()
	}
}

// Look only at a checkout the launcher was started in or the conventional
// install path. Its contents are read only after the owner chooses Import.
func checkout() string {
	dir, _ := os.Getwd()
	home, _ := os.UserHomeDir()
	for _, root := range []string{dir, filepath.Join(home, "voice-call-mcp")} {
		if root == "" {
			continue
		}
		if f, err := os.Stat(filepath.Join(root, "bridge", "package.json")); err != nil || !f.Mode().IsRegular() {
			continue
		}
		if f, err := os.Stat(filepath.Join(root, "data", "voice.sqlite")); err == nil && f.Mode().IsRegular() {
			return root
		}
	}
	return ""
}

// Summarise known state only. Engine and bridge stdout could contain call details.
func (m *Manager) diagnostics(s Status) string {
	lines := []string{"Voice Call MCP " + s.Version + " · " + s.State, "Host manager " + managerVersion, "Engine · " + s.Engine + " · " + s.EngineState}
	if s.Installed {
		if s.PhoneState != "" {
			lines = append(lines, "Phone server · "+s.PhoneState)
		}
		if s.EngineState == "ready" {
			for _, role := range []string{"app", "pbx"} {
				if *m.resource(role) == "" {
					continue
				}
				state, err := m.container(role)
				if err != nil {
					state = "unavailable"
				}
				lines = append(lines, role+" container · "+state)
			}
		}
		if m.state.Address != "" {
			lines = append(lines, "Managed Asterisk "+m.state.Current.PBXVersion)
		}
		lines = append(lines, fmt.Sprintf("Data schema · %d", m.state.Current.Schema))
		if !m.state.CheckedAt.IsZero() {
			lines = append(lines, "Last update check · "+m.state.CheckedAt.Local().Format("02 Jan 2006 15:04"))
		}
	}
	if s.Message != "" {
		lines = append(lines, s.Message)
	}
	return strings.Join(lines, "\n")
}

func readPassword(in io.Reader) (string, error) {
	line, err := bufio.NewReader(io.LimitReader(in, 1025)).ReadString('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return "", err
	}
	pass := strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
	if len(pass) < 12 || len(pass) > 1024 {
		return "", errors.New("use a passphrase of 12 to 1,024 characters")
	}
	return pass, nil
}

func (m *Manager) command(args []string) (Status, error) {
	var empty Status
	if len(args) == 0 {
		return empty, errors.New("choose a manager command")
	}
	command := args[0]
	args = args[1:]
	var startup string
	if command == "startup" && len(args) > 0 {
		startup = args[0]
		args = args[1:]
	}
	f := flag.NewFlagSet(command, flag.ContinueOnError)
	f.SetOutput(io.Discard)
	f.Bool("json", false, "")
	offline := f.Bool("offline", false, "")
	channel := f.String("channel", string(defaultChannel(managerVersion)), "")
	switch command {
	case "install", "check-update", "update":
		f.StringVar(&m.releaseDir, "release-dir", "", "directory containing signed release metadata")
	}
	source := f.String("source", "", "")
	output := f.String("output", "", "")
	prepare := f.Bool("install-engine", false, "")
	start := f.Bool("start-engine", false, "")
	progress := f.Bool("progress", false, "")
	component := f.String("component", "all", "")
	confirm := f.Bool("confirm", false, "")
	purge := f.Bool("purge-data", false, "")
	keep := f.Bool("keep-manager", false, "")
	if f.Parse(args) != nil || f.NArg() != 0 {
		return empty, errors.New("unknown manager option")
	}
	if err := m.load(); err != nil {
		return empty, err
	}
	if command == "status" || command == "logs" {
		result := m.status(*offline)
		if command == "logs" {
			result.Diagnostics = m.diagnostics(result)
		}
		return result, nil
	}
	if err := privateDir(m.home); err != nil {
		return empty, err
	}
	switch command {
	case "serve":
		return empty, m.serve()
	case "shutdown-manager":
		return empty, m.shutdownManager()
	case "cancel-install":
		return empty, atomicWrite(m.path(".cancel-install"), []byte("cancel"))
	case "open":
		if !m.state.Installed || m.state.Stopped {
			return empty, errors.New("start Voice Call MCP before opening the dashboard")
		}
		if _, err := m.exchange(m.summary(), nil, true); err != nil {
			return empty, errors.New("the dashboard is unavailable. Choose Repair to reconnect")
		}
		return empty, native.OpenBrowser(m.setupURL())
	case "startup":
		if startup != "on" && startup != "off" {
			return empty, errors.New("choose startup on or off")
		}
		if err := native.EnableStartup(startup == "on"); err != nil {
			return empty, err
		}
		return m.status(true), nil
	}
	err := m.withLock(func() error {
		switch command {
		case "install":
			o := InstallOptions{Channel: release.Channel(*channel), Source: *source, InstallEngine: *prepare, StartEngine: *start}
			if *progress {
				o.Progress = func(stage string) { fmt.Fprintln(os.Stderr, stage) }
			}
			if *source != "" {
				fi, e := os.Lstat(*source)
				if e != nil {
					return e
				}
				if fi.Mode().IsRegular() {
					o.Passphrase, e = readPassword(os.Stdin)
					if e != nil {
						return e
					}
				}
			}
			return m.install(o)
		case "start", "stop", "restart", "repair":
			if *start {
				if e, state := discover(m.ctx, m.state.Engine); state == "stopped" {
					if err := engineSetup(m.ctx, e, false); err != nil {
						return err
					}
				}
			}
			return m.lifecycle(command)
		case "check-update":
			return m.checkUpdate()
		case "update":
			return m.update(*component, false)
		case "uninstall":
			if !*confirm {
				return errors.New("confirm removal in the Voice Call MCP installer")
			}
			if err := m.uninstall(*purge); err != nil {
				return err
			}
			if err := m.shutdownManager(); err != nil {
				return err
			}
			if err := native.EnableStartup(false); err != nil {
				return err
			}
			if !*keep {
				return native.Uninstall()
			}
			return nil
		case "setup-password":
			if info, err := os.Stdin.Stat(); err != nil || info.Mode()&os.ModeCharDevice != 0 {
				return errors.New("provide the first dashboard password over standard input using a private pipe")
			}
			password, err := readPassword(os.Stdin)
			if err != nil {
				return err
			}
			return m.setupPassword(password)
		case "export":
			if *output == "" {
				return errors.New("choose a destination for the encrypted export")
			}
			pass, err := readPassword(os.Stdin)
			if err != nil {
				return err
			}
			return m.export(*output, pass)
		default:
			return errors.New("unknown manager command")
		}
	})
	if err != nil {
		return empty, err
	}
	if command == "uninstall" {
		return m.status(true), nil
	}
	return m.status(*offline), nil
}
func main() {
	if runtime.GOOS != "windows" {
		os.Setenv("PATH", os.Getenv("PATH")+":/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin")
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	home, err := rootDir()
	var result Status
	if err == nil {
		m := Manager{ctx: ctx, home: home}
		result, err = m.command(os.Args[1:])
	}
	if slices.Contains(os.Args, "--json") {
		var response any = result
		if err != nil {
			response = map[string]string{"error": safeMessage(err)}
		}
		json.NewEncoder(os.Stdout).Encode(response)
	} else if err != nil {
		fmt.Fprintln(os.Stderr, safeMessage(err))
	} else if result.Diagnostics != "" {
		fmt.Println(result.Diagnostics)
	} else if result.State != "" {
		fmt.Printf("Voice Call MCP %s · %s · %s %s\n%s\n", result.Version, result.State, result.Engine, result.EngineState, result.Message)
		if result.Dashboard != "" {
			fmt.Println("Dashboard · " + result.Dashboard)
		}
	}
	if err != nil {
		os.Exit(1)
	}
}
