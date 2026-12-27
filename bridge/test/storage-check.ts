import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Ari } from '../src/ari.ts';
import { testDataDir } from './test-data.ts';

const dir = testDataDir();
const file = (name: string) => path.join(dir, name);
const write = (name: string, content: string) => fs.writeFileSync(file(name), content);
Object.assign(process.env, {
  DATA_DIR: dir, PROMPT_FILE: file('base.md'), OPERATOR_RULES_FILE: file('rules.md'), TRUSTED_CALLERS_FILE: file('trusted.json'),
  OWNER_NAME: 'Señor Prueba', CALL_WEBHOOK_URL: '', GROK_MODE: 'mock', ENABLE_REAL_WORLD_DIALLING: 'false',
  XAI_API_KEY: 'excluded-secret', MCP_TOKEN: 'excluded-secret', CALL_WEBHOOK_SECRET: 'excluded-secret',
});
const { database, migrate, closeStore, transaction, saveSetting } = await import('../src/store.ts');
const { CallManager } = await import('../src/calls.ts');
const { lookupCaller } = await import('../src/callers.ts');
const { config } = await import('../src/config.ts');
const { readOperatorRules } = await import('../src/operator.ts');
const manager = () => new CallManager(new EventEmitter() as Ari);

const fresh = new DatabaseSync(':memory:');
fresh.exec('PRAGMA max_page_count=2');
assert.throws(() => migrate(fresh), { errcode: 13 }); // SQLITE_FULL
assert.equal(fresh.prepare('PRAGMA user_version').get()?.user_version, 0);
assert.equal(fresh.prepare('SELECT 1 FROM sqlite_schema').get(), undefined);
fresh.exec('PRAGMA max_page_count=100');
migrate(fresh);
assert.equal(fresh.prepare('SELECT COUNT(*) AS n FROM calls').get()?.n, 0);
const { pruneHistory, recordDelivery, recordEvent, retentionPolicy, writeCall, writeQuestion } = await import('../src/history-schema.ts');
const historicalId = 'call_20261201090000_abcdef';
const started = '2026-12-01T09:00:00.000Z';
const ended = '2026-12-01T09:01:10.000Z';
writeCall(fresh,{
  id:historicalId,createdAt:started,answeredAt:'2026-12-01T09:00:10.000Z',endedAt:ended,direction:'outbound',status:'completed',
  destination:'+12025550100',gateway:'line-1',objective:'Synthetic private objective',summary:'Synthetic private summary',
  instructions:'Synthetic private instruction',conversationContext:'Synthetic private context',
  carrierRate:{currency:'GBP',prefix:'+1',perMinute:0.18},aiSeconds:45,textItems:2,
  decision:{versionId:'version-1',gatewayName:'Desk gateway',recipientId:'notify-1',provider:'xai',model:'example',voice:'example'},
  transcript:[{t:started,role:'caller',text:'Synthetic private transcript'},
    {t:ended,role:'dtmf_in',text:'Synthetic keypad 1234#'}],
},'Synthetic private transcript export');
writeQuestion(fresh,{id:'synthetic-q',callId:historicalId,question:'Synthetic private question',urgency:'normal',askedAt:started,
  status:'answered',answer:'Synthetic private reply',answeredAt:ended});
recordEvent(fresh,{seq:4,at:ended,type:'call_ended',status:'completed',call_id:historicalId,
  summary:'Synthetic private event summary'});
recordDelivery(fresh,{callId:historicalId,agentId:'notify-1',eventType:'call_ended',status:'delivered',attemptedAt:ended,
  includedTranscript:true,httpStatus:200});
const record = () => JSON.parse(String(fresh.prepare('SELECT record FROM calls WHERE id=?').get(historicalId)?.record));
assert.deepEqual(record().transcript.map((turn:{text:string}) => turn.text),['Synthetic private transcript','Keypad input']);
assert.equal(fresh.prepare("SELECT amount_micros FROM call_costs WHERE kind='carrier'").get()?.amount_micros,180000);
assert.equal(fresh.prepare('SELECT count(*) AS n FROM deliveries').get()?.n,1);
assert.deepEqual(retentionPolicy(fresh),{historyDays:null,contentDays:null});
pruneHistory(fresh,Date.parse('2026-12-27'));
assert.equal(record().summary,'Synthetic private summary');
fresh.exec('UPDATE retention_policy SET history_days=90,content_days=7');
pruneHistory(fresh,Date.parse('2026-12-27'));
assert.deepEqual(record().transcript,[]);
assert.equal(record().objective,'');
assert.equal(record().decision.gatewayName,'Desk gateway');
assert.equal(record().decision.versionId,'version-1');
assert.equal(fresh.prepare('SELECT count(*) AS n FROM questions').get()?.n,0);
assert.equal(fresh.prepare('SELECT count(*) AS n FROM call_content').get()?.n,0);
assert.equal(fresh.prepare('SELECT count(*) AS n FROM deliveries').get()?.n,1);
assert.doesNotMatch(JSON.stringify(fresh.prepare('SELECT * FROM call_events').all()),/Synthetic private/);
fresh.exec('UPDATE retention_policy SET history_days=8');
pruneHistory(fresh,Date.parse('2026-12-27'));
assert.equal(fresh.prepare('SELECT count(*) AS n FROM call_records').get()?.n,0);
assert.equal(fresh.prepare('SELECT count(*) AS n FROM call_events').get()?.n,0);
assert.equal(fresh.prepare('SELECT count(*) AS n FROM deliveries').get()?.n,0);
assert.deepEqual(fresh.prepare('PRAGMA foreign_key_check').all(),[]);
fresh.close();

const id = 'call_20260616120000_abcdef';
const createdAt = '2026-06-16T12:00:00.000Z';
const entries = [
  { t: createdAt, role: 'caller', text: '你好' },
  { t: createdAt, role: 'caller', text: '你好' },
  { t: '2026-06-16T12:00:01.000Z', role: 'assistant', text: 'D’accord' },
  { t: '2026-06-16T12:00:02.000Z', role: 'event', text: 'done' },
];
const prompt = 'Personnalité privée pour {{OWNER}}.\n';
const markdown = '# ' + id + '\n\n## Transcript\n\n' + entries.map(e =>
  '- `' + e.t.slice(11, 19) + '` **' + e.role + '**: ' + e.text).join('\n') + '\n';
const stem = 'calls/' + id;
fs.mkdirSync(file('calls'));
write('base.md', prompt);
write('rules.md', 'Réponds brièvement.\n');
write('trusted.json', JSON.stringify({ callers: [{ number: '1001', name: 'Łucja', is_owner: true }] }));
write('default-context.json', JSON.stringify({ profile: 'Privé', instructions: 'Résumé' }));
write('inbound-context.json', JSON.stringify({ context: '受信', instructions: 'Bonjour' }));
write(stem + '.json', JSON.stringify({
  id, createdAt, status: 'completed', direction: 'outbound', calleeIsOwner: true, transcript: entries.slice(0, 3),
}));
write(stem + '.transcript.md', markdown);
const log = [entries[0], entries[1], entries[3]].map(e => JSON.stringify(e)).join('\n');
write(stem + '.transcript.jsonl', log + '\n{"unfinished":');
const q = { id: 'q_example', callId: id, status: 'answered', askedAt: createdAt, question: 'Test?', answer: 'Oui' };
write('questions.json', JSON.stringify([q, { ...q, id: 'q_else', callId: 'missing', status: 'pending' }]));

const dbFile = file('voice.sqlite');
const report = file('migration-error.txt');
assert.throws(database, /migration-error/);
assert.match(fs.readFileSync(report, 'utf8'), /jsonl line 4/);
assert.equal(fs.statSync(report).mode & 0o777, 0o600);
const failed = new DatabaseSync(dbFile);
assert.equal(failed.prepare('PRAGMA user_version').get()?.user_version, 0);
assert.equal(failed.prepare('SELECT 1 FROM sqlite_schema').get(), undefined);
failed.close();
write(stem + '.transcript.jsonl', log);
write(stem + '.transcript.md', markdown.replace('done', 'inconsistent'));
assert.throws(database, /migration-error/);
assert.match(fs.readFileSync(report, 'utf8'), /Markdown/);
write(stem + '.transcript.md', markdown);
const db = database();
assert.ok(!fs.existsSync(report));
assert.equal(fs.statSync(dbFile).mode & 0o777, 0o600);
assert.equal(db.prepare('SELECT markdown FROM calls WHERE id = ?').get(id)?.markdown, markdown);
assert.equal(db.prepare('SELECT count(*) AS n FROM documents').get()?.n, 5);
assert.equal(db.prepare("SELECT key FROM settings WHERE value = 'excluded-secret'").get(), undefined);
assert.throws(() => saveSetting('ENABLE_REAL_WORLD_DIALLING', 'true'));
assert.throws(() => saveSetting('XAI_API_KEY', 'secret'));
const calls = manager();
assert.equal(calls.getBasePrompt().text, prompt);
assert.equal(readOperatorRules(), 'Réponds brièvement.');
assert.equal(lookupCaller('1001').isOwner, true);
assert.deepEqual(calls.get(id)?.transcript, entries);
assert.equal(calls.get(id)?.calleeIsOwner, true);
assert.deepEqual(calls.questions.get(q.id), q);
assert.equal(calls.questions.get('q_else')?.status, 'expired');
assert.equal(calls.pendingQuestions().length, 0);
assert.equal(calls.defaults.profile, 'Privé');
assert.equal(calls.inbound.context, '受信');
assert.throws(() => transaction(db => { db.exec('DELETE FROM calls'); throw new Error('cancel'); }), /cancel/);
assert.equal(calls.list().length, 1);
const updated = 'New custom prompt that must survive.';
calls.setBasePrompt(updated);
calls.setDefaultContext({ profile: 'edited' });
calls.setInboundContext({ context: 'changed' });
assert.equal(fs.readFileSync(file('base.md'), 'utf8'), prompt);
assert.equal(fs.readFileSync(file(stem + '.transcript.jsonl'), 'utf8'), log);
saveSetting('AGENT_NAME', 'Stored');
saveSetting('INBOUND_VOICE_LANGUAGE', 'es');
saveSetting('OUTBOUND_VOICE_LANGUAGE', 'es');
const { CallStore } = await import('../src/call-store.ts');
db.exec('PRAGMA query_only = ON');
const records = new CallStore(new Map(), () => {});
assert.doesNotThrow(() => records.saveQuestion({ ...q, urgency: 'normal', status: 'expired' }));
db.exec('PRAGMA query_only = OFF');
closeStore();

const partial = spawnSync(process.execPath, ['--input-type=module', '-e', `
  import { database } from './src/store.ts';
  import { config } from './src/config.ts';
  database();
  if (config.languages.defaults.inbound !== 'es' || config.languages.defaults.outbound !== 'es') process.exit(1);
`], { env: { ...process.env, VOICE_LANGUAGE_POLICY: 'allowlist', VOICE_LANGUAGES: 'es' } });
assert.equal(partial.status, 0);

const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
  import { DatabaseSync } from 'node:sqlite';
  const db = new DatabaseSync(process.argv[1]);
  db.exec('BEGIN IMMEDIATE; DELETE FROM calls; DELETE FROM documents');
  process.exit(23);
`, dbFile]);
assert.equal(child.status, 23);
delete process.env.OWNER_NAME;
process.env.AGENT_NAME = 'Environment';
write('base.md', 'Old file edited after MCP update');
write('questions.json', '[]');
const restart = manager();
assert.equal(restart.getBasePrompt().text, updated);
assert.equal(restart.getBasePrompt().source, 'sqlite');
assert.equal(config.ownerName, 'Señor Prueba');
assert.equal(config.agentName, 'Environment');
assert.equal(restart.defaults.profile, 'edited');
assert.equal(restart.inbound.context, 'changed');
assert.equal(restart.questions.size, 2);
assert.equal(restart.list().length, 1);
assert.deepEqual(restart.get(id)?.transcript, entries);
closeStore();
delete process.env.AGENT_NAME;
database();
assert.equal(config.agentName, 'Stored');
database().exec('PRAGMA user_version = 999');
closeStore();
assert.throws(database, /migration-error/);
const newer = new DatabaseSync(dbFile, { readOnly: true });
assert.equal(newer.prepare('PRAGMA user_version').get()?.user_version, 999);
assert.equal(newer.prepare('SELECT count(*) AS n FROM calls').get()?.n, 1);
newer.close();
console.log('PASS SQLite migration, recovery, history, settings and prompt precedence');
