// Offline check of the handoff state machine: fake ARI (no Asterisk, no calls), local webhook sink.
// Run: node test/handoff-check.ts
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';

const hooks: any[] = [];
const sink = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { hooks.push(JSON.parse(b)); res.end('ok'); }); });
await new Promise<void>((r) => sink.listen(0, '127.0.0.1', () => r()));
process.env.CALL_WEBHOOK_URL = `http://127.0.0.1:${(sink.address() as any).port}/hook`;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'handoff-'));
process.env.ALLOWED_EXTENSIONS = '1001';
process.env.HANDOFF_DEFAULT_MODE = 'warm';
process.env.HANDOFF_RING_SECONDS = '5';
delete process.env.HANDOFF_CONNECT_TONE;
delete process.env.HANDOFF_WAIT_AUDIO;
process.env.PROMPT_FILE = '/nonexistent'; process.env.OPERATOR_RULES_FILE = '/nonexistent';
const { CallManager } = await import('../src/calls.ts');
const { config } = await import('../src/config.ts');
(await import('../src/store.ts')).ensureDirs();

class FakeAri extends EventEmitter {
  connected = true; log: string[] = [];
  async req(m: string, p: string, q?: { media: string }) {
    this.log.push([`${m} ${p}`, q?.media].filter(Boolean).join(' '));
    return {};
  }
  originate(p: any) { this.log.push(`originate ${p.endpoint} ${p.appArgs} ${p.channelId}`); return Promise.resolve({}); }
  hangup(id: string) { this.log.push(`hangup ${id}`); return Promise.resolve(); }
  createBridge(name: string) { this.log.push(`createBridge ${name}`); return Promise.resolve({ id: name }); }
  addToBridge(b: string, c: string, listenOnly = false) {
    this.log.push(`add ${b} ${c}${listenOnly ? ' muted' : ''}`); return Promise.resolve();
  }
  removeFromBridge(b: string, c: string) { this.log.push(`remove ${b} ${c}`); return Promise.resolve(); }
  destroyBridge(b: string) { this.log.push(`destroy ${b}`); return Promise.resolve(); }
  startBridgeMoh(b: string) { this.log.push(`moh ${b}`); return Promise.resolve(); }
  stopBridgeMoh(b: string) { this.log.push(`unmoh ${b}`); return Promise.resolve(); }
  mute(c: string, d: string) { this.log.push(`mute ${c} ${d}`); return Promise.resolve(); }
  externalMediaWs(p: any) { this.log.push(`media ${p.channelId}`); return Promise.resolve(); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (c: boolean, m: string) => { if (c) pass++; else fail++; console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); };

async function setup(handoff?: any) {
  const ari = new FakeAri();
  const calls = new CallManager(ari as any);
  const rec = await calls.makeCall({ destination: '1001', objective: 'test', confirm: true, handoff });
  ari.emit('event', { type: 'StasisStart', args: ['outbound', rec.id], channel: { id: `out-${rec.id}` } });
  await sleep(50);
  return { ari, calls, rec, rt: (calls as any).calls.get(rec.id) };
}
const ownerId = (rt: any) => rt.handoff.ownerChannelId;
const playbacks = (ari: FakeAri) => ari.log.filter(entry => entry.includes('/play/connect-'));

// A hangup during connect must win over either eventual socket result.
{
  const { GrokSession } = await import('../src/grok.ts');
  const connect = GrokSession.prototype.connect;
  try {
    for (const outcome of ['reject', 'open']) {
      const { ari, calls, rec, rt } = await setup();
      GrokSession.prototype.connect = async () => {
        if (outcome === 'reject') throw new Error('socket aborted');
      };
      const starting = (calls as any).startGrok(rt);
      ari.emit('event', { type: 'StasisEnd', channel: { id: rt.callerChannelId } });
      await starting;
      await sleep(20);
      ok(rec.endReason === 'remote_hangup' && rec.status === 'completed' && !rec.sessionContext &&
        !rec.transcript.some(t => t.text.includes('Could not connect')), 'hangup during connect survives late ' + outcome);
    }
    const { calls, rec, rt } = await setup();
    GrokSession.prototype.connect = async () => { throw new Error('refused'); };
    await (calls as any).startGrok(rt);
    ok(rec.endReason === 'ai_connect_failed: refused', 'genuine connection failure is reported');
    await calls.shutdown();
  } finally { GrokSession.prototype.connect = connect; }
}

// 1) default mode from env, tools offered
{ const { rec, rt, calls } = await setup();
  ok(rec.handoffMode === 'warm', 'make_call default handoff mode = HANDOFF_DEFAULT_MODE');
  const names = (calls as any).sessionConfig(rt).tools.map((t: any) => t.name);
  ok(names.includes('handoff_to_owner') && names.includes('take_message'), 'handoff tools offered');
  const { rt: rt2, calls: c2 } = await setup('off');
  ok(!(c2 as any).sessionConfig(rt2).tools.some((t: any) => t.name === 'handoff_to_owner'), 'handoff=off: no handoff tools'); }

// 2) cold: hold, ring, answer -> connected, Ava detached
{ const { ari, calls, rec, rt } = await setup('cold');
  await calls.handoff(rec.id, {}); await sleep(900);
  ok(ari.log.some((l) => l.startsWith('originate Local/1006@from-internal/n handoff,')), 'originates Local/1006/n into Stasis');
  ok(ari.log.includes(`add ${rec.id}-hold out-${rec.id}`), 'remote party moved to hold bridge');
  ok(ari.log.includes(`POST /bridges/${rec.id}-hold/play/ring-${rec.id}-hold tone:ring`), 'ringback plays only on the hold bridge');
  ari.emit('event', { type: 'StasisStart', args: ['handoff', rec.id], channel: { id: ownerId(rt) } }); await sleep(50);
  ok(rec.handoff?.state === 'connected' && rt.aiDetached, 'cold: connected on answer, AI detached');
  const stop = ari.log.indexOf(`DELETE /playbacks/ring-${rec.id}-hold`);
  ok(stop >= 0 && stop < ari.log.lastIndexOf(`add ${rec.id} out-${rec.id}`), 'ringback ends before reconnecting');
  ok(ari.log.includes(`hangup media-${rec.id}`), 'cold: media leg hung up');
  const cue = `POST /channels/${ownerId(rt)}/play/connect-${ownerId(rt)} tone:!880/180`;
  ok(playbacks(ari).length === 1 && ari.log.indexOf(cue) > ari.log.lastIndexOf(`add ${rec.id} out-${rec.id}`),
    'default tone plays once, only to the owner after caller rejoin');
  await sleep(200);
  ok(ari.log.includes(`DELETE /playbacks/connect-${ownerId(rt)}`), 'tone playback is explicitly stopped');
  ari.emit('event', { type: 'ChannelDestroyed', cause: 16, channel: { id: ownerId(rt) } }); await sleep(100);
  ok(rec.endReason === 'owner_hangup' && ari.log.includes(`hangup out-${rec.id}`), 'owner hangup ends the remote leg'); }

// 3) monitored: brief timer connects, muted, either hangup ends all
{ process.env.HANDOFF_BRIEF_MAX_SECONDS = '5';
  const { ari, calls, rec, rt } = await setup('monitored');
  await calls.handoff(rec.id, { brief: 'x' }); await sleep(900);
  ari.emit('event', { type: 'StasisStart', args: ['handoff', rec.id], channel: { id: ownerId(rt) } }); await sleep(50);
  ok(rec.handoff?.state === 'briefing' && !playbacks(ari).length, 'monitored: no tone during the brief');
  ok(!ari.log.includes(`DELETE /playbacks/ring-${rec.id}-hold`), 'ringback continues through the brief');
  config.handoffConnectTone = false;
  await (calls as any).handoffs.connectOwner(rt);
  config.handoffConnectTone = true;
  ok(!playbacks(ari).length, 'disabled tone is silent on connection');
  ok(rec.handoff?.state === 'connected' && rt.muted && !rt.aiDetached, 'monitored: connected, muted, still attached');
  ok(ari.log.indexOf(`mute media-${rec.id} in`) < ari.log.lastIndexOf(`add ${rec.id} out-${rec.id}`), 'mute precedes caller rejoin');
  ok(ari.log.includes(`mute media-${rec.id} in`), 'monitored: Asterisk mute direction=in on media leg');
  ari.emit('event', { type: 'ChannelDestroyed', cause: 16, channel: { id: `out-${rec.id}` } }); await sleep(100);
  ok(rt.ended && ari.log.includes(`hangup ${ownerId(rt)}`) && ari.log.includes(`hangup media-${rec.id}`), 'remote hangup ends owner + Ava legs');
  ok(fs.existsSync(path.join(process.env.DATA_DIR!, 'calls', `${rec.id}.transcript.md`)), 'transcript saved'); }

// 4) no answer -> back to Ava, take_message -> webhook + event
{ const { ari, calls, rec, rt } = await setup('warm');
  await calls.handoff(rec.id, {}); await sleep(900);
  ari.emit('event', { type: 'ChannelDestroyed', cause: 19, cause_txt: 'No answer', channel: { id: ownerId(rt) } }); await sleep(50);
  ok(rec.handoff?.state === 'failed' && rec.handoff.failedReason === 'no_answer', 'no answer -> failed (no_answer)');
  ok(ari.log.includes(`DELETE /playbacks/ring-${rec.id}-hold`), 'unanswered handoff stops ringing');
  ok(ari.log.includes(`add ${rec.id} out-${rec.id}`), 'remote party returned to Ava bridge');
  const out = (calls as any).handoffs.takeMessage(rt, { from: 'Jane, ACME', message: 'call me re invoice', callback_number: '+971500000000' });
  ok(out.status === 'saved', 'take_message saved'); await sleep(300);
  const h = hooks.find((x) => x.type === 'handoff_unanswered' && x.call_id === rec.id);
  ok(!!h && h.message.from === 'Jane, ACME' && h.message.callback_number === '+971500000000' && h.reason === 'no_answer', 'handoff_unanswered webhook with message');
  ok(calls.eventLog.some((e: any) => e.type === 'handoff' && e.handoff_status === 'unanswered_message' && e.call_id === rec.id), 'unanswered_message MCP event');
  await calls.hangUp(rec.id); ari.emit('event', { type: 'ChannelDestroyed', cause: 16, channel: { id: `out-${rec.id}` } }); await sleep(300);
  ok(hooks.filter((x) => x.type === 'handoff_unanswered' && x.call_id === rec.id).length === 1, 'no duplicate webhook at call end'); }

// 5) failed with no message: webhook still fires at end
{ const { ari, calls, rec, rt } = await setup('warm');
  config.handoffWaitAudio = 'music';
  await calls.handoff(rec.id, {}); await sleep(900);
  ari.emit('event', { type: 'ChannelDestroyed', cause: 17, channel: { id: ownerId(rt) } }); await sleep(50);
  ok(rec.handoff?.failedReason === 'busy', 'busy -> failed (busy)');
  ok(ari.log.includes(`moh ${rec.id}-hold`) && ari.log.includes(`unmoh ${rec.id}-hold`), 'music stops on busy');
  config.handoffWaitAudio = 'ringback';
  ari.emit('event', { type: 'ChannelDestroyed', cause: 16, channel: { id: `out-${rec.id}` } }); await sleep(300);
  ok(hooks.some((x) => x.type === 'handoff_unanswered' && x.call_id === rec.id && x.message === null), 'fallback webhook at call end, message=null'); }

// Reconnect after missing the caller hangup. A failed inventory is not proof of loss.
{ const { ari, rec, rt } = await setup('warm');
  ari.emit('connected'); await sleep(50);
  ok(!rt.ended, 'invalid channel inventory leaves the call intact');
  ari.req = async () => [];
  ari.emit('connected'); await sleep(50);
  ok(rt.ended && rec.status === 'completed', 'reconnect cleans up a missing caller channel'); }

// A listener joins muted. Only that handset can take over, even with agent handoff off.
for (const action of ['leave', 'key', 'warm']) {
  const { ari, calls, rec, rt } = await setup(action === 'warm' ? 'warm' : 'off');
  const handoffs = (calls as any).handoffs;
  await handoffs.startListening(rt);
  const id = ownerId(rt);
  await (calls as any).onAri({ type: 'StasisStart', args: ['handoff', rec.id], channel: { id } });
  ok(ari.log.includes(`add ${rec.id} ${id} muted`) && !rec.handoff, 'listening starts muted without a transfer');
  if (action === 'leave') {
    await (calls as any).onAri({ type: 'StasisEnd', channel: { id } });
    ok(!rt.handoff && !rt.ended && !rt.muted, 'listener can leave the agent talking');
  } else {
    if (action === 'key') {
      const press = (id: string, digit: string) => (calls as any).onAri({ type: 'ChannelDtmfReceived', channel: { id }, digit });
      await press(rt.callerChannelId, '*');
      await press(id, '8');
      ok(!rec.handoff && !rt.muted, 'caller and unrelated keys cannot trigger takeover');
      await press(id, '*');
      ok(rec.handoff?.requestedBy === 'owner' && rt.aiDetached, 'owner key takes over directly');
    } else {
      config.handoffWaitAudio = 'silence';
      await handoffs.startHandoff(rt, { by: 'operator' });
      ok(!ari.log.some(line => line.includes('tone:ring') || line.startsWith('moh ')), 'silent handoff starts no audio');
      ok(rec.handoff?.state === 'briefing' && ownerId(rt) === id, 'warm transfer briefs the current listener');
      await handoffs.connectOwner(rt);
      config.handoffWaitAudio = 'ringback';
    }
    ok(rec.handoff?.state === 'connected' && ari.log.includes(`add ${rec.id} ${id}`) &&
      ari.log.filter(l => l.startsWith('originate Local/')).length === 1, 'same handset goes live without a second ring');
  }
  await calls.shutdown();
}

// Private audio must never reach the waiting caller when Asterisk cannot mute.
{ const { ari, calls, rec, rt } = await setup('warm');
  await calls.handoff(rec.id, {}); await sleep(900);
  ari.emit('event', { type: 'StasisStart', args: ['handoff', rec.id], channel: { id: ownerId(rt) } });
  await sleep(50);
  ari.log.length = 0;
  ari.mute = async () => { throw new Error('mute unavailable'); };
  await (calls as any).handoffs.connectOwner(rt);
  ok(rec.handoff?.state === 'failed' && ari.log.includes(`hangup out-${rec.id}`), 'failed isolation ends caller leg');
  ok(!ari.log.includes(`add ${rec.id} out-${rec.id}`), 'no return to private bridge after mute failure');
  ok(!playbacks(ari).length, 'no tone on a failed handoff'); }

// Taking a maintenance lock during the quiet period prevents a pending owner dial.
{
  const { ari, calls, rec } = await setup('warm');
  const marker = path.join(config.dataDir, '.update-maintenance');
  await calls.handoff(rec.id, {});
  fs.writeFileSync(marker, '', { mode: 0o600 });
  try {
    await sleep(750);
    ok(rec.handoff?.state === 'failed' && !ari.log.some(line =>
      line.includes('-hold') || line.startsWith('originate Local/')), 'maintenance stops pending handoff before hold or dial');
  } finally {
    fs.unlinkSync(marker);
    await calls.shutdown();
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
sink.close();
process.exit(fail ? 1 : 0);
