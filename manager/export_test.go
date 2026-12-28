package main

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"filippo.io/age"
)

const archivePass = "synthetic archive passphrase for testing"
const generationFixture = "pbx-01234567-89ab-cdef-0123-456789abcdef"

func archiveManager(t *testing.T, id string, schema int) *Manager {
	t.Helper()
	m := &Manager{home: t.TempDir(), ctx: context.Background()}
	m.state = Installation{
		ID: strings.Repeat(id, 24), Current: Images{Schema: schema},
		Token: strings.Repeat(id, 64),
	}
	if err := m.initFiles(); err != nil {
		t.Fatal(err)
	}
	return m
}

func archiveFile(t *testing.T, filename, contents string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(filename), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filename, []byte(contents), 0600); err != nil {
		t.Fatal(err)
	}
}

func assertEmptyArchiveTarget(t *testing.T, m *Manager) {
	t.Helper()
	for _, directory := range archiveRoots {
		entries, err := os.ReadDir(m.path("files", directory))
		if err != nil || len(entries) != 0 {
			t.Fatalf("restore changed empty %s: %v, %v", directory, entries, err)
		}
	}
	if !m.ownsFiles() {
		t.Fatal("restore changed local ownership")
	}
}

func TestEncryptedExportAndRestore(t *testing.T) {
	source := archiveManager(t, "a", 7)
	source.state.Address = "192.0.2.42"
	source.state.Policy = Policy{Channel: "stable", Window: "01:30-02:00", Automatic: true}
	payloads := map[string]string{
		"data/voice.sqlite":                           "synthetic call records",
		"data/phone-system.sqlite":                    "synthetic phone credentials",
		"data/voice.sqlite-wal":                       "synthetic WAL",
		"database/astdb.sqlite3":                      "synthetic Asterisk data",
		"config/" + generationFixture + "/pjsip.conf": "synthetic phone server configuration",
	}
	for name, content := range payloads {
		archiveFile(t, source.path("files", filepath.FromSlash(name)), content)
	}
	archiveFile(t, source.data(".update-maintenance"), "synthetic maintenance marker")
	archiveFile(t, source.data(".update-status.sock"), "synthetic socket path")
	archiveFile(t, source.path("installation.json"), "synthetic host-only manager configuration")

	hasLink := true
	if err := os.Symlink(generationFixture, source.path("files", "config", "current")); err != nil {
		if runtime.GOOS != "windows" {
			t.Fatal(err)
		}
		hasLink = false
	}

	output := filepath.Join(t.TempDir(), "voice-export.age")
	if err := source.writeArchive(output, "too short"); err == nil {
		t.Fatal("short export passphrase was accepted")
	}
	if _, err := os.Stat(output); !os.IsNotExist(err) {
		t.Fatal("failed export left an output file")
	}
	if err := source.writeArchive(source.data("recursive-export.age"), archivePass); err == nil {
		t.Fatal("export inside the data folder was accepted")
	}
	if err := source.writeArchive(output, archivePass); err != nil {
		t.Fatal(err)
	}
	file, err := os.ReadFile(output)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(file, []byte("age-encryption.org/v1\n")) {
		t.Fatal("export did not use age encryption")
	}
	for _, forbidden := range []string{"synthetic call records", "synthetic phone credentials", archivePass, "192.0.2.42"} {
		if bytes.Contains(file, []byte(forbidden)) {
			t.Fatal("unencrypted contents found in the export")
		}
	}

	target := archiveManager(t, "b", 8)
	if err := target.restoreArchive(output, "incorrect passphrase here"); err == nil {
		t.Fatal("wrong export passphrase was accepted")
	}
	assertEmptyArchiveTarget(t, target)
	if err := target.restoreArchive(output, archivePass); err == nil {
		t.Fatal("unapproved schema was restored")
	}
	assertEmptyArchiveTarget(t, target)
	if err := target.restoreArchive(output, archivePass, 7, 8); err != nil {
		t.Fatal(err)
	}
	for name, want := range payloads {
		got, err := os.ReadFile(target.path("files", filepath.FromSlash(name)))
		if err != nil || string(got) != want {
			t.Fatalf("restore %s = %q, %v", name, got, err)
		}
	}
	if hasLink {
		got, err := os.Readlink(target.path("files", "config", "current"))
		if err != nil || got != generationFixture {
			t.Fatalf("active phone configuration pointer = %q, %v", got, err)
		}
	}
	if target.state.Policy != source.state.Policy || target.state.Address != "192.0.2.42" || target.state.Token != strings.Repeat("b", 64) ||
		target.state.Current.Schema != 8 || !target.ownsFiles() {
		t.Fatal("restoring the export replaced host-specific manager state")
	}
	for _, name := range []string{".update-maintenance", ".update-status.sock"} {
		if _, err := os.Stat(target.data(name)); !os.IsNotExist(err) {
			t.Fatalf("transient data was restored: %s", name)
		}
	}
	if _, err := os.Stat(target.path("installation.json")); !os.IsNotExist(err) {
		t.Fatal("host manager configuration was restored")
	}
	if err := target.restoreArchive(output, archivePass, 7, 8); err == nil {
		t.Fatal("restored over existing installation data")
	}
	if err := source.writeArchive(output, archivePass); err == nil {
		t.Fatal("export overwrote the selected file")
	}
	still, err := os.ReadFile(output)
	if err != nil || !bytes.Equal(still, file) {
		t.Fatal("existing export changed after attempted overwrite")
	}
}

type testArchiveEntry struct {
	header tar.Header
	data   string
}

func unsafeArchive(t *testing.T, entries []testArchiveEntry, truncate bool) string {
	t.Helper()
	var encrypted bytes.Buffer
	recipient, err := age.NewScryptRecipient(archivePass)
	if err != nil {
		t.Fatal(err)
	}
	recipient.SetWorkFactor(10) // Fast, caller-authenticated malformed test fixtures.
	ageFile, err := age.Encrypt(&encrypted, recipient)
	if err != nil {
		t.Fatal(err)
	}
	tarFile := tar.NewWriter(ageFile)
	metadata, err := json.Marshal(archiveMetadata{Version: archiveVersion, Schema: 8})
	if err != nil {
		t.Fatal(err)
	}
	write := func(entry testArchiveEntry) {
		t.Helper()
		if err := tarFile.WriteHeader(&entry.header); err != nil {
			t.Fatal(err)
		}
		if _, err := tarFile.Write([]byte(entry.data)); err != nil {
			t.Fatal(err)
		}
	}
	write(testArchiveEntry{tar.Header{Name: archiveManifest, Typeflag: tar.TypeReg, Size: int64(len(metadata))}, string(metadata)})
	for _, root := range archiveRoots {
		write(testArchiveEntry{header: tar.Header{Name: root, Typeflag: tar.TypeDir}})
	}
	for _, entry := range entries {
		write(entry)
	}
	if err := tarFile.Close(); err != nil {
		t.Fatal(err)
	}
	if err := ageFile.Close(); err != nil {
		t.Fatal(err)
	}
	data := encrypted.Bytes()
	if truncate {
		data = data[:len(data)-1]
	}
	source := filepath.Join(t.TempDir(), "malformed.age")
	if err := os.WriteFile(source, data, 0600); err != nil {
		t.Fatal(err)
	}
	return source
}

func TestArchiveRejectsUnsafePathsAndPayloads(t *testing.T) {
	fake := func(name string) testArchiveEntry {
		return testArchiveEntry{tar.Header{Name: name, Typeflag: tar.TypeReg, Size: 4}, "fake"}
	}
	tests := map[string][]testArchiveEntry{
		"traversal":        {fake("data/../installation.json")},
		"absolute":         {fake("/data/leak")},
		"platform device":  {fake("data/NUL.sqlite")},
		"platform stream":  {fake("data/voice.sqlite:secret")},
		"data marker":      {fake("data/.installation")},
		"case collision":   {fake("data/voice.sqlite"), fake("data/VOICE.sqlite")},
		"missing parent":   {fake("data/missing/voice.sqlite")},
		"unexpected link":  {{header: tar.Header{Name: "data/shortcut", Typeflag: tar.TypeSymlink, Linkname: ".."}}},
		"escaping current": {{header: tar.Header{Name: "config/current", Typeflag: tar.TypeSymlink, Linkname: "../../target"}}},
		"dangling current": {{header: tar.Header{Name: "config/current", Typeflag: tar.TypeSymlink, Linkname: generationFixture}}},
	}
	for name, entries := range tests {
		t.Run(name, func(t *testing.T) {
			m := archiveManager(t, "c", 8)
			if err := m.restoreArchive(unsafeArchive(t, entries, false), archivePass); err == nil {
				t.Fatal("restored unsafe archive")
			}
			assertEmptyArchiveTarget(t, m)
		})
	}
	t.Run("truncated footer", func(t *testing.T) {
		m := archiveManager(t, "d", 8)
		if err := m.restoreArchive(unsafeArchive(t, []testArchiveEntry{fake("data/voice.sqlite")}, true), archivePass); err == nil {
			t.Fatal("restored unauthenticated archive")
		}
		assertEmptyArchiveTarget(t, m)
	})
}
