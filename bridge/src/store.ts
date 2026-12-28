import { readSchedule } from './schedules.ts';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { applySettings, config, log, settingKeys } from './config.ts';
import { importLegacy, ImportError, readSource, type Source } from './migration.ts';
import { createHistory, pruneHistory } from './history-schema.ts';
import { attachKeys, sharedVoiceKey } from './voice-keys.ts';
import { createRoutingViews, updateIncomingRulesView } from './routing-views.ts';
import { createVoiceLibrary } from './profile-schema.ts';
import { directoryKey, migrateDirectory, readDirectory, writeDirectory } from './directory-store.ts';

const migrations = [
  importLegacy,
  (db: DatabaseSync) => db.exec(`
    CREATE TABLE callback_tasks (
      id TEXT PRIMARY KEY, number TEXT NOT NULL, purpose TEXT NOT NULL,
      pack TEXT NOT NULL CHECK(json_valid(pack)), window_ms INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending','open','completed','cancelled')),
      opened_at INTEGER, expires_at INTEGER, claimed_by TEXT UNIQUE
    ) STRICT;
    CREATE INDEX callbacks_by_number ON callback_tasks(number, status, expires_at);
  `),
  (db: DatabaseSync) => db.exec(`
    ALTER TABLE callback_tasks ADD COLUMN contact_id TEXT;
    ALTER TABLE callback_tasks ADD COLUMN numbers TEXT CHECK(numbers IS NULL OR json_valid(numbers));
    ALTER TABLE callback_tasks ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE callback_tasks ADD COLUMN manual INTEGER NOT NULL DEFAULT 0;
    UPDATE callback_tasks SET manual = 1 WHERE length(id) = 36 AND id NOT LIKE 'call_%';
  `),
  (db: DatabaseSync) => {
    createHistory(db);
    createVoiceLibrary(db);
  },
  migrateDirectory,
  (db: DatabaseSync) => db.exec('ALTER TABLE contact_suggestions ADD COLUMN stale INTEGER NOT NULL DEFAULT 0 CHECK(stale IN (0,1))'),
  createRoutingViews,
  (db: DatabaseSync) => {
    updateIncomingRulesView(db);
    db.exec('ALTER TABLE voice_presets ADD COLUMN language_settings TEXT CHECK(language_settings IS NULL OR json_valid(language_settings))');
  },
];
let connection: DatabaseSync | undefined;
let retentionTimer: NodeJS.Timeout | undefined;

function atomic<T>(db: DatabaseSync, work: (db: DatabaseSync) => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work(db);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function transaction<T>(work: (db: DatabaseSync) => T): T {
  return atomic(database(), work);
}

export function migrate(db: DatabaseSync): void {
  atomic(db, (db) => {
    const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
    const app = db.prepare('PRAGMA application_id').get()!.application_id;
    if (version > migrations.length || version < 0 || (version ? app !== 0x564f4943 :
      app !== 0 || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get())) {
      throw new ImportError('Incompatible database. Use the matching bridge version.');
    }
    for (let i = version; i < migrations.length; i++) {
      migrations[i](db);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    }
    const saved = db.prepare('SELECT key, value FROM settings').all();
    const managed = db.prepare("SELECT value FROM documents WHERE key = 'dashboard-keys'").get();
    applySettings(Object.fromEntries(saved.map(({ key, value }) => [key, value])), JSON.parse(String(managed?.value ?? '[]')),sharedVoiceKey(db));
  });
}

export function database(): DatabaseSync {
  if (connection) return connection;
  const file = path.join(config.dataDir, 'voice.sqlite');
  const report = path.join(config.dataDir, 'migration-error.txt');
  let db: DatabaseSync | undefined;
  try {
    fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
    fs.closeSync(fs.openSync(file, 'a', 0o600));
    db = new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON');
    if (fs.existsSync(path.join(config.dataDir,'voice-keys.sqlite'))) attachKeys(db,config.dataDir);
    migrate(db);
    atomic(db, pruneHistory);
    fs.rmSync(report, { force: true });
    connection = db;
    retentionTimer = setInterval(() => {
      try { if (connection) atomic(connection, pruneHistory); }
      catch { log('store','Could not apply history retention. Check database permissions and free space.'); }
    }, 3600000).unref();
    return db;
  } catch (error) {
    db?.close();
    const reason = error instanceof ImportError ? error.message :
      'Check free space, permissions, database integrity and settings.';
    try { fs.writeFileSync(report, reason + '\n', { mode: 0o600 }); } catch { /* volume unavailable */ }
    throw new Error('Cannot open voice.sqlite. Check DATA_DIR/migration-error.txt, disk space and permissions.');
  }
}

export function closeStore(): void {
  clearInterval(retentionTimer);
  retentionTimer = undefined;
  connection?.close();
  connection = undefined;
}

export function saveSetting(key: string, value: string | null): void {
  if (!settingKeys.has(key)) throw new Error('Unsupported stored setting');
  if (key === 'INBOUND_SCHEDULE' && value !== null) readSchedule(value,config.system);
  if (value === null) database().prepare('DELETE FROM settings WHERE key = ?').run(key);
  else database().prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(key, value);
}

export function saveDocument(key: string, value: string): void {
  const db = database();
  const save = () => {
    if (directoryKey(key)) {
      writeDirectory(db, key, value);
      if (key !== 'trusted') return;
      value = '[]';
    }
    db.prepare('INSERT OR REPLACE INTO documents (key, value, managed) VALUES (?, ?, 1)').run(key, value);
  };
  if (directoryKey(key) && !db.isTransaction) atomic(db, save);
  else save();
}

export function readDocument<T>(key: string): T | undefined {
  const db = database();
  if (directoryKey(key)) return readDirectory(db, key) as T;
  const row = db.prepare('SELECT value FROM documents WHERE key = ?').get(key);
  return row && JSON.parse(String(row.value));
}

export function editable(key: Source): { text: string; source: 'file' | 'sqlite' } | undefined {
  const db = database();
  const current = db.prepare('SELECT value, managed FROM documents WHERE key = ?').get(key);
  if (current?.managed) return {
    text: key === 'trusted' ? JSON.stringify(readDirectory(db, key)) : String(current.value), source: 'sqlite',
  };
  const text = readSource(key);
  if (text === undefined) {
    return key !== 'trusted' && current ? { text: String(current.value), source: 'sqlite' } : undefined;
  }
  if (text !== current?.value) {
    db.prepare('INSERT INTO documents VALUES (?, ?, 0) ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE managed = 0')
      .run(key, text);
  }
  return { text, source: 'file' };
}

// Take a final snapshot on dashboard adoption. Never resurrect a removed trust file
// from an older, unmanaged cache. CLI-only installations retain file sync.
export function adoptDocuments(): void {
  transaction(db => {
    for (const key of ['trusted', 'base', 'rules'] as const) {
      if (db.prepare('SELECT managed FROM documents WHERE key = ?').get(key)?.managed) continue;
      const current = editable(key);
      if (current || key === 'trusted') saveDocument(key, current?.text ?? '[]');
    }
  });
}
