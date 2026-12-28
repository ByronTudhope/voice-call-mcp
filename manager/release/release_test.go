package release

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const packageBytes = "synthetic package contents"

func syntheticKey() ed25519.PrivateKey {
	return ed25519.NewKeyFromSeed(bytes.Repeat([]byte{7}, ed25519.SeedSize))
}

func fixture(t *testing.T, channel Channel, version string) Manifest {
	t.Helper()
	name := "voice-call-manager_0.4.1_linux_amd64.deb"
	address, err := AssetURL(DefaultRepo, version, name)
	if err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256([]byte(packageBytes))
	return Manifest{
		FormatVersion: FormatVersion, Channel: channel, Version: version, ManagerVersion: "0.4.1",
		AsteriskVersion: AsteriskVer, Commit: strings.Repeat("a", 40),
		BridgeImage:   "ghcr.io/byrontudhope/voice-call-mcp@sha256:" + strings.Repeat("b", 64),
		AsteriskImage: AsteriskPin,
		Packages: []Package{{
			OS: "linux", Arch: "amd64", Format: "deb", Name: name, URL: address,
			SHA256: hex.EncodeToString(digest[:]), Size: int64(len(packageBytes)),
		}},
		DataSchema: Compatibility{Schema: 8, CompatibleFrom: []int{0, 7, 8}, AutomaticFrom: []int{8}},
	}
}

func signed(t *testing.T, m Manifest) ([]byte, []byte) {
	t.Helper()
	data, signature, err := Sign(syntheticKey(), m)
	if err != nil {
		t.Fatal(err)
	}
	return data, signature
}

func authenticated(t *testing.T, m Manifest) Verified {
	t.Helper()
	data, signature := signed(t, m)
	verified, err := Verify(syntheticKey().Public().(ed25519.PublicKey), data, signature, m.Channel)
	if err != nil {
		t.Fatal(err)
	}
	return verified
}

func TestReadSignedBundle(t *testing.T) {
	dir := t.TempDir()
	m := fixture(t, Development, "1.2.3-dev.1")
	data, signature := signed(t, m)
	for name, content := range map[string][]byte{ManifestAsset: data, SignatureAsset: signature} {
		if err := os.WriteFile(filepath.Join(dir, name), content, 0600); err != nil {
			t.Fatal(err)
		}
	}
	c := Client{PublicKey: syntheticKey().Public().(ed25519.PublicKey)}
	if v, err := c.ReadBundle(dir, Development, ""); err != nil || v.Manifest().BridgeImage != m.BridgeImage {
		t.Fatalf("could not select the bundled image: %v", err)
	}
	if _, err := c.ReadBundle(dir, Development, "1.2.3-dev.2"); err == nil {
		t.Fatal("resumed an update with a different version")
	}
	c.Repository = "other/repo"
	if _, err := c.ReadBundle(dir, Development, ""); err == nil {
		t.Fatal("accepted a bundle from a different repository")
	}
	c.Repository = DefaultRepo
	if err := os.WriteFile(filepath.Join(dir, ManifestAsset), append(data, '\n'), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := c.ReadBundle(dir, Development, ""); err == nil {
		t.Fatal("accepted modified metadata")
	}
}

func TestVersionComparison(t *testing.T) {
	tests := []struct {
		left, right string
		want        int
	}{
		{"v1.0.0", "1.0.0+different-build", 0},
		{"1.0.0-beta.9", "1.0.0-beta.11", -1},
		{"1.0.0-beta.2", "1.0.0", -1},
		{"1.0.0-dev.2", "1.0.0-dev.1", 1},
		{"1.0.0-9", "1.0.0-beta", -1},
		{"1.0.0-a.1", "1.0.0-a", 1},
		{"1.10.0", "1.2.0", 1},
	}
	for _, tt := range tests {
		got, err := CompareVersions(tt.left, tt.right)
		if err != nil || got != tt.want {
			t.Errorf("CompareVersions(%q, %q) = %d, %v; want %d", tt.left, tt.right, got, err, tt.want)
		}
	}
	for _, value := range []string{"1.2", "1.02.0", "1.0.0-beta.01", "v1.0.0", "1.0.0/post"} {
		if ValidateChannelVersion(Stable, value) == nil {
			t.Errorf("accepted an invalid stable version %q", value)
		}
	}
	if ValidateChannelVersion(Development, "1.2.3-dev.1") != nil || ValidateChannelVersion(Beta, "1.2.3-beta.1") != nil {
		t.Fatal("rejected valid prerelease versions")
	}
}

func TestSignedManifest(t *testing.T) {
	manifest := fixture(t, Stable, "1.2.3")
	data, signature := signed(t, manifest)
	key := syntheticKey().Public().(ed25519.PublicKey)
	trusted, err := Verify(key, data, signature, Stable)
	if err != nil {
		t.Fatal(err)
	}
	schema := trusted.Manifest().DataSchema
	if !schema.CanRead(7) || schema.CanAutomaticallyUpdate(7) || !schema.CanAutomaticallyUpdate(8) || schema.CanRead(9) {
		t.Fatal("unexpected schema compatibility")
	}

	mutated := trusted.Manifest()
	mutated.Packages[0].SHA256 = "changed"
	mutated.DataSchema.CompatibleFrom[0] = -1
	if got := trusted.Manifest(); got.Packages[0].SHA256 == "changed" || got.DataSchema.CompatibleFrom[0] != 0 {
		t.Fatal("verified manifest became mutable")
	}
	if _, err := Verify(key, bytes.Replace(data, []byte("1.2.3"), []byte("1.2.4"), 1), signature, Stable); err == nil {
		t.Fatal("accepted tampered manifest")
	}
	if _, err := Verify(key, data, signature, Beta); err == nil {
		t.Fatal("accepted a manifest on the wrong channel")
	}
	wrong := ed25519.NewKeyFromSeed(bytes.Repeat([]byte{9}, ed25519.SeedSize))
	if _, err := Verify(wrong.Public().(ed25519.PublicKey), data, signature, Stable); err == nil {
		t.Fatal("accepted the wrong public key")
	}
	if _, err := Verify(key, data, []byte("broken"), Stable); err == nil {
		t.Fatal("accepted a malformed signature")
	}
}

func TestRejectUnsafeManifestFields(t *testing.T) {
	tests := map[string]func(*Manifest){
		"mutable bridge":  func(m *Manifest) { m.BridgeImage = "ghcr.io/byrontudhope/voice-call-mcp:latest" },
		"mutable PBX":     func(m *Manifest) { m.AsteriskImage = strings.Split(m.AsteriskImage, "@")[0] },
		"PBX version":     func(m *Manifest) { m.AsteriskVersion = "23.2.1" },
		"wrong channel":   func(m *Manifest) { m.Channel = Beta },
		"schema wildcard": func(m *Manifest) { m.DataSchema.AutomaticFrom = []int{6} },
		"size":            func(m *Manifest) { m.Packages[0].Size = -1 },
		"checksum":        func(m *Manifest) { m.Packages[0].SHA256 = "unsupported" },
		"untrusted URL": func(m *Manifest) {
			m.Packages[0].URL = strings.Replace(m.Packages[0].URL, "github.com", "packages.invalid", 1)
		},
		"wrong release": func(m *Manifest) { m.Packages[0].URL = strings.Replace(m.Packages[0].URL, "/v1.2.3/", "/v1.2.4/", 1) },
		"wrong repository": func(m *Manifest) {
			m.Packages[0].URL = strings.Replace(m.Packages[0].URL, "ByronTudhope", "other", 1)
		},
		"duplicate platform": func(m *Manifest) { m.Packages = append(m.Packages, m.Packages[0]) },
	}
	for name, update := range tests {
		t.Run(name, func(t *testing.T) {
			m := fixture(t, Stable, "1.2.3")
			update(&m)
			if _, _, err := Sign(syntheticKey(), m); err == nil {
				t.Fatal("signed invalid release metadata")
			}
		})
	}
}

type roundTrip func(*http.Request) *http.Response

func (r roundTrip) RoundTrip(req *http.Request) (*http.Response, error) {
	return r(req), nil
}

func response(req *http.Request, status int, data []byte) *http.Response {
	return &http.Response{
		StatusCode: status, Header: make(http.Header), ContentLength: int64(len(data)),
		Body: io.NopCloser(bytes.NewReader(data)), Request: req,
	}
}

func releaseInfoFixture(tag string, prerelease, draft, signed bool) map[string]any {
	var assets []map[string]string
	if signed {
		assets = []map[string]string{{"name": ManifestAsset}, {"name": SignatureAsset}}
	}
	return map[string]any{"tag_name": tag, "prerelease": prerelease, "draft": draft, "assets": assets}
}

func TestFetchPublishedChannels(t *testing.T) {
	stable, stableSig := signed(t, fixture(t, Stable, "1.10.0"))
	beta, betaSig := signed(t, fixture(t, Beta, "1.11.0-beta.2"))
	dev, devSig := signed(t, fixture(t, Development, "1.12.0-dev.2"))
	releases, err := json.Marshal([]any{
		releaseInfoFixture("v1.2.0", false, false, true),
		releaseInfoFixture("v1.2.0-beta.9", true, false, true),
		releaseInfoFixture("v1.10.0", false, false, true),
		releaseInfoFixture("v1.11.0-beta.2", true, false, true),
		releaseInfoFixture("v1.12.0-dev.2", true, false, true),
		releaseInfoFixture("v1.13.0", false, false, false),
		releaseInfoFixture("v1.14.0", false, true, true),
	})
	if err != nil {
		t.Fatal(err)
	}
	assets := map[string][]byte{
		"/v1.10.0/" + ManifestAsset: stable, "/v1.10.0/" + SignatureAsset: stableSig,
		"/v1.11.0-beta.2/" + ManifestAsset: beta, "/v1.11.0-beta.2/" + SignatureAsset: betaSig,
		"/v1.12.0-dev.2/" + ManifestAsset: dev, "/v1.12.0-dev.2/" + SignatureAsset: devSig,
	}
	client := Client{
		PublicKey: syntheticKey().Public().(ed25519.PublicKey),
		HTTPClient: &http.Client{Transport: roundTrip(func(req *http.Request) *http.Response {
			switch req.URL.Host {
			case "api.github.com":
				if strings.HasSuffix(req.URL.Path, "/releases") {
					return response(req, 200, releases)
				}
				if strings.HasSuffix(req.URL.Path, "/tags/v1.10.0") {
					data, _ := json.Marshal(releaseInfoFixture("v1.10.0", false, false, true))
					return response(req, 200, data)
				}
			case "github.com":
				for suffix, body := range assets {
					if strings.HasSuffix(req.URL.Path, suffix) {
						return response(req, 200, body)
					}
				}
			}
			t.Errorf("unexpected release request: %s", req.URL)
			return response(req, 404, nil)
		})},
	}
	for channel, expected := range map[Channel]string{Stable: "1.10.0", Beta: "1.11.0-beta.2", Development: "1.12.0-dev.2"} {
		got, err := client.Fetch(context.Background(), channel)
		if err != nil || got.Manifest().Version != expected {
			t.Errorf("Fetch(%q) = %q, %v; want %q", channel, got.Manifest().Version, err, expected)
		}
	}
	got, err := client.FetchVersion(context.Background(), Stable, "v1.10.0")
	if err != nil || got.Manifest().Version != "1.10.0" {
		t.Fatalf("FetchVersion = %q, %v", got.Manifest().Version, err)
	}
}

func TestNativeDownload(t *testing.T) {
	manifest := fixture(t, Stable, "1.2.3")
	rpm := manifest.Packages[0]
	rpm.Name = strings.TrimSuffix(rpm.Name, ".deb") + ".rpm"
	rpm.Format = "rpm"
	rpm.URL, _ = AssetURL(DefaultRepo, manifest.Version, rpm.Name)
	manifest.Packages = append(manifest.Packages, rpm)
	verified := authenticated(t, manifest)

	if _, err := verified.Package("linux", "amd64"); err == nil {
		t.Fatal("ambiguous native package was silently selected")
	}
	if _, err := verified.Package("linux", "arm64", "rpm"); err == nil {
		t.Fatal("unexpected architecture was selected")
	}

	dir := t.TempDir()
	destination := filepath.Join(dir, rpm.Name)
	content := packageBytes
	redirectHost := "release-assets.githubusercontent.com"
	client := &http.Client{Transport: roundTrip(func(req *http.Request) *http.Response {
		switch req.URL.Host {
		case "github.com":
			redirect := response(req, 302, nil)
			redirect.Header.Set("Location", "https://"+redirectHost+"/binary?temporary=1")
			return redirect
		case "release-assets.githubusercontent.com":
			return response(req, 200, []byte(content))
		default:
			t.Errorf("unsafe redirect followed: %s", req.URL.Host)
			return response(req, 404, nil)
		}
	})}
	if err := verified.DownloadPackageFormat(context.Background(), client, "linux", "amd64", "rpm", destination); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(destination); err != nil || string(got) != packageBytes {
		t.Fatalf("installed package = %q, %v", got, err)
	}
	content = strings.Repeat("x", len(packageBytes))
	if err := verified.DownloadPackageFormat(context.Background(), client, "linux", "amd64", "rpm", destination); err == nil {
		t.Fatal("tampered package passed verification")
	}
	if got, err := os.ReadFile(destination); err != nil || string(got) != packageBytes {
		t.Fatalf("failed download overwrote destination: %q, %v", got, err)
	}
	redirectHost = "untrusted.invalid"
	if err := verified.DownloadPackageFormat(context.Background(), client, "linux", "amd64", "rpm", destination); err == nil {
		t.Fatal("unexpected asset redirect accepted")
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("download left temporary data: %v, %v", entries, err)
	}
}
