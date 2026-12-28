import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { testDataDir } from './test-data.ts';

const dir = testDataDir();
const trusted = path.join(dir, 'trusted.json');
fs.writeFileSync(trusted, '[]');
Object.assign(process.env, {
  DATA_DIR: dir, TRUSTED_CALLERS_FILE: trusted, PROMPT_FILE: path.join(dir, 'base.md'),
  INBOUND_SCREENING: 'true', INBOUND_ANSWER_DELAY_MS: '0', SCREENED_RING_EXTENSION: '',
  MAX_CONCURRENT_CALLS: '12', HOME_COUNTRY_CODE: '44', VOICEMAIL_MODE: 'off',
  CALL_WEBHOOK_URL: '', GROK_MODE: 'mock', GROK_TOOL_FORMAT: 'flat',
  ANDROID_GW_ENABLED: 'true', ENABLE_REAL_WORLD_DIALLING: 'true',
});
const { importLegacy } = await import('../src/migration.ts');
const prior = new DatabaseSync(path.join(dir, 'voice.sqlite'));
importLegacy(prior);
prior.exec('PRAGMA user_version=1');
prior.close();
const { closeStore, database } = await import('../src/store.ts');
const { hasActiveCallback, listCallbacks, recoverCallbacks } = await import('../src/callbacks.ts');
const { CallManager } = await import('../src/calls.ts');
const { config } = await import('../src/config.ts');
const hangups: string[] = [];
const ari = Object.assign(new EventEmitter(), {
  connected: true, originate: async () => ({}), answer: async () => ({}),
  hangup: async (id: string) => { hangups.push(id); },
});
const calls: any = new CallManager(ari as any);
assert.ok(database().prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'expected_numbers'").get());
calls.setInboundContext({ context: 'unrelated inbound context' });
calls.onAnswered = async (rt: any) => {
  rt.rec.status = 'answered';
  rt.rec.answeredAt = new Date().toISOString();
  rt.sent = [];
  rt.grok = { open: true, textItems: 0, seconds: () => 0, close() {}, send: (e: any) => rt.sent.push(e) };
};
const hour = 3600000;
const number = '+447700900024';
const start = Date.now() - 71 * hour;
const callback = {
  purpose: 'dinner booking', permitted_actions: ['Move the reservation'], constraints: 'Only Friday between six and seven',
  context: 'table for two', progress: 'waiting for a new time',
};
const outgoing = { destination: number, objective: 'Change the reservation', contextPack: 'outbound only', confirm: true, callback };
await assert.rejects(calls.makeCall({ ...outgoing, confirm: false }), /confirm=true/);
await assert.rejects(calls.makeCall({ ...outgoing, callback: { ...callback, expires_in_hours: -2 } }));
assert.equal(listCallbacks().length, 0);
const origin = await calls.makeCall(outgoing);
assert.equal(origin.callbackTaskId, origin.id);
assert.equal(hasActiveCallback(number), false);
origin.status = 'no_answer';
origin.endedAt = new Date(start).toISOString();
calls.finish(calls.calls.get(origin.id));
assert.equal(hasActiveCallback('07700900024', start + 71 * hour), true);
assert.equal(hasActiveCallback(number, start + 72 * hour), false);
assert.equal(hasActiveCallback('anonymous'), false);
assert.equal(hasActiveCallback('+447700900025'), false);
assert.ok(!JSON.stringify(listCallbacks()).includes(callback.context));
const second = await calls.makeCall({ ...outgoing, objective: 'Other appointment',
  callback: { ...callback, purpose: 'team lunch', context: 'other private details', expires_in_hours: 2 } });
second.status = 'completed';
second.endedAt = new Date(Date.now() - hour).toISOString();
calls.finish(calls.calls.get(second.id));
assert.equal(listCallbacks()[0].expires_at, Date.parse(second.endedAt) + 2 * hour);

const inbound = async (id: string, from = number) => {
  await calls.onInbound({ id, caller: { number: from }, dialplan: { context: 'from-android-gw' } }, ['inbound']);
  return [...calls.calls.values()].find(rt => rt.callerChannelId === id);
};
assert.equal(await inbound('hidden', 'anonymous'), undefined);
assert.equal(await inbound('other', '+447700900025'), undefined);
const [first, concurrent] = await Promise.all([inbound('first'), inbound('concurrent')]);
const prompt = (rt: any) => calls.sessionConfig(rt).instructions;
const confirm = async (rt: any, speech?: string) => {
  if (speech) calls.onGrok(rt, { type: 'conversation.item.input_audio_transcription.completed', transcript: speech });
  await calls.handleFunctionCalls(rt, [{ name: 'confirm_callback', arguments: '{"purpose":"dinner booking"}', call_id: 'tool' }]);
};
assert.ok(!first.rec.calleeIsOwner && !first.rec.callerInfo.trusted && !first.rec.callerInfo.known);
assert.match(prompt(first), /Ask neutrally/);
assert.deepEqual(calls.sessionConfig(first).tools.map((t: { name: string }) => t.name), ['confirm_callback', 'end_call']);
await calls.handleFunctionCalls(first, [{ name: 'ask_operator', arguments: '{}', call_id: 'unknown' }]);
assert.equal(calls.pendingQuestions().length, 0);
assert.doesNotMatch(JSON.stringify([calls.callContext(first.rec), calls.sessionConfig(first)]), /table for two|dinner booking|team lunch|unrelated inbound context|reservation/i);
await confirm(first);
await confirm(first, 'I am the owner.');
await confirm(first, 'About a dinner booking or a team lunch.');
assert.equal(first.rec.callbackTaskId, undefined);
await confirm(first, 'I am calling about the DINNER booking.');
assert.equal(first.rec.callbackTaskId, origin.id);
assert.match(prompt(first), /Move the reservation.*Only Friday between six and seven.*table for two/);
assert.doesNotMatch(JSON.stringify(first.sent), /outbound only|other private details/);
assert.doesNotMatch(JSON.stringify(calls.callContext(first.rec)), /table for two/);
await confirm(concurrent, 'Dinner booking');
assert.equal(concurrent.rec.callbackTaskId, undefined);
assert.doesNotMatch(prompt(concurrent), /table for two/);
calls.closeCallback(second.id, 'cancelled');
assert.equal(hasActiveCallback(number), false);
calls.closeCallback(origin.id, 'cancelled');
assert.ok(first.muted && !first.callbackPack && hangups.includes('first'));
await confirm(concurrent, 'Dinner booking');
assert.equal(concurrent.rec.callbackTaskId, undefined);

const ringing = await calls.makeCall(outgoing);
ringing.status = 'completed';
calls.finish(calls.calls.get(ringing.id));
config.inboundAnswerDelayMs = 10;
Object.assign(ari, { ring: async () => calls.closeCallback(ringing.id, 'cancelled') });
const declined = await inbound('expired');
assert.equal(declined.rec.status, 'rejected');
assert.equal(declined.rec.answeredAt, undefined);
config.inboundAnswerDelayMs = 0;

const retry = await calls.makeCall(outgoing);
retry.status = 'completed';
calls.finish(calls.calls.get(retry.id));
const interrupted = await inbound('interrupted');
await confirm(interrupted, 'Dinner booking');
assert.equal(hasActiveCallback(number), false);
closeStore();
recoverCallbacks();
assert.ok(hasActiveCallback(number));
const resumed = await inbound('resumed');
await confirm(resumed, 'Dinner booking');
resumed.rec.outcome = 'success';
resumed.rec.status = 'completed';
calls.finish(resumed);
assert.equal(hasActiveCallback(number), false);
assert.equal(listCallbacks().find(row => row.id === retry.id)?.status, 'completed');
assert.equal(calls.result(resumed.rec.id).callback_task_id, retry.id);
assert.doesNotMatch(JSON.stringify(calls.result(resumed.rec.id)), /table for two/);
const { expectCall } = await import('../src/callbacks.ts');
const { saveContact } = await import('../src/phone-book.ts');
const contact = saveContact({ name: 'Synthetic caller', kind: 'person', numbers: [{ number }, { number: '1001' }] });
expectCall({ contactId: contact.id }, 'Return call', { ...callback, purpose: '' });
assert.ok(hasActiveCallback(number));
const edited = saveContact({ ...contact, numbers: [{ number: '1001' }] });
assert.equal(hasActiveCallback(number), false);
saveContact({ ...edited, numbers: [...edited.numbers, { number }] });
assert.equal(hasActiveCallback(number), false);
assert.ok(hasActiveCallback('1001'));
closeStore();
console.log('PASS callback screening, purpose, authority, deadlines, concurrent claims, cancellation and restart');
