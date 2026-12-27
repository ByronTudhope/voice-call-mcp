import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { draftFile, fields, fingerprint, readDraft, clearDraft, deploymentDraft, validateFields } from '../bridge/src/admin/fields.ts';
import { readEnv, updateEnv } from './env-file.ts';

function applyDashboard(root: string): string {
  const file = path.join(root, '.env');
  const pending = path.join(root, 'data', draftFile);
  const storage = path.join(root, 'data', 'voice.sqlite');
  if (!fs.existsSync(storage)) return apply(file, pending, readDraft(pending));
  const db = new DatabaseSync(storage);
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE');
    const result = apply(file, pending, deploymentDraft(db, pending));
    db.exec("DELETE FROM documents WHERE key = 'deployment'; COMMIT");
    return result;
  } finally { db.close(); }
}

function apply(file: string, pending: string, { changes, expected }: ReturnType<typeof readDraft>): string {
  const keys = Object.keys(changes);
  if (!keys.length) return 'No pending environment changes.';
  const current = readEnv(file);
  validateFields(changes, { ...current, ...changes });
  for (const key of keys) {
    if (current[key] !== changes[key] && fingerprint(current[key]) !== expected[key]) {
      throw new Error(`${key} differs from the running bridge. Reconcile the host file before applying changes.`);
    }
  }
  updateEnv(file, changes, current);
  clearDraft(pending);
  const pbx = fields.some(f => f.pbx && keys.includes(f.key));
  return 'Updated .env.' + (pbx ? ' Render, install and reload the Asterisk configuration on the PBX host.' : '') +
    ' Recreate the bridge to load the changes.';
}

try { console.log(applyDashboard(process.cwd())); }
catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
