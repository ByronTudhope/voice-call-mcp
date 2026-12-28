import type { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import { join } from 'node:path';

export function attachKeys(db:DatabaseSync, dir:string) {
  if (db.prepare('PRAGMA database_list').all().some(row=>row.name==='voice_keys')) return;
  const file = join(dir,'voice-keys.sqlite');
  const stat = fs.lstatSync(file,{throwIfNoEntry:false});
  if (stat && (!stat.isFile() || stat.nlink!==1 || stat.mode & 0o077)) throw new Error('Check voice key file permissions.');
  if (!stat) fs.closeSync(fs.openSync(file,'wx',0o600));
  db.prepare('ATTACH DATABASE ? AS voice_keys').run(file);
  db.exec('CREATE TABLE IF NOT EXISTS voice_keys.credentials(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, secret TEXT NOT NULL) STRICT');
}

export function sharedVoiceKey(db:DatabaseSync): string | undefined {
  if (!db.prepare('PRAGMA database_list').all().some(row=>row.name==='voice_keys')) return;
  const row = db.prepare("SELECT secret FROM voice_keys.credentials WHERE id='shared' AND account_id='shared'").get();
  return row ? String(row.secret) : undefined;
}
