#!/usr/bin/env python3
"""Exercise the updater with synthetic GitHub, Docker and SQLite fixtures."""
from contextlib import closing, redirect_stdout
from datetime import datetime
from io import StringIO
import json
from pathlib import Path
import runpy
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

update = runpy.run_path(str(Path(__file__).with_name("update.py")))
scope = update["apply"].__globals__
COMMIT = "a" * 40
OLD = "sha256:" + "1" * 64
NEW = "sha256:" + "2" * 64
VERSION = update["Version"]("beta", "v1.2.3-beta.1", COMMIT)
Deferred = update["Deferred"]
UpdateError = update["UpdateError"]


def write_database(path, schema, value):
    with closing(sqlite3.connect(path)) as conn, conn:
        conn.execute("CREATE TABLE IF NOT EXISTS settings (value TEXT)")
        conn.execute("DELETE FROM settings")
        conn.execute("INSERT INTO settings VALUES (?)", (value,))
        if schema == 1:
            conn.execute("PRAGMA user_version = 1")
        elif schema == 2:
            conn.execute("PRAGMA user_version = 2")
        else:
            raise ValueError("Unknown fixture schema")


class FakeProject:
    def __init__(self, root, end_schema):
        self.root = root
        self.active_image = OLD
        self.old_healthy = True
        self.new_healthy = True
        self.end_schema = end_schema
        self.events = []
        self.busy = False

    def require_idle(self, locked):
        assert (self.root / "data" / update["MARKER"]).exists() is locked
        if locked and self.busy:
            raise Deferred("Call started during preparation.")

    def current(self):
        return self.active_image, None, None

    def services(self, image):
        return "local", ["tunnel"]

    def build(self, source, version, work):
        self.events.append("build")
        return NEW

    def stop(self, peers):
        self.events.append("stop")
        self.active_image = None

    def start(self, image, tag, peers):
        self.events.append(image)
        self.active_image = image
        if image == NEW:
            data = self.root / "data"
            write_database(data / update["DATABASE"], self.end_schema, "candidate")
            if self.end_schema != 1:
                (data / "prompt.md").write_text("migrated", encoding="utf-8")
                (data / "new-file").write_text("candidate", encoding="utf-8")

    def wait_healthy(self, image, peers):
        self.require_idle(locked=True)
        if not (self.new_healthy if image == NEW else self.old_healthy):
            raise UpdateError("Bridge failed its health check.")


class UpdaterTests(unittest.TestCase):
    def setUp(self):
        output = redirect_stdout(StringIO())
        output.__enter__()
        self.addCleanup(output.__exit__, None, None, None)
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.data = self.root / "data"
        self.data.mkdir()
        self.db = self.data / update["DATABASE"]
        self.marker = self.data / update["MARKER"]
        self.scratch = self.root / "private-tmp"
        self.scratch.mkdir()
        temporaries = patch.object(tempfile, "tempdir", str(self.scratch))
        temporaries.start()
        self.addCleanup(temporaries.stop)

    def test_desktop_dashboard_survives_recreation(self):
        project = update["Project"](self.root, "desktop")
        files = "docker-compose.yml,/voice/compose.desktop.yml,/voice/compose.desktop-dashboard.yml"
        with patch.object(project, "container", return_value="bridge"), \
                patch.object(project, "inspect", side_effect=[files, OLD, {}, files, OLD, {}]):
            project.current()
            project.current()
        self.assertEqual(project.args.count("compose.desktop-dashboard.yml"), 1)

    def test_tracks_use_published_tags_and_successful_development_head(self):
        releases = [
            {"tag_name": "v2.0.0", "draft": True, "prerelease": False},
            {"tag_name": "v1.20.0", "draft": False, "prerelease": False},
            {"tag_name": "v1.9.0", "draft": False, "prerelease": False},
            {"tag_name": "v2.0.0-beta.2", "draft": False, "prerelease": True},
            {"tag_name": "v2.0.0-beta.10", "draft": False, "prerelease": True},
        ]
        expected_run = {"head_sha": COMMIT, "head_branch": "development", "event": "push", "conclusion": "success"}

        def fake_github(path):
            if path.startswith("releases"):
                return releases
            if path == "branches/development":
                return {"commit": {"sha": COMMIT}}
            if path.startswith("actions/"):
                return {"workflow_runs": [expected_run]}
            assert path.startswith("commits/v")
            return {"sha": COMMIT}

        with patch.dict(scope, {"github": fake_github}):
            self.assertEqual(update["target"]("stable").name, "v1.20.0")
            self.assertEqual(update["target"]("beta").name, "v2.0.0-beta.10")
            self.assertEqual(update["target"]("development").commit, COMMIT)
            expected_run["head_sha"] = "c" * 40
            with self.assertRaises(Deferred):
                update["target"]("development")

    def test_dirty_checkout_is_untouched(self):
        with patch.dict(scope, {"command": lambda *_args, **_options: " M compose.desktop.yml"}):
            with self.assertRaisesRegex(Deferred, "local changes"):
                update["clean_tree"](self.root)

    def test_tampered_source_is_rejected(self):
        with patch.dict(scope, {"command": lambda *args, **kwargs: "b" * 40}):
            with self.assertRaisesRegex(UpdateError, "did not match"):
                update["download"](VERSION, self.root)

    def apply(self, project, *, schema=1, allowed=None, window=None, **overrides):
        allowed = allowed if allowed is not None else [schema]

        def download(_version, work):
            bridge = work / "bridge"
            bridge.mkdir()
            (bridge / "update-compat.json").write_text(json.dumps({
                "schema": schema, "compatible_from": allowed, "automatic_from": [schema],
            }), encoding="utf-8")
            return work

        with patch.dict(scope, {"download": download, "clean_tree": lambda root: None, **overrides}):
            update["apply"](project, VERSION, OLD, window=window)

    def test_installs_exact_image_and_cleans_recovery_data(self):
        write_database(self.db, 1, "original")
        project = FakeProject(self.root, 1)
        self.apply(project)
        self.assertEqual(project.active_image, NEW)
        self.assertFalse(self.marker.exists())
        self.assertEqual(list(self.scratch.iterdir()), [])

    def test_interrupted_download_keeps_running_image(self):
        def offline(*args):
            raise UpdateError("Download interrupted.")

        write_database(self.db, 1, "original")
        project = FakeProject(self.root, 1)
        with self.assertRaisesRegex(UpdateError, "Download interrupted"):
            self.apply(project, download=offline)
        self.assertEqual(project.events, [])
        self.assertEqual(list(self.scratch.iterdir()), [])
        self.assertFalse(self.marker.exists())

    def test_late_call_and_incompatible_data_defer(self):
        write_database(self.db, 1, "original")
        project = FakeProject(self.root, 1)
        project.busy = True
        with self.assertRaisesRegex(Deferred, "Call started"):
            self.apply(project)
        self.assertEqual(project.events, ["build"])
        self.assertFalse(self.marker.exists())
        with self.assertRaisesRegex(Deferred, "cannot read"):
            self.apply(project, schema=2)
        self.assertEqual(project.events, ["build"])

    def test_rollback_restores_image_database_and_other_migration_writes(self):
        write_database(self.db, 1, "original")
        (self.data / "prompt.md").write_text("private fixture", encoding="utf-8")
        project = FakeProject(self.root, 2)
        project.new_healthy = False
        with self.assertRaisesRegex(UpdateError, "health check"):
            self.apply(project, schema=2, allowed=[1, 2])
        self.assertEqual(project.active_image, OLD)
        self.assertEqual(update["database_schema"](self.data), 1)
        with closing(sqlite3.connect(self.db)) as conn:
            self.assertEqual(conn.execute("SELECT value FROM settings").fetchone(), ("original",))
        self.assertEqual((self.data / "prompt.md").read_text(), "private fixture")
        self.assertFalse((self.data / "new-file").exists())
        self.assertFalse(self.marker.exists())
        self.assertEqual(list(self.scratch.iterdir()), [])

    def test_migration_recovery_preserves_current_access(self):
        saved = self.scratch / "snapshot"
        access = self.data / "access.sqlite"
        write_database(self.db, 1, "original")
        access.write_text("initial access state", encoding="utf-8")
        update["copy_data"](self.data, saved, migrating=True)
        self.assertFalse((saved / access.name).exists())
        access.write_text("client revoked", encoding="utf-8")
        write_database(self.db, 2, "candidate")
        update["restore_data"](self.data, saved, migrating=True)
        self.assertEqual(access.read_text(encoding="utf-8"), "client revoked")
        self.assertEqual(update["database_schema"](self.data), 1)

    def test_failed_recovery_preserves_the_lock_and_private_copy(self):
        write_database(self.db, 1, "original")
        project = FakeProject(self.root, 1)
        project.new_healthy = project.old_healthy = False
        with self.assertRaisesRegex(UpdateError, "maintenance lock remains"):
            self.apply(project)
        self.assertTrue(self.marker.exists())
        recovery, = self.scratch.iterdir()
        self.assertEqual(recovery.stat().st_mode & 0o777, 0o700)
        self.assertTrue((recovery / "data" / update["DATABASE"]).is_file())

    def test_automatic_window_and_migration(self):
        self.assertTrue(update["active_window"]("23:00-01:00", datetime(2026, 1, 1, 0, 59)))
        self.assertFalse(update["active_window"]("23:00-01:00", datetime(2026, 1, 1, 1, 0)))
        project = FakeProject(self.root, 1)
        with self.assertRaisesRegex(Deferred, "Outside"):
            self.apply(project, window="03:00-04:00", active_window=lambda _: False)
        with self.assertRaisesRegex(Deferred, "manual approval"):
            self.apply(project, allowed=[0, 1], window="03:00-04:00", active_window=lambda _: True)
        self.assertEqual(project.events, [])

    def test_up_to_date_and_manual_defaults_do_not_apply(self):
        settings = {"UPDATE_TRACK": "beta", "UPDATE_AUTO_INSTALL": "false", "UPDATE_MAINTENANCE_WINDOW": ""}
        project = FakeProject(self.root, 1)
        def unexpected(*args):
            self.fail("Unexpected install")
        with patch.dict(scope, {"Project": lambda *_: project, "apply": unexpected,
                                "target": lambda _: VERSION, "settings": lambda _: settings}):
            self.assertEqual(update["main"](["scheduled"]), 0)
            status = self.data / "update-status.json"
            self.assertEqual(json.loads(status.read_text())["revision"], OLD)
            self.assertEqual(status.stat().st_mode & 0o077, 0)
            project.current = lambda: (NEW, COMMIT, VERSION.name)
            self.assertEqual(update["main"](["apply", "--commit", COMMIT]), 0)
            self.assertEqual(json.loads(status.read_text())["revision"], COMMIT)


if __name__ == "__main__":
    unittest.main()
