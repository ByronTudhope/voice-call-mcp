import fs from 'node:fs';
import path from 'node:path';
import { testDataDir } from './test-data.ts';
// Offline check of the handoff state machine: fake ARI (no Asterisk, no calls), local webhook sink.
// Run: node test/handoff-check.ts
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter, once } from 'node:events';
import type { HandoffMode } from '../src/config.ts';

const hooks: any[] = [];
const sink = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { hooks.push(JSON.parse(b)); res.end('ok'); }); });
await new Promise<void>((r) => sink.listen(0, '127.0.0.1', () => r()));
process.env.CALL_WEBHOOK_URL = `http://127.0.0.1:${(sink.address() as any).port}/hook`;
process.env.DATA_DIR = testDataDir();
process.env.HANDOFF_TARGET = '1006';
process.env.ALLOWED_EXTENSIONS = '1001';
process.env.HANDOFF_DEFAULT_MODE = 'warm';
delete process.env.HANDOFF_ALLOWED_MODES;
process.env.HANDOFF_RING_SECONDS = '5';
delete process.env.HANDOFF_CONNECT_TONE;
delete process.env.HANDOFF_WAIT_AUDIO;
process.env.PROMPT_FILE = '/nonexistent'; process.env.OPERATOR_RULES_FILE = '/nonexistent';
const { CallManager } = await import('../src/calls.ts');
const { config } = await import('../src/config.ts');

class FakeAri extends EventEmitter {
  connected = true; log: string[] = [];
  async req(m: string, p: string, q?: { media: string }) {
    this.log.push([`${m} ${p}`, q?.media].filter(Boolean).join(' '));
    return {};
  }
  originate(p: any) { this.log.push(`originate ${p.endpoint} ${p.appArgs} ${p.channelId}`); return Promise.resolve({}); }
  hangup(id: string) { this.log.push(`hangup ${id}`); return Promise.resolve(); }
  answer(id: string) { this.log.push(`answer ${id}`); return Promise.resolve(); }
  continueInDialplan(_id: string, context: string, extension: string) {
    this.log.push(`route ${context} ${extension}`); return Promise.resolve();
  }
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

async function setup(handoff?: HandoffMode, agentId?: string) {
  const ari = new FakeAri();
  const calls = new CallManager(ari as any);
  const rec = await calls.makeCall({ destination: '1001', objective: 'test', confirm: true, handoff, agentId });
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
  ok(!!(await import('../src/store.ts')).database().prepare('SELECT markdown FROM calls WHERE id = ?').get(rec.id)?.markdown, 'transcript saved'); }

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
config.liveListen = true;
for (const action of ['leave', 'key', 'warm']) {
  const { ari, calls, rec, rt } = await setup(action === 'warm' ? 'warm' : 'off', 'assigned-agent');
  const handoffs = (calls as any).handoffs;
  assert(!ari.log.some(l => l.startsWith('originate Local/')));
  await assert.rejects(calls.listen(rec.id, false, 'assigned-agent'), /confirm=true/);
  await assert.rejects(calls.listen(rec.id, true, 'other-agent'), /unavailable/);
  assert.equal(await calls.listen(rec.id, true, 'assigned-agent'), 'ringing');
  const id = ownerId(rt);
  await (calls as any).onAri({ type: 'StasisStart', args: ['handoff', rec.id], channel: { id } });
  ok(ari.log.includes(`add ${rec.id} ${id} muted`) && !rec.handoff, 'listening starts muted without a transfer');
  if (action === 'leave') {
    await (calls as any).onAri({ type: 'StasisEnd', channel: { id } });
    ok(!rt.handoff && !rt.ended && !rt.muted, 'listener can leave the agent talking');
    await assert.rejects(calls.listen(rec.id, true, 'assigned-agent'), /already sent/);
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
config.liveListen = false;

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

// Handoff policy is enforced by the bridge even if a client uses a stale schema.
{
  const originalModes = config.handoffAllowedModes;
  const settings = [
    ['warm, Monitored', ['warm', 'monitored']],
    ['', []],
    ['off', []],
  ] as const;
  const loadPolicy = async (value: string) => {
    process.env.HANDOFF_ALLOWED_MODES = value;
    const module = new URL('../src/config.ts', import.meta.url);
    module.searchParams.set('test', value);
    return await import(module.href) as typeof import('../src/config.ts');
  };
  assert.deepEqual(originalModes, ['warm', 'cold', 'monitored']);
  for (const [value, expected] of settings) {
    const parsed = await loadPolicy(value);
    parsed.validateConfig();
    assert.deepEqual(parsed.config.handoffAllowedModes, expected);
  }
  const invalid = await loadPolicy('warm,off');
  assert.throws(invalid.validateConfig, /Invalid HANDOFF_ALLOWED_MODES/);
  delete process.env.HANDOFF_ALLOWED_MODES;

  const { startMcp } = await import('../src/mcp.ts');
  const ari = new FakeAri();
  const calls = new CallManager(ari as any);
  Object.assign(config, { mcpPort: 0, mcpHost: '127.0.0.1', mcpToken: 'synthetic-handoff-policy-token' });
  const mcp = startMcp(calls, ari as any);
  await once(mcp, 'listening');
  const address = mcp.address();
  assert(address && typeof address !== 'string');
  const rpc = async (method: string, params: object = {}) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.mcpToken}`,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
    return await response.json();
  };
  const request = { destination: '1001', objective: 'test policy', confirm: true };
  const makeCall = (handoff?: HandoffMode) => rpc('tools/call', { name: 'make_call', arguments: { ...request, handoff } });
  const handoffCall = (call_id: string, mode?: HandoffMode) => rpc('tools/call', { name: 'handoff_call', arguments: { call_id, mode } });
  const listenCall = (call_id: string, confirm: boolean) => rpc('tools/call', { name: 'listen_call', arguments: { call_id, confirm } });
  const refused = (reply: any) => !!reply.error || !!reply.result?.isError;
  const finishCall = async (callId: string) => {
    const channelId = calls.calls.get(callId)!.callerChannelId;
    await calls.hangUp(callId);
    await (calls as any).onAri({ type: 'ChannelDestroyed', channel: { id: channelId }, cause: 16 });
  };

  const startInbound = async () => {
    await (calls as any).onAri({
      type: 'StasisStart', args: ['inbound', '1001', 'internal'],
      channel: { id: 'incoming-policy', caller: { number: '1001' }, dialplan: { context: 'from-internal' } },
    });
  };
  try {
    config.handoffAllowedModes = ['warm', 'monitored'];
    config.handoffDefaultMode = 'cold';
    config.handoffInboundMode = 'cold';
    config.inboundAnswerDelayMs = 0;
    const partial = (await rpc('tools/list')).result.tools;
    assert(!partial.some((t: any) => t.name === 'listen_call'));
    assert.deepEqual(partial.find((t: any) => t.name === 'make_call').inputSchema.properties.handoff.enum, ['off', 'warm', 'monitored']);
    assert.deepEqual(partial.find((t: any) => t.name === 'handoff_call').inputSchema.properties.mode.enum, ['warm', 'monitored']);
    await assert.rejects(calls.makeCall({ ...request, handoff: 'cold' }), /HANDOFF_ALLOWED_MODES/);
    assert(refused(await makeCall('cold')));
    assert.equal(ari.log.length, 0);
    const outbound = await calls.makeCall(request);
    assert.equal(outbound.handoffMode, 'off');
    await finishCall(outbound.id);
    await startInbound();
    const inbound = [...calls.calls.values()].find(rt => rt.rec.direction === 'inbound')!;
    assert.equal(inbound.rec.handoffMode, 'cold');
    ari.log.length = 0;
    assert(refused(await handoffCall(inbound.rec.id)));
    assert(refused(await handoffCall(inbound.rec.id, 'cold')));
    await assert.rejects(calls.handoff(inbound.rec.id, { mode: 'cold' }), /HANDOFF_ALLOWED_MODES/);
    assert.equal(ari.log.length, 0);
    assert.equal(inbound.rec.handoff, undefined);
    const allowed = await handoffCall(inbound.rec.id, 'monitored');
    assert(!refused(allowed));
    assert.equal(calls.get(inbound.rec.id)?.handoff?.mode, 'monitored');
    await finishCall(inbound.rec.id);

    config.handoffAllowedModes = [];
    const disabled = (await rpc('tools/list')).result.tools;
    assert(!disabled.some((t: any) => t.name === 'handoff_call'));
    const handoffSchema = disabled.find((t: any) => t.name === 'make_call').inputSchema.properties.handoff;
    assert.deepEqual(handoffSchema.enum ?? [handoffSchema.const], ['off']);
    ari.log.length = 0;
    for (const mode of originalModes) assert(refused(await makeCall(mode)));
    assert.equal(ari.log.length, 0);
    for (const mode of [undefined, 'off'] as const) {
      const reply = await makeCall(mode);
      assert(!refused(reply));
      const record = JSON.parse(reply.result.content[0].text);
      assert.equal(record.handoff_mode, 'off');
      await finishCall(record.call_id);
    }

    await startInbound();
    const rt = [...calls.calls.values()].find(rt => rt.rec.direction === 'inbound' && !rt.ended)!;
    assert.equal(rt.rec.handoffMode, 'off');
    const handoffs = (calls as any).handoffs;
    const names = (calls as any).sessionConfig(rt).tools.map((t: any) => t.name);
    assert(!names.includes('handoff_to_owner'));
    ari.log.length = 0;
    for (const mode of [undefined, ...originalModes]) {
      assert(refused(await handoffCall(rt.rec.id, mode)));
      await assert.rejects(calls.handoff(rt.rec.id, { mode }), /Transfers are disabled/);
    }
    rt.rec.handoffMode = 'warm'; // Simulate a call that already inherited a transfer mode.
    const { GrokSession } = await import('../src/grok.ts');
    rt.grok = new GrokSession(rt.rec.id);
    let toolError = '';
    rt.grok.send = event => {
      if (event.item?.call_id === 'stale-tool') toolError = JSON.parse(event.item.output).error;
    };
    await (calls as any).handleFunctionCalls(rt, [{ name: 'handoff_to_owner', call_id: 'stale-tool', arguments: '{}' }]);
    assert.match(toolError, /Transfers are disabled/);
    await assert.rejects(handoffs.startHandoff(rt, { by: 'agent', mode: 'warm' }), /Transfers are disabled/);
    assert.equal(ari.log.length, 0);
    assert.equal(rt.rec.handoff, undefined);

    config.liveListen = true;
    assert((await rpc('tools/list')).result.tools.some((t: any) => t.name === 'listen_call'));
    assert(refused(await listenCall(rt.rec.id, false)));
    assert(!refused(await listenCall(rt.rec.id, true)));
    const id = ownerId(rt);
    await (calls as any).onAri({ type: 'StasisStart', args: ['handoff', rt.rec.id], channel: { id } });
    assert(ari.log.includes(`add ${rt.rec.id} ${id} muted`));
    ari.log.length = 0;
    await (calls as any).onAri({ type: 'ChannelDtmfReceived', channel: { id }, digit: config.takeoverKey });
    assert.equal(rt.handoff?.listener, 'listening');
    assert.equal(rt.rec.handoff, undefined);
    assert.equal(ari.log.length, 0);
    await finishCall(rt.rec.id);

    config.voicemailMode = 'unavailable';
    ari.log.length = 0;
    await startInbound();
    assert.deepEqual(ari.log, [`route voicemail-ring ${config.handoffTarget}*${config.voicemailRingSeconds}*internal`]);
    ok(true, 'handoff policy gates MCP, voice tools and keypad while preserving muted listening and inbound routing');
  } finally {
    config.liveListen = false;
    await calls.shutdown();
    await new Promise<void>(resolve => mcp.close(() => resolve()));
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
sink.close();
process.exit(fail ? 1 : 0);
