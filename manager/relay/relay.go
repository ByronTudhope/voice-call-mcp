// Package relay carries SIP and RTP across VM backends that forward only TCP.
// A single Docker exec stream joins host datagrams to private PBX sockets.
// The bridge never receives a host address or chooses where to send a reply.
package relay

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"os/exec"
	"sync"
	"time"
)

const maxPacket = 8192
const maxFlows = 512

type flow struct {
	peer netip.AddrPort
	port uint16
}
type session struct {
	flow
	id   uint32
	seen time.Time
}

// Each write to the relay is one length-prefixed UDP frame. The child
// consumes binary data only. Concurrent datagrams must never interleave.
type frameWriter struct {
	mu     sync.Mutex
	stream io.Writer
}

func (w *frameWriter) send(packet []byte, port uint16, id uint32) error {
	binary.BigEndian.PutUint16(packet, uint16(len(packet)-8))
	binary.BigEndian.PutUint16(packet[2:], port)
	binary.BigEndian.PutUint32(packet[4:], id)
	w.mu.Lock()
	defer w.mu.Unlock()
	n, err := w.stream.Write(packet)
	if err == nil && n != len(packet) {
		return io.ErrShortWrite
	}
	return err
}

// Run owns cmd and the listeners until ctx ends or the relay exits.
func Run(ctx context.Context, cmd *exec.Cmd, ip netip.Addr, ports []uint16, ready func()) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	if !ip.Is4() || (!ip.IsPrivate() && !ip.IsLoopback()) {
		return errors.New("choose a private phone address")
	}
	conns := map[uint16]*net.UDPConn{}
	defer func() {
		for _, c := range conns {
			c.Close()
		}
	}()
	for _, p := range ports {
		c, err := net.ListenUDP("udp4", net.UDPAddrFromAddrPort(netip.AddrPortFrom(ip, p)))
		if err != nil {
			return fmt.Errorf("cannot open phone port %d: %w", p, err)
		}
		conns[p] = c
	}
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	if err = cmd.Start(); err != nil {
		return err
	}
	defer func() { in.Close(); cmd.Process.Kill(); cmd.Wait() }()
	done := make(chan struct{})
	defer close(done)
	go func() {
		select {
		case <-ctx.Done():
			in.Close()
			out.Close()
		case <-done:
		}
	}()
	var hello [4]byte
	timer := time.AfterFunc(15*time.Second, cancel)
	_, err = io.ReadFull(out, hello[:])
	timer.Stop()
	if err != nil || string(hello[:]) != "VC01" {
		return errors.New("phone relay did not start")
	}
	flows := map[flow]*session{}
	ids := map[uint32]*session{}
	var next uint32
	var mu sync.Mutex
	frames := frameWriter{stream: in}
	for port, conn := range conns {
		go func() {
			packet := make([]byte, 8+maxPacket+1)
			for {
				n, peer, err := conn.ReadFromUDPAddrPort(packet[8:])
				if err != nil {
					cancel()
					return
				}
				if n == 0 || n > maxPacket || (!peer.Addr().IsPrivate() && !peer.Addr().IsLoopback()) {
					continue
				}
				key := flow{peer, port}
				mu.Lock()
				now := time.Now()
				s := flows[key]
				if s == nil {
					if len(flows) >= maxFlows {
						for k, v := range flows {
							if now.Sub(v.seen) > 2*time.Minute {
								delete(ids, v.id)
								delete(flows, k)
							}
						}
					}
					if len(flows) >= maxFlows {
						mu.Unlock()
						continue
					}
					next++
					s = &session{key, next, now}
					flows[key] = s
					ids[next] = s
				}
				s.seen = now
				mu.Unlock()
				if err = frames.send(packet[:8+n], port, s.id); err != nil {
					cancel()
					return
				}
			}
		}()
	}
	ready()
	buf := make([]byte, maxPacket)
	var header [8]byte
	for {
		if _, err := io.ReadFull(out, header[:]); err != nil {
			return err
		}
		n := binary.BigEndian.Uint16(header[:])
		if n > maxPacket {
			return errors.New("invalid relay packet")
		}
		if _, err := io.ReadFull(out, buf[:n]); err != nil {
			return err
		}
		id := binary.BigEndian.Uint32(header[4:])
		mu.Lock()
		s := ids[id]
		valid := s != nil && s.port == binary.BigEndian.Uint16(header[2:]) && time.Since(s.seen) < 2*time.Minute
		mu.Unlock()
		if valid {
			conns[s.port].WriteToUDPAddrPort(buf[:n], s.peer)
		}
	}
}
