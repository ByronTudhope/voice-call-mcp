package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type Storage struct {
	Images        int64    `json:"images"`
	Phone         int64    `json:"phone"`
	Previous      int64    `json:"previous"`
	Data          int64    `json:"data"`
	History       *int64   `json:"history"`
	Temporary     int64    `json:"temporary"`
	Obsolete      int64    `json:"obsolete"`
	Logs          *int64   `json:"logs"`
	Shared        bool     `json:"shared"`
	Measured      bool     `json:"measured"`
	Unmeasured    []string `json:"unmeasured,omitempty"`
	Rollback      bool     `json:"rollback"`
	RollbackBytes int64    `json:"rollbackBytes"`
	CheckedAt     string   `json:"checkedAt"`
}

func dirBytes(path string) int64 {
	var total int64
	filepath.WalkDir(path, func(_ string, d fs.DirEntry, e error) error {
		if e == nil && d.Type().IsRegular() {
			if i, err := d.Info(); err == nil {
				total += i.Size()
			}
		}
		return nil
	})
	return total
}

var units = map[string]float64{"B": 1, "kB": 1e3, "KB": 1e3, "MB": 1e6, "GB": 1e9, "TB": 1e12, "KiB": 1024, "MiB": 1 << 20, "GiB": 1 << 30}
var numberBytes = regexp.MustCompile(`^([0-9]+(?:\.[0-9]+)?)\s*([a-zA-Z]+)$`)

func parseBytes(text string) (int64, bool) {
	v := numberBytes.FindStringSubmatch(text)
	if len(v) != 3 {
		return 0, false
	}
	n, err := strconv.ParseFloat(v[1], 64)
	u, ok := units[v[2]]
	return int64(math.Round(n * u)), err == nil && ok && n*u < 1<<53
}

type imageSize struct{ ID, SharedSize, UniqueSize string }

func (m *Manager) imageUsage() map[string]imageSize {
	result := map[string]imageSize{}
	if m.state.Engine.Binary != "docker" {
		return result
	}
	// Docker's unique sizes already exclude layers shared with other projects.
	data, err := m.engine("system", "df", "-v", "--format", "{{json .Images}}")
	var rows []imageSize
	if err != nil || json.Unmarshal([]byte(data), &rows) != nil {
		return result
	}
	for _, r := range rows {
		result[r.ID] = r
	}
	return result
}
func (m *Manager) kept(ref string, previous bool) bool {
	s := m.state
	if !s.Installed {
		return false
	}
	return s.Current.App == ref || s.Address != "" && s.Current.PBX == ref || previous && (s.Previous.App == ref || s.Previous.PBX == ref)
}
func (m *Manager) removable(a Asset) (bool, error) {
	if !a.Owned || !imageID.MatchString(a.ID) || !pinnedImage(a.Ref) {
		return false, nil
	}
	id, err := m.image(a.Ref)
	if err != nil {
		found, e := m.engine("image", "ls", "--no-trunc", "-q", "--filter", "dangling=false")
		if e != nil || strings.Contains(found, a.ID) {
			return false, err
		}
		return false, nil
	}
	if id != a.ID {
		return false, errors.New("image ownership changed. This image was kept")
	}
	// Inspect all containers, including stopped ones, before releasing a reference.
	used, err := m.engine("container", "ls", "-a", "-q", "--filter", "ancestor="+id)
	if err != nil || used != "" {
		return false, err
	}
	tags, err := m.engine("image", "inspect", "--format", "{{len .RepoTags}}|{{len .RepoDigests}}", id)
	if err != nil {
		return false, err
	}
	return tags == "0|1", nil
}

const historyUsage = `const db=new (require("node:sqlite").DatabaseSync)("/data/voice.sqlite",{readOnly:true});
console.log(db.prepare("SELECT COALESCE(SUM(pgsize),0) AS bytes FROM dbstat WHERE name IN (SELECT name FROM sqlite_schema WHERE tbl_name IN ('call_records','call_content','transcript_entries','operator_questions','unresolved_questions','call_legs','call_events','deliveries','call_costs'))").get().bytes);db.close()`

// The engine may keep compressed logs inside a VM. Count the retained stream
// without buffering its contents or passing any output to the dashboard.
type logCounter int64

func (n *logCounter) Write(p []byte) (int, error) {
	*n += logCounter(len(p))
	return len(p), nil
}

func (m *Manager) logBytes() *int64 {
	ctx, cancel := context.WithTimeout(m.ctx, 10*time.Second)
	defer cancel()
	var count logCounter
	for _, role := range []string{"app", "pbx"} {
		state, err := m.container(role)
		if err != nil {
			return nil
		}
		if state == "absent" {
			continue
		}
		cmd := m.state.Engine.command(ctx, "logs", *m.resource(role))
		cmd.Stdout, cmd.Stderr = &count, &count
		if cmd.Run() != nil {
			return nil
		}
	}
	n := int64(count)
	return &n
}

func (r *Storage) addImage(category string, total *int64, size imageSize) {
	unique, ok := parseBytes(size.UniqueSize)
	if !ok {
		r.Measured = false
		if !slices.Contains(r.Unmeasured, category) {
			r.Unmeasured = append(r.Unmeasured, category)
		}
		return
	}
	if shared, _ := parseBytes(size.SharedSize); shared > 0 {
		r.Shared = true
	}
	*total += unique
}

func (m *Manager) storage() (*Storage, error) {
	if !m.ownsFiles() {
		return nil, errors.New("check the installation folder before measuring storage")
	}
	report := &Storage{CheckedAt: time.Now().UTC().Format(time.RFC3339), Measured: true}
	report.Data = dirBytes(m.path("files"))
	if m.state.ManagerHandoff == "" {
		report.Temporary = m.downloadSize()
	}
	if m.state.Installed && m.state.AppID != "" {
		if output, err := m.engine("exec", m.state.AppID, "node", "-e", historyUsage); err == nil {
			if size, e := strconv.ParseInt(output, 10, 64); e == nil && size >= 0 {
				report.History = &size
			}
		}
	}
	report.Logs = m.logBytes()
	sizes := m.imageUsage()
	var installed []string
	var checked bool
	seen := make(map[string]bool)
	for _, a := range m.state.Assets {
		if seen[a.ID] {
			continue
		}
		seen[a.ID] = true
		size, found := sizes[a.ID]
		switch {
		case a.Ref == m.state.Current.App:
			report.addImage("images", &report.Images, size)
		case m.state.Address != "" && a.Ref == m.state.Current.PBX:
			report.addImage("phone", &report.Phone, size)
		default:
			// A local rebuild can retire an old digest. A missing image uses
			// no space, but a failed size lookup is not evidence of removal.
			if !found && !checked {
				checked = true
				if ids, err := m.engine("image", "ls", "--all", "--no-trunc", "--quiet"); err == nil {
					installed = strings.Fields(ids)
					if installed == nil {
						installed = []string{}
					}
				}
			}
			if !found && installed != nil && !slices.Contains(installed, a.ID) && !slices.Contains(installed, strings.TrimPrefix(a.ID, "sha256:")) {
				continue
			}
			safe, err := m.removable(a)
			if err != nil {
				return nil, err
			}
			if m.kept(a.Ref, true) {
				report.addImage("previous", &report.Previous, size)
				if safe {
					report.Rollback = true
					unique, _ := parseBytes(size.UniqueSize)
					report.RollbackBytes += unique
				}
			} else if safe {
				report.addImage("obsolete", &report.Obsolete, size)
			}
		}
	}
	return report, nil
}

var downloadPattern = regexp.MustCompile(`^(?:\.voice-manager-download-[0-9]+|voice-call-manager_[0-9a-zA-Z._+-]+\.(?:msi|pkg|deb|rpm))$`)

func (m *Manager) downloads(remove bool) (int64, error) {
	var size int64
	dir := m.path("downloads")
	if m.state.ManagerHandoff != "" {
		return 0, nil
	}
	st, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil || !st.IsDir() {
		return 0, errors.New("check the update download folder")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return 0, err
	}
	for _, d := range entries {
		if !d.Type().IsRegular() || !downloadPattern.MatchString(d.Name()) {
			continue
		}
		item, err := d.Info()
		if err != nil {
			return 0, err
		}
		size += item.Size()
		if remove {
			if err = os.Remove(filepath.Join(dir, d.Name())); err != nil {
				return size, err
			}
		}
	}
	return size, nil
}
func (m *Manager) cleanDownloads() error { _, err := m.downloads(true); return err }
func (m *Manager) downloadSize() int64   { n, _ := m.downloads(false); return n }

func (m *Manager) clean(rollback bool) error {
	if m.state.Pending != nil && m.state.Pending.Name != "Installing" && m.state.Pending.Name != "Removing" {
		return errors.New("complete recovery before cleaning up")
	}
	if err := m.ensureEngine(); err != nil {
		return err
	}
	if err := m.cleanDownloads(); err != nil {
		return err
	}
	if m.state.Pending == nil && m.ownsFiles() {
		if err := m.clearRecovery(); err != nil {
			return err
		}
	}
	retained := []Asset{}
	skipped := 0
	for _, a := range m.state.Assets {
		if m.kept(a.Ref, !rollback) {
			retained = append(retained, a)
			continue
		}
		if !a.Owned {
			continue
		}
		ok, err := m.removable(a)
		if err != nil {
			return err
		}
		if !ok {
			skipped++
			continue
		}
		if _, err = m.engine("image", "rm", m.imageRef(a.Ref)); err != nil {
			return errors.New("some images are still in use. Retry cleanup when the engine is ready")
		}
	}
	m.state.Assets = retained
	if rollback || !m.state.Installed {
		m.state.Previous = Images{}
	}
	if skipped > 0 {
		m.state.LastResult = fmt.Sprintf("Kept %d image references in use or shared with other projects.", skipped)
	}
	return m.save()
}
