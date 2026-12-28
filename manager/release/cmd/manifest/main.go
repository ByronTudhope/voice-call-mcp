// Command manifest prepares and checks signed distribution metadata.
package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"

	"github.com/ByronTudhope/voice-call-mcp/manager/release"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, "release manifest:", err)
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return errors.New("choose version, sign or verify")
	}
	switch args[0] {
	case "version":
		return checkVersion(args[1:])
	case "sign":
		return sign(args[1:])
	case "verify":
		return verify(args[1:])
	default:
		return errors.New("unknown command; choose version, sign or verify")
	}
}

func checkVersion(args []string) error {
	flags := flag.NewFlagSet("version", flag.ContinueOnError)
	channel := flags.String("channel", "", "release channel")
	version := flags.String("version", "", "plain SemVer")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return errors.New("unexpected version arguments")
	}
	return release.ValidateChannelVersion(release.Channel(*channel), *version)
}

func trustedKey() (ed25519.PublicKey, error) {
	raw, err := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(os.Getenv("VOICE_RELEASE_KEY")))
	if err != nil || len(raw) != ed25519.PublicKeySize {
		return nil, errors.New("VOICE_RELEASE_KEY must contain the base64 trusted public key")
	}
	return ed25519.PublicKey(raw), nil
}

func signingKey(trusted ed25519.PublicKey) (ed25519.PrivateKey, error) {
	raw, err := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(os.Getenv("VOICE_RELEASE_SIGNING_KEY")))
	if err != nil || len(raw) != ed25519.SeedSize && len(raw) != ed25519.PrivateKeySize {
		return nil, errors.New("VOICE_RELEASE_SIGNING_KEY must contain the base64 signing seed or private key")
	}
	key := ed25519.NewKeyFromSeed(raw[:ed25519.SeedSize])
	if len(raw) == ed25519.PrivateKeySize && !bytes.Equal(raw, key) {
		return nil, errors.New("release signing key is invalid")
	}
	if !key.Public().(ed25519.PublicKey).Equal(trusted) {
		return nil, errors.New("release signing key does not match the trusted public key")
	}
	return key, nil
}

func sign(args []string) error {
	flags := flag.NewFlagSet("sign", flag.ContinueOnError)
	repository := flags.String("repository", release.DefaultRepo, "owner/repository on GitHub")
	channel := flags.String("channel", "", "release channel")
	version := flags.String("version", "", "bridge release version")
	managerVersion := flags.String("manager-version", "", "version embedded in manager packages")
	commit := flags.String("commit", "", "full source commit")
	bridge := flags.String("bridge-image", "", "digest-pinned multi-platform bridge image")
	asterisk := flags.String("asterisk-image", release.AsteriskPin, "digest-pinned external Asterisk image")
	asteriskVersion := flags.String("asterisk-version", release.AsteriskVer, "external Asterisk version")
	compatibility := flags.String("compatibility", "", "bridge update compatibility JSON")
	packages := flags.String("packages", "", "directory containing the native packages")
	output := flags.String("output", "", "directory for the signed metadata")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 || *compatibility == "" || *packages == "" || *output == "" {
		return errors.New("sign requires -compatibility, -packages and -output")
	}
	if err := release.ValidateChannelVersion(release.Channel(*channel), *version); err != nil {
		return err
	}
	trusted, err := trustedKey()
	if err != nil {
		return err
	}
	if strings.TrimSpace(os.Getenv("SPARKLE_PUBLIC_ED_KEY")) == base64.StdEncoding.EncodeToString(trusted) {
		return errors.New("use a separate key for Sparkle package signing")
	}
	key, err := signingKey(trusted)
	if err != nil {
		return err
	}
	compatibilityData, err := os.ReadFile(*compatibility)
	if err != nil {
		return err
	}
	var dataSchema release.Compatibility
	if err := json.Unmarshal(compatibilityData, &dataSchema); err != nil {
		return errors.New("invalid bridge update compatibility JSON")
	}
	nativePackages, err := describePackages(*packages, *repository, *version, *managerVersion)
	if err != nil {
		return err
	}
	manifest := release.Manifest{
		FormatVersion: release.FormatVersion, Channel: release.Channel(*channel), Version: *version,
		ManagerVersion: *managerVersion, AsteriskVersion: *asteriskVersion, Commit: *commit,
		BridgeImage: *bridge, AsteriskImage: *asterisk, Packages: nativePackages, DataSchema: dataSchema,
	}
	data, signature, err := release.Sign(key, manifest)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(*output, 0o755); err != nil {
		return err
	}
	if err := writeNew(filepath.Join(*output, release.ManifestAsset), data); err != nil {
		return err
	}
	return writeNew(filepath.Join(*output, release.SignatureAsset), signature)
}

func describePackages(dir, repository, version, managerVersion string) ([]release.Package, error) {
	if _, err := release.CompareVersions(managerVersion, managerVersion); err != nil {
		return nil, fmt.Errorf("manager version: %w", err)
	}
	var packages []release.Package
	stem := "voice-call-manager_" + managerVersion + "_"
	const sparkleSuffix = ".sparkle.xml"
	err := filepath.WalkDir(dir, func(file string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if entry.Type()&os.ModeSymlink != 0 {
			return errors.New("package output contains an unexpected symbolic link")
		}
		name := entry.Name()
		if entry.IsDir() || !strings.HasPrefix(name, "voice-call-manager_") || strings.HasSuffix(name, ".asc") {
			return nil
		}
		if strings.HasSuffix(name, sparkleSuffix) {
			pkg := strings.TrimSuffix(file, sparkleSuffix)
			info, err := os.Lstat(pkg)
			if err != nil || !info.Mode().IsRegular() || !strings.HasSuffix(pkg, ".pkg") {
				return errors.New("Sparkle appcast is missing its macOS package")
			}
			return nil
		}
		if !entry.Type().IsRegular() || !strings.HasPrefix(name, stem) {
			return errors.New("package output does not match the manager version")
		}
		platform, format, ok := strings.Cut(strings.TrimPrefix(name, stem), ".")
		hostOS, arch, separated := strings.Cut(platform, "_")
		if !ok || !separated {
			return errors.New("invalid native package filename")
		}
		// Managers select packages by Go's GOOS, independently of the download name.
		if hostOS == "macos" {
			hostOS = "darwin"
		}
		address, err := release.AssetURL(repository, version, name)
		if err != nil {
			return err
		}
		size, digest, err := hashFile(file)
		if err != nil {
			return err
		}
		item := release.Package{
			OS: hostOS, Arch: arch, Format: format, Name: name, URL: address, SHA256: digest, Size: size,
		}
		if hostOS == "darwin" && format == "pkg" {
			if err := attachSparkleFeed(file+sparkleSuffix, &item); err != nil {
				return err
			}
		}
		packages = append(packages, item)
		return nil
	})
	return packages, err
}

func attachSparkleFeed(path string, item *release.Package) error {
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() || info.Size() == 0 || info.Size() > release.SparkleFeedLimit {
		return errors.New("invalid Sparkle appcast file")
	}
	feed, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	key, err := base64.StdEncoding.Strict().DecodeString(strings.TrimSpace(os.Getenv("SPARKLE_PUBLIC_ED_KEY")))
	item.SparkleFeed = string(feed)
	if err != nil || !item.VerifySparkleFeed(ed25519.PublicKey(key)) {
		return errors.New("Sparkle appcast signature does not match SPARKLE_PUBLIC_ED_KEY")
	}
	return nil
}

func hashFile(name string) (int64, string, error) {
	file, err := os.Open(name)
	if err != nil {
		return 0, "", err
	}
	defer file.Close()
	hash := sha256.New()
	size, err := io.Copy(hash, file)
	if err != nil {
		return 0, "", err
	}
	return size, hex.EncodeToString(hash.Sum(nil)), nil
}

func writeNew(name string, data []byte) error {
	file, err := os.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	_, writeErr := file.Write(data)
	return errors.Join(writeErr, file.Close())
}

func verify(args []string) error {
	flags := flag.NewFlagSet("verify", flag.ContinueOnError)
	channel := flags.String("channel", "", "release channel")
	metadata := flags.String("metadata", "", "directory containing the signed metadata")
	packages := flags.String("packages", "", "directory with copies of the signed native packages")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 || *metadata == "" {
		return errors.New("verify requires -metadata")
	}
	trusted, err := trustedKey()
	if err != nil {
		return err
	}
	data, err := os.ReadFile(filepath.Join(*metadata, release.ManifestAsset))
	if err != nil {
		return err
	}
	signature, err := os.ReadFile(filepath.Join(*metadata, release.SignatureAsset))
	if err != nil {
		return err
	}
	verified, err := release.Verify(trusted, data, signature, release.Channel(*channel))
	if err != nil {
		return err
	}
	if *packages == "" {
		return nil
	}
	files := make(map[string]string)
	if err := filepath.WalkDir(*packages, func(file string, entry fs.DirEntry, err error) error {
		if err != nil || !entry.Type().IsRegular() {
			return err
		}
		if files[entry.Name()] != "" {
			return errors.New("duplicate file in package directory")
		}
		files[entry.Name()] = file
		return nil
	}); err != nil {
		return err
	}
	for _, item := range verified.Manifest().Packages {
		file, err := os.Open(files[item.Name])
		if err != nil {
			return err
		}
		verifyErr := release.VerifyPackage(item, file)
		if err := errors.Join(verifyErr, file.Close()); err != nil {
			return fmt.Errorf("verify %s: %w", item.Name, err)
		}
	}
	return nil
}
