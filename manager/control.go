package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/ByronTudhope/voice-call-mcp/manager/native"
)

type Component struct {
	State   string `json:"state"`
	Version string `json:"version"`
	Address string `json:"address,omitempty"`
	Target  string `json:"target,omitempty"`
}
type Summary struct {
	App       Component `json:"app"`
	PBX       Component `json:"pbx"`
	Manager   Component `json:"manager"`
	Address   string    `json:"address"`
	MediaPort int       `json:"mediaPort,omitempty"`
	Policy    Policy    `json:"policy"`
	CheckedAt string    `json:"checkedAt,omitempty"`
	Result    string    `json:"result,omitempty"`
	Busy      string    `json:"busy,omitempty"`
	Storage   *Storage  `json:"storage,omitempty"`
}
type Request struct {
	ID       string `json:"id"`
	Action   string `json:"action"`
	Address  string `json:"address,omitempty"`
	Policy   Policy `json:"policy,omitempty"`
	Rollback bool   `json:"rollback,omitempty"`
}
type Reply struct {
	ID    string `json:"id"`
	Error string `json:"error,omitempty"`
}
type poll struct {
	Verify bool    `json:"verify,omitempty"`
	Probe  bool    `json:"probe,omitempty"`
	Time   int64   `json:"timestamp"`
	Nonce  string  `json:"nonce"`
	Status Summary `json:"status"`
	Reply  *Reply  `json:"reply,omitempty"`
}

func sign(key string, text []byte) string {
	h := hmac.New(sha256.New, []byte(key))
	h.Write(text)
	return hex.EncodeToString(h.Sum(nil))
}
func (m *Manager) setupURL() string {
	if !m.setupRequired {
		return m.url()
	}
	return m.url() + "#setup=" + m.state.ID + "." + sign(m.state.Token, []byte("setup:"+m.state.ID))
}

// A server without a desktop cannot open the browser with the first-use
// claim. Reuse the dashboard setup endpoint, including its one-time checks.
func (m *Manager) setupPassword(password string) error {
	if !m.state.Installed || m.state.Stopped {
		return errors.New("start Voice Call MCP before setting the first password")
	}
	if _, err := m.exchange(m.summary(), nil, true); err != nil {
		return errors.New("cannot verify the dashboard. Open Repair and retry")
	}
	if !m.setupRequired {
		return errors.New("a dashboard password is already set")
	}
	_, claim, ok := strings.Cut(m.setupURL(), "#setup=")
	if !ok {
		return errors.New("could not start dashboard setup")
	}
	body, err := json.Marshal(map[string]string{"action": "setupPassword", "password": password, "confirmation": password, "claim": claim})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(m.ctx, http.MethodPost, m.url()+"api", bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Origin", strings.TrimSuffix(m.url(), "/"))
	req.Header.Set("Content-Type", "application/json")
	resp, err := internalHTTP.Do(req)
	if err != nil {
		return errors.New("the dashboard could not be reached")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New("could not set the initial password. Check that setup is open and use at least 12 characters")
	}
	return nil
}

var internalHTTP = &http.Client{Timeout: 4 * time.Second, Transport: &http.Transport{Proxy: nil, MaxIdleConnsPerHost: 2}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}

func (m *Manager) exchange(s Summary, reply *Reply, probe bool) (*Request, error) {
	return m.send(s, reply, probe, false)
}
func (m *Manager) send(s Summary, reply *Reply, probe, verify bool) (*Request, error) {
	packet := poll{verify, probe, time.Now().UnixMilli(), secret(16), s, reply}
	body, err := json.Marshal(packet)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(m.ctx, "POST", m.url()+"api/manager", bytes.NewReader(body))
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-Voice-Signature", sign(m.state.Token, body))
	req.Header.Set("Content-Type", "application/json")
	client := internalHTTP
	if verify {
		other := *client
		other.Timeout = 40 * time.Second
		client = &other
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	b, err := io.ReadAll(io.LimitReader(res.Body, 8193))
	var answer struct {
		Nonce, Timezone string
		SetupRequired   bool
		PhoneState      string
		Request         *Request
		Phone           struct{ Version, Revision, RenderRevision, AudioCheckedAt string }
	}
	if err != nil || res.StatusCode != 200 || !hmac.Equal([]byte(sign(m.state.Token, b)), []byte(res.Header.Get("X-Voice-Signature"))) ||
		json.Unmarshal(b, &answer) != nil || answer.Nonce != packet.Nonce {
		return nil, errors.New("cannot verify the connection to Voice Call MCP")
	}
	if verify && (answer.Phone.Revision == "" || answer.Phone.RenderRevision == "" || answer.Phone.AudioCheckedAt == "" || !strings.HasPrefix(answer.Phone.Version, m.state.Current.PBXVersion)) {
		return nil, errors.New("the phone server did not pass its configuration and audio checks")
	}
	m.timezone = answer.Timezone
	if probe {
		m.setupRequired = answer.SetupRequired
		m.phoneState = answer.PhoneState
	}
	return answer.Request, nil
}
func (m *Manager) summary() Summary {
	s := m.state
	view := Summary{Policy: s.Policy, MediaPort: s.Media, Address: hostAddresses()[0].String(), Result: s.LastResult,
		App:     Component{State: "running", Version: s.Current.Version, Target: s.Target.Version},
		PBX:     Component{State: "absent", Address: s.Address, Version: s.Current.PBXVersion, Target: s.Target.PBXVersion},
		Manager: Component{State: "running", Version: managerVersion, Target: s.TargetManager}}
	if !newer(view.App.Target, view.App.Version) {
		view.App.Target = ""
	}
	if !newer(view.PBX.Target, view.PBX.Version) {
		view.PBX.Target = ""
	}
	if !newer(view.Manager.Target, managerVersion) {
		view.Manager.Target = ""
	}
	if s.PBXID != "" {
		view.PBX.State = "running"
	}
	if s.Stopped {
		view.App.State = "stopped"
	}
	if !s.CheckedAt.IsZero() {
		view.CheckedAt = s.CheckedAt.Format(time.RFC3339)
	}
	if s.Pending != nil {
		view.Busy = s.Pending.Name
	}
	return view
}
func (m *Manager) pbxAction(q Request) error {
	if err := m.ensureEngine(); err != nil {
		return err
	}
	if err := m.checkPBXIdle(); err != nil {
		return err
	}
	existing := m.state.PBXID != ""
	if q.Action == "remove-pbx" {
		if err := m.stopContainer("pbx", true); err != nil {
			return err
		}
		m.state.Address = ""
		return m.save()
	}
	ip, err := netip.ParseAddr(q.Address)
	if err != nil || !slices.Contains(hostAddresses(), ip) {
		return errors.New("choose an address assigned to this computer")
	}
	switch q.Action {
	case "create-pbx":
		if existing {
			return errors.New("a phone server already exists. Choose Repair to reconnect it")
		}
	case "repair-pbx", "restart-pbx":
		if !existing {
			return errors.New("create the phone server first")
		}
	default:
		return errors.New("unsupported phone operation")
	}
	if err = m.pull(m.state.Current.PBX); err != nil {
		return err
	}
	if err = m.checkPBXIdle(); err != nil {
		return err
	}
	m.state.Address = ip.String()
	if q.Action == "restart-pbx" {
		if err = m.save(); err != nil {
			return err
		}
		if _, err = m.engine("restart", "--time", "15", m.state.PBXID); err != nil {
			return err
		}
		return m.waitPBX()
	}
	if existing {
		if err = m.stopContainer("pbx", true); err != nil {
			return err
		}
	}
	if err = m.createPBX(); err != nil {
		if !existing {
			if e := m.stopContainer("pbx", true); e != nil {
				return e
			}
		}
		return err
	}
	return nil
}
func (m *Manager) execute(q Request) (*Storage, error) {
	switch q.Action {
	case "create-pbx", "restart-pbx", "repair-pbx", "remove-pbx":
		return nil, m.pbxAction(q)
	case "check":
		return nil, m.checkUpdate()
	case "update":
		return nil, m.update("all", false)
	case "preferences":
		if !q.Policy.valid() {
			return nil, errors.New("check the update channel and time window")
		}
		if m.state.Policy.Channel != q.Policy.Channel {
			m.resetCheck()
		}
		m.state.Policy = q.Policy
		return nil, m.save()
	case "clean", "storage":
		if err := m.ensureEngine(); err != nil {
			return nil, err
		}
		if q.Action == "clean" {
			if err := m.clean(q.Rollback); err != nil {
				return nil, err
			}
		}
		return m.storage()
	case "uninstall":
		return nil, native.ConfirmUninstall()
	default:
		return nil, errors.New("unsupported request")
	}
}

// Keep the private channel open even during a download. CLI actions and browser
// requests share the same operation lock. The web app cannot pass engine flags.
func (m *Manager) serve() error {
	unlock, err := lock(m.path(".service"))
	if err != nil {
		return nil
	}
	defer unlock()
	stopFile := m.path(".stop-manager")
	os.Remove(stopFile)
	// Rootless Podman leaves containers in "created" after a reboot.
	// Resume only this installation's verified containers at service startup.
	if m.state.Engine.Binary == "podman" {
		_ = m.withLock(func() error {
			if !m.state.Installed || m.state.Stopped || m.state.Pending != nil {
				return nil
			}
			if err := m.ensureEngine(); err != nil {
				return err
			}
			for _, role := range []string{"app", "pbx"} {
				state, err := m.container(role)
				if err != nil {
					return err
				}
				if state == "created" {
					if err := m.startContainer(role); err != nil {
						return err
					}
				}
			}
			return nil
		})
	}
	var phones phoneNetwork
	defer phones.stop()
	tick := time.NewTicker(time.Second)
	defer tick.Stop()
	type result struct {
		req     Request
		storage *Storage
		err     error
	}
	completed := make(chan result, 1)
	var reply *Reply
	var usage *Storage
	var busy string
	var lastContainerCheck, lastAuto time.Time
	var state, pbxID, previousApp string
	for {
		select {
		case <-m.ctx.Done():
			return nil
		case <-tick.C:
		case done := <-completed:
			busy = ""
			if done.req.ID != "" {
				reply = &Reply{ID: done.req.ID}
			}
			if done.err != nil && reply != nil {
				reply.Error = safeMessage(done.err)
			}
			if done.storage != nil {
				usage = done.storage
			} else if done.req.Action != "check" && done.req.Action != "preferences" {
				usage = nil
			}
			lastContainerCheck = time.Time{}
		}
		if _, err := os.Stat(stopFile); err == nil && busy == "" {
			os.Remove(stopFile)
			return nil
		}
		if err = m.load(); err != nil || !m.state.Installed || m.state.Stopped {
			phones.stop()
			previousApp = ""
			continue
		}
		if m.state.PBXID != pbxID || previousApp != m.state.AppID || time.Since(lastContainerCheck) > 15*time.Second {
			lastContainerCheck = time.Now()
			pbxID = m.state.PBXID
			previousApp = m.state.AppID
			state = "absent"
			if pbxID != "" {
				p, e := m.container("pbx")
				switch {
				case e != nil || p == "absent":
					state = "unhealthy"
				case p == "running":
					state = "running"
				default:
					state = "stopped"
				}
			}
		}
		if state == "running" {
			if e := phones.ensure(m); e != nil {
				if reply != nil && reply.Error == "" {
					reply.Error = "Could not open the phone ports. Check the address and try again."
				}
				state = "unhealthy"
			}
		} else {
			phones.stop()
		}
		view := m.summary()
		view.PBX.State = state
		view.Storage = usage
		if busy != "" {
			view.Busy = busy
		}
		q, e := m.exchange(view, reply, false)
		if e == nil {
			reply = nil
		}
		if busy != "" {
			continue
		}
		if q == nil && time.Since(lastAuto) > time.Minute {
			lastAuto = time.Now()
			if m.needsMaintenance() {
				q = &Request{Action: "scheduled"}
			}
		}
		if q == nil {
			continue
		}
		busy = q.Action
		if q.Action == "restart-pbx" || q.Action == "repair-pbx" || q.Action == "remove-pbx" {
			phones.stop()
			state = "stopped"
		}
		worker := Manager{ctx: m.ctx, home: m.home, timezone: m.timezone}
		go func(q Request) {
			var s *Storage
			e := worker.withLock(func() error {
				if q.Action == "scheduled" {
					return worker.scheduled()
				}
				var taskErr error
				s, taskErr = worker.execute(q)
				return taskErr
			})
			completed <- result{q, s, e}
		}(*q)
	}
}

func (m *Manager) shutdownManager() error {
	if err := atomicWrite(m.path(".stop-manager"), []byte("stop")); err != nil {
		return err
	}
	for i := 0; i < 100; i++ {
		if unlock, err := lock(m.path(".service")); err == nil {
			unlock()
			os.Remove(m.path(".stop-manager"))
			return nil
		}
		time.Sleep(100 * time.Millisecond)
	}
	return errors.New("wait for the host manager to finish its current operation")
}

func safeMessage(err error) string {
	if err == nil {
		return ""
	}
	var path *os.PathError
	if errors.As(err, &path) {
		return "Could not access the installation files. Check free space and permissions."
	}
	if errors.Is(err, context.Canceled) {
		return "Operation cancelled."
	}
	if len(err.Error()) > 300 {
		return "The operation failed. Open the manager for diagnostics."
	}
	return err.Error()
}
