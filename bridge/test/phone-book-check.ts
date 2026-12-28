import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { Ari } from '../src/ari.ts';
import { testDataDir } from './test-data.ts';

const dir = testDataDir();
const trusted = path.join(dir, 'trusted.json');
const businessLine = '+447700900011';
Object.assign(process.env, {
  DATA_DIR: dir, TRUSTED_CALLERS_FILE: trusted, PROMPT_FILE: path.join(dir, 'base.md'),
  ALLOWED_EXTENSIONS: '1001,1003', HOME_COUNTRY_CODE: '44', CALL_WEBHOOK_URL: '',
  ENABLE_REAL_WORLD_DIALLING: 'false', GROK_MODE: 'mock', GROK_TOOL_FORMAT: 'flat',
});
fs.writeFileSync(trusted, JSON.stringify([
  { number: '1005', name: 'Owner', is_owner: true },
  { number: businessLine, name: 'Former employee', note: 'old personal note' },
]));
const { CallManager, trunkCallerAllowed } = await import('../src/calls.ts');
const { lookupCaller } = await import('../src/callers.ts');
const { listContacts, saveContact, deleteContact, findContact, listSuggestions, reviewSuggestion,
  suggestContact, phoneBookSection } = await import('../src/phone-book.ts');

assert.equal(listContacts().length, 2);
assert.equal(lookupCaller('1005').isOwner, true);
assert.ok(!lookupCaller('1005', true).known && !lookupCaller('withheld').known);
assert.throws(() => saveContact({ name: 'Test', kind: 'person', numbers: [{ number: '1001', trusted: true }] }));
const person = saveContact({
  name: 'Zoë', kind: 'person', greetByName: true, note: 'weekday preference',
  numbers: [{ number: '1001', label: 'desk', note: 'desk only' }, { number: '+447700900012', label: 'mobile', note: 'mobile only' }],
});
assert.throws(() => saveContact({ name: 'Duplicate', kind: 'person', numbers: [{ number: '07700 900012' }] }));
assert.equal(lookupCaller('07700900012').known, true);
assert.equal(trunkCallerAllowed('07700900012'), false);
assert.equal(lookupCaller('07700900012').isOwner, false);
assert.throws(() => suggestContact('hidden', 'anonymous', { name: 'Test', kind: 'person' }));
assert.throws(() => suggestContact('forged', '1003', { name: 'Test', number: '1005' }));

const business = saveContact({ name: 'Example Co', kind: 'business', note: 'opens early', numbers: [{ number: businessLine }] });
assert.equal(listContacts().length, 3);
assert.equal(trunkCallerAllowed(businessLine), true);
const line = lookupCaller(businessLine, true);
const section = phoneBookSection(line.match);
assert.match(section, /neutral greeting/);
assert.match(section, /Example Co.*opens early/);
assert.doesNotMatch(JSON.stringify(line), /Former employee|old personal note|Zoë/);
assert.throws(() => saveContact({ ...business, greetByName: true }));
fs.writeFileSync(trusted, 'invalid');
assert.equal(trunkCallerAllowed(businessLine), false);
assert.equal(lookupCaller('1005').isOwner, false);
fs.writeFileSync(trusted, '[]');

const ari = Object.assign(new EventEmitter(), { connected: true, originate: async () => ({}) });
const calls = new CallManager(ari as unknown as Ari);
const rec = await calls.makeCall({ destination: '1001', objective: 'test', confirm: true });
const runtime = calls.calls.get(rec.id)!;
const session = (calls as any).sessionConfig(runtime);
assert.ok(session.tools.some((tool: { name: string }) => tool.name === 'suggest_contact'));
assert.match(session.instructions, /Use the saved name/);
assert.match(session.instructions, /Zoë.*weekday preference.*desk only/);
assert.doesNotMatch(session.instructions, /mobile only|Example Co/);
assert.doesNotMatch(JSON.stringify(calls.callContext(rec)), /desk only/);
assert.equal(rec.calleeIsOwner, false);
await (calls as any).handleFunctionCalls(runtime, [{
  name: 'suggest_contact', call_id: 'tool', arguments: JSON.stringify({ numberNote: 'pending detail' }),
}]);
const suggestion = listSuggestions()[0];
assert.equal(suggestion.callId, rec.id);
assert.equal(suggestion.number, '1001');
assert.doesNotMatch(phoneBookSection(findContact('1001')), /pending detail/);
reviewSuggestion(suggestion.id, 'dismiss');
assert.doesNotMatch(phoneBookSection(findContact('1001')), /pending detail/);
assert.throws(() => reviewSuggestion(suggestion.id, 'approve'));
suggestContact('new', '1003', { name: 'Example', kind: 'person' });
const id = listSuggestions()[0].id;
assert.equal(findContact('1003'), undefined);
const result = spawnSync(process.execPath, ['src/phone-book-cli.ts', 'edit-approve', id], {
  input: JSON.stringify({ name: 'Edited' }), encoding: 'utf8',
});
assert.equal(result.status, 0);
assert.equal(findContact('1003')?.name, 'Edited');
assert.equal(listSuggestions().length, 0);
suggestContact('note', '1001', { numberNote: 'approved detail' }, person.id);
reviewSuggestion(listSuggestions()[0].id, 'approve');
assert.match(phoneBookSection(findContact('1001')), /approved detail/);
assert.doesNotMatch(phoneBookSection(findContact('+447700900012')), /approved detail/);
suggestContact('stale', '1001', { note: 'reject' }, person.id);
saveContact({ ...person, numbers: [{ number: '1004' }] });
assert.equal(findContact('1001'), undefined);
assert.throws(() => reviewSuggestion(listSuggestions()[0].id, 'approve'), /assignment changed/);
deleteContact(person.id);
assert.equal(findContact('1004'), undefined);
console.log('PASS phone book identity, isolated notes, shared lines and owner review');
