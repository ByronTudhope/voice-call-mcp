import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { DatabaseSync } from 'node:sqlite';

export class InstallationImportError extends Error {}

export function installedRevision(directory: string): string | undefined {
  const file = path.join(directory, 'phone-system.sqlite');
  if (!fs.existsSync(file)) return;
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const legacy = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'profiles' AND type = 'table'").get();
    const row = legacy ? db.prepare("SELECT revision FROM profiles WHERE slot = 'installed'").get() :
      db.prepare("SELECT id AS revision FROM config_versions WHERE state = 'active'").get();
    return row ? String(row.revision) : undefined;
  } finally { db.close(); }
}

function stamp(file: string): string | undefined {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat) return;
  if (stat.isSymbolicLink()) throw new InstallationImportError('Choose source files and directories without symbolic links.');
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

function file(directory: string, name: string): boolean {
  return fs.lstatSync(path.join(directory, name), { throwIfNoEntry: false })?.isFile() ?? false;
}

export function snapshotSource(source: string, stage: string, envFile?: string) {
  const data = fs.existsSync(path.join(source, 'data')) ? path.join(source, 'data') : source;
  const stamps = new Map<string, string | undefined>();
  const digest = createHash('sha256');
  const buffer = Buffer.alloc(64 * 1024);
  const track = (file: string) => {
    const value = stamp(file);
    stamps.set(file, value);
    return value;
  };
  let found = false;
  function copy(relative: string, from: string) {
    if (!track(from)) return false;
    if (!fs.lstatSync(from).isFile()) throw new InstallationImportError('A selected source entry must be a regular file.');
    const target = path.join(stage, relative);
    fs.copyFileSync(from, target, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(target, 0o600);
    digest.update(relative + '\0' + fs.statSync(target).size + '\0');
    const handle = fs.openSync(target, 'r');
    try {
      let read: number;
      while ((read = fs.readSync(handle, buffer)) > 0) digest.update(buffer.subarray(0, read));
    } finally { fs.closeSync(handle); }
    found = true;
    return true;
  }
  track(source);
  if (data !== source) track(data);
  for (const store of ['voice.sqlite', 'phone-system.sqlite', 'dashboard-pending.sqlite', 'voice-keys.sqlite']) {
    const exists = copy(store, path.join(data, store));
    for (const suffix of ['-wal', '-journal']) {
      if (copy(store + suffix, path.join(data, store + suffix)) && !exists) {
        throw new InstallationImportError('A source database journal is missing its database. Close the previous installation and verify its files.');
      }
    }
  }
  for (const name of ['dashboard-pending.json', 'default-context.json', 'inbound-context.json', 'questions.json', 'contacts.json', 'device-names.json']) {
    copy(name, path.join(data, name));
  }
  const calls = path.join(data, 'calls');
  if (track(calls)) {
    fs.mkdirSync(path.join(stage, 'calls'), { mode: 0o700 });
    for (const name of fs.readdirSync(calls).sort()) {
      if (!/\.(json|jsonl|md)$/.test(name)) continue;
      if (!/^call_\d{14}_[a-f0-9]{6}(?:\.json|\.transcript\.(?:jsonl|md))$/.test(name)) {
        throw new InstallationImportError('An old call file has an unsupported name.');
      }
      copy('calls/' + name, path.join(calls, name));
    }
  }
  for (const name of ['base.md', 'operator-rules.md', 'trusted-callers.json']) {
    const candidates = [path.join(data, 'prompts'), path.join(source, 'prompts'), data];
    for (const dir of new Set(candidates)) {
      track(dir);
      if (copy(name, path.join(dir, name))) break;
    }
  }
  const location = envFile ? path.resolve(envFile) : path.join(source, '.env');
  let env: NodeJS.ProcessEnv = {};
  if (track(location)) {
    if (!fs.lstatSync(location).isFile()) throw new InstallationImportError('Specify a regular legacy environment file.');
    const raw = fs.readFileSync(location);
    digest.update('.env\0' + raw.length + '\0').update(raw);
    env = parseEnv(raw.toString('utf8'));
    found = true;
  } else if (envFile) {
    throw new InstallationImportError('The selected legacy environment file was not found.');
  }
  for (const [file, before] of stamps) {
    if (stamp(file) !== before) throw new InstallationImportError('The import source changed while it was being read. Stop the previous installation and retry.');
  }
  if (!found) throw new InstallationImportError('No supported installation data was found in the selected directory.');
  return { env, digest: digest.digest('hex') };
}

export function removeLegacyCopies(stage: string) {
  for (const name of ['calls', 'dashboard-pending.json', 'default-context.json', 'inbound-context.json', 'questions.json',
    'contacts.json', 'device-names.json', 'base.md', 'operator-rules.md', 'trusted-callers.json']) {
    fs.rmSync(path.join(stage, name), { recursive: true, force: true });
  }
}

export function jsonFile<T>(directory: string, name: string): T | undefined {
  if (!file(directory, name)) return;
  return JSON.parse(fs.readFileSync(path.join(directory, name), 'utf8')) as T;
}
