package release

import (
	"context"
	"crypto/ed25519"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"
)

const (
	releasesPerPage = 100
	maxReleasePages = 10
	apiResponseSize = 8 << 20
)

var repoPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,99}/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$`)

// Client finds publicly available, signed releases. GitHub provides release
// discovery; the trusted public key authenticates each selected manifest.
type Client struct {
	Repository string
	PublicKey  ed25519.PublicKey
	HTTPClient *http.Client
}

type releaseInfo struct {
	Tag        string `json:"tag_name"`
	Draft      bool   `json:"draft"`
	Prerelease bool   `json:"prerelease"`
	Assets     []struct {
		Name string `json:"name"`
	} `json:"assets"`
}

func (r releaseInfo) hasMetadata() bool {
	var manifest, signature bool
	for _, asset := range r.Assets {
		manifest = manifest || asset.Name == ManifestAsset
		signature = signature || asset.Name == SignatureAsset
	}
	return manifest && signature
}

func (c Client) repository(channel Channel) (string, error) {
	if !validChannel(channel) {
		return "", errors.New("unknown release channel")
	}
	if len(c.PublicKey) != ed25519.PublicKeySize {
		return "", errors.New("invalid trusted release key")
	}
	repository := c.Repository
	if repository == "" {
		repository = DefaultRepo
	}
	if !repoPattern.MatchString(repository) || strings.HasSuffix(repository, ".git") {
		return "", errors.New("invalid GitHub release repository")
	}
	return repository, nil
}

// AssetURL returns the canonical URL for one asset in a versioned release.
func AssetURL(repository, version, name string) (string, error) {
	if !repoPattern.MatchString(repository) || strings.HasSuffix(repository, ".git") || !assetPattern.MatchString(name) {
		return "", errors.New("invalid GitHub release asset location")
	}
	if _, err := parseVersion(version); err != nil {
		return "", err
	}
	u := url.URL{Scheme: "https", Host: "github.com", Path: "/" + repository + "/releases/download/v" + version + "/" + name}
	return u.String(), nil
}

// Fetch discovers the highest published version with signed metadata for a
// channel. Selection by itself is not a downgrade guard; compare against the
// installed version before performing an automatic update.
func (c Client) Fetch(ctx context.Context, channel Channel) (Verified, error) {
	repository, err := c.repository(channel)
	if err != nil {
		return Verified{}, err
	}
	var target string
	var targetVersion version
	for page := 1; page <= maxReleasePages; page++ {
		address := fmt.Sprintf("https://api.github.com/repos/%s/releases?per_page=%d&page=%d", repository, releasesPerPage, page)
		var releases []releaseInfo
		if err := getJSON(ctx, c.HTTPClient, address, &releases); err != nil {
			return Verified{}, err
		}
		for _, info := range releases {
			if info.Draft || info.Prerelease != (channel != Stable) || !strings.HasPrefix(info.Tag, "v") || !info.hasMetadata() {
				continue
			}
			name := strings.TrimPrefix(info.Tag, "v")
			candidate, err := parseVersion(name)
			if err != nil || !candidate.matchesChannel(channel) {
				continue
			}
			if target == "" {
				target, targetVersion = name, candidate
				continue
			}
			order := candidate.compare(targetVersion)
			if order > 0 || order == 0 && name > target {
				target, targetVersion = name, candidate
			}
		}
		if len(releases) < releasesPerPage {
			break
		}
	}
	if target == "" {
		return Verified{}, errors.New("no published signed release was found for this channel")
	}
	return c.fetchMetadata(ctx, repository, channel, target)
}

// FetchVersion fetches a specific published release and checks its signed
// version, repository and channel against the requested selection.
func (c Client) FetchVersion(ctx context.Context, channel Channel, name string) (Verified, error) {
	repository, err := c.repository(channel)
	if err != nil {
		return Verified{}, err
	}
	name = strings.TrimPrefix(name, "v")
	if err := ValidateChannelVersion(channel, name); err != nil {
		return Verified{}, err
	}
	var info releaseInfo
	address := "https://api.github.com/repos/" + repository + "/releases/tags/" + url.PathEscape("v"+name)
	if err := getJSON(ctx, c.HTTPClient, address, &info); err != nil {
		return Verified{}, err
	}
	if info.Tag != "v"+name || info.Draft || info.Prerelease != (channel != Stable) || !info.hasMetadata() {
		return Verified{}, errors.New("no published signed release for this version and channel")
	}
	return c.fetchMetadata(ctx, repository, channel, name)
}

func (c Client) fetchMetadata(ctx context.Context, repository string, channel Channel, name string) (Verified, error) {
	manifestURL, err := AssetURL(repository, name, ManifestAsset)
	if err != nil {
		return Verified{}, err
	}
	signatureURL, err := AssetURL(repository, name, SignatureAsset)
	if err != nil {
		return Verified{}, err
	}
	data, err := getSmall(ctx, c.HTTPClient, manifestURL, manifestLimit, false)
	if err != nil {
		return Verified{}, err
	}
	signature, err := getSmall(ctx, c.HTTPClient, signatureURL, 256, false)
	if err != nil {
		return Verified{}, err
	}
	return c.verifySelected(repository, channel, name, data, signature)
}

// ReadBundle uses the same trust key, repository and channel as GitHub discovery.
// The caller selects a directory containing the two signed release assets.
func (c Client) ReadBundle(dir string, channel Channel, version string) (Verified, error) {
	repository, err := c.repository(channel)
	if err != nil {
		return Verified{}, err
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return Verified{}, err
	}
	defer root.Close()
	read := func(name string, limit int64) ([]byte, error) {
		f, err := root.Open(name)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		return io.ReadAll(io.LimitReader(f, limit+1))
	}
	data, err := read(ManifestAsset, manifestLimit)
	if err != nil {
		return Verified{}, err
	}
	signature, err := read(SignatureAsset, 256)
	if err != nil {
		return Verified{}, err
	}
	return c.verifySelected(repository, channel, version, data, signature)
}

func (c Client) verifySelected(repository string, channel Channel, name string, data, signature []byte) (Verified, error) {
	verified, err := Verify(c.PublicKey, data, signature, channel)
	if err != nil {
		return Verified{}, err
	}
	m := verified.manifest
	if (name != "" && m.Version != name) || !strings.HasPrefix(m.BridgeImage, "ghcr.io/"+strings.ToLower(repository)+"@") {
		return Verified{}, errors.New("signed release metadata does not match the selected repository or version")
	}
	return verified, nil
}

func getJSON(ctx context.Context, client *http.Client, address string, result any) error {
	body, err := getSmall(ctx, client, address, apiResponseSize, true)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(body, result); err != nil {
		return errors.New("invalid GitHub release response")
	}
	return nil
}

func getSmall(ctx context.Context, client *http.Client, address string, limit int64, api bool) ([]byte, error) {
	response, err := get(ctx, client, address, api)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.ContentLength > limit {
		return nil, errors.New("release metadata exceeds its size limit")
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil || int64(len(data)) > limit {
		return nil, errors.New("could not read release metadata within its size limit")
	}
	return data, nil
}

func permittedRedirect(address *url.URL) bool {
	switch address.Host {
	case "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com":
		return plainHTTPS(address, address.Host)
	default:
		return false
	}
}

func get(ctx context.Context, original *http.Client, address string, api bool) (*http.Response, error) {
	// Copy the caller's transport configuration without allowing a shared cookie
	// jar or arbitrary redirect targets on these public downloads.
	client := http.Client{Timeout: 2 * time.Minute}
	if original != nil {
		client = *original
		client.Jar = nil
		if client.Timeout <= 0 {
			client.Timeout = 2 * time.Minute
		}
	}
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if api || len(via) >= 5 || !permittedRedirect(req.URL) {
			return errors.New("unexpected release redirect")
		}
		return nil
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, errors.New("invalid release download request")
	}
	request.Header.Set("User-Agent", "voice-call-manager")
	request.Header.Set("Accept-Encoding", "identity")
	if api {
		request.Header.Set("Accept", "application/vnd.github+json")
	} else {
		request.Header.Set("Accept", "application/octet-stream")
	}
	response, err := client.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("could not download release data from GitHub")
	}
	if response.StatusCode != http.StatusOK {
		response.Body.Close()
		return nil, fmt.Errorf("GitHub release download returned HTTP %d", response.StatusCode)
	}
	return response, nil
}
