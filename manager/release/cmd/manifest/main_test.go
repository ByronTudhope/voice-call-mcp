package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ByronTudhope/voice-call-mcp/manager/release"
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

func TestMacDownloadNames(t *testing.T) {
	for _, platform := range []string{"macos", "darwin"} {
		dir := t.TempDir()
		for _, suffix := range []string{"arm64.pkg", "amd64.dmg"} {
			name := "voice-call-manager_2.0.0_" + platform + "_" + suffix
			if err := os.WriteFile(filepath.Join(dir, name), []byte("test"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		items, err := describePackages(dir, release.DefaultRepo, "2.0.0", "2.0.0")
		if err != nil || len(items) != 2 {
			t.Fatalf("reading %s packages: %v (%d found)", platform, err, len(items))
		}
		for _, item := range items {
			want := "voice-call-manager_2.0.0_" + platform + "_" + item.Arch + "." + item.Format
			if item.OS != "darwin" || item.Name != want || !strings.HasSuffix(item.URL, "/"+want) {
				t.Fatalf("unexpected Mac package: %+v", item)
			}
		}
	}
}

func TestSignedSparkleSidecar(t *testing.T) {
	dir := t.TempDir()
	const name = "voice-call-manager_2.0.0_macos_arm64.pkg"
	contents := []byte("synthetic macOS package")
	if err := os.WriteFile(filepath.Join(dir, name), contents, 0o600); err != nil {
		t.Fatal(err)
	}
	address, err := release.AssetURL(release.DefaultRepo, "1.1.0-beta.1", name)
	if err != nil {
		t.Fatal(err)
	}
	key := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{7}, ed25519.SeedSize))
	t.Setenv("SPARKLE_PUBLIC_ED_KEY", base64.StdEncoding.EncodeToString(key.Public().(ed25519.PublicKey)))
	packageSignature := base64.StdEncoding.EncodeToString(ed25519.Sign(key, contents))
	body := fmt.Sprintf(`<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" version="2.0">
<channel>
 <sparkle:bundleIdentifier>com.voicecallmcp.app</sparkle:bundleIdentifier>
 <item><sparkle:version>2.0.0</sparkle:version><sparkle:shortVersionString>2.0.0</sparkle:shortVersionString>
  <enclosure url="%s" length="%d" sparkle:installationType="package" sparkle:edSignature="%s"/>
 </item>
</channel></rss>`, address, len(contents), packageSignature)
	writeFeed := func(feedBody string, validSignature bool) {
		t.Helper()
		signature := ed25519.Sign(key, []byte(feedBody))
		if !validSignature {
			signature[0] ^= 0xff
		}
		trailer := fmt.Sprintf("<!-- sparkle-signatures:\nedSignature: %s\nlength: %d\n-->\n", base64.StdEncoding.EncodeToString(signature), len(feedBody))
		if err := os.WriteFile(filepath.Join(dir, name+".sparkle.xml"), []byte(feedBody+trailer), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	manifest := release.Manifest{
		FormatVersion: release.FormatVersion, Channel: release.Beta, Version: "1.1.0-beta.1", ManagerVersion: "2.0.0",
		Commit: strings.Repeat("a", 40), BridgeImage: "ghcr.io/byrontudhope/voice-call-mcp@sha256:" + strings.Repeat("b", 64),
		AsteriskImage: release.AsteriskPin, AsteriskVersion: release.AsteriskVer,
		DataSchema: release.Compatibility{Schema: 8, CompatibleFrom: []int{8}, AutomaticFrom: []int{8}},
	}
	writeFeed(body, true)
	manifest.Packages, err = describePackages(dir, release.DefaultRepo, manifest.Version, manifest.ManagerVersion)
	if err != nil || len(manifest.Packages) != 1 || manifest.Packages[0].SparkleFeed == "" {
		t.Fatalf("failed to include Sparkle feed: %v", err)
	}
	if err := manifest.Validate(); err != nil {
		t.Fatal(err)
	}
	writeFeed(body, false)
	if _, err := describePackages(dir, release.DefaultRepo, manifest.Version, manifest.ManagerVersion); err == nil {
		t.Fatal("included an appcast with a bad Sparkle signature")
	}
	writeFeed(strings.Replace(body, address, "https://example.com/other.pkg", 1), true)
	manifest.Packages, err = describePackages(dir, release.DefaultRepo, manifest.Version, manifest.ManagerVersion)
	if err != nil {
		t.Fatal(err)
	}
	if err := manifest.Validate(); err == nil {
		t.Fatal("accepted an appcast for a different package")
	}
}
