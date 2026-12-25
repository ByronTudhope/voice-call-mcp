// call_ended webhook: opt-in flag, payload, HMAC signature, once per call. Fake ARI, no Asterisk, no real calls.
// Run: node test/call-ended-check.ts
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const hooks: { headers: http.IncomingHttpHeaders; raw: string; json: any }[] = [];
const sink = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { hooks.push({ headers: req.headers, raw: b, json: JSON.parse(b) }); res.end('ok'); }); });
await new Promise<void>((r) => sink.listen(0, '127.0.0.1', () => r()));
const SECRET = 'call-ended-test-secret';
process.env.CALL_WEBHOOK_URL = `http://127.0.0.1:${(sink.address() as any).port}/hook`;
process.env.CALL_WEBHOOK_SECRET = SECRET;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'call-ended-'));
process.env.ALLOWED_EXTENSIONS = '1001';
process.env.PROMPT_FILE = '/nonexistent'; process.env.OPERATOR_RULES_FILE = '/nonexistent';
const { config } = await import('../src/config.ts');
const { CallManager } = await import('../src/calls.ts');
(await import('../src/store.ts')).ensureDirs();

class FakeAri extends EventEmitter {
  connected = true; log: string[] = [];
  async req(m: string, p: string) { this.log.push(`${m} ${p}`); return {}; }
  originate(p: any) { this.log.push(`originate ${p.endpoint}`); return Promise.resolve({}); }
  hangup(id: string) { this.log.push(`hangup ${id}`); return Promise.resolve(); }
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

console.log(`\n${pass} passed, ${fail} failed`);
sink.close(); sink.closeAllConnections?.();
process.exit(fail ? 1 : 0);
