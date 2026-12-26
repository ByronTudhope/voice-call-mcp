// Run only on the isolated mock stack. Caller hangs up an inbound AI call.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import type { CallRecord } from '../src/call-types.ts';
import { SipUA, loadEnv } from './sip-ua.ts';

const env = loadEnv();
assert.ok(env.E2E_ISOLATED === 'true' && env.GROK_MODE === 'mock', 'Use the isolated mock stack');
const db = new DatabaseSync(new URL('../../data/voice.sqlite', import.meta.url), { readOnly: true });
const records = () => db.prepare('SELECT record FROM calls ORDER BY created_at DESC').all()
  .map(row => JSON.parse(String(row.record)) as CallRecord)
  .filter(r => r.direction === 'inbound' && r.remoteParty === '1003');
const before = new Set(records().map(r => r.id));
const ua = new SipUA({ user: '1003', password: env.SIP_1003_PASSWORD });
await ua.start();
try {
  assert.equal(await ua.register(), 200);
  assert.equal(await ua.call('1002'), 200);
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(await ua.hangup(), 200);
  await new Promise((r) => setTimeout(r, 1500));
  // IDs have a random suffix. Sorting them can select a previous call from the same second.
  const added = records().filter(r => !before.has(r.id));
  assert.equal(added.length, 1);
  assert.equal(added[0].status, 'completed');
  assert.equal(added[0].endReason, 'remote_hangup');
  console.log('PASS inbound caller hangup recorded as completed / remote_hangup');
} finally {
  try { await ua.register(0); } finally { ua.close(); }
}
