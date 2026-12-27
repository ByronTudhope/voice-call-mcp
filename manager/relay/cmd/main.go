// Disposable loopback probe for bridge/test/desktop-media.ts.
package main

import (
	"context"
	"fmt"
	"github.com/ByronTudhope/voice-call-mcp/manager/relay"
	"net/netip"
	"os"
	"os/exec"
)

func main() {
	ctx, cancel := context.WithCancel(context.Background())
	go func() { var b [1]byte; os.Stdin.Read(b[:]); cancel() }()
	ports := []uint16{5060}
	for p := uint16(10000); p <= 10009; p++ {
		ports = append(ports, p)
	}
	cmd := exec.CommandContext(ctx, "docker", "exec", "-i", os.Args[1], "node", "/app/src/phone-relay.ts")
	err := relay.Run(ctx, cmd, netip.MustParseAddr("127.0.0.1"), ports, func() { fmt.Println("ready") })
	if err != nil && ctx.Err() == nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
