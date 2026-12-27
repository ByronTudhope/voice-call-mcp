// Shared by the bridge, installer and Asterisk renderer. Keep host tools
// dependency-free. Do not put account credentials in call exports.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PhoneSystem } from './phone-system.ts';

export const systemFile = 'phone-system.sqlite';
type Version = { revision:string; base:string; data:unknown };

// Let an administrator repair imported accounts one at a time. Never
// install partial credentials, even if the dashboard is not running.
export function incompleteAccounts(profile:PhoneSystem) {
  const missing = (s:string) => !s || /^(?:MISSING_|CHANGE[_-]?ME$|REPLACE[_-]?ME$)/i.test(s);
  return [
    ...profile.gateways.filter(g=>missing(g.password)),
    ...profile.providers.filter(p=>!p.host || !p.ip),
    ...profile.extensions.filter(e=>missing(e.password) || (e.providerId && !e.username)),
    ...profile.assistants.filter(a=>a.auth !== 'none' && !a.secret.trim()),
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
    ...(missing(env.SCREENED_RING_EXTENSION) ? ['SCREENED_RING_EXTENSION'] : []),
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
  db.exec('PRAGMA busy_timeout = 3000');
  return db;
}

function read(db:DatabaseSync, slot:'installed' | 'draft'): Version | undefined {
  const row = db.prepare('SELECT revision, base, data FROM profiles WHERE slot=?').get(slot);
  return row && { revision:String(row.revision), base:String(row.base), data:JSON.parse(String(row.data)) };
}

export function readSystem(dir:string, revision = '', includeDraft = false): Version | undefined {
  if (!revision && !includeDraft) return;
  const db = open(dir);
  try {
    const installed = db && read(db, 'installed');
    if ((installed?.revision ?? '') !== revision) throw new Error('Phone settings changed on the host. Restart the bridge before editing.');
    return (includeDraft && db && read(db,'draft')) || installed;
  } finally { db?.close(); }
}

export function stageSystem(dir:string, base:string, expected:string, data:unknown) {
  const db = open(dir, true)!;
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS profiles (
      slot TEXT PRIMARY KEY CHECK(slot IN ('installed','draft')), revision TEXT NOT NULL,
      base TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data))
    ) STRICT;
    BEGIN IMMEDIATE`);
    const current = read(db,'installed')?.revision ?? '';
    if (current !== base || expected !== (read(db,'draft')?.revision ?? current)) {
      throw new Error('These settings have changed. Reopen the page to get the latest version.');
    }
    if (data === null) db.prepare("DELETE FROM profiles WHERE slot='draft'").run();
    else db.prepare("INSERT OR REPLACE INTO profiles VALUES ('draft', ?, ?, ?)").run(randomUUID(),base,JSON.stringify(data));
    db.exec('COMMIT');
  } finally { db.close(); }
}

// The host selects one complete revision for both programs. If an interruption
// occurs after writing .env, a retry can finish promoting that same revision.
export function installSystem<T>(dir:string, current:string, apply:(next?:Version) => T) {
  const db = open(dir);
  if (!db && !current) return apply();
  if (!db) throw new Error('The installed phone settings are missing.');
  db.close();
  const writer = open(dir,true)!;
  try {
    writer.exec('BEGIN IMMEDIATE');
    const active = read(writer,'installed')?.revision ?? '';
    const next = read(writer,'draft');
    if ((active !== current && next?.revision !== current) || (next && next.base !== active)) {
      throw new Error('The host and phone settings refer to different installations.');
    }
    if (next && incompleteAccounts(next.data as PhoneSystem).length) {
      throw new Error('Finish or remove incomplete accounts in the dashboard before installing.');
    }
    const result = apply(next);
    if (next) writer.exec("DELETE FROM profiles WHERE slot='installed'; UPDATE profiles SET slot='installed' WHERE slot='draft'");
    writer.exec('COMMIT');
    return result;
  } finally { writer.close(); }
}
