package main

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/netip"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"filippo.io/age"
)

const (
	archiveVersion  = 1
	archiveManifest = "voice-call-export.json"
	archiveWork     = 18
	archiveEntries  = 100000
)

var (
	archiveRoots      = []string{"config", "data", "database"}
	pbxGenerationName = regexp.MustCompile(`^pbx-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$`)
	windowsDeviceName = regexp.MustCompile(`^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9]|CONIN\$|CONOUT\$)$`)
	errArchiveData    = errors.New("the encrypted export contains invalid installation data")
)

type archiveMetadata struct {
	Version int    `json:"version"`
	Schema  int    `json:"schema"`
	Address string `json:"address"`
	Policy  Policy `json:"policy"`
}

func (a archiveMetadata) valid() bool {
	if a.Version != archiveVersion || a.Schema < 0 || (a.Policy != (Policy{}) && !a.Policy.valid()) {
		return false
	}
	if a.Address == "" {
		return true
	}
	address, err := netip.ParseAddr(a.Address)
	return err == nil && address.Is4() && !address.IsMulticast() && !address.IsUnspecified() &&
		address != netip.AddrFrom4([4]byte{255, 255, 255, 255})
}

func archivePassphrase(passphrase string) error {
	if utf8.RuneCountInString(strings.TrimSpace(passphrase)) < 12 {
		return errors.New("use an export passphrase with at least 12 characters")
	}
	return nil
}

func archiveTransient(name string) bool {
	base := path.Base(name)
	switch strings.ToLower(base) {
	case ".installation", ".bridge-media.key", "bridge.crt", ".update-maintenance", ".update-status.sock", ".operation", ".service", ".stop-manager", ".cancel-install":
		return true
	}
	return strings.HasPrefix(name, "config/.current-")
}

func archivePath(name string) bool {
	if name == "" || len(name) > 4096 || !utf8.ValidString(name) || path.Clean(name) != name ||
		strings.ContainsAny(name, "\\:*?\"<>|") || archiveTransient(name) {
		return false
	}
	parts := strings.Split(name, "/")
	if !slices.Contains(archiveRoots, parts[0]) {
		return false
	}
	for _, part := range parts {
		stem, _, _ := strings.Cut(part, ".")
		if part == "" || part == "." || part == ".." || strings.HasSuffix(part, ".") ||
			strings.HasSuffix(part, " ") || windowsDeviceName.MatchString(strings.ToUpper(stem)) {
			return false
		}
		for _, r := range part {
			if r < 32 || r == 127 {
				return false
			}
		}
	}
	return true
}

type archiveReader struct {
	ctx context.Context
	io.Reader
}

func (r archiveReader) Read(data []byte) (int, error) {
	if r.ctx != nil {
		if err := r.ctx.Err(); err != nil {
			return 0, err
		}
	}
	return r.Reader.Read(data)
}

func (m *Manager) archiveRoot() (*os.Root, error) {
	if !m.ownsFiles() {
		return nil, errors.New("cannot confirm installation data ownership")
	}
	return os.OpenRoot(m.path("files"))
}

func (m *Manager) exportPath(path string) (string, error) {
	absolute, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	files, err := filepath.EvalSymlinks(m.path("files"))
	if err != nil {
		return "", err
	}
	directory, err := filepath.EvalSymlinks(filepath.Dir(absolute))
	if err != nil {
		return "", err
	}
	if strings.EqualFold(filepath.VolumeName(files), filepath.VolumeName(directory)) {
		relative, err := filepath.Rel(files, directory)
		if err != nil {
			return "", err
		}
		if filepath.IsLocal(relative) {
			return "", errors.New("save the encrypted export outside the installation files")
		}
	}
	return filepath.Join(directory, filepath.Base(absolute)), nil
}

// writeArchive streams a stopped installation directly into an encrypted file.
// Only the manager's owned application, phone configuration and PBX data roots
// are included. It verifies the finished file before reporting success.
func (m *Manager) writeArchive(output, passphrase string) (err error) {
	if err := archivePassphrase(passphrase); err != nil {
		return err
	}
	metadata := archiveMetadata{Version: archiveVersion, Schema: m.state.Current.Schema, Address: m.state.Address, Policy: m.state.Policy}
	if !metadata.valid() {
		return errors.New("cannot verify installation details for export")
	}
	root, err := m.archiveRoot()
	if err != nil {
		return err
	}
	defer root.Close()
	output, err = m.exportPath(output)
	if err != nil {
		return err
	}
	file, err := os.OpenFile(output, os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	info, statErr := file.Stat()
	defer func() {
		closeErr := file.Close()
		if err == nil {
			err = closeErr
		}
		if err != nil {
			current, statErr := os.Lstat(output)
			if statErr == nil && info != nil && os.SameFile(info, current) {
				err = errors.Join(err, os.Remove(output))
			}
		}
	}()
	if statErr != nil {
		return statErr
	}

	recipient, err := age.NewScryptRecipient(passphrase)
	if err != nil {
		return err
	}
	recipient.SetWorkFactor(archiveWork)
	encrypted, err := age.Encrypt(file, recipient)
	if err != nil {
		return err
	}
	tarWriter := tar.NewWriter(encrypted)
	if err := errors.Join(m.writeTar(root, tarWriter, metadata), tarWriter.Close(), encrypted.Close()); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	verified, err := m.readArchive(file, passphrase, nil)
	if err != nil {
		return err
	}
	if verified != metadata {
		return errors.New("could not confirm the encrypted export")
	}
	return nil
}

func (m *Manager) writeTar(root *os.Root, writer *tar.Writer, metadata archiveMetadata) error {
	data, err := json.Marshal(metadata)
	if err != nil {
		return err
	}
	if err := writer.WriteHeader(&tar.Header{Name: archiveManifest, Typeflag: tar.TypeReg, Mode: 0600, Size: int64(len(data))}); err != nil {
		return err
	}
	if _, err := writer.Write(data); err != nil {
		return err
	}
	for _, directory := range archiveRoots {
		err := fs.WalkDir(root.FS(), directory, func(name string, entry fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if archiveTransient(name) {
				if entry.IsDir() {
					return fs.SkipDir
				}
				return nil
			}
			if entry.Type()&os.ModeSocket != 0 {
				return nil
			}
			if !archivePath(name) {
				return errArchiveData
			}
			return m.writeEntry(root, writer, name, entry)
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) writeEntry(root *os.Root, writer *tar.Writer, name string, entry fs.DirEntry) error {
	local := filepath.FromSlash(name)
	switch {
	case entry.IsDir():
		if name == "config/current" {
			return errArchiveData
		}
		return writer.WriteHeader(&tar.Header{Name: name, Typeflag: tar.TypeDir, Mode: 0700})
	case entry.Type()&os.ModeSymlink != 0:
		if name != "config/current" {
			return errArchiveData
		}
		target, err := root.Readlink(local)
		if err != nil || !pbxGenerationName.MatchString(target) {
			return errArchiveData
		}
		return writer.WriteHeader(&tar.Header{Name: name, Typeflag: tar.TypeSymlink, Linkname: target, Mode: 0700})
	case entry.Type().IsRegular() && name != "config/current":
		before, err := entry.Info()
		if err != nil {
			return err
		}
		file, err := root.Open(local)
		if err != nil {
			return err
		}
		defer file.Close()
		info, err := file.Stat()
		if err != nil || !info.Mode().IsRegular() || !os.SameFile(before, info) {
			return errArchiveData
		}
		if err := writer.WriteHeader(&tar.Header{Name: name, Typeflag: tar.TypeReg, Mode: 0600, Size: info.Size()}); err != nil {
			return err
		}
		_, err = io.CopyN(writer, archiveReader{m.ctx, file}, info.Size())
		return err
	default:
		return errArchiveData
	}
}

func archiveEmpty(root *os.Root) error {
	for _, directory := range archiveRoots {
		info, err := root.Lstat(directory)
		if err != nil || !info.IsDir() {
			return errors.New("prepare empty installation folders before restoring")
		}
		folder, err := root.Open(directory)
		if err != nil {
			return err
		}
		names, err := folder.Readdirnames(1)
		closeErr := folder.Close()
		if closeErr != nil {
			return closeErr
		}
		if len(names) != 0 || !errors.Is(err, io.EOF) {
			return errors.New("restore requires empty installation folders")
		}
	}
	return nil
}

// restoreArchive authenticates and validates the complete export before
// writing into the empty owned data roots. It does not restore manager tokens,
// engine identifiers, or ownership and maintenance markers.
func (m *Manager) restoreArchive(source, passphrase string, compatible ...int) (err error) {
	if err := archivePassphrase(passphrase); err != nil {
		return err
	}
	root, err := m.archiveRoot()
	if err != nil {
		return err
	}
	defer root.Close()
	if err := archiveEmpty(root); err != nil {
		return err
	}
	info, err := os.Lstat(source)
	if err != nil || !info.Mode().IsRegular() {
		return errors.New("choose an encrypted export file")
	}
	file, err := os.Open(source)
	if err != nil {
		return err
	}
	defer file.Close()
	current, err := file.Stat()
	if err != nil || !current.Mode().IsRegular() || !os.SameFile(info, current) {
		return errors.New("could not verify the selected encrypted export file")
	}

	metadata, err := m.readArchive(file, passphrase, nil)
	if err != nil {
		return err
	}
	if metadata.Schema > m.state.Current.Schema ||
		metadata.Schema != m.state.Current.Schema && !slices.Contains(compatible, metadata.Schema) {
		return errors.New("this release cannot read the export's data schema")
	}
	if err := archiveEmpty(root); err != nil {
		return err
	}
	extract := &archiveExtract{root: root}
	defer func() {
		if err != nil {
			err = errors.Join(err, extract.undo())
		}
	}()
	restored, err := m.readArchive(file, passphrase, extract)
	if err != nil {
		return err
	}
	if restored != metadata {
		return errors.New("the export changed during restore")
	}
	m.state.Address = metadata.Address
	if metadata.Policy.valid() {
		m.state.Policy = metadata.Policy
	}
	return nil
}

type archiveExtract struct {
	root    *os.Root
	created []string
}

func (x *archiveExtract) undo() error {
	var err error
	for _, name := range slices.Backward(x.created) {
		err = errors.Join(err, x.root.Remove(name))
	}
	return err
}

func (x *archiveExtract) put(header *tar.Header, data io.Reader) error {
	name := filepath.FromSlash(header.Name)
	if slices.Contains(archiveRoots, name) {
		return nil
	}
	if header.Typeflag == tar.TypeDir {
		if err := x.root.Mkdir(name, 0700); err != nil {
			return err
		}
		x.created = append(x.created, name)
		return nil
	}
	file, err := x.root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	x.created = append(x.created, name)
	_, copyErr := io.CopyN(file, data, header.Size)
	if copyErr == nil {
		copyErr = file.Sync()
	}
	return errors.Join(copyErr, file.Close())
}

func (m *Manager) readArchive(file *os.File, passphrase string, extract *archiveExtract) (archiveMetadata, error) {
	info, err := file.Stat()
	if err != nil {
		return archiveMetadata{}, err
	}
	if _, err := file.Seek(0, io.SeekStart); err != nil {
		return archiveMetadata{}, err
	}
	identity, err := age.NewScryptIdentity(passphrase)
	if err != nil {
		return archiveMetadata{}, err
	}
	identity.SetMaxWorkFactor(archiveWork)
	stream, err := age.Decrypt(archiveReader{m.ctx, file}, identity)
	if err != nil {
		return archiveMetadata{}, errors.New("cannot decrypt the export. Check the passphrase and file")
	}
	payload := archiveReader{m.ctx, stream}
	reader := tar.NewReader(payload)
	metadata, err := readArchiveMetadata(reader)
	if err != nil {
		return archiveMetadata{}, err
	}
	if err := readArchivePayload(reader, payload, info.Size(), extract); err != nil {
		return archiveMetadata{}, err
	}
	return metadata, nil
}

func readArchiveMetadata(reader *tar.Reader) (archiveMetadata, error) {
	header, err := reader.Next()
	if err != nil || header.Name != archiveManifest || header.Typeflag != tar.TypeReg || header.Size < 2 || header.Size > 4096 {
		return archiveMetadata{}, errArchiveData
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		return archiveMetadata{}, err
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var fields struct {
		Version int    `json:"version"`
		Schema  *int   `json:"schema"`
		Address string `json:"address"`
		Policy  Policy `json:"policy"`
	}
	if err := decoder.Decode(&fields); err != nil || fields.Schema == nil {
		return archiveMetadata{}, errArchiveData
	}
	metadata := archiveMetadata{Version: fields.Version, Schema: *fields.Schema, Address: fields.Address, Policy: fields.Policy}
	if !metadata.valid() {
		return archiveMetadata{}, errArchiveData
	}
	if err := decoder.Decode(new(json.RawMessage)); !errors.Is(err, io.EOF) {
		return archiveMetadata{}, errArchiveData
	}
	return metadata, nil
}

func readArchivePayload(reader *tar.Reader, stream io.Reader, budget int64, extract *archiveExtract) error {
	entries := make(map[string]byte)
	names := make(map[string]bool)
	var current string
	for {
		header, err := reader.Next()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return err
		}
		name := header.Name
		folded := strings.ToLower(name)
		if !archivePath(name) || names[folded] || len(entries) >= archiveEntries ||
			header.Size < 0 || header.Size > budget ||
			(path.Dir(name) != "." && entries[path.Dir(name)] != tar.TypeDir) {
			return errArchiveData
		}
		for field := range header.PAXRecords {
			if strings.HasPrefix(field, "GNU.sparse.") {
				return errArchiveData
			}
		}
		budget -= header.Size
		names[folded] = true
		if path.Dir(name) == "." && header.Typeflag != tar.TypeDir {
			return errArchiveData
		}
		if name == "config/current" && header.Typeflag != tar.TypeSymlink {
			return errArchiveData
		}
		switch header.Typeflag {
		case tar.TypeDir, tar.TypeReg:
			if header.Typeflag == tar.TypeDir && header.Size != 0 {
				return errArchiveData
			}
			if extract != nil {
				if err := extract.put(header, reader); err != nil {
					return err
				}
			}
		case tar.TypeSymlink:
			if name != "config/current" || header.Size != 0 || !pbxGenerationName.MatchString(header.Linkname) {
				return errArchiveData
			}
			current = header.Linkname
		default:
			return errArchiveData
		}
		entries[name] = header.Typeflag
	}
	for _, name := range archiveRoots {
		if entries[name] != tar.TypeDir {
			return errArchiveData
		}
	}
	if current != "" && entries["config/"+current] != tar.TypeDir {
		return errArchiveData
	}
	// tar reaches EOF at its end markers. Read through the authenticated age
	// footer as well, so a truncated or appended encrypted payload is rejected.
	remainder, err := io.Copy(io.Discard, stream)
	if err != nil || remainder != 0 {
		return errors.New("the encrypted export is incomplete or damaged")
	}
	if extract != nil && current != "" {
		link := filepath.Join("config", "current")
		if err := extract.root.Symlink(current, link); err != nil {
			return fmt.Errorf("could not restore the active phone configuration link: %w", err)
		}
		extract.created = append(extract.created, link)
	}
	return nil
}
