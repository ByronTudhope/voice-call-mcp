package main

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// An update never restores old password or token records. In particular, a
// revoked client must stay revoked even if the new bridge fails its checks.
func preserve(name string) bool {
	return name == ".update-maintenance" || name == "access.sqlite" || strings.HasPrefix(name, "access.sqlite-")
}

func copyTree(source, dest string) error {
	return filepath.WalkDir(source, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		relative, err := filepath.Rel(source, path)
		if err != nil {
			return err
		}
		if relative == "." {
			return nil
		}
		if preserve(relative) {
			return nil
		}
		target := filepath.Join(dest, relative)
		if d.IsDir() {
			return os.Mkdir(target, 0700)
		}
		if !d.Type().IsRegular() {
			return errors.New("unexpected file type in the installation data")
		}
		input, err := os.Open(path)
		if err != nil {
			return err
		}
		defer input.Close()
		output, err := os.OpenFile(target, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
		if err != nil {
			return err
		}
		_, err = io.Copy(output, input)
		if err == nil {
			err = output.Sync()
		}
		if e := output.Close(); err == nil {
			err = e
		}
		return err
	})
}

func (m *Manager) recovery() string { return m.path(".recovery-" + m.state.ID) }
func (m *Manager) clearRecovery() error {
	if m.state.Pending != nil || !m.ownsFiles() {
		return errors.New("finish recovery before cleanup")
	}
	return os.RemoveAll(m.recovery())
}

func (m *Manager) snapshot() error {
	target := m.recovery()
	if !m.ownsFiles() {
		return errors.New("could not verify the installation folder")
	}
	if err := os.Mkdir(target, 0700); err != nil {
		return err
	}
	if err := os.Mkdir(filepath.Join(target, "data"), 0700); err != nil {
		return err
	}
	if err := copyTree(m.data(), filepath.Join(target, "data")); err != nil {
		return err
	}
	return atomicWrite(filepath.Join(target, "ready"), []byte(m.state.ID))
}
func (m *Manager) restoreSnapshot() error {
	marker, err := os.ReadFile(filepath.Join(m.recovery(), "ready"))
	if err != nil || string(marker) != m.state.ID || !m.ownsFiles() {
		return errors.New("the database recovery copy is unavailable")
	}
	if err = privateDir(m.data()); err != nil {
		return err
	}
	list, err := os.ReadDir(m.data())
	if err != nil {
		return err
	}
	for _, file := range list {
		if !preserve(file.Name()) {
			if err = os.RemoveAll(m.data(file.Name())); err != nil {
				return err
			}
		}
	}
	return copyTree(filepath.Join(m.recovery(), "data"), m.data())
}
func (m *Manager) recover() error {
	op := m.state.Pending
	if op == nil {
		return nil
	}
	if op.Name == "Installing" {
		return m.rollbackInstall(op.Resume)
	}
	if op.Name == "Removing" {
		return m.uninstall(false)
	}
	if op.Name != "Updating" {
		return errors.New("cannot identify the interrupted operation")
	}
	if !m.ownsFiles() {
		return errors.New("could not verify the installation folder")
	}
	if err := m.ensureEngine(); err != nil {
		return err
	}
	marker := m.data(".update-maintenance")
	token, err := os.ReadFile(marker)
	if err != nil || string(token) != "manager:"+m.state.ID {
		return errors.New("cannot verify that calls are paused for recovery")
	}
	if err := m.checkPBXIdle(); err != nil {
		return err
	}
	if op.Previous.App != m.state.Current.App {
		if err := m.stopContainer("app", true); err != nil {
			return err
		}
		if op.Previous.Schema != m.state.Current.Schema {
			if err := m.restoreSnapshot(); err != nil {
				return err
			}
		}
	}
	if op.Previous.PBX != m.state.Current.PBX {
		if err := m.stopContainer("pbx", true); err != nil {
			return err
		}
	}
	m.state.Current = op.Previous
	if err := m.save(); err != nil {
		return err
	}
	if err := m.startInstalled(); err != nil {
		return err
	}
	if err := m.verifyInstalled(); err != nil {
		return err
	}
	m.state.Pending = nil
	m.state.LastResult = "Restored the previous version. You can retry the update."
	if err := m.save(); err != nil {
		return err
	}
	if err := os.Remove(marker); err != nil {
		return err
	}
	return m.clearRecovery()
}
