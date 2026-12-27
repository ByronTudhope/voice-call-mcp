// sparkle-handoff serves a single verified update to the Sparkle UI on loopback.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/ByronTudhope/voice-call-mcp/manager/native"
)

const app = "/Applications/Voice Call MCP.app"

func serveHandoff(file string, appcast string) error {
	remoteURL, err := native.SparklePackageURL(file, appcast)
	if err != nil {
		return err
	}
	pkg, err := os.Open(file)
	if err != nil {
		return err
	}
	defer pkg.Close()
	packageInfo, err := pkg.Stat()
	if err != nil {
		return err
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	var nonce [24]byte
	if _, err := rand.Read(nonce[:]); err != nil {
		return err
	}
	prefix := "/" + hex.EncodeToString(nonce[:]) + "/"
	host := listener.Addr().String()
	base := "http://" + host + prefix
	done := make(chan struct{})
	var once sync.Once
	server := &http.Server{
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 5 * time.Minute, IdleTimeout: 15 * time.Second, MaxHeaderBytes: 8 << 10,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Host != host || r.URL.RawQuery != "" || r.URL.RawPath != "" {
				http.NotFound(w, r)
				return
			}
			w.Header().Set("Cache-Control", "no-store")
			w.Header().Set("X-Content-Type-Options", "nosniff")
			switch {
			case r.Method == http.MethodPost && r.URL.Path == prefix+"close":
				w.WriteHeader(http.StatusNoContent)
				once.Do(func() { close(done) })
			case r.Method == http.MethodGet && r.URL.Path == prefix+"appcast.xml":
				w.Header().Set("Content-Type", "application/rss+xml; charset=utf-8")
				http.ServeContent(w, r, "appcast.xml", time.Time{}, strings.NewReader(appcast))
			case (r.Method == http.MethodGet || r.Method == http.MethodHead) && r.URL.Path == prefix+filepath.Base(file):
				w.Header().Set("Content-Type", "application/octet-stream")
				http.ServeContent(w, r, filepath.Base(file), packageInfo.ModTime(), io.NewSectionReader(pkg, 0, packageInfo.Size()))
			default:
				http.NotFound(w, r)
			}
		}),
	}
	defer server.Close()
	failed := make(chan error, 1)
	go func() { failed <- server.Serve(listener) }()
	if err := exec.Command("/usr/bin/open", "-n", "-a", app, "--args", "--sparkle-handoff", base, remoteURL).Run(); err != nil {
		return errors.New("could not open the Voice Call MCP update window")
	}
	select {
	case <-done:
		ctx, cancel := context.WithTimeout(context.Background(), time.Second)
		defer cancel()
		return server.Shutdown(ctx)
	case err := <-failed:
		return err
	case <-time.After(20 * time.Minute):
		return errors.New("the Voice Call MCP update window expired")
	}
}

func main() {
	if len(os.Args) != 3 {
		os.Exit(2)
	}
	if err := serveHandoff(os.Args[1], os.Args[2]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
