import { testDataDir } from './test-data.ts';
// say tool: force_message sent verbatim, wait-vs-interrupt behaviour, guards. Fake ARI + fake Grok session, no network.
// Run: node test/say-check.ts
import { EventEmitter } from 'node:events';
import { readGreetings, greetingChoices } from '../src/greetings.ts';
import assert from 'node:assert/strict';

process.env.DATA_DIR = testDataDir();
process.env.ALLOWED_EXTENSIONS = '1001';
process.env.PROMPT_FILE = '/nonexistent'; process.env.OPERATOR_RULES_FILE = '/nonexistent';
delete process.env.CALL_WEBHOOK_URL;
const { CallManager } = await import('../src/calls.ts');

class FakeAri extends EventEmitter {
  connected = true;
  async req() { return {}; }
  originate() { return Promise.resolve({}); }
  hangup() { return Promise.resolve(); }
  createBridge(name: string) { return Promise.resolve({ id: name }); }
  addToBridge() { return Promise.resolve(); }
  removeFromBridge() { return Promise.resolve(); }
  destroyBridge() { return Promise.resolve(); }
  startBridgeMoh() { return Promise.resolve(); }
  stopBridgeMoh() { return Promise.resolve(); }
  mute() { return Promise.resolve(); }
  externalMediaWs() { return Promise.resolve(); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (c: boolean, m: string, d?: unknown) => { if (c) pass++; else fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${m}${d !== undefined ? '  -- ' + JSON.stringify(d) : ''}`); };

async function setup() {
  const ari = new FakeAri();
  const calls = new CallManager(ari as any);
  const rec = await calls.makeCall({ destination: '1001', objective: 'test', confirm: true });
  ari.emit('event', { type: 'StasisStart', args: ['outbound', rec.id], channel: { id: `out-${rec.id}` } });
  await sleep(50);
  const rt = (calls as any).calls.get(rec.id);
  const sent: any[] = [];
  let flushed = 0;
  rt.grok = { open: true, textItems: 0, seconds: () => 0, close() {}, send: (o: any) => { sent.push(o); } };
  rt.media = { flush: () => { flushed++; }, close() {}, command() {}, sendAudio() {} };
  rt.responseActive = false; rt.play.playing = false;
  return { calls, rec, rt, sent, flushed: () => flushed };
}
const forced = (sent: any[]) => sent.filter((o) => o.type === 'conversation.item.create' && o.item?.type === 'force_message');

{
  const entries = readGreetings(JSON.stringify([
    { id: 'business', text: 'Hello. May I ask about a booking?', direction: 'outbound', language: 'en' },
    { id: 'personal', text: 'Hello there.', direction: 'outbound', language: 'en' },
    { id: 'home', text: 'Bonjour.', direction: 'inbound', language: 'fr' },
  ]));
  assert.deepEqual(greetingChoices(entries, 'inbound', 'fr-CA').map(g => g.id), ['home']);
  assert.throws(() => greetingChoices(entries, 'outbound', 'fr', 'home'));
  assert.throws(() => readGreetings(JSON.stringify([entries[0], entries[0]])));
  const { calls, rt, sent } = await setup();
  rt.disclosed = true;
  rt.greetingChoices = greetingChoices(entries, 'outbound', 'en');
  const event = (value: object) => (calls as any).onGrok(rt, value);
  event({ type: 'response.function_call_arguments.done', name: 'choose_greeting', call_id: 'select', arguments: '{"id":"business"}' });
  event({ type: 'response.done' });
  event({ type: 'response.done' });
  assert.deepEqual(forced(sent).map(msg => msg.item.content[0].text), [entries[0].text]);
  assert.equal(rt.greetingChoices, undefined);
  assert.equal(sent.some(msg => msg.type === 'response.create'), false);
  rt.greetingChoices = greetingChoices(entries, 'inbound', 'fr');
  event({ type: 'response.function_call_arguments.done', name: 'choose_greeting', call_id: 'invalid', arguments: '{"id":"personal"}' });
  event({ type: 'response.done' });
  assert.equal(forced(sent).length, 1);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(sent.at(-1).type, 'response.create');
  await calls.shutdown();
}

{ const { calls, rec, rt, sent } = await setup();
  const r = await calls.say(rec.id, '  The code is 4 7 1 9.  ');
  const f = forced(sent);
  ok(f.length === 1 && f[0].item.content[0].text === 'The code is 4 7 1 9.' && f[0].item.content[0].type === 'output_text', 'sends force_message with the exact text (trimmed only)');
  ok(f[0].item.role === 'assistant' && f[0].item.interruptible === true, 'role assistant, interruptible by default');
  ok(!sent.some((o) => o.type === 'response.create' || o.type === 'response.cancel'), 'no response.create / response.cancel');
  ok(r.interrupted === false && rt.responseActive === true, 'not interrupted; response marked active for the forced turn');
  ok(rec.transcript.some((e: any) => e.role === 'operator' && e.text === '[say] The code is 4 7 1 9.'), 'logged in transcript as operator entry'); }

// 2) interruptible=false passes through
{ const { calls, rec, sent } = await setup();
  await calls.say(rec.id, 'Please hold.', { interruptible: false });
  ok(forced(sent)[0]?.item.interruptible === false, 'interruptible=false passed to force_message'); }

// 3) agent mid-sentence, default: waits, then speaks once she is done
{ const { calls, rec, rt, sent } = await setup();
  rt.responseActive = true; rt.play.playing = true;
  const p = calls.say(rec.id, 'After you finish.');
  await sleep(350);
  ok(forced(sent).length === 0, 'waits while the agent is speaking');
  rt.responseActive = false; rt.play.playing = false;
  await p;
  ok(forced(sent).length === 1 && !sent.some((o) => o.type === 'response.cancel'), 'speaks after she finished, without cancelling'); }

// 4) interrupt=true: flush playback, truncate, cancel, then speak
{ const { calls, rec, rt, sent, flushed } = await setup();
  rt.responseActive = true; rt.play.playing = true; rt.play.itemId = 'item_1'; rt.play.startedAt = Date.now() - 500; rt.play.sentBytes = 2000; rt.play.buffering = true;
  setTimeout(() => { rt.responseActive = false; }, 120); // server's response.done after the cancel
  const r = await calls.say(rec.id, 'Sorry, one correction.', { interrupt: true });
  const types = sent.map((o) => o.type === 'conversation.item.create' ? o.item.type : o.type);
  ok(r.interrupted === true && flushed() === 1, 'interrupt: playback flushed');
  ok(types.join(',') === 'conversation.item.truncate,response.cancel,force_message', 'order: truncate, cancel, then force_message', types);
  ok(rt.interrupted.has('item_1'), 'interrupted item ignored for any further audio');
  ok(rec.transcript.some((e: any) => e.role === 'operator' && e.text.startsWith('[say, interrupted]')), 'transcript notes the interruption'); }

// 5) still speaking after the wait window and no interrupt: clear error, nothing sent
{ const { calls, rec, rt, sent } = await setup();
  rt.responseActive = true;
  const t = setTimeout(() => { rt.responseActive = false; }, 16_000); t.unref();
  let err = ''; try { await calls.say(rec.id, 'x'); } catch (e: any) { err = e.message; }
  ok(/still speaking/.test(err) && forced(sent).length === 0, 'busy agent: error, nothing sent'); }

// A handoff can begin while say is waiting for playback, even on the same listener channel.
for (const reuse of [false, true]) {
  const { calls, rec, rt, sent } = await setup();
  if (reuse) rt.handoff = { ownerChannelId: 'owner', listener: 'listening' };
  rt.responseActive = true;
  const pending = calls.say(rec.id, 'Caller only').then(() => false, () => true);
  if (reuse) rt.rec.handoff = { state: 'briefing' };
  else rt.handoff = { ownerChannelId: 'owner' };
  rt.responseActive = false;
  ok(await pending && forced(sent).length === 0, reuse ? 'listener briefing prevents delayed speech' : 'changed call leg prevents delayed speech');
}

// 6) guards
{ const { calls, rec, rt } = await setup();
  const fails = async (f: () => Promise<unknown>, re: RegExp) => { try { await f(); return false; } catch (e: any) { return re.test(e.message); } };
  ok(await fails(() => calls.say(rec.id, '   '), /empty/), 'empty text refused');
  ok(await fails(() => calls.say(rec.id, 'x'.repeat(1001)), /too long/), 'over 1000 chars refused');
  ok(await fails(() => calls.say('call_nope', 'hi'), /not answered/), 'unknown call refused');
  rt.aiDetached = true;
  ok(await fails(() => calls.say(rec.id, 'hi'), /not speaking/), 'refused after handoff detached the voice agent');
  rt.aiDetached = false; rt.grok.open = false;
  ok(await fails(() => calls.say(rec.id, 'hi'), /not open/), 'refused when the voice session is closed');
  rt.grok.open = true; rt.rec.status = 'ringing';
  ok(await fails(() => calls.say(rec.id, 'hi'), /not answered/), 'refused before the call is answered'); }

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
