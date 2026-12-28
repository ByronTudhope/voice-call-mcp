package release

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
)

// VerifyPackage checks the signed byte count and SHA-256 without retaining any
// package bytes. Select the Package from a Verified manifest first.
func VerifyPackage(p Package, contents io.Reader) error {
	return copyVerified(p, io.Discard, contents)
}

func copyVerified(p Package, destination io.Writer, contents io.Reader) error {
	if err := p.validate(); err != nil {
		return err
	}
	hash := sha256.New()
	n, err := io.Copy(io.MultiWriter(destination, hash), io.LimitReader(contents, p.Size+1))
	if err != nil {
		return errors.New("could not read or store the native manager package")
	}
	if n != p.Size {
		return errors.New("native manager package size does not match the signed manifest")
	}
	expected, err := hex.DecodeString(p.SHA256)
	if err != nil || !bytes.Equal(hash.Sum(nil), expected) {
		return errors.New("native manager package digest does not match the signed manifest")
	}
	return nil
}

// DownloadPackage selects a platform and publishes it at destination only
// after checking its byte count and digest.
func (v Verified) DownloadPackage(ctx context.Context, client *http.Client, os, arch, destination string) error {
	p, err := v.Package(os, arch)
	if err != nil {
		return err
	}
	return downloadPackage(ctx, client, p, destination)
}

// DownloadPackageFormat selects a particular installer format before download.
func (v Verified) DownloadPackageFormat(ctx context.Context, client *http.Client, os, arch, format, destination string) error {
	p, err := v.Package(os, arch, format)
	if err != nil {
		return err
	}
	return downloadPackage(ctx, client, p, destination)
}

func downloadPackage(ctx context.Context, client *http.Client, p Package, destination string) error {
	response, err := get(ctx, client, p.URL, false)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.ContentLength >= 0 && response.ContentLength != p.Size {
		return errors.New("native manager package size does not match the signed manifest")
	}

	file, err := os.CreateTemp(filepath.Dir(destination), ".voice-manager-download-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if err := copyVerified(p, file, response.Body); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), destination)
}
