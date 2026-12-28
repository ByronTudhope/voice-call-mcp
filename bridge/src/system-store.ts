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

// Older external installs still use the host's contexts until the first include publication.
export function phoneContexts(includes = false) {
  return includes ? {internalContext:'voice-call-internal',ownerContext:'voice-call-owner'} :
    {internalContext:'from-internal',ownerContext:'from-owner'};
}

// PBX references have stable IDs and no local SIP credentials.
export function isPbxExtension(phone:{id:string;number:string}) {
  return phone.id === 'pbx-' + phone.number;
}

// Let an administrator repair imported accounts one at a time. Never
// install partial credentials, even if the dashboard is not running.
export function incompleteAccounts(profile:PhoneSystem) {
  const missing = (s:string) => !s || /^(?:MISSING_|CHANGE[_-]?ME$|REPLACE[_-]?ME$)/i.test(s);
  return [
    ...profile.gateways.filter(g=>missing(g.password)),
    ...profile.providers.filter(p=>!p.host || !p.ip),
    ...profile.extensions.filter(e=>!isPbxExtension(e) && (missing(e.password) || (e.providerId && !e.username))),
    ...profile.assistants.filter(a=>a.url && a.auth !== 'none' && !a.secret.trim()),
  ].map(row=>row.id);
}

// The voicemail destination shares the internal dial plan, but has no SIP account.
export function voicemailExtension(value = '', system?:PhoneSystem) {
  if (!value) return '';
  if (!/^[1-9]\d{2,5}$/.test(value) || value==='600') {
    throw new Error('Use a 3–6 digit voicemail extension other than 600.');
  }
  const taken = system ? system.serviceNumber === value || system.extensions.some(e=>e.number===value) :
    ['1001','1002','1003','1005','1006'].includes(value);
  if (taken) throw new Error('That extension is in use. Choose another number for voicemail.');
  return value;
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

// Show new phones before installation without loading draft credentials or
// including the phones in the active dialplan.
export function pendingEquipment(dir:string) {
  const db = open(dir);
  try {
    if (!db) return {pending:false,extensions:[]};
    db.exec('BEGIN');
    const format = systemFormat(db);
    if (format==='legacy') return {pending:!!db.prepare("SELECT 1 FROM profiles WHERE slot='draft'").get(),extensions:[]};
    if (format!=='normalized' || !db.prepare("SELECT 1 FROM config_versions WHERE state='draft'").get()) {
      return {pending:false,extensions:[]};
    }
    const extensions = db.prepare(`SELECT e.id,e.name,e.number,p.name AS provider
      FROM config_versions v JOIN extensions e ON e.version_id=v.id
      LEFT JOIN sip_providers p ON p.version_id=v.id AND p.id=e.provider_id
      WHERE v.state='draft' AND e.id <> ('pbx-' || e.number) AND NOT EXISTS (
        SELECT 1 FROM extensions a JOIN config_versions av ON a.version_id=av.id
        WHERE av.state='active' AND a.id=e.id
      ) ORDER BY e.position`).all().map(row=>({
        extensionId:String(row.id), name:String(row.name), number:String(row.number), provider:String(row.provider ?? ''),
      }));
    return {pending:true,extensions};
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
  'HOME_COUNTRY_CODE','SCREENED_RING_EXTENSION','INBOUND_SCREENING','VOICEMAIL_EXTENSION','LIVE_LISTEN_ENABLED',
  'HANDOFF_ALLOWED_MODES','HANDOFF_DEFAULT_MODE','HANDOFF_INBOUND_MODE','ENABLE_REAL_WORLD_DIALLING',
  'DENIED_PREFIXES','PSTN_NATIONAL_PREFIX','PSTN_INTERNATIONAL_PREFIX','PHONE_SYSTEM_REVISION',
  'PBX_INSTALLATION_MODE','PBX_RENDER_REVISION','PBX_INCLUDE_REVISION',
]);

export type ManagedPbxTransition = {
  renderRevision:string; previousRender?:string; address:string;
  previousState:'absent'|'running'|'unhealthy'|'stopped';
  user:string; controlPassword:string; mediaPassword:string;
};

// A pending generation has separate credentials until both programs verify
// it. This record lets the bridge recover a publication interrupted by exit.
export function writeManagedPbxTransition(dir:string, value:ManagedPbxTransition) {
  const db = open(dir,true)!;
  try {
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS managed_pbx_transition (
        id INTEGER PRIMARY KEY CHECK(id=1), render_revision TEXT NOT NULL, previous_render TEXT,
        address TEXT NOT NULL, control_user TEXT NOT NULL, control_password TEXT NOT NULL, media_password TEXT NOT NULL,
        previous_state TEXT NOT NULL CHECK(previous_state IN ('absent','running','unhealthy','stopped'))
      ) STRICT`);
    if (!db.prepare('PRAGMA table_info(managed_pbx_transition)').all().some(row=>row.name==='previous_state')) {
      db.exec("ALTER TABLE managed_pbx_transition ADD COLUMN previous_state TEXT NOT NULL DEFAULT 'running'");
    }
    db.prepare('INSERT INTO managed_pbx_transition VALUES (1,?,?,?,?,?,?,?)')
      .run(value.renderRevision,value.previousRender ?? null,value.address,value.user,value.controlPassword,value.mediaPassword,value.previousState);
    db.exec('COMMIT');
  } finally { db.close(); }
}

export function readManagedPbxTransition(dir:string): ManagedPbxTransition | undefined {
  const db = open(dir);
  try {
    if (!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='managed_pbx_transition'").get()) return;
    const row = db.prepare('SELECT * FROM managed_pbx_transition WHERE id=1').get();
    if (row) return { renderRevision:String(row.render_revision),previousRender:row.previous_render === null ? undefined : String(row.previous_render),
      previousState:row.previous_state === 'stopped' || row.previous_state === 'unhealthy' || row.previous_state === 'running'
        ? row.previous_state : row.previous_state === 'absent' || row.previous_render === null ? 'absent' : 'running',
      address:String(row.address),user:String(row.control_user),controlPassword:String(row.control_password),mediaPassword:String(row.media_password) };
  } finally { db?.close(); }
}

export function recordManagedApplyFailure(dir:string, revision:string) {
  const db = open(dir,true)!;
  try {
    db.prepare(`INSERT INTO apply_results(version_id,target,attempt,state,checked_at)
      SELECT ?,'host',coalesce(max(attempt),0)+1,'failed',? FROM apply_results
      WHERE version_id=? AND target='host'
      HAVING EXISTS(SELECT 1 FROM config_versions WHERE id=? AND state='draft')`)
      .run(revision,new Date().toISOString(),revision,revision);
  } finally { db.close(); }
}

export function clearManagedPbxTransition(dir:string, revision:string) {
  const db = open(dir,true)!;
  try {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='managed_pbx_transition'").get()) {
      db.prepare('DELETE FROM managed_pbx_transition WHERE render_revision=?').run(revision);
    }
  } finally { db.close(); }
}

export function markManagedPbxRemoval(dir:string, pending:boolean) {
  const db = open(dir,true)!;
  try {
    if (pending) {
      db.exec(`CREATE TABLE IF NOT EXISTS managed_pbx_removal(id INTEGER PRIMARY KEY CHECK(id=1)) STRICT;
        INSERT OR IGNORE INTO managed_pbx_removal VALUES (1)`);
    } else if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='managed_pbx_removal'").get()) {
      db.exec('DELETE FROM managed_pbx_removal');
    }
  } finally { db.close(); }
}

export function pendingManagedPbxRemoval(dir:string): boolean {
  const db = open(dir);
  try {
    return !!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='managed_pbx_removal'").get()
      && !!db.prepare('SELECT 1 FROM managed_pbx_removal WHERE id=1').get();
  } finally { db?.close(); }
}

export function readDetachedPbxCredentials(dir:string) {
  const db = open(dir);
  try {
    if (!db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='detached_pbx_credentials'").get()) return;
    const row = db.prepare('SELECT control_user,control_password,media_password FROM detached_pbx_credentials WHERE id=1').get();
    return row && {user:String(row.control_user),controlPassword:String(row.control_password),mediaPassword:String(row.media_password)};
  } finally { db?.close(); }
}

// The live bridge can commit route preferences and the installed phone version
// together. The CLI still uses installSystem for installations it operates.
export function withPhoneSettings<T>(db:DatabaseSync, dir:string, work:()=>T): T {
  const checked = open(dir);
  if (!checked) throw new Error('The installed phone settings are missing.');
  checked.close();
  db.prepare('ATTACH DATABASE ? AS managed_phone').run(join(dir,systemFile));
  try {
    for (const schema of ['main','managed_phone']) {
      if (!['delete','truncate','persist'].includes(String(db.prepare(`PRAGMA ${schema}.journal_mode`).get()?.journal_mode))) {
        throw new Error('Check the SQLite journal mode before applying managed phone settings.');
      }
    }
    db.exec('PRAGMA managed_phone.secure_delete = ON');
    return work();
  } finally { db.exec('DETACH DATABASE managed_phone'); }
}

export function activateAttachedPhoneSettings(db:DatabaseSync, base:string, revision:string, promote:boolean,
  runtime:Record<string,string>) {
  const active = db.prepare("SELECT id FROM managed_phone.config_versions WHERE state='active'").get();
  const draft = db.prepare("SELECT id,base_id FROM managed_phone.config_versions WHERE state='draft'").get();
  if (String(active?.id ?? '') !== base ||
      (promote ? draft?.id !== revision || String(draft?.base_id ?? '') !== base : base !== revision)) {
    throw new Error('The phone configuration changed. Reopen Phone server/PBX.');
  }
  if (promote) {
    db.exec(`UPDATE managed_phone.config_versions SET state='superseded' WHERE state='active';
      UPDATE managed_phone.config_versions SET state='active', activated_at=CURRENT_TIMESTAMP WHERE state='draft'`);
    db.prepare(`INSERT INTO managed_phone.apply_results(version_id,target,attempt,state,checked_at)
      SELECT ?,'host',coalesce(max(attempt),0)+1,'succeeded',?
      FROM managed_phone.apply_results WHERE version_id=? AND target='host'`).run(revision,new Date().toISOString(),revision);
    retireUnusedCredentials(db,'managed_phone');
  }
  db.exec('CREATE TABLE IF NOT EXISTS managed_phone.bridge_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT');
  if (runtime.PBX_INSTALLATION_MODE === 'detached') {
    db.exec(`CREATE TABLE IF NOT EXISTS managed_phone.detached_pbx_credentials (
        id INTEGER PRIMARY KEY CHECK(id=1), control_user TEXT NOT NULL, control_password TEXT NOT NULL, media_password TEXT NOT NULL
      ) STRICT;
      INSERT OR REPLACE INTO managed_phone.detached_pbx_credentials
      SELECT 1,u.value,p.value,m.value FROM managed_phone.bridge_settings u
      JOIN managed_phone.bridge_settings p ON p.key='ARI_PASSWORD'
      JOIN managed_phone.bridge_settings m ON m.key='MEDIA_WS_PASSWORD'
      WHERE u.key='ARI_USER' AND u.value<>'' AND p.value<>'' AND m.value<>'';
      DELETE FROM managed_phone.managed_pbx_removal`);
  } else if (runtime.PBX_INSTALLATION_MODE && db.prepare(
    "SELECT 1 FROM managed_phone.sqlite_master WHERE type='table' AND name='detached_pbx_credentials'").get()) {
    db.exec('DELETE FROM managed_phone.detached_pbx_credentials');
  }
  const put = db.prepare('INSERT OR REPLACE INTO managed_phone.bridge_settings VALUES (?,?)');
  for (const [key,value] of Object.entries(runtime)) {
    if (!phoneSettings.has(key)) throw new Error('Unsupported runtime phone setting.');
    put.run(key,value);
  }
}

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
