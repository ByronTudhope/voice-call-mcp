// Shared by the bridge, installer and Asterisk renderer. Keep host tools
// dependency-free. Do not put account credentials in call exports.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PhoneSystem } from './phone-system.ts';
import { readLegacy, readNormalized, retireUnusedCredentials, systemFormat, upgradeSystem, writeSystem,
  type SystemSlot, type SystemVersion } from './system-schema.ts';

export const systemFile = 'phone-system.sqlite';
export type SystemApplyResult = {
  revision: string; target: 'host'; attempt: number; state: 'succeeded' | 'failed'; checkedAt: string;
};

// Let an administrator repair imported accounts one at a time. Never
// install partial credentials, even if the dashboard is not running.
export function incompleteAccounts(profile:PhoneSystem) {
  const missing = (s:string) => !s || /^(?:MISSING_|CHANGE[_-]?ME$|REPLACE[_-]?ME$)/i.test(s);
  return [
    ...profile.gateways.filter(g=>missing(g.password)),
    ...profile.providers.filter(p=>!p.host || !p.ip),
    ...profile.extensions.filter(e=>missing(e.password) || (e.providerId && !e.username)),
    ...profile.assistants.filter(a=>a.url && a.auth !== 'none' && !a.secret.trim()),
  ].map(row=>row.id);
}

// Old installations can reference a phone or line they never registered.
// Surface the affected controls and keep unrelated draft edits possible.
export function missingRule(profile:PhoneSystem, rule:{line:string;target?:string}) {
  return !!(rule.target && !profile.extensions.some(e=>e.number===rule.target)) ||
    !profile.gateways.some(g=>g.id===rule.line);
}
export function unlinkedRoutes(profile:PhoneSystem, env:NodeJS.ProcessEnv) {
  const missing = (n?:string) => n && !profile.extensions.some(e=>e.number === n);
  const plan = JSON.parse(env.INBOUND_SCHEDULE || '[]');
  const rules:{line:string;target?:string}[] = Array.isArray(plan) ? plan : plan.rules;
  return [
    ...(missing(env.HANDOFF_TARGET) ? ['HANDOFF_TARGET'] : []),
    ...(/^\d+$/.test(env.SCREENED_RING_EXTENSION || '') && missing(env.SCREENED_RING_EXTENSION) ? ['SCREENED_RING_EXTENSION'] : []),
    ...(rules.some(r=>missingRule(profile,r)) ? ['INBOUND_SCHEDULE'] : []),
  ];
}

function open(dir:string, create = false) {
  const file = join(dir, systemFile);
  const stat = fs.lstatSync(file, { throwIfNoEntry:false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077)) throw new Error('Check phone system file permissions.');
  if (!stat) {
    if (!create) return;
    fs.closeSync(fs.openSync(file, 'wx', 0o600));
  }
  const db = new DatabaseSync(file, { readOnly: !create });
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON');
    systemFormat(db);
    if (create) db.exec('PRAGMA secure_delete = ON');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

function read(db:DatabaseSync, slot:SystemSlot): SystemVersion | undefined {
  const format = systemFormat(db);
  if (format === 'legacy') return readLegacy(db,slot);
  if (format === 'normalized') return readNormalized(db,slot);
}

export function readSystem(dir:string, revision = '', includeDraft = false): SystemVersion | undefined {
  if (!revision && !includeDraft) return;
  const db = open(dir);
  try {
    // Both slots must come from the same read snapshot while the host applies a draft.
    db?.exec('BEGIN');
    const installed = db && read(db, 'installed');
    if ((installed?.revision ?? '') !== revision) throw new Error('Phone settings changed on the host. Restart the bridge before editing.');
    return (includeDraft && db && read(db,'draft')) || installed;
  } finally { db?.close(); }
}

export function readSystemApplyResult(dir:string, revision?:string): SystemApplyResult | undefined {
  const db = open(dir);
  try {
    if (!db || systemFormat(db) !== 'normalized') return;
    const row = db.prepare(`SELECT version_id,attempt,state,checked_at FROM apply_results
      WHERE target='host' AND (? IS NULL OR version_id=?) ORDER BY rowid DESC LIMIT 1`).get(revision ?? null,revision ?? null);
    if (row) return { revision:String(row.version_id),target:'host',attempt:Number(row.attempt),
      state:row.state === 'succeeded' ? 'succeeded' : 'failed',checkedAt:String(row.checked_at) };
  } finally { db?.close(); }
}

export function stageSystem(dir:string, base:string, expected:string, data:unknown) {
  const db = open(dir, true)!;
  try {
    db.exec('BEGIN IMMEDIATE');
    upgradeSystem(db);
    const current = read(db,'installed')?.revision ?? '';
    if (current !== base || expected !== (read(db,'draft')?.revision ?? current)) {
      throw new Error('These settings have changed. Reopen the page to get the latest version.');
    }
    db.exec(`UPDATE config_versions SET state='superseded' WHERE state='draft'
      AND EXISTS(SELECT 1 FROM apply_results WHERE version_id=config_versions.id);
      DELETE FROM config_versions WHERE state='draft'`);
    if (data !== null) writeSystem(db,randomUUID(),base,'draft',data as PhoneSystem);
    retireUnusedCredentials(db);
    db.exec('COMMIT');
  } finally { db.close(); }
}

// The host selects one complete revision for both programs. If an interruption
// occurs after writing .env, a retry can finish promoting that same revision.
export function installSystem<T>(dir:string, current:string, apply:(next?:SystemVersion) => T, runtime?:Record<string,string>) {
  const db = open(dir);
  if (!db && !current) return apply();
  if (!db) throw new Error('The installed phone settings are missing.');
  db.close();
  const writer = open(dir,true)!;
  try {
    writer.exec('BEGIN IMMEDIATE');
    upgradeSystem(writer);
    const active = read(writer,'installed')?.revision ?? '';
    const next = read(writer,'draft');
    if ((active !== current && next?.revision !== current) || (next && next.base !== active)) {
      throw new Error('The host and phone settings refer to different installations.');
    }
    const recordAttempt = (version:string,state:SystemApplyResult['state']) => {
      writer.prepare(`INSERT INTO apply_results(version_id,target,attempt,state,checked_at)
        SELECT ?,'host',coalesce(max(attempt),0)+1,?,? FROM apply_results WHERE version_id=? AND target='host'`)
        .run(version,state,new Date().toISOString(),version);
    };
    let result: T;
    try {
      if (next && incompleteAccounts(next.data as PhoneSystem).length) {
        throw new Error('Finish or remove incomplete accounts in the dashboard before installing.');
      }
      result = apply(next);
    } catch (error) {
      if (next) {
        recordAttempt(next.revision,'failed');
        writer.exec('COMMIT');
      }
      throw error;
    }
    if (next) {
      writer.exec(`UPDATE config_versions SET state='superseded' WHERE state='active';
        UPDATE config_versions SET state='active', activated_at=CURRENT_TIMESTAMP WHERE state='draft'`);
      recordAttempt(next.revision,'succeeded');
      retireUnusedCredentials(writer);
    }
    if (runtime) {
      writer.exec('CREATE TABLE IF NOT EXISTS bridge_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT');
      const set = writer.prepare('INSERT OR REPLACE INTO bridge_settings VALUES (?,?)');
      for (const [key,value] of Object.entries(runtime)) set.run(key,value);
    }
    writer.exec('COMMIT');
    return result;
  } finally { writer.close(); }
}

// Only settings managed by the authenticated phone installation can override bootstrap values.
export const phoneSettings = new Set([
  'HOST_LAN_IP','ARI_URL','ARI_USER','ARI_PASSWORD','MEDIA_WS_PASSWORD','MEDIA_PORT','MEDIA_LISTEN_HOST',
  'HOME_COUNTRY_CODE','SCREENED_RING_EXTENSION','INBOUND_SCREENING','LIVE_LISTEN_ENABLED',
  'HANDOFF_ALLOWED_MODES','HANDOFF_DEFAULT_MODE','HANDOFF_INBOUND_MODE','ENABLE_REAL_WORLD_DIALLING',
  'DENIED_PREFIXES','PSTN_NATIONAL_PREFIX','PSTN_INTERNATIONAL_PREFIX','PHONE_SYSTEM_REVISION',
]);
export function loadPhoneSettings(env:NodeJS.ProcessEnv) {
  const db = open(env.DATA_DIR || '/data');
  try {
    if (!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bridge_settings'").get()) return;
    for (const row of db.prepare('SELECT key,value FROM bridge_settings').all()) {
      const key = String(row.key);
      if (phoneSettings.has(key)) env[key] = String(row.value);
    }
  } finally { db?.close(); }
}
