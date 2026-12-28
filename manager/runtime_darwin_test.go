package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type homebrewTestTransport func(*http.Request) (*http.Response, error)

func (f homebrewTestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestHomebrewDownload(t *testing.T) {
	const packageURL = "https://github.com/Homebrew/brew/releases/download/7.0.22/Homebrew.pkg"
	const payload = "synthetic installer data"
	digest := sha256.Sum256([]byte(payload))
	for _, test := range []struct {
		name, url, body string
		valid           bool
	}{
		{"verified", packageURL, payload, true},
		{"digest mismatch", packageURL, strings.Repeat("x", len(payload)), false},
		{"truncated", packageURL, payload[:4], false},
		{"unofficial asset", "https://github.com/untrusted/brew/releases/download/7.0.22/Homebrew.pkg", payload, false},
	} {
		t.Run(test.name, func(t *testing.T) {
			metadata := fmt.Sprintf(`{"tag_name":"7.0.22","assets":[{"name":"Homebrew.pkg","browser_download_url":%q,"size":%d,"digest":"sha256:%x"}]}`, test.url, len(payload), digest)
			client := &http.Client{Transport: homebrewTestTransport(func(req *http.Request) (*http.Response, error) {
				body := test.body
				if req.URL.String() == homebrewReleaseAPI {
					body = metadata
				} else if req.URL.String() != packageURL {
					t.Fatalf("unexpected asset request: %s", req.URL)
				}
				return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body))}, nil
			})}
			dest := filepath.Join(t.TempDir(), homebrewPackage)
			err := downloadHomebrew(t.Context(), client, dest)
			data, readErr := os.ReadFile(dest)
			if test.valid {
				if err != nil || readErr != nil || string(data) != payload {
					t.Fatalf("package verification failed: %v, %v", err, readErr)
				}
			} else if err == nil || !errors.Is(readErr, os.ErrNotExist) {
				t.Fatalf("unverified package was retained: %v, %v", err, readErr)
			}
		})
	}
}

func TestHomebrewTrustRestrictions(t *testing.T) {
	const origin = "origin=Developer ID Installer: Patrick Linnane (927JGANW46)"
	const notarized = "source=Notarized Developer ID\n"
	if !trustedHomebrewInstaller(notarized+origin) || trustedHomebrewInstaller(origin) ||
		trustedHomebrewInstaller(notarized+strings.Replace(origin, "927JGANW46", "CONTESTED1", 1)) ||
		trustedHomebrewInstaller(notarized+origin+" untrusted suffix") {
		t.Fatal("unexpected installer signature assessment")
	}
	assetRequest, err := http.NewRequestWithContext(context.Background(), http.MethodGet, homebrewReleasePage, nil)
	if err != nil {
		t.Fatal(err)
	}
	for address, want := range map[string]bool{
		"https://release-assets.githubusercontent.com/package":   true,
		"https://objects.githubusercontent.com/package":          true,
		"http://release-assets.githubusercontent.com/package":    false,
		"https://release-assets.githubusercontent.com.evil.test": false,
		"https://example.org/Homebrew.pkg":                       false,
	} {
		req, err := http.NewRequestWithContext(context.Background(), http.MethodGet, address, nil)
		if err != nil || (homebrewRedirect(req, []*http.Request{assetRequest}) == nil) != want {
			t.Fatalf("unexpected redirect policy for %s", address)
		}
	}
}
