// Run only on the isolated mock stack. Caller hangs up an inbound AI call.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SipUA, loadEnv } from './sip-ua.ts';

const env = loadEnv();
assert.ok(env.E2E_ISOLATED === 'true' && env.GROK_MODE === 'mock', 'Use the isolated mock stack');
const dir = new URL('../../data/calls/', import.meta.url);
const before = new Set(fs.readdirSync(dir));
const ua = new SipUA({ user: '1003', password: env.SIP_1003_PASSWORD });
await ua.start();
try {
  assert.equal(await ua.register(), 200);
  assert.equal(await ua.call('1002'), 200);
  await new Promise((r) => setTimeout(r, 3000));
  assert.equal(await ua.hangup(), 200);
  await new Promise((r) => setTimeout(r, 1500));
  // IDs have a random suffix. Sorting them can select a previous call from the same second.
  const records = fs.readdirSync(dir).filter(f => f.endsWith('.json') && !before.has(f))
    .map(f => JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8')))
    .filter(r => r.direction === 'inbound' && r.remoteParty === '1003');
  assert.equal(records.length, 1);
  assert.equal(records[0].status, 'completed');
  assert.equal(records[0].endReason, 'remote_hangup');
  console.log('PASS inbound caller hangup recorded as completed / remote_hangup');
} finally {
  try { await ua.register(0); } finally { ua.close(); }
}
