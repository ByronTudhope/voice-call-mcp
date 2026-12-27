package main

import (
	"context"
	"errors"
	"io"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ByronTudhope/voice-call-mcp/manager/relay"
)

type phoneNetwork struct {
	key    string
	cancel context.CancelFunc
	done   chan struct{}
}

func (p *phoneNetwork) stop() {
	if p.cancel == nil {
		return
	}
	p.cancel()
	<-p.done
	*p = phoneNetwork{}
}
func (p *phoneNetwork) ensure(m *Manager) error {
	key := m.state.AppID + m.state.PBXID + m.state.Address
	if key == p.key && p.done != nil {
		select {
		case <-p.done:
		default:
			return nil
		}
	}
	p.stop()
	addr, err := netip.ParseAddr(m.state.Address)
	if err != nil || (!addr.IsPrivate() && !addr.IsLoopback()) {
		return errors.New("select a local phone address")
	}
	if err = m.ensureEngine(); err != nil {
		return err
	}
	if s, err := m.container("app"); err != nil || s != "running" {
		return errors.New("start Voice Call MCP")
	}
	ctx, cancel := context.WithCancel(m.ctx)
	ready := make(chan struct{})
	result := make(chan error, 1)
	p.done = make(chan struct{})
	p.cancel = cancel
	p.key = key
	go func(appID, pbxID string, engine Engine, done chan struct{}) {
		defer close(done)
		defer cancel()
		// Device management has its own TLS listener. The admin dashboard and
		// MCP remain on loopback. Older images have no gateway port mapping.
		if addr.IsPrivate() {
			mapping, err := engine.run(ctx, "port", appID, "8791/tcp")
			if err == nil && strings.HasPrefix(mapping, "127.0.0.1:") {
				if devices, err := net.Listen("tcp4", net.JoinHostPort(addr.String(), "8791")); err == nil {
					defer devices.Close()
					go forwardTCP(ctx, devices, mapping)
				}
			}
		}
		ports := []uint16{5060, 5070}
		for _, port := range ports {
			number := strconv.Itoa(int(port))
			mapping, err := engine.run(ctx, "port", pbxID, number+"/tcp")
			if err != nil || !strings.HasPrefix(mapping, "127.0.0.1:") {
				result <- errors.New("missing private SIP port")
				return
			}
			l, err := net.Listen("tcp4", net.JoinHostPort(addr.String(), number))
			if err != nil {
				result <- err
				return
			}
			defer l.Close()
			go forwardTCP(ctx, l, mapping)
		}
		for port := uint16(10000); port <= 10099; port++ {
			ports = append(ports, port)
		}
		cmd := engine.command(ctx, "exec", "-i", appID, "node", "src/phone-relay.ts")
		result <- relay.Run(ctx, cmd, addr, ports, func() { close(ready) })
	}(m.state.AppID, m.state.PBXID, m.state.Engine, p.done)
	select {
	case err := <-result:
		p.stop()
		return err
	case <-ready:
		return nil
	case <-ctx.Done():
		p.stop()
		return errors.New("phone network stopped")
	}
}
func forwardTCP(ctx context.Context, l net.Listener, target string) {
	limit := make(chan struct{}, 64)
	for {
		phone, err := l.Accept()
		if err != nil {
			return
		}
		ip := phone.RemoteAddr().(*net.TCPAddr).IP
		if !ip.IsLoopback() && !ip.IsPrivate() {
			phone.Close()
			continue
		}
		select {
		case limit <- struct{}{}:
		default:
			phone.Close()
			continue
		}
		go func() {
			defer func() { phone.Close(); <-limit }()
			dial := net.Dialer{Timeout: 5 * time.Second}
			peer, err := dial.DialContext(ctx, "tcp4", target)
			if err != nil {
				return
			}
			defer peer.Close()
			quit := sync.OnceFunc(func() { phone.Close(); peer.Close() })
			detach := context.AfterFunc(ctx, quit)
			defer detach()
			go func() { io.Copy(peer, phone); quit() }()
			io.Copy(phone, peer)
			quit()
		}()
	}
}
