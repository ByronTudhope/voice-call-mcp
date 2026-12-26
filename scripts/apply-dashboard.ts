import fs from 'node:fs';
import path from 'node:path';
import { draftFile, fields, fingerprint, readDraft, validateFields } from '../bridge/src/admin/fields.ts';
import { readEnv, updateEnv } from './env-file.ts';

function applyDashboard(root: string): string {
  const file = path.join(root, '.env');
  const pending = path.join(root, 'data', draftFile);
  const { changes, expected } = readDraft(pending);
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
  fs.unlinkSync(pending);
  const pbx = fields.some(f => f.pbx && keys.includes(f.key));
  return 'Updated .env.' + (pbx ? ' Render, install and reload the Asterisk configuration on the PBX host.' : '') +
    ' Recreate the bridge to load the changes.';
}

try { console.log(applyDashboard(process.cwd())); }
catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
