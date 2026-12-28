// sparkle-feed writes a signed, single-package appcast as a release sidecar.
package main

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"html"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
)

var (
	versionPattern      = regexp.MustCompile(`^(\d+\.\d+\.\d+)(?:-(dev|beta)\.(\d+))?$`)
	repositoryPattern   = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]*/[A-Za-z0-9][A-Za-z0-9_.-]*$`)
	architecturePattern = regexp.MustCompile(`_(amd64|arm64)\.pkg$`)
)

func buildVersion(version string) (string, error) {
	parts := versionPattern.FindStringSubmatch(version)
	if parts == nil {
		return "", errors.New("expected a plain release version")
	}
	if parts[2] == "dev" {
		return parts[1] + "d" + parts[3], nil
	}
	if parts[2] == "beta" {
		return parts[1] + "b" + parts[3], nil
	}
	return parts[1], nil
}

func signingKey(encoded, public string) (ed25519.PrivateKey, error) {
	secret, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || (len(secret) != ed25519.SeedSize && len(secret) != ed25519.PrivateKeySize) {
		return nil, errors.New("expected the Sparkle Ed25519 signing key")
	}
	defer clear(secret)
	key := ed25519.NewKeyFromSeed(secret[:ed25519.SeedSize])
	if base64.StdEncoding.EncodeToString(key.Public().(ed25519.PublicKey)) != public {
		clear(key)
		return nil, errors.New("Sparkle public and private keys do not match")
	}
	return key, nil
}

func signedFeed(packageBytes []byte, address, version, build string, key ed25519.PrivateKey) []byte {
	packageSignature := base64.StdEncoding.EncodeToString(ed25519.Sign(key, packageBytes))
	var feed bytes.Buffer
	fmt.Fprintf(&feed, `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" version="2.0">
<channel>
 <title>Voice Call MCP</title>
 <sparkle:bundleIdentifier>com.voicecallmcp.app</sparkle:bundleIdentifier>
 <item>
  <title>Voice Call MCP %s</title>
  <sparkle:version>%s</sparkle:version>
  <sparkle:shortVersionString>%s</sparkle:shortVersionString>
  <sparkle:minimumSystemVersion>13.0</sparkle:minimumSystemVersion>
  <enclosure url="%s" length="%d" type="application/octet-stream" sparkle:installationType="package" sparkle:edSignature="%s"/>
 </item>
</channel>
</rss>`, html.EscapeString(version), html.EscapeString(build), html.EscapeString(version), html.EscapeString(address), len(packageBytes), packageSignature)
	feedLength := feed.Len()
	feedSignature := base64.StdEncoding.EncodeToString(ed25519.Sign(key, feed.Bytes()))
	fmt.Fprintf(&feed, "<!-- sparkle-signatures:\nedSignature: %s\nlength: %d\n-->\n", feedSignature, feedLength)
	return feed.Bytes()
}

func build() error {
	if len(os.Args) != 5 {
		return errors.New("expected package, version, repository and release tag")
	}
	filename, version, repository, tag := os.Args[1], os.Args[2], os.Args[3], os.Args[4]
	build, err := buildVersion(version)
	if err != nil {
		return err
	}
	if !repositoryPattern.MatchString(repository) || len(tag) < 2 || tag[0] != 'v' || !versionPattern.MatchString(tag[1:]) {
		return errors.New("expected a GitHub repository and release tag")
	}
	name := filepath.Base(filename)
	arch := architecturePattern.FindStringSubmatch(name)
	if arch == nil || name != "voice-call-manager_"+version+"_darwin_"+arch[1]+".pkg" {
		return errors.New("package name does not match the selected manager release")
	}
	stat, err := os.Lstat(filename)
	if err != nil || !stat.Mode().IsRegular() || stat.Size() <= 0 || stat.Size() > 512<<20 {
		return errors.New("expected a finished macOS package")
	}
	key, err := signingKey(os.Getenv("SPARKLE_PRIVATE_ED_KEY"), os.Getenv("SPARKLE_PUBLIC_ED_KEY"))
	if err != nil {
		return err
	}
	defer clear(key)
	contents, err := os.ReadFile(filename)
	if err != nil {
		return err
	}
	address := (&url.URL{Scheme: "https", Host: "github.com", Path: "/" + repository + "/releases/download/" + tag + "/" + name}).String()
	return os.WriteFile(filename+".sparkle.xml", signedFeed(contents, address, version, build, key), 0644)
}

func main() {
	if err := build(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
