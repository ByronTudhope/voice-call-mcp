import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { routingPreferences, draftFile, fields, fingerprint, readDraft, clearDraft, deploymentDraft, validateFields } from '../bridge/src/admin/fields.ts';
import type { PhoneSystem } from '../bridge/src/phone-system.ts';
import { installSystem, unlinkedRoutes } from '../bridge/src/system-store.ts';
import { readEnv, updateEnv } from './env-file.ts';

function applyDashboard(root: string): string {
  const file = path.join(root, '.env');
  const pending = path.join(root, 'data', draftFile);
  const storage = path.join(root, 'data', 'voice.sqlite');
  if (!fs.existsSync(storage)) return apply(file, pending, readDraft(pending));
  const db = new DatabaseSync(storage);
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
    const draft = deploymentDraft(db,pending);
    const current = readEnv(file);
    const result = installSystem(path.join(root,'data'),current.PHONE_SYSTEM_REVISION || '', next => {
      const held = Object.keys(draft.changes).filter(key=>routingPreferences.has(key));
      const row = db.prepare("SELECT value FROM documents WHERE key='dashboard-keys'").get();
      const managed = new Set<string>(JSON.parse(String(row?.value ?? '[]')));
      const env:NodeJS.ProcessEnv = {...current};
      for (const {key,value} of db.prepare("SELECT key,value FROM settings").all()) {
        if (managed.has(String(key)) || env[String(key)] === undefined) env[String(key)] = String(value);
      }
      if (held.length) {
        for (const key of held) {
          if (env[key] !== draft.changes[key] && fingerprint(env[key]) !== draft.expected[key]) {
            throw new Error('Routing changed outside the dashboard. Review the host settings before installing.');
          }
          env[key] = draft.changes[key];
          db.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?)').run(key,draft.changes[key]);
          managed.add(key);
          delete draft.changes[key];
        }
        db.prepare("INSERT OR REPLACE INTO documents VALUES ('dashboard-keys', ?, 1)").run(JSON.stringify([...managed]));
      }
      if (next && unlinkedRoutes(next.data as PhoneSystem,{...env,...draft.changes}).length) {
        throw new Error('Finish assigning phones and gateways in the dashboard before installing.');
      }
      if (!next && held.length && !Object.keys(draft.changes).length) return 'Updated routing. Restart the bridge to load the changes.';
      return apply(file,pending,draft,next?.revision);
    });
    db.exec("DELETE FROM documents WHERE key = 'deployment'; COMMIT");
    return result;
  } finally { db.close(); }
}

function apply(file: string, pending: string, { changes, expected }: ReturnType<typeof readDraft>, revision?:string): string {
  const keys = Object.keys(changes);
  if (!keys.length && !revision) return 'No pending environment changes.';
  const current = readEnv(file);
  validateFields(changes, { ...current, ...changes });
  for (const key of keys) {
    if (current[key] !== changes[key] && fingerprint(current[key]) !== expected[key]) {
      throw new Error(`${key} differs from the running bridge. Reconcile the host file before applying changes.`);
    }
  }
  if (revision) changes.PHONE_SYSTEM_REVISION = revision;
  updateEnv(file, changes, current);
  clearDraft(pending);
  const pbx = !!revision || fields.some(f => f.pbx && keys.includes(f.key));
  return 'Updated .env.' + (pbx ? ' Render, install and reload the Asterisk configuration on the PBX host.' : '') +
    ' Recreate the bridge to load the changes.';
}

try { console.log(applyDashboard(process.cwd())); }
catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
