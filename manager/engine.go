package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"
)

// An installation stays attached to its chosen local socket even if the user
// switches projects with "docker context use".
type Engine struct {
	Binary   string
	Endpoint string
	Name     string
	ID       string
}

func (e Engine) local() bool {
	if e.Binary == "podman" {
		return e.Endpoint == ""
	}
	if e.Binary != "docker" {
		return false
	}
	if runtime.GOOS == "windows" {
		return strings.HasPrefix(e.Endpoint, "npipe:////./pipe/")
	}
	return strings.HasPrefix(e.Endpoint, "unix:///")
}
func cleanEnv() []string {
	var env []string
	for _, line := range os.Environ() {
		k, _, _ := strings.Cut(line, "=")
		switch k {
		case "DOCKER_HOST", "DOCKER_CONTEXT", "DOCKER_TLS_VERIFY", "DOCKER_CERT_PATH", "CONTAINER_HOST", "CONTAINER_CONNECTION", "VOICE_MANAGER_TOKEN":
			continue
		}
		env = append(env, line)
	}
	return env
}
func (e Engine) command(ctx context.Context, args ...string) *exec.Cmd {
	var cmd *exec.Cmd
	switch e.Binary {
	case "docker":
		cmd = exec.CommandContext(ctx, "docker", append([]string{"--host", e.Endpoint}, args...)...)
	case "podman":
		cmd = exec.CommandContext(ctx, "podman", args...)
	default:
		return &exec.Cmd{Err: errors.New("unsupported container engine")}
	}
	cmd.Env = cleanEnv()
	return cmd
}
func (e Engine) run(ctx context.Context, args ...string) (string, error) {
	if !e.local() {
		return "", errors.New("select a compatible local engine")
	}
	timeout := 30 * time.Second
	if args[0] == "pull" || args[0] == "run" {
		timeout = 10 * time.Minute
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	out, err := e.command(ctx, args...).Output()
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		// Engine stderr can include raw command arguments and local account details.
		return "", fmt.Errorf("the container engine could not complete %s", args[0])
	}
	return strings.TrimSpace(string(out)), nil
}
func (e Engine) probe(ctx context.Context) (Engine, error) {
	ctx, cancel := context.WithTimeout(ctx, 6*time.Second)
	defer cancel()
	format := "{{.ID}}|{{.OSType}}|{{.Architecture}}|{{.Name}}"
	if e.Binary == "podman" {
		if runtime.GOOS != "linux" {
			// Podman machines use a local VM connection. Never follow an arbitrary SSH target.
			cmd := e.command(ctx, "system", "connection", "list", "--format", "{{if .Default}}{{.URI}}{{end}}")
			raw, err := cmd.Output()
			uri, parseErr := url.Parse(strings.TrimSpace(string(raw)))
			if err != nil || parseErr != nil || uri.Scheme != "ssh" || uri.Hostname() != "127.0.0.1" {
				return e, errors.New("select a local Podman machine")
			}
		}
		format = "{{.Host.Hostname}}|{{.Host.OS}}|{{.Host.Arch}}|Podman"
	}
	v, err := e.run(ctx, "info", "--format", format)
	if err != nil {
		return e, err
	}
	parts := strings.Split(v, "|")
	if len(parts) != 4 || parts[0] == "" || parts[1] != "linux" || !(parts[2] == "amd64" || parts[2] == "x86_64" || parts[2] == "arm64" || parts[2] == "aarch64") {
		return e, errors.New("a Linux engine with ARM64 or AMD64 support is required")
	}
	if e.ID != "" && e.ID != parts[0] {
		return e, errors.New("the selected engine has changed. Reconnect the original engine")
	}
	if e.ID == "" && e.Binary == "docker" {
		version, err := e.run(ctx, "version", "--format", "{{.Server.APIVersion}}")
		major, minor, valid := strings.Cut(version, ".")
		n, ve := strconv.Atoi(minor)
		if err != nil || !valid || major != "1" || ve != nil || n < 41 {
			return e, errors.New("update the container engine and Docker client before continuing")
		}
	}
	e.ID = parts[0]
	return e, nil
}
func output(cmd *exec.Cmd) (string, error) {
	cmd.Env = cleanEnv()
	out, err := cmd.Output()
	return strings.TrimSpace(string(out)), err
}
func dockerEndpoints(ctx context.Context) []Engine {
	var candidates []Engine
	seen := map[string]bool{}
	add := func(endpoint, name string) {
		if endpoint == "" || seen[endpoint] {
			return
		}
		seen[endpoint] = true
		switch {
		case strings.Contains(endpoint, "/.colima/"):
			name = "Colima"
		case strings.Contains(endpoint, "/.orbstack/"):
			name = "OrbStack"
		case strings.Contains(endpoint, "/.docker/") || strings.Contains(endpoint, "dockerDesktop"):
			name = "Docker Desktop"
		case name == "" || name == "default":
			name = "Docker Engine"
		}
		candidates = append(candidates, Engine{Binary: "docker", Endpoint: endpoint, Name: name})
	}
	active := os.Getenv("DOCKER_CONTEXT")
	if active == "" {
		add(os.Getenv("DOCKER_HOST"), "")
		active, _ = output(exec.CommandContext(ctx, "docker", "context", "show"))
	}
	if active != "" && !strings.HasPrefix(active, "-") {
		s, _ := output(exec.CommandContext(ctx, "docker", "context", "inspect", active, "--format", "{{.Endpoints.docker.Host}}"))
		add(s, active)
	}
	all, _ := output(exec.CommandContext(ctx, "docker", "context", "ls", "--format", "{{.DockerEndpoint}}|{{.Name}}"))
	for _, row := range strings.Split(all, "\n") {
		endpoint, name, _ := strings.Cut(row, "|")
		add(endpoint, name)
	}
	if runtime.GOOS == "windows" {
		add("npipe:////./pipe/docker_engine", "Docker Engine")
	} else {
		home, _ := os.UserHomeDir()
		for _, path := range []string{"/var/run/docker.sock", filepath.Join(home, ".colima/default/docker.sock"), filepath.Join(home, ".orbstack/run/docker.sock"), filepath.Join(home, ".docker/run/docker.sock")} {
			if info, err := os.Stat(path); err == nil && info.Mode()&os.ModeSocket != 0 {
				add("unix://"+path, "")
			}
		}
	}
	return candidates
}
func discover(ctx context.Context, existing Engine) (Engine, string) {
	if existing.ID != "" {
		if _, err := existing.probe(ctx); err == nil {
			return existing, "ready"
		}
		if existing.Binary == "docker" && runtime.GOOS != "windows" {
			if _, err := os.Stat(strings.TrimPrefix(existing.Endpoint, "unix://")); os.IsNotExist(err) {
				return existing, "stopped"
			}
		}
		return existing, "unavailable"
	}
	var list []Engine
	if _, err := exec.LookPath("docker"); err == nil {
		list = dockerEndpoints(ctx)
	}
	if _, err := exec.LookPath("podman"); err == nil {
		list = append(list, Engine{Binary: "podman", Name: "Podman"})
	}
	var first Engine
	for _, e := range list {
		if !e.local() {
			continue
		}
		if first.Binary == "" {
			first = e
		}
		if live, err := e.probe(ctx); err == nil {
			return live, "ready"
		}
	}
	// The default context can point to an absent Docker socket on a Mac
	// where an installed Colima profile is stopped. Start only that profile.
	if runtime.GOOS == "darwin" {
		for _, candidate := range list {
			if candidate.local() && candidate.Name == "Colima" && (first.Name == "Docker Engine" || first.Binary == "") {
				first = candidate
			}
		}
		if first.Binary == "" {
			if _, e := exec.LookPath("colima"); e == nil {
				return Engine{Name: "Colima"}, "unavailable"
			}
			for _, app := range []string{"Docker", "OrbStack", "Podman Desktop"} {
				if _, e := os.Stat("/Applications/" + app + ".app"); e == nil {
					return Engine{Name: app}, "unavailable"
				}
			}
		}
	}
	if first.Binary != "" {
		if first.Binary == "docker" && runtime.GOOS != "windows" {
			if _, err := os.Stat(strings.TrimPrefix(first.Endpoint, "unix://")); err == nil || !os.IsNotExist(err) {
				return first, "unavailable"
			}
		}
		return first, "stopped"
	}
	if len(list) > 0 {
		return Engine{}, "unavailable"
	}
	return Engine{}, "missing"
}

func colimaPrerequisite(support uint32, err error) error {
	if err != nil {
		return errors.New("Could not check hardware virtualization. Run sysctl kern.hv_support on this Mac and try again.")
	}
	if support != 1 {
		return errors.New("Colima needs hardware virtualization. Use a Mac that supports it or enable nested virtualization on the VM host.")
	}
	return nil
}

func engineSetup(ctx context.Context, e Engine, install bool) error {
	if runtime.GOOS == "darwin" && (install || e.Name == "Colima") {
		if err := colimaPrerequisite(macVirtualization()); err != nil {
			return err
		}
	}
	if runtime.GOOS == "windows" && (install || e.Name == "Podman") {
		if err := podmanPrerequisites(windowsVirtualization(), install); err != nil {
			return err
		}
		return setupWindowsPodman(ctx, install, e.ID == "", output)
	}
	run := func(cmd *exec.Cmd) error {
		if _, err := output(cmd); err != nil {
			return fmt.Errorf("could not finish %s setup. Check permissions and retry", filepath.Base(cmd.Path))
		}
		return nil
	}
	if install {
		switch runtime.GOOS {
		case "darwin":
			if _, err := exec.LookPath("brew"); err != nil {
				if err = ensureHomebrew(ctx); err != nil {
					return err
				}
			}
			if err := run(exec.CommandContext(ctx, "brew", "install", "colima", "docker")); err != nil {
				return err
			}
			return run(exec.CommandContext(ctx, "colima", "start", "--activate=false"))
		case "linux":
			if _, err := exec.LookPath("apt-get"); err == nil {
				return run(exec.CommandContext(ctx, "pkexec", "apt-get", "install", "-y", "podman"))
			}
			return run(exec.CommandContext(ctx, "pkexec", "dnf", "install", "-y", "podman"))
		}
	}
	switch e.Name {
	case "Colima":
		profile := filepath.Base(filepath.Dir(strings.TrimPrefix(e.Endpoint, "unix://")))
		if strings.HasPrefix(profile, "-") || profile == "." || profile == ".." {
			return errors.New("open your Colima profile and retry")
		}
		return run(exec.CommandContext(ctx, "colima", "start", "--activate=false", "--profile", profile))
	case "Podman":
		return run(exec.CommandContext(ctx, "podman", "machine", "start"))
	case "OrbStack":
		return run(exec.CommandContext(ctx, "orb", "start"))
	case "Docker Desktop":
		return run(exec.CommandContext(ctx, "docker", "desktop", "start"))
	}
	if runtime.GOOS == "linux" {
		return run(exec.CommandContext(ctx, "systemctl", "start", "docker"))
	}
	return errors.New("start your local container engine and retry")
}

func hasAddress(address string) bool {
	for _, ip := range hostAddresses() {
		if ip.String() == address {
			return true
		}
	}
	return false
}
func hostAddresses() []netip.Addr {
	var list []netip.Addr
	interfaces, _ := net.Interfaces()
	for _, nic := range interfaces {
		if nic.Flags&net.FlagUp == 0 || nic.Flags&net.FlagLoopback != 0 || strings.HasPrefix(nic.Name, "docker") || strings.HasPrefix(nic.Name, "br-") {
			continue
		}
		addresses, _ := nic.Addrs()
		for _, a := range addresses {
			p, err := netip.ParsePrefix(a.String())
			if err == nil && p.Addr().Is4() && p.Addr().IsPrivate() {
				list = append(list, p.Addr())
			}
		}
	}
	return append(list, netip.MustParseAddr("127.0.0.1"))
}
