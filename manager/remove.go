package main

import (
	"errors"
	"fmt"
	"os"
)

func (m *Manager) export(output, passphrase string) (err error) {
	if !m.ownsFiles() || m.state.Pending != nil {
		return errors.New("finish installation or recovery before exporting")
	}
	if _, err := m.exportPath(output); err != nil {
		return err
	}
	if m.state.Installed || m.state.AppID != "" || m.state.PBXID != "" {
		releaseCall, e := m.hold()
		if e != nil {
			return e
		}
		defer releaseCall()
		defer func() {
			if m.state.Stopped {
				return
			}
			if failure := m.startInstalled(); failure != nil {
				err = fmt.Errorf("use Repair to restart after export. %w", failure)
			}
		}()
		for _, role := range []string{"pbx", "app"} {
			if e = m.stopContainer(role, false); e != nil {
				return e
			}
		}
	}
	return m.writeArchive(output, passphrase)
}

func (m *Manager) uninstall(purge bool) error {
	if m.state.ID == "" {
		return nil
	}
	if m.state.Pending != nil && m.state.Pending.Name != "Removing" {
		return errors.New("finish recovery before uninstalling")
	}
	if !m.ownsFiles() {
		return errors.New("could not verify the installation data. It has been kept")
	}
	if m.state.Installed || m.state.NetworkID != "" || m.state.AppID != "" || m.state.PBXID != "" || len(m.state.Assets) > 0 {
		if err := m.ensureEngine(); err != nil {
			return errors.New("start the original engine, then retry removal. Containers, network, images and data have been kept")
		}
		releaseCall, err := m.hold()
		if err != nil {
			return err
		}
		defer releaseCall()
		m.state.Pending = &Operation{Name: "Removing"}
		m.state.ManagerHandoff = ""
		m.state.ResumeUpdate = false
		if err = m.save(); err != nil {
			return err
		}
		if err = m.releaseContainers(); err != nil {
			return fmt.Errorf("could not finish removing the containers and private network. Retry removal. %w", err)
		}
		m.state.Installed = false
		if err = m.clean(true); err != nil {
			return fmt.Errorf("retry removal to finish image cleanup. %w", err)
		}
		releaseCall()
	}
	m.state.Pending = nil
	m.state.Stopped = false
	m.state.LastResult = "Removed Voice Call MCP. Your data is available for reinstall."
	if err := m.clearRecovery(); err != nil {
		return err
	}
	if err := m.save(); err != nil {
		return err
	}
	if purge {
		if !m.ownsFiles() {
			return errors.New("cannot verify data ownership")
		}
		if err := os.RemoveAll(m.path("files")); err != nil {
			return err
		}
		if err := os.Remove(m.path("installation.json")); err != nil {
			return err
		}
		m.state = Installation{}
	}
	return nil
}
