// Package release verifies release metadata and native manager packages using
// the manager's trusted Ed25519 public key.
package release

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
)

const (
	FormatVersion  = 1
	ManifestAsset  = "voice-call-manifest.json"
	SignatureAsset = "voice-call-manifest.ed25519"
	AsteriskPin    = "andrius/asterisk:22.12.0_debian-trixie@sha256:ba91ad6ad67646e68c4d7b5557908e8dda5b81bd1da64f4f1f235077686d5f7f"
	AsteriskVer    = "22.12.0"
	DefaultRepo    = "ByronTudhope/voice-call-mcp"
	manifestLimit  = 256 << 10
	maxPackageSize = 512 << 20
)

var (
	commitPattern = regexp.MustCompile(`^[a-f0-9]{40}$`)
	digestPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)
	bridgePattern = regexp.MustCompile(`^ghcr\.io/[a-z0-9][a-z0-9._-]*/[a-z0-9][a-z0-9._-]*@sha256:[a-f0-9]{64}$`)
	pbxPattern    = regexp.MustCompile(`^(?:docker\.io/)?andrius/asterisk:[a-zA-Z0-9_.-]+@sha256:[a-f0-9]{64}$`)
	assetPattern  = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,179}$`)
)

// Manifest describes one released build. Version names the bridge release.
// ManagerVersion and AsteriskVersion can change independently.
type Manifest struct {
	FormatVersion   int           `json:"format_version"`
	Channel         Channel       `json:"channel"`
	Version         string        `json:"version"`
	ManagerVersion  string        `json:"manager_version"`
	AsteriskVersion string        `json:"asterisk_version"`
	Commit          string        `json:"commit"`
	BridgeImage     string        `json:"bridge_image"`
	AsteriskImage   string        `json:"asterisk_image"`
	Packages        []Package     `json:"packages"`
	DataSchema      Compatibility `json:"data_schema"`
}

// Package describes one host-native manager download.
type Package struct {
	OS          string `json:"os"`
	Arch        string `json:"arch"`
	Format      string `json:"format"`
	Name        string `json:"name"`
	URL         string `json:"url"`
	SHA256      string `json:"sha256"`
	Size        int64  `json:"size"`
	SparkleFeed string `json:"sparkle_feed,omitempty"`
}

// Compatibility declares the released bridge's persisted data schema.
type Compatibility struct {
	Schema         int   `json:"schema"`
	CompatibleFrom []int `json:"compatible_from"`
	AutomaticFrom  []int `json:"automatic_from"`
}

func (c Compatibility) CanRead(schema int) bool {
	return slices.Contains(c.CompatibleFrom, schema)
}

func (c Compatibility) CanAutomaticallyUpdate(schema int) bool {
	return c.CanRead(schema) && slices.Contains(c.AutomaticFrom, schema)
}

func (c Compatibility) validate() error {
	if c.Schema < 1 || !c.CanRead(c.Schema) {
		return errors.New("release data compatibility is missing the current schema")
	}
	seen := make(map[int]bool)
	for _, supported := range c.CompatibleFrom {
		if supported < 0 || supported > c.Schema || seen[supported] {
			return errors.New("invalid compatible data schema")
		}
		seen[supported] = true
	}
	clear(seen)
	for _, automatic := range c.AutomaticFrom {
		if !c.CanRead(automatic) || seen[automatic] {
			return errors.New("invalid automatic update data schema")
		}
		seen[automatic] = true
	}
	return nil
}

func packageFormatAllowed(os, format string) bool {
	switch os {
	case "darwin":
		return format == "pkg" || format == "dmg" || format == "zip"
	case "linux":
		return format == "deb" || format == "rpm" || format == "tar.gz"
	case "windows":
		return format == "msi" || format == "zip"
	default:
		return false
	}
}

func (p Package) validate() error {
	if !packageFormatAllowed(p.OS, p.Format) ||
		(p.Arch != "amd64" && p.Arch != "arm64") ||
		!assetPattern.MatchString(p.Name) || !strings.HasSuffix(p.Name, "."+p.Format) {
		return errors.New("invalid native package platform, format or filename")
	}
	if p.Size <= 0 || p.Size > maxPackageSize || !digestPattern.MatchString(p.SHA256) {
		return errors.New("invalid native package size or digest")
	}
	u, err := url.Parse(p.URL)
	if err != nil || !plainHTTPS(u, "github.com") || u.RawQuery != "" || u.ForceQuery || u.RawPath != "" || path.Base(u.Path) != p.Name {
		return errors.New("invalid native package URL")
	}
	return nil
}

// Validate checks metadata structure before signing or using it. It does not
// authenticate a manifest received from an external source.
func (m Manifest) Validate() error {
	if m.FormatVersion != FormatVersion {
		return errors.New("unsupported release manifest format")
	}
	if err := ValidateChannelVersion(m.Channel, m.Version); err != nil {
		return fmt.Errorf("bridge version: %w", err)
	}
	if _, err := parseVersion(m.ManagerVersion); err != nil {
		return fmt.Errorf("manager version: %w", err)
	}
	pbxVersion, err := parseVersion(m.AsteriskVersion)
	tag, _, _ := strings.Cut(m.AsteriskImage, "@")
	if err != nil || len(pbxVersion.pre) != 0 || !pbxPattern.MatchString(m.AsteriskImage) ||
		!(strings.HasSuffix(tag, ":"+m.AsteriskVersion) || strings.Contains(tag, ":"+m.AsteriskVersion+"_")) {
		return errors.New("release requires a matching, digest-pinned external Asterisk image")
	}
	if !commitPattern.MatchString(m.Commit) || !bridgePattern.MatchString(m.BridgeImage) {
		return errors.New("release requires a source commit and digest-pinned GHCR bridge image")
	}
	if len(m.Packages) == 0 || len(m.Packages) > 24 {
		return errors.New("release requires native manager package metadata")
	}
	packages := make(map[[3]string]bool)
	names := make(map[string]bool)
	imageName, _, _ := strings.Cut(m.BridgeImage, "@")
	repository := strings.TrimPrefix(imageName, "ghcr.io/")
	for _, p := range m.Packages {
		if err := p.validate(); err != nil {
			return err
		}
		if p.SparkleFeed != "" && !p.validSparkleFeed(m.ManagerVersion) {
			return errors.New("Sparkle appcast does not match the signed macOS package")
		}
		key := [3]string{p.OS, p.Arch, p.Format}
		if packages[key] || names[strings.ToLower(p.Name)] {
			return errors.New("duplicate native manager package")
		}
		expected, err := AssetURL(repository, m.Version, p.Name)
		if err != nil || !sameReleaseAsset(p.URL, expected, repository) {
			return errors.New("native package does not belong to the signed bridge release")
		}
		packages[key] = true
		names[strings.ToLower(p.Name)] = true
	}
	return m.DataSchema.validate()
}

func sameReleaseAsset(actual, expected, repository string) bool {
	a, err := url.Parse(actual)
	if err != nil {
		return false
	}
	e, err := url.Parse(expected)
	if err != nil {
		return false
	}
	prefixLen := len(repository) + 1
	return len(a.Path) >= prefixLen && strings.EqualFold(a.Path[:prefixLen], e.Path[:prefixLen]) &&
		a.Path[prefixLen:] == e.Path[prefixLen:]
}

// Sign returns the manifest JSON and its detached base64 Ed25519 signature.
// The returned JSON bytes must be published without modification.
func Sign(key ed25519.PrivateKey, manifest Manifest) ([]byte, []byte, error) {
	if len(key) != ed25519.PrivateKeySize {
		return nil, nil, errors.New("invalid release signing key")
	}
	if err := manifest.Validate(); err != nil {
		return nil, nil, err
	}
	data, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return nil, nil, err
	}
	data = append(data, '\n')
	if len(data) > manifestLimit {
		return nil, nil, errors.New("signed release metadata would exceed its size limit")
	}
	signature := ed25519.Sign(key, data)
	return data, []byte(base64.StdEncoding.EncodeToString(signature) + "\n"), nil
}

// Verified holds the immutable result of checking a release signature.
type Verified struct {
	manifest Manifest
}

// Verify authenticates the exact manifest bytes before decoding any metadata.
func Verify(key ed25519.PublicKey, data, signature []byte, channel Channel) (Verified, error) {
	if len(key) != ed25519.PublicKeySize {
		return Verified{}, errors.New("invalid trusted release key")
	}
	if !validChannel(channel) {
		return Verified{}, errors.New("unknown release channel")
	}
	if len(data) == 0 || len(data) > manifestLimit || len(signature) > 256 {
		return Verified{}, errors.New("invalid signed release metadata size")
	}
	detached, err := base64.StdEncoding.Strict().DecodeString(string(bytes.TrimSpace(signature)))
	if err != nil || len(detached) != ed25519.SignatureSize || !ed25519.Verify(key, data, detached) {
		return Verified{}, errors.New("release signature verification failed")
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var manifest Manifest
	if err := decoder.Decode(&manifest); err != nil {
		return Verified{}, errors.New("invalid release manifest JSON")
	}
	if err := decoder.Decode(new(json.RawMessage)); err != io.EOF {
		return Verified{}, errors.New("unexpected data after release manifest")
	}
	if manifest.Channel != channel {
		return Verified{}, errors.New("signed release channel does not match the requested channel")
	}
	if err := manifest.Validate(); err != nil {
		return Verified{}, err
	}
	return Verified{manifest: manifest}, nil
}

// Manifest returns a copy of the authenticated release fields.
func (v Verified) Manifest() Manifest {
	copy := v.manifest
	copy.Packages = slices.Clone(copy.Packages)
	copy.DataSchema.CompatibleFrom = slices.Clone(copy.DataSchema.CompatibleFrom)
	copy.DataSchema.AutomaticFrom = slices.Clone(copy.DataSchema.AutomaticFrom)
	return copy
}

// Package selects a platform package. Specify the format when there is more
// than one package for the platform.
func (v Verified) Package(os, arch string, format ...string) (Package, error) {
	if len(format) > 1 {
		return Package{}, errors.New("select one native package format")
	}
	var chosen Package
	for _, candidate := range v.manifest.Packages {
		if candidate.OS != os || candidate.Arch != arch || len(format) == 1 && candidate.Format != format[0] {
			continue
		}
		if chosen.Name != "" {
			return Package{}, errors.New("multiple native package formats are available")
		}
		chosen = candidate
	}
	if chosen.Name == "" {
		return Package{}, errors.New("no native manager package for this platform and format")
	}
	return chosen, nil
}

func plainHTTPS(u *url.URL, host string) bool {
	return u != nil && u.Scheme == "https" && u.Opaque == "" && u.Host == host && u.User == nil && u.Fragment == ""
}
