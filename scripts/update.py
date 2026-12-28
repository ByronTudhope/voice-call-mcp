#!/usr/bin/env python3
"""Check or update a local Compose bridge from a verified GitHub revision."""
import argparse
from contextlib import closing
import datetime as dt
from http.client import HTTPException
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import sqlite3
import subprocess
import tempfile
import time
from dataclasses import dataclass
from urllib.parse import quote, urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

ROOT = Path(__file__).resolve().parents[1]
REPO = "ByronTudhope/voice-call-mcp"
SOURCE = f"https://github.com/{REPO}.git"
SHA = re.compile(r"[0-9a-f]{40}")
IMAGE = re.compile(r"sha256:[0-9a-f]{64}")
RELEASE = re.compile(r"v(\d+)\.(\d+)\.(\d+)(?:-beta(?:[.-](\d+))?)?")
MARKER = ".update-maintenance"
DATABASE = "voice.sqlite"
SQLITE_FILES = (DATABASE, f"{DATABASE}-wal", f"{DATABASE}-journal", f"{DATABASE}-shm")
ACCESS_FILES = ("access.sqlite", "access.sqlite-wal", "access.sqlite-journal", "access.sqlite-shm")
STATUS_SOCKET = ".update-status.sock"
STATUS_REQUEST = """
import { createConnection } from 'node:net';
import { join } from 'node:path';
const localStatus = await new Promise((resolve,reject) => {
  const socket = createConnection(join(process.env.DATA_DIR || '/data', '.update-status.sock'));
  let data = '';
  socket.setTimeout(3800, () => socket.destroy(new Error('Maintenance status timed out')));
  socket.setEncoding('utf8');
  socket.on('data', chunk => data += chunk);
  socket.on('end', () => resolve(data));
  socket.on('error', error => error.code === 'ENOENT' ? resolve(null) : reject(error));
});
if (localStatus !== null) {
  console.log(JSON.stringify(JSON.parse(localStatus)));
  process.exit(0);
}
const host = process.env.MCP_LISTEN_HOST || '127.0.0.1';
const local = ['0.0.0.0', '::'].includes(host) ? '127.0.0.1' : host;
const address = local.includes(':') ? `[${local}]` : local;
const port = process.env.MCP_LISTEN_PORT || '8790';
const response = await fetch(`http://${address}:${port}/mcp`, {
  method: 'POST', signal: AbortSignal.timeout(4000),
  headers: {
    'authorization': `Bearer ${process.env.MCP_TOKEN}`,
    'content-type': 'application/json', accept: 'application/json, text/event-stream',
  },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'get_system_status', arguments: {} } }),
});
const reply = await response.json();
const status = JSON.parse(reply.result?.content?.[0]?.text);
console.log(JSON.stringify({ ari: status.ari_connected, calls: status.active_calls,
  locked: status.maintenance_locked, idle: status.maintenance_idle }));
"""


class UpdateError(Exception):
    pass


class Deferred(UpdateError):
    pass


@dataclass(frozen=True)
class Version:
    track: str
    name: str
    commit: str


class RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise UpdateError("GitHub redirected the request. Check the repository address.")


def github(path):
    headers = {"Accept": "application/vnd.github+json", "User-Agent": "voice-call-mcp-updater"}
    if token := os.environ.get("GH_TOKEN"):
        headers["Authorization"] = f"Bearer {token}"
    try:
        request = Request(f"https://api.github.com/repos/{REPO}/{path}", headers=headers)
        with build_opener(RejectRedirects).open(request, timeout=20) as response:
            return json.load(response)
    except (OSError, HTTPException, ValueError) as error:
        raise UpdateError(f"GitHub could not verify the target ({type(error).__name__}).") from None


def target(track):
    if track == "development":
        commit = github("branches/development")["commit"]["sha"]
        query = urlencode({"branch": track, "head_sha": commit, "event": "push", "status": "success"})
        runs = github(f"actions/workflows/ci.yml/runs?{query}")["workflow_runs"]
        if not any(run["head_sha"] == commit and run["head_branch"] == track
                   and run["event"] == "push" and run["conclusion"] == "success" for run in runs):
            raise Deferred("The development head is waiting for a successful CI run.")
        name = track
    else:
        releases = []
        for release in github("releases?per_page=100"):
            name = release["tag_name"]
            match = RELEASE.fullmatch(name)
            beta = "-beta" in name
            if match and not release["draft"] and release["prerelease"] == beta == (track == "beta"):
                releases.append((tuple(int(part or 0) for part in match.groups()), name))
        if not releases:
            raise Deferred(f"No published {track} release was found.")
        _, name = max(releases)
        commit = github(f"commits/{quote(name, safe='')}")["sha"]
    if not isinstance(commit, str) or not SHA.fullmatch(commit):
        raise UpdateError("GitHub did not return an exact commit.")
    return Version(track, name, commit)


def command(args, *, cwd=ROOT, timeout=45, env=None):
    try:
        return subprocess.run(args, cwd=cwd, timeout=timeout, env=env, check=True,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True).stdout.strip()
    except (OSError, subprocess.SubprocessError):
        raise UpdateError(f"{' '.join(args[:2])} failed. Check local tooling and connectivity.") from None


def clean_tree(root):
    if command(["git", "status", "--porcelain", "--untracked-files=normal"], cwd=root):
        raise Deferred("The Git checkout has local changes. Commit or move them before updating.")


def download(version, work):
    source = work / "source"
    source.mkdir()
    env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    env.update(GIT_TERMINAL_PROMPT="0", GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
    git = ["git", "-c", "fetch.fsckObjects=true", "-c", "transfer.fsckObjects=true"]
    command([*git, "init", "--quiet"], cwd=source, env=env)
    command([*git, "fetch", "--quiet", "--no-tags", "--depth=1", SOURCE, version.commit],
            cwd=source, env=env, timeout=180)
    actual = command([*git, "rev-parse", "FETCH_HEAD^{commit}"], cwd=source, env=env)
    if actual != version.commit:
        raise UpdateError("Downloaded source did not match the approved Git commit.")
    command([*git, "checkout", "--quiet", "--detach", actual], cwd=source, env=env)
    return source


def compatibility(source):
    try:
        manifest = json.loads((source / "bridge/update-compat.json").read_text(encoding="utf-8"))
        schema, allowed = manifest["schema"], manifest["compatible_from"]
        automatic = manifest["automatic_from"]
        if type(schema) is int and schema > 0 and isinstance(allowed, list) and all(
            type(item) is int and 0 <= item <= schema for item in allowed
        ) and schema in allowed and isinstance(automatic, list) and all(
            type(item) is int and item in allowed for item in automatic
        ):
            return schema, allowed, automatic
    except (OSError, ValueError, KeyError, TypeError):
        pass
    raise Deferred("The target needs a manual installation because its data compatibility is unknown.")


def database_schema(data):
    database = data / DATABASE
    if database.is_symlink():
        raise Deferred("The SQLite database must be inside the local data directory.")
    if not database.exists():
        if any((data / name).exists() for name in SQLITE_FILES[1:]):
            raise Deferred("SQLite recovery files exist without the database.")
        return 0
    try:
        with closing(sqlite3.connect(f"{database.as_uri()}?mode=ro", uri=True, timeout=1)) as conn:
            schema = conn.execute("PRAGMA user_version").fetchone()[0]
            if schema > 0:
                return schema
    except sqlite3.Error:
        pass
    raise Deferred("The existing SQLite data version could not be verified.")


class Project:
    def __init__(self, root, layout):
        self.root = root
        self.args = ["docker", "compose", "--project-directory", str(root), "-f", "docker-compose.yml", "--profile", "mock"]
        self.peers = ["mock-grok"]
        if layout == "desktop":
            self.args += ["-f", "compose.desktop.yml"]
            self.peers.append("tunnel")

    def compose(self, *args, timeout=45):
        return command([*self.args, *args], cwd=self.root, timeout=timeout)

    def container(self, service):
        return self.compose("ps", "--status", "running", "-q", service)

    def inspect(self, container, expression, kind="container"):
        return json.loads(command(["docker", kind, "inspect", "--format", expression, container], cwd=self.root))

    def current(self):
        container = self.container("bridge")
        if not container:
            raise Deferred("The local Compose bridge is not running.")
        files = self.inspect(container, '{{json (index .Config.Labels "com.docker.compose.project.config_files")}}')
        overlays = {Path(name).name for name in (files or "").split(",")}
        if ("compose.desktop.yml" in overlays) != ("tunnel" in self.peers):
            raise Deferred("Select the layout used by the running bridge with --layout linux or --layout desktop.")
        dashboard = "compose.desktop-dashboard.yml"
        if dashboard in overlays and dashboard not in self.args:
            if "tunnel" not in self.peers:
                raise Deferred("The dashboard overlay requires the Desktop layout.")
            self.args += ["-f", dashboard]
        image = self.inspect(container, "{{json .Image}}")
        if not image or not IMAGE.fullmatch(image):
            raise UpdateError("The current bridge image ID could not be verified.")
        labels = self.inspect(image, "{{json .Config.Labels}}", kind="image") or {}
        return image, labels.get("org.opencontainers.image.revision"), labels.get("org.opencontainers.image.version")

    def status(self):
        return json.loads(self.compose("exec", "-T", "bridge", "node", "--input-type=module", "-e", STATUS_REQUEST))

    def require_idle(self, locked):
        try:
            status = self.status()
        except (UpdateError, ValueError):
            raise Deferred("The bridge's idle state could not be verified.") from None
        if status.get("ari") is not True or status.get("locked") is not locked:
            raise Deferred("The bridge is unavailable or its maintenance state could not be verified.")
        if status.get("idle") is not True or type(status.get("calls")) is not int or status["calls"] != 0:
            raise Deferred("The bridge is busy or its call count is unknown.")

    def services(self, current):
        services = json.loads(self.compose("config", "--format", "json"))["services"]
        bridge = services["bridge"]
        mounts = [m for m in bridge["volumes"] if m["target"] == "/data" and m["type"] == "bind"]
        if len(mounts) != 1 or Path(mounts[0]["source"]).resolve() != self.root / "data":
            raise Deferred("The updater requires the standard local data bind mount.")
        image = bridge["image"]
        if image != "mcp-voice-calls-bridge:local":
            raise Deferred("The updater requires the standard local Compose image.")
        running = [service for service in self.peers if self.container(service)]
        if "mock-grok" in running and (services["mock-grok"]["image"] != image or
            self.inspect(self.container("mock-grok"), "{{json .Image}}") != current):
            raise Deferred("The running mock and bridge must use the same Compose image.")
        return image, running

    def build(self, source, version, work):
        iid = work / "image-id"
        command(["docker", "build", "--iidfile", str(iid),
                 "--label", f"org.opencontainers.image.revision={version.commit}",
                 "--label", f"org.opencontainers.image.version={version.name}", str(source / "bridge")],
                cwd=self.root, timeout=900)
        image = iid.read_text(encoding="utf-8").strip()
        if not IMAGE.fullmatch(image):
            raise UpdateError("Docker did not return a pinned image ID.")
        labels = self.inspect(image, "{{json .Config.Labels}}", kind="image") or {}
        if labels.get("org.opencontainers.image.revision") != version.commit:
            raise UpdateError("The built image could not be matched to the approved commit.")
        return image

    def stop(self, peers):
        if peers:
            self.compose("stop", *peers)
        self.compose("stop", "bridge")

    def start(self, image, tag, peers):
        command(["docker", "image", "tag", image, tag], cwd=self.root)
        options = ["up", "-d", "--force-recreate", "--no-deps", "--no-build", "--pull", "never"]
        self.compose(*options, "bridge")
        if peers:
            self.compose(*options, *peers)

    def wait_healthy(self, expected, peers):
        end = time.monotonic() + 60
        while time.monotonic() < end:
            try:
                current, _, _ = self.current()
                if current == expected and all(self.container(peer) for peer in peers):
                    self.require_idle(locked=True)
                    return
            except (UpdateError, ValueError):
                pass
            time.sleep(2)
        raise UpdateError("The pinned bridge image did not become healthy with ARI connected.")


def copy_data(data, saved, migrating):
    if migrating:
        ignored = shutil.ignore_patterns(MARKER, STATUS_SOCKET, *ACCESS_FILES)
        shutil.copytree(data, saved, symlinks=True, ignore=ignored)
    else:
        saved.mkdir()
        for name in SQLITE_FILES:
            path = data / name
            if path.exists() and name != f"{DATABASE}-shm":
                shutil.copy2(path, saved / name)


def restore_data(data, saved, migrating):
    if migrating:
        for path in data.iterdir():
            if path.name == MARKER or path.name in ACCESS_FILES:
                continue
            if path.is_dir() and not path.is_symlink():
                shutil.rmtree(path)
            else:
                path.unlink()
        shutil.copytree(saved, data, dirs_exist_ok=True, symlinks=True)
    else:
        for name in SQLITE_FILES:
            (data / name).unlink(missing_ok=True)
        for path in saved.iterdir():
            shutil.copy2(path, data / path.name)


def active_window(window, now=None):
    match = re.fullmatch(r"([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)", window)
    if not match:
        raise UpdateError("Set UPDATE_MAINTENANCE_WINDOW to HH:MM-HH:MM in local time.")
    a_hour, a_min, b_hour, b_min = map(int, match.groups())
    start, end = a_hour * 60 + a_min, b_hour * 60 + b_min
    if start == end:
        raise UpdateError("The update window needs different start and end times.")
    now = now or dt.datetime.now().astimezone()
    current = now.hour * 60 + now.minute
    return start <= current < end if start < end else current >= start or current < end


def apply(project, version, current, window=None):
    clean_tree(project.root)
    project.require_idle(locked=False)
    tag, peers = project.services(current)
    data = project.root / "data"
    marker = data / MARKER

    def check_window():
        if window is not None and not active_window(window):
            raise Deferred("Outside the automatic update window.")

    check_window()
    with tempfile.TemporaryDirectory(prefix="voice-update-source-") as directory:
        work = Path(directory)
        source = download(version, work)
        target_schema, allowed, automatic = compatibility(source)
        before = database_schema(data)
        if before not in allowed:
            raise Deferred(f"The target cannot read data schema {before}.")
        if window is not None and before not in automatic:
            raise Deferred("The data migration requires manual approval.")
        candidate = project.build(source, version, work)

    clean_tree(project.root)
    if project.current()[0] != current or project.services(current) != (tag, peers):
        raise Deferred("The running services changed during update preparation.")
    project.require_idle(locked=False)
    check_window()
    try:
        fd = os.open(marker, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        raise Deferred("Another update holds the maintenance lock.") from None
    os.close(fd)

    backup = None
    stopping = False
    starting = False
    recovered = True
    try:
        project.require_idle(locked=True)
        check_window()
        if database_schema(data) != before:
            raise Deferred("The data version changed during update preparation.")
        stopping = True
        project.stop(peers)
        migrating = before != target_schema
        backup = Path(tempfile.mkdtemp(prefix="voice-update-recovery-"))
        saved = backup / "data"
        copy_data(data, saved, migrating)
        marker.write_text(json.dumps({"previous_image": current, "snapshot": str(saved),
                                      "full_snapshot": migrating}) + "\n", encoding="utf-8")
        check_window()
        starting = True
        project.start(candidate, tag, peers)
        project.wait_healthy(candidate, peers)
        if database_schema(data) != target_schema:
            raise UpdateError("The updated bridge did not reach the expected data schema.")
    except BaseException:
        if stopping:
            recovered = False
            try:
                project.stop(peers)
                if starting:
                    restore_data(data, saved, migrating)
                project.start(current, tag, peers)
                project.wait_healthy(current, peers)
                if database_schema(data) != before:
                    raise UpdateError("The restored bridge did not report the previous data schema.")
                recovered = True
                print(f"Restored previous image {current} and verified bridge health.")
            except (UpdateError, OSError, KeyboardInterrupt, ValueError):
                where = f" Recovery data: {backup}." if backup else ""
                raise UpdateError(f"Automatic recovery could not finish. The maintenance lock remains.{where} Previous image: {current}.") from None
        raise
    finally:
        if recovered:
            marker.unlink()
            if backup:
                shutil.rmtree(backup)
    print(f"Installed {version.name} ({version.commit}), image {candidate}.")


def record_check(root, current, commit, name, version):
    data = root / "data"
    if not data.is_dir() or (data / MARKER).exists():
        return
    status = {
        "checked_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "track": version.track, "current": name or "local", "revision": commit or current,
        "target": version.name, "target_revision": version.commit,
    }
    try:
        with tempfile.TemporaryDirectory(dir=data) as work:
            path = Path(work) / "update-status.json"
            with path.open("w", encoding="utf-8") as pending:
                json.dump(status, pending)
            path.chmod(0o600)
            path.replace(data / path.name)
    except OSError:
        print("Could not save the last update check in data/.")


def settings(path):
    defaults = {"UPDATE_TRACK": "stable", "UPDATE_AUTO_INSTALL": "false", "UPDATE_MAINTENANCE_WINDOW": ""}
    if path.is_file():
        for line in path.read_text(encoding="utf-8").splitlines():
            key, _, value = line.partition("=")
            key = key.strip()
            if key in defaults:
                words = shlex.split(value, comments=True)
                if len(words) > 1:
                    raise UpdateError(f"Invalid {key}.")
                defaults[key] = words[0] if words else ""
    return {key: os.environ.get(key, value) for key, value in defaults.items()}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--layout", choices=("linux", "desktop"), default="linux")
    parser.add_argument("--track", choices=("stable", "beta", "development"))
    parser.add_argument("action", choices=("check", "apply", "scheduled"))
    parser.add_argument("--commit", help="exact commit printed by the check, required for apply")
    args = parser.parse_args(argv)
    if (args.action == "apply") != bool(args.commit):
        parser.error("apply requires --commit; check and scheduled do not accept it")
    try:
        config = settings(ROOT / ".env")
        track = args.track or config["UPDATE_TRACK"]
        if track not in ("stable", "beta", "development"):
            raise UpdateError("Set UPDATE_TRACK to stable, beta or development.")
        auto = config["UPDATE_AUTO_INSTALL"].lower()
        if auto not in ("true", "false"):
            raise UpdateError("Set UPDATE_AUTO_INSTALL to true or false.")
        project = Project(ROOT, args.layout)
        current, commit, name = project.current()
        print(f"Current: {name or 'unlabelled'} ({commit or current}).")
        version = target(track)
        print(f"Target on {track}: {version.name} ({version.commit}).")
        record_check(project.root, current, commit, name, version)
        if commit == version.commit:
            print("Already up to date.")
            return 0
        if args.action == "apply" and args.commit != version.commit:
            raise Deferred("The target changed after approval. Run check again.")
        if args.action == "apply" or (args.action == "scheduled" and auto == "true"):
            window = config["UPDATE_MAINTENANCE_WINDOW"] if args.action == "scheduled" else None
            apply(project, version, current, window=window)
            record_check(project.root, *project.current(), version)
        return 0
    except Deferred as error:
        print(f"Deferred: {error}")
        return 0 if args.action == "scheduled" else 1
    except (UpdateError, OSError, ValueError, TypeError, KeyError, KeyboardInterrupt) as error:
        detail = str(error) if isinstance(error, UpdateError) else type(error).__name__
        print(f"Update failed: {detail}")
        return 1


if __name__ == "__main__":
    def interrupted(_signum, _frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupted)
    raise SystemExit(main())
