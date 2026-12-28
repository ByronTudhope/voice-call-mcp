import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { testDataDir } from './test-data.ts';

const root = testDataDir();
const source = path.join(root, 'source');
const target = path.join(root, 'target');
fs.mkdirSync(source);
const originalFile = path.join(source, 'voice.sqlite');
const original = new DatabaseSync(originalFile);
process.env.DATA_DIR = source;
const { importLegacy } = await import('../src/migration.ts');
importLegacy(original);
original.exec('PRAGMA user_version=1');
const id = 'call_20260101120000_abcdef';
const createdAt = '2026-01-01T12:00:00.000Z';
const turns = [
  { text: 'Synthetic first turn', role: 'caller', t: createdAt },
  { text: 'Synthetic second turn', role: 'assistant', t: createdAt },
];
const call = { transcript: turns, id, status: 'completed', createdAt, direction: 'outbound' };
const question = { answer: 'Synthetic answer', id: 'q_synthetic', callId: id, askedAt: createdAt,
  status: 'answered', question: 'Synthetic question?' };
original.prepare('INSERT INTO calls VALUES (?,?,?,NULL)').run(id, createdAt, JSON.stringify(call));
original.prepare('INSERT INTO questions VALUES (?,?,?)').run(question.id, id, JSON.stringify(question));
original.close();
const before = fs.readFileSync(originalFile);
fs.writeFileSync(path.join(source, '.env'), 'OWNER_NAME=Synthetic Owner\nXAI_API_KEY=synthetic-credential-only\n');
const run = (...args: string[]) => {
  const result = spawnSync(process.execPath, ['src/import-installation.ts', '--source', source, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /Synthetic first turn|Synthetic answer|synthetic-credential-only/);
  return result.stdout;
};
assert.match(run('--dry-run'), /"transcriptEntries":2,"questions":1/);
assert.equal(fs.existsSync(target), false);
assert.match(run('--target', target, '--accept-source-credentials'), /published/);
assert.match(run('--target', target, '--accept-source-credentials'), /already imported/);
assert.deepEqual(fs.readFileSync(originalFile), before);
const migrated = new DatabaseSync(path.join(target, 'voice.sqlite'), { readOnly: true });
try {
  assert.deepEqual(JSON.parse(String(migrated.prepare('SELECT record FROM calls').get()?.record)).transcript, turns);
  assert.deepEqual(JSON.parse(String(migrated.prepare('SELECT record FROM questions').get()?.record)), question);
  assert.equal(migrated.prepare("SELECT value FROM settings WHERE key='OWNER_NAME'").get()?.value, 'Synthetic Owner');
} finally { migrated.close(); }
assert.equal(fs.statSync(path.join(target, 'voice-keys.sqlite')).mode & 0o777, 0o600);
console.log('PASS owner import dry run, source preservation, ordered history and idempotence');
