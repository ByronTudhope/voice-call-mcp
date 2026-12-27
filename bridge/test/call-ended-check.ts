// call_ended webhook: opt-in flag, payload, HMAC signature, once per call. Fake ARI, no Asterisk, no real calls.
// Run: node test/call-ended-check.ts
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { mock } from 'node:test';
import { EventEmitter } from 'node:events';
import { tone } from '../src/audio.ts';

const hooks: { headers: http.IncomingHttpHeaders; raw: string; json: any }[] = [];
const sink = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { hooks.push({ headers: req.headers, raw: b, json: JSON.parse(b) }); res.end('ok'); }); });
await new Promise<void>((r) => sink.listen(0, '127.0.0.1', () => r()));
const SECRET = 'call-ended-test-secret';
process.env.CALL_WEBHOOK_URL = `http://127.0.0.1:${(sink.address() as any).port}/hook`;
process.env.CALL_WEBHOOK_SECRET = SECRET;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'call-ended-'));
process.env.DATA_DIR = dataDir;
process.env.ALLOWED_EXTENSIONS = '1001';
process.env.PROMPT_FILE = '/nonexistent'; process.env.OPERATOR_RULES_FILE = '/nonexistent';
const { config } = await import('../src/config.ts');
const { CallManager } = await import('../src/calls.ts');

class FakeAri extends EventEmitter {
  connected = true; log: string[] = [];
  async req(m: string, p: string, query?: {media?: string}) {
    this.log.push([m, p, query?.media].filter(Boolean).join(' '));
    if (p.startsWith('/channels/missing-events/play/')) throw new Error('Channel playback unavailable');
    return {};
  }
  originate(p: any) { this.log.push(`originate ${p.endpoint}`); return Promise.resolve({}); }
  hangup(id: string) { this.log.push(`hangup ${id}`); return Promise.resolve(); }
  answer(id: string) { this.log.push(`answer ${id}`); return Promise.resolve(); }
  continueInDialplan(id: string, context: string, extension: string) { this.log.push(`${context} ${extension}`); return Promise.resolve(); }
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
const ended = (id: string) => hooks.filter((h) => h.json.type === 'call_ended' && h.json.call_id === id);

async function answeredCall() {
  const ari = new FakeAri();
  const calls = new CallManager(ari as any);
  const rec = await calls.makeCall({ destination: '1001', objective: 'check opening hours', confirm: true });
  ari.emit('event', { type: 'StasisStart', args: ['outbound', rec.id], channel: { id: `out-${rec.id}` } });
  await sleep(50);
  return { ari, calls, rec, rt: (calls as any).calls.get(rec.id) };
}
const hangup = async (ari: FakeAri, id: string) => { ari.emit('event', { type: 'ChannelDestroyed', cause: 16, channel: { id: `out-${id}` } }); await sleep(300); };

// 1) flag off (default): nothing is sent
{ ok(config.callEndedWebhook === false, 'CALL_ENDED_WEBHOOK defaults to off');
  const { ari, rec } = await answeredCall(); await hangup(ari, rec.id);
  ok(ended(rec.id).length === 0, 'flag off: no call_ended webhook'); }

// 2) flag on: answered call, transcript + outcome + duration, signed
(config as any).callEndedWebhook = true;
{ const { ari, rec, rt } = await answeredCall();
  rec.answeredAt = new Date(Date.now() - 42_000).toISOString();
  rec.status = 'answered';
  rt.rec.transcript.push({ t: new Date().toISOString(), role: 'assistant', text: 'Hello, what time do you open?' }, { t: new Date().toISOString(), role: 'caller', text: 'Nine o\'clock.' });
  rec.outcome = 'success'; rec.summary = 'They open at nine.'; rec.followUps = ['Visit after nine'];
  await hangup(ari, rec.id);
  const h = ended(rec.id);
  ok(h.length === 1, 'call_ended fired exactly once');
  const p = h[0]?.json ?? {};
  ok(p.type === 'call_ended' && p.direction === 'outbound' && p.remote_party === '1001', 'type, direction, remote_party');
  ok(p.status === 'completed' && p.outcome === 'success' && p.summary === 'They open at nine.' && p.follow_up_actions?.[0] === 'Visit after nine', 'status, outcome, summary, follow-ups');
  ok(typeof p.end_reason === 'string' || p.end_reason === null, 'end_reason present');
  ok(p.duration_seconds >= 42 && p.duration_seconds <= 45, 'duration_seconds counts answer -> end', p.duration_seconds);
  ok(Array.isArray(p.transcript) && p.transcript.some((e: any) => e.role === 'assistant' && e.text.startsWith('Hello')) && p.transcript.some((e: any) => e.role === 'caller' && e.text === "Nine o'clock."), 'transcript included');
  ok(p.objective === 'check opening hours' && p.timezone === config.timezone && !!p.time && !!p.started_at && !!p.ended_at, 'objective, time, timezone, started_at, ended_at');
  const sig = crypto.createHmac('sha256', SECRET).update(h[0]?.raw ?? '').digest('hex');
  ok(h[0]?.headers['x-hub-signature-256'] === `sha256=${sig}`, 'signed with X-Hub-Signature-256 like the other webhooks');
  ok(ended(rec.id).length === 1, 'still once after the call record is saved again'); }

// 3) never answered: still fires, duration 0, status not completed
{ const ari = new FakeAri();
  const calls = new CallManager(ari as any);
  const rec = await calls.makeCall({ destination: '1001', objective: 'unanswered', confirm: true });
  ari.emit('event', { type: 'ChannelDestroyed', cause: 19, channel: { id: `out-${rec.id}` } }); await sleep(400);
  const p = ended(rec.id)[0]?.json;
  ok(!!p && p.duration_seconds === 0 && p.answered_at === null && p.status !== 'completed', 'unanswered call: fires with duration 0, answered_at null', p && { status: p.status, outcome: p.outcome, end_reason: p.end_reason }); }

// 4) screened landline call: missed_call_screened only, no call_ended
{ const calls = new CallManager(new FakeAri() as any);
  const { rec } = calls.recordScreenedCall('+447700900001'); await sleep(300);
  ok(hooks.some((h) => h.json.type === 'missed_call_screened' && h.json.call_id === rec.id) && ended(rec.id).length === 0, 'screened call: missed_call_screened only'); }

// 5) Ring the owner first. Only a missed call comes back to take a message.
{
  const { GrokSession } = await import('../src/grok.ts');
  const ari = new FakeAri(), calls = new CallManager(ari as any);
  ok(config.voicemailMode === 'off' && config.voicemailMaxSeconds === 45, 'voicemail is opt-in with 45 seconds for the message');
  Object.assign(config, { voicemailMode: 'unavailable', voicemailRingSeconds: 12, voicemailGreeting: 'Leave a message.',
    voicemailMaxSeconds: 1, disclosureGreeting: false, callEndedWebhook: false });
  const channel = { id: 'incoming', caller: { number: '1001' }, dialplan: { context: 'from-internal' } };
  const inbound = { type: 'StasisStart', args: ['inbound', '1001', 'internal'], channel };
  ari.emit('event', inbound);
  ok(ari.log[0] === `voicemail-ring ${config.handoffTarget}*12*internal` && calls.calls.size === 0, 'ring before answering or starting a session');
  channel.dialplan.context = 'voicemail-ring';
  ari.emit('event', inbound);
  await sleep(10);
  const rt = [...calls.calls.values()][0], sent: any[] = [], audio: Buffer[] = [];
  const media = Object.assign(new EventEmitter(), { callId: rt.rec.id, command() {}, sendAudio(buf: Buffer) { audio.push(buf); }, close() {} });
  calls.attachMedia(media as any);
  const connect = GrokSession.prototype.connect;
  try {
    GrokSession.prototype.connect = async function () { this.send = ev => { sent.push(ev); }; };
    await (calls as any).startGrok(rt);
  } finally { GrokSession.prototype.connect = connect; }
  const event = (type: string, data = {}) => rt.grok!.emit('event', { type, ...data });
  ok(sent[0].session.tools.length === 0 && sent[1].item.content[0].text === config.voicemailGreeting, 'scripted greeting without voice tools');
  event('response.output_audio.delta', { delta: '/w==' });
  event('response.output_audio.done');
  event('response.done');
  const cue = 'POST /channels/incoming/play/voicemail-incoming tone:!1000+1500/520';
  ok(audio.length === 1 && !ari.log.includes(cue) && !rt.voicemailListening, 'only greeting audio is queued before playback completes');
  media.emit('control', { event: 'MEDIA_BUFFERING_COMPLETED' });
  await sleep(260);
  ok(ari.log.filter(entry => entry === cue).length === 1 && !rt.voicemailListening, 'Asterisk plays one cue directly to the caller before listening');
  await sleep(530);
  ok(ari.log.includes('DELETE /playbacks/voicemail-incoming') && !!rt.voicemailListening, 'the completed tone releases the caller for transcription');
  event('response.function_call_arguments.done', { name: 'ask_operator', arguments: '{}' });
  event('conversation.item.input_audio_transcription.completed', { transcript: 'Please call me.' });
  await sleep(1050);
  ok(!!rt.voicemailListening && rt.rec.endReason === 'voicemail_limit' && ari.log.includes('hangup incoming') && !calls.questions.size,
    'playback starts the message clock and caller speech cannot invoke tools');
  ari.emit('event', { type: 'StasisEnd', channel });
  await sleep(300);
  const result = calls.result(rt.rec.id), notices = hooks.filter(h => h.json.call_id === rt.rec.id);
  ok(result.remote_party === '1001' && result.outcome === 'voicemail' && result.transcript.some(e => e.role === 'caller' && e.text === 'Please call me.'),
    'MCP result contains caller and voicemail');
  ok(notices.length === 1 && notices[0].json.type === 'voicemail' && !notices[0].json.transcript, 'one webhook without transcript unless explicitly enabled');

  // Neither the provider nor the PBX sends a completion notification.
  const second = { ...channel, id: 'missing-events' };
  ari.emit('event', { ...inbound, channel: second });
  await sleep(10);
  const pending = [...calls.calls.values()].find(call => call.callerChannelId === second.id)!;
  const phone = Object.assign(new EventEmitter(), { callId: pending.rec.id, command() {}, sendAudio: media.sendAudio, close() {} });
  calls.attachMedia(phone as any);
  try {
    GrokSession.prototype.connect = async function () {};
    await (calls as any).startGrok(pending);
    mock.timers.enable({apis:['setTimeout','Date'], now:Date.now()});
    pending.grok!.emit('binary_audio', tone(1200, 2000));
    mock.timers.tick(1200); // provider went idle, with 800 ms still queued
    mock.timers.tick(900); // no playback acknowledgment
    mock.timers.tick(160); // gap between greeting and tone
    await new Promise(resolve => setImmediate(resolve));
    ok(!pending.voicemailListening && audio.length === 3 && audio[2].equals(tone(1000, 520)),
      'a rejected PBX tone falls back to a standalone media cue');
    mock.timers.tick(520);
    ok(!!pending.voicemailListening, 'a missing PBX acknowledgment cannot leave voicemail muted');
    pending.grok!.emit('event', { type:'response.done' });
    phone.emit('control', { event:'MEDIA_BUFFERING_COMPLETED' });
    mock.timers.tick(250);
    ok(audio.length === 3 && ari.log.filter(entry => entry.includes('/play/voicemail-missing-events')).length === 1, 'late events do not repeat the cue');
  } finally {
    mock.timers.reset();
    GrokSession.prototype.connect = connect;
    ari.emit('event', { type:'StasisEnd', channel:second });
  }
}

fs.rmSync(dataDir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
sink.close(); sink.closeAllConnections?.();
process.exit(fail ? 1 : 0);
