package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"time"
)

var containerID = regexp.MustCompile(`^[a-f0-9]{64}$`)
var imageID = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)

func (m *Manager) engine(args ...string) (string, error) { return m.state.Engine.run(m.ctx, args...) }
func (m *Manager) ensureEngine() error {
	if m.state.Engine.ID == "" {
		return errors.New("finish installation first")
	}
	_, err := m.state.Engine.probe(m.ctx)
	if err != nil {
		return errors.New("start the original container engine and retry")
	}
	return nil
}
func (m *Manager) ensureNetwork() error {
	name := m.name("private")
	if m.state.NetworkID == "" {
		id, err := m.engine("network", "create", "--label", m.label(), name)
		if err != nil {
			return errors.New("could not create the private phone network")
		}
		// Podman prints the network name. Store the immutable ID as on Docker.
		if m.state.Engine.Binary == "podman" && id == name {
			id, err = m.engine("network", "inspect", "--format", "{{.ID}}", name)
			if err != nil || !containerID.MatchString(id) {
				return errors.New("could not identify the private phone network")
			}
		}
		m.state.NetworkID = id
		if err = m.save(); err != nil {
			return err
		}
	}
	return m.verifyNetwork()
}
func (m *Manager) verifyNetwork() error {
	id := m.state.NetworkID
	if !containerID.MatchString(id) {
		return errors.New("unknown installation network")
	}
	got, err := m.engine("network", "inspect", "--format", `{{.Name}}|{{index .Labels "`+labelKey+`"}}`, id)
	if err != nil || got != m.name("private")+"|"+m.state.ID {
		return errors.New("could not confirm ownership of the phone network")
	}
	return nil
}
func (m *Manager) asset(ref string) Asset {
	for _, a := range m.state.Assets {
		if a.Ref == ref {
			return a
		}
	}
	return Asset{}
}
func (m *Manager) imageRef(ref string) string {
	// Ubuntu's Podman has no default registry for short names.
	if m.state.Engine.Binary == "podman" && strings.HasPrefix(ref, "andrius/asterisk:") {
		return "docker.io/" + ref
	}
	return ref
}
func (m *Manager) image(ref string) (string, error) {
	ref = m.imageRef(ref)
	id, err := m.engine("image", "inspect", "--format", "{{.Id}}", ref)
	// Podman reports the raw digest while Docker includes the algorithm.
	if containerID.MatchString(id) {
		id = "sha256:" + id
	}
	if err != nil || !imageID.MatchString(id) {
		return "", errors.New("image unavailable")
	}
	return id, nil
}
func pinnedImage(ref string) bool {
	repo, digest, found := strings.Cut(ref, "@")
	return found && repo != "" && !strings.HasPrefix(repo, "-") && imageID.MatchString(digest)
}

func (m *Manager) pull(ref string) error {
	if !pinnedImage(ref) {
		return errors.New("use a verified release image")
	}
	id, err := m.image(ref)
	pulled := err != nil
	if pulled {
		if _, err = m.engine("pull", m.imageRef(ref)); err != nil {
			return errors.New("download failed. Check your connection and free space, then retry")
		}
		if id, err = m.image(ref); err != nil {
			return err
		}
	}
	a := m.asset(ref)
	if a.Ref != "" {
		if a.ID != id {
			return errors.New("the verified image identity has changed")
		}
		return nil
	}
	m.state.Assets = append(m.state.Assets, Asset{Ref: ref, ID: id, Owned: pulled})
	return m.save()
}

func (m *Manager) resource(role string) *string {
	if role == "pbx" {
		return &m.state.PBXID
	}
	return &m.state.AppID
}

// Use the recorded immutable ID, installation label and unique container name.
// An unrelated container that reuses a name must never be stopped or removed.
func (m *Manager) container(role string) (string, error) {
	id := *m.resource(role)
	if id == "" {
		return "absent", nil
	}
	if !containerID.MatchString(id) {
		return "", errors.New("invalid recorded container")
	}
	format := `{{.Name}}|{{index .Config.Labels "` + labelKey + `"}}|{{.State.Status}}|{{.Image}}`
	s, err := m.engine("container", "inspect", "--format", format, id)
	if err != nil {
		rows, e := m.engine("container", "ls", "-a", "-q", "--filter", "id="+id)
		if e == nil && rows == "" {
			return "absent", nil
		}
		return "", errors.New("cannot inspect the installed container")
	}
	p := strings.Split(s, "|")
	if len(p) != 4 || strings.TrimPrefix(p[0], "/") != m.name(role) || p[1] != m.state.ID {
		return "", errors.New("cannot confirm container ownership")
	}
	for _, asset := range m.state.Assets {
		if asset.ID == p[3] || asset.ID == "sha256:"+p[3] {
			return p[2], nil
		}
	}
	return "", errors.New("unrecognised installed image")
}
func (m *Manager) stopContainer(role string, remove bool) error {
	state, err := m.container(role)
	if err != nil {
		return err
	}
	ref := m.resource(role)
	if state != "absent" {
		if state == "running" || state == "restarting" {
			if _, err = m.engine("stop", "--time", "15", *ref); err != nil {
				return err
			}
		}
		if remove {
			if _, err = m.engine("rm", "-v", *ref); err != nil {
				return err
			}
		}
	}
	if remove {
		*ref = ""
		return m.save()
	}
	return nil
}
func (m *Manager) baseArgs(role string) []string {
	args := []string{"create", "--name", m.name(role), "--label", m.label(), "--network", m.name("private"), "--restart", "unless-stopped"}
	if m.state.Engine.Binary == "podman" {
		args = append(args, "--log-driver", "k8s-file", "--log-opt", "max-size=50mb", "--userns=keep-id")
		if role == "pbx" {
			// keep-id overrides the image user. Bootstrap inside the namespace
			// before Asterisk drops privileges to the mapped account.
			args = append(args, "--user", "0:0")
		}
	} else {
		args = append(args, "--log-driver", "local", "--log-opt", "max-size=10m", "--log-opt", "max-file=5")
	}
	return args
}
func (m *Manager) mount(from, to string, ro bool) string {
	v := "type=bind,source=" + m.path("files", from) + ",target=" + to
	if ro {
		v += ",readonly"
	}
	return v
}
func identity() (string, string) {
	if runtime.GOOS == "windows" {
		return "1000", "1000"
	}
	return strconv.Itoa(os.Getuid()), strconv.Itoa(os.Getgid())
}
func (m *Manager) startContainer(role string) error {
	if _, err := m.engine("start", *m.resource(role)); err != nil {
		return fmt.Errorf("could not start %s. Check required ports, file sharing and available space", role)
	}
	return nil
}
func (m *Manager) createApp() error {
	if !m.ownsFiles() {
		return errors.New("application data is unavailable")
	}
	if err := m.ensureNetwork(); err != nil {
		return err
	}
	if err := m.ensureMediaIdentity(); err != nil {
		return errors.New("cannot prepare the private audio connection. Check the installation folder permissions")
	}
	img := m.asset(m.state.Current.App)
	if !imageID.MatchString(img.ID) {
		return errors.New("download a verified application image first")
	}
	uid, gid := identity()
	d, mcp := strconv.Itoa(m.state.Dashboard), strconv.Itoa(m.state.MCP)
	args := m.baseArgs("app")
	// A remote, operator-managed Asterisk can forward audio over a private
	// tunnel terminating on this host. Never publish the listener to the LAN.
	if m.state.Media != 0 {
		args = append(args, "-p", "127.0.0.1:"+strconv.Itoa(m.state.Media)+":9099")
	}
	args = append(args, "--network-alias", "bridge",
		"--user", uid+":"+gid, "--mount", m.mount("data", "/data", false), "--mount", m.mount("config", "/managed", false),
		"-p", "127.0.0.1:"+d+":"+d, "-p", "127.0.0.1:"+mcp+":"+mcp,
		"-p", "127.0.0.1::8791/tcp", "-e", "ANDROID_GATEWAY_BIND=0.0.0.0",
		"-e", "PBX_CONFIG_DIR=/managed", "-e", "DASHBOARD_DESKTOP=true", "-e", "DASHBOARD_PORT="+d,
		"-e", "MCP_LISTEN_HOST=0.0.0.0", "-e", "MCP_LISTEN_PORT="+mcp, "-e", "DATA_DIR=/data",
		"-e", "VOICE_MANAGER_TOKEN", "-e", "UPDATE_TRACK="+string(m.state.Policy.Channel), img.ID)
	ctx, cancel := context.WithTimeout(m.ctx, 45*time.Second)
	defer cancel()
	cmd := m.state.Engine.command(ctx, args...)
	cmd.Env = append(cmd.Env, "VOICE_MANAGER_TOKEN="+m.state.Token)
	out, err := cmd.Output()
	if err != nil {
		return errors.New("could not create the application. Check storage permissions and the engine’s file sharing settings")
	}
	return m.remember("app", strings.TrimSpace(string(out)))
}
func (m *Manager) remember(role, id string) error {
	if !containerID.MatchString(id) {
		return errors.New("no container ID returned")
	}
	*m.resource(role) = id
	if err := m.save(); err != nil {
		return err
	}
	if _, err := m.container(role); err != nil {
		return err
	}
	return m.startContainer(role)
}

// No host paths, scripts or container flags are ever accepted from the dashboard.
const bootPBX = `set -eu
for file in asterisk.conf ari.conf chan_websocket.conf extensions.conf http.conf modules.conf pjsip.conf rtp.conf websocket_client.conf; do
  test -s "/managed/current/$file"
  case "$file" in
    pjsip.conf|extensions.conf)
      printf '#include "/managed/current/%s"\n' "$file" > "/etc/asterisk/$file" ;;
    *) ln -sf "/managed/current/$file" "/etc/asterisk/$file" ;;
  esac
done
exec /usr/local/bin/entrypoint.sh /usr/sbin/asterisk -f -U asterisk -p`

func (m *Manager) createPBX() error {
	if !m.ownsFiles() {
		return errors.New("phone server data is unavailable")
	}
	if err := m.verifyNetwork(); err != nil {
		return err
	}
	img := m.asset(m.state.Current.PBX)
	if !imageID.MatchString(img.ID) {
		return errors.New("download the approved phone server image first")
	}
	uid, gid := identity()
	args := append(m.baseArgs("pbx"), "--network-alias", "pbx",
		"--mount", m.mount("config", "/managed", true), "--mount", m.mount("database", "/var/lib/asterisk/db", false),
		"-e", "PUID="+uid, "-e", "PGID="+gid,
		"-p", "127.0.0.1::5060/tcp", "-p", "127.0.0.1::5070/tcp",
		"--entrypoint", "/bin/sh", img.ID, "-ec", bootPBX)
	id, err := m.engine(args...)
	if err != nil {
		return errors.New("could not create the phone server. Check its network and storage")
	}
	if err = m.remember("pbx", id); err != nil {
		return err
	}
	return m.waitPBX()
}
func (m *Manager) waitPBX() error {
	for i := 0; i < 40; i++ {
		if _, err := m.engine("exec", m.state.PBXID, "asterisk", "-rx", "core waitfullybooted"); err == nil {
			return nil
		}
		if m.ctx.Err() != nil {
			return m.ctx.Err()
		}
		time.Sleep(300 * time.Millisecond)
	}
	return errors.New("Asterisk did not start. Check the saved phone settings and retry")
}
func (m *Manager) setAdmission(mode string) error {
	if mode != "open" && mode != "closed" {
		return errors.New("invalid call admission state")
	}
	if state, e := m.container("pbx"); e != nil || state != "running" {
		return errors.New("unable to verify the managed phone server")
	}
	_, err := m.engine("exec", m.state.PBXID, "asterisk", "-rx", "dialplan set global VOICE_CALL_ADMISSION "+mode)
	if err != nil {
		return errors.New("cannot change call admission. Check the phone server and retry")
	}
	return nil
}
func (m *Manager) checkPBXIdle() error {
	state, err := m.container("pbx")
	if err != nil {
		return err
	}
	if state == "absent" || state == "exited" || state == "created" {
		return nil
	}
	channels, err := m.engine("exec", m.state.PBXID, "asterisk", "-rx", "core show channels count")
	if err != nil || !strings.HasPrefix(channels, "0 active channels") {
		return errors.New("wait for all phone calls to finish and the phone server to reconnect")
	}
	return nil
}
