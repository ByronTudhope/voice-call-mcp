package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"

	"golang.org/x/sys/unix"
)

func macVirtualization() (uint32, error) {
	return unix.SysctlUint32("kern.hv_support")
}

const (
	homebrewReleaseAPI  = "https://api.github.com/repos/Homebrew/brew/releases/latest"
	homebrewReleasePage = "https://github.com/Homebrew/brew/releases/latest"
	homebrewPackage     = "Homebrew.pkg"
	homebrewPrefix      = "/opt/homebrew"
	homebrewMaxMetadata = 512 << 10
	homebrewMaxPackage  = 512 << 20
)

var homebrewTag = regexp.MustCompile(`^[0-9]+\.[0-9]+\.[0-9]+$`)

func homebrewPath() string {
	for _, name := range []string{"brew", homebrewPrefix + "/bin/brew", "/usr/local/bin/brew"} {
		if path, err := exec.LookPath(name); err == nil {
			return path
		}
	}
	return ""
}

func existingHomebrewPrefix() bool {
	for _, prefix := range []string{homebrewPrefix, "/usr/local/Homebrew"} {
		if _, err := os.Lstat(prefix); !errors.Is(err, os.ErrNotExist) {
			return true
		}
	}
	return false
}

func ensureHomebrew(ctx context.Context) error {
	if homebrewPath() != "" {
		return nil
	}
	if existingHomebrewPrefix() {
		return errors.New("Homebrew already has a folder on this Mac. Repair that installation, then retry")
	}
	if runtime.GOARCH != "arm64" {
		arm, _ := exec.CommandContext(ctx, "/usr/sbin/sysctl", "-n", "hw.optional.arm64").Output()
		if strings.TrimSpace(string(arm)) != "1" {
			return homebrewInstructions(ctx, "Homebrew's package requires Apple silicon.")
		}
	}
	dir, err := os.MkdirTemp("", "voice-call-homebrew-")
	if err != nil {
		return homebrewInstructions(ctx, "The Homebrew package could not be prepared.")
	}
	defer os.RemoveAll(dir)
	pkg := filepath.Join(dir, homebrewPackage)
	client := &http.Client{Timeout: 5 * time.Minute, CheckRedirect: homebrewRedirect}
	if err := downloadHomebrew(ctx, client, pkg); err != nil {
		return homebrewInstructions(ctx, "The official Homebrew package could not be verified.")
	}
	assessment, cancel := context.WithTimeout(ctx, 30*time.Second)
	output, err := exec.CommandContext(assessment, "/usr/sbin/spctl", "--assess", "--type", "install", "-vv", pkg).CombinedOutput()
	cancel()
	if err != nil || !trustedHomebrewInstaller(string(output)) {
		return homebrewInstructions(ctx, "macOS could not confirm the expected Homebrew installer signature.")
	}
	if homebrewPath() != "" {
		return nil
	}
	if existingHomebrewPrefix() {
		return errors.New("Homebrew already has a folder on this Mac. Finish that installation, then retry")
	}
	if err := exec.CommandContext(ctx, "/usr/bin/open", "-n", "-W", "-a", "/System/Library/CoreServices/Installer.app", pkg).Run(); err != nil {
		return homebrewInstructions(ctx, "macOS Installer could not be opened.")
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if homebrewPath() == "" {
		return errors.New("Homebrew setup ended before Homebrew was available. Finish installing it, then retry")
	}
	return nil
}

func homebrewInstructions(ctx context.Context, message string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	_ = exec.CommandContext(ctx, "/usr/bin/open", homebrewReleasePage).Run()
	if err := ctx.Err(); err != nil {
		return err
	}
	return errors.New(message + " Follow the official installation instructions, then retry. " + homebrewReleasePage)
}

func trustedHomebrewInstaller(assessment string) bool {
	// Homebrew published this identity in its discussion of the signing key rotation.
	var notarized, trustedSigner bool
	for _, line := range strings.Split(assessment, "\n") {
		switch strings.TrimSpace(line) {
		case "source=Notarized Developer ID":
			notarized = true
		case "origin=Developer ID Installer: Patrick Linnane (927JGANW46)":
			trustedSigner = true
		}
	}
	return notarized && trustedSigner
}

func homebrewRedirect(req *http.Request, via []*http.Request) error {
	if len(via) == 0 || len(via) >= 4 || req.URL.Scheme != "https" || req.URL.User != nil {
		return http.ErrUseLastResponse
	}
	switch req.URL.Host {
	case "release-assets.githubusercontent.com", "objects.githubusercontent.com":
		if via[0].URL.Host == "github.com" {
			return nil
		}
	}
	return http.ErrUseLastResponse
}

type homebrewAsset struct {
	Name   string `json:"name"`
	URL    string `json:"browser_download_url"`
	Digest string `json:"digest"`
	Size   int64  `json:"size"`
}

func downloadHomebrew(ctx context.Context, client *http.Client, dest string) error {
	metadata, err := getHomebrew(ctx, client, homebrewReleaseAPI)
	if err != nil {
		return err
	}
	data, err := io.ReadAll(io.LimitReader(metadata, homebrewMaxMetadata+1))
	metadata.Close()
	var release struct {
		Tag        string          `json:"tag_name"`
		Draft      bool            `json:"draft"`
		Prerelease bool            `json:"prerelease"`
		Assets     []homebrewAsset `json:"assets"`
	}
	if err != nil || len(data) > homebrewMaxMetadata || json.Unmarshal(data, &release) != nil ||
		!homebrewTag.MatchString(release.Tag) || release.Draft || release.Prerelease {
		return errors.New("invalid Homebrew release metadata")
	}
	for _, asset := range release.Assets {
		if asset.Name == homebrewPackage {
			return saveHomebrewPackage(ctx, client, release.Tag, asset, dest)
		}
	}
	return errors.New("the official Homebrew release has no package")
}

func saveHomebrewPackage(ctx context.Context, client *http.Client, tag string, asset homebrewAsset, dest string) (err error) {
	expected := "https://github.com/Homebrew/brew/releases/download/" + tag + "/" + homebrewPackage
	digest, ok := strings.CutPrefix(asset.Digest, "sha256:")
	decoded, decodeErr := hex.DecodeString(digest)
	if asset.URL != expected || !ok || decodeErr != nil || len(decoded) != sha256.Size || asset.Size <= 0 || asset.Size > homebrewMaxPackage {
		return errors.New("invalid Homebrew package metadata")
	}
	body, err := getHomebrew(ctx, client, expected)
	if err != nil {
		return err
	}
	defer body.Close()
	file, err := os.OpenFile(dest, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			_ = os.Remove(dest)
		}
	}()
	hash := sha256.New()
	size, copyErr := io.Copy(io.MultiWriter(file, hash), io.LimitReader(body, asset.Size+1))
	if err := errors.Join(copyErr, file.Close()); err != nil {
		return err
	}
	if size != asset.Size || !strings.EqualFold(hex.EncodeToString(hash.Sum(nil)), digest) {
		return errors.New("Homebrew package does not match the official release")
	}
	return nil
}

func getHomebrew(ctx context.Context, client *http.Client, address string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "Voice Call MCP")
	response, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	if response.StatusCode != http.StatusOK {
		response.Body.Close()
		return nil, errors.New("the official Homebrew release could not be downloaded")
	}
	return response.Body, nil
}
