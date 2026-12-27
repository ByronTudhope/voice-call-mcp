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
	"runtime"
	"slices"
	"strings"
	"syscall"

	"github.com/ByronTudhope/voice-call-mcp/manager/native"
	"github.com/ByronTudhope/voice-call-mcp/manager/release"
)

// The graphical installer and OS package hooks share this command surface.
// Never print the installation key or the one-time browser claim.
type Status struct {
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
}

func (m *Manager) status(offline bool) Status {
	s := m.state
	v := Status{Installed: s.Installed, State: "absent", Engine: s.Engine.Name, EngineState: "unavailable", Version: managerVersion,
		Startup: native.StartupEnabled(), Message: s.LastResult, UpdateAvailable: m.hasUpdate(), Retained: !s.Installed && m.ownsFiles()}
	if m.ownsFiles() {
		v.DataPath = m.path("files")
		v.DataBytes = dirBytes(v.DataPath)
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
			}
		}
	}
	if s.Pending != nil {
		v.Message = s.Pending.Name + ". Choose Repair if interrupted."
	}
	return v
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
	channel := f.String("channel", "stable", "")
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
		return m.status(*offline), nil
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
	} else if result.State != "" {
		fmt.Printf("Voice Call MCP %s · %s · %s %s\n%s\n", result.Version, result.State, result.Engine, result.EngineState, result.Message)
	}
	if err != nil {
		os.Exit(1)
	}
}
