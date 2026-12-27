package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSignAndVerifySyntheticRelease(t *testing.T) {
	dir := t.TempDir()
	packages := filepath.Join(dir, "packages")
	if err := os.Mkdir(packages, 0o700); err != nil {
		t.Fatal(err)
	}
	filename := filepath.Join(packages, "voice-call-manager_2.0.0_linux_amd64.rpm")
	compatibility := filepath.Join(dir, "compatibility.json")
	for name, content := range map[string]string{
		filename:      "synthetic package",
		compatibility: `{"schema":8,"compatible_from":[0,8],"automatic_from":[8]}`,
	} {
		if err := os.WriteFile(name, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	seed := bytes.Repeat([]byte{4}, ed25519.SeedSize)
	key := ed25519.NewKeyFromSeed(seed)
	t.Setenv("VOICE_RELEASE_KEY", base64.StdEncoding.EncodeToString(key.Public().(ed25519.PublicKey)))
	t.Setenv("VOICE_RELEASE_SIGNING_KEY", base64.StdEncoding.EncodeToString(seed))

	metadata := filepath.Join(dir, "metadata")
	if err := run([]string{
		"sign", "-channel", "beta", "-version", "1.1.0-beta.1", "-manager-version", "2.0.0",
		"-commit", strings.Repeat("a", 40), "-bridge-image", "ghcr.io/byrontudhope/voice-call-mcp@sha256:" + strings.Repeat("b", 64),
		"-compatibility", compatibility, "-packages", packages, "-output", metadata,
	}); err != nil {
		t.Fatal(err)
	}
	t.Setenv("VOICE_RELEASE_SIGNING_KEY", "")
	if err := run([]string{"verify", "-channel", "beta", "-metadata", metadata, "-packages", packages}); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filename, []byte("tampered package!"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := run([]string{"verify", "-channel", "beta", "-metadata", metadata, "-packages", packages}); err == nil {
		t.Fatal("verified tampered package")
	}
}
