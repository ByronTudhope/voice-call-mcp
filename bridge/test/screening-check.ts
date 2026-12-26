// Gateway inbound screening + dial format + missed-call reporting. No calls, loopback only.
//   cd bridge && node test/screening-check.ts
import fs from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
process.env.OWNER_NAME = 'Alex'; process.env.HOME_COUNTRY_CODE = '971';
const repo = path.resolve(import.meta.dirname, '../..');
const testDir = fs.mkdtempSync(path.join(tmpdir(), 'mcp-voice-calls-screen-'));
process.env.DATA_DIR = testDir; fs.mkdirSync(path.join(testDir, 'calls'));
process.env.PROMPT_FILE = path.join(repo, 'prompts/base.md');
const tmp = path.join(testDir, 'trusted.json');
process.env.TRUSTED_CALLERS_FILE = tmp;
process.env.OWNER_TIMEZONE = 'Europe/London';
process.env.SCREENED_CALL_DEBOUNCE_MS = '80';
process.env.SCREENED_RING_EXTENSION = '';
delete process.env.INBOUND_ANDROID_SCREENING;
process.env.INBOUND_LANDLINE_SCREENING = 'true';
const { config } = await import('../src/config.ts');
const { CallManager, trunkCallerAllowed, gwDialString } = await import('../src/calls.ts');
const { formatOwnerTime } = await import('../src/operator.ts');
fs.writeFileSync(tmp, JSON.stringify({ callers: [
  { number: '1001', name: 'Ext', is_owner: true },
  { number: '+971500000009', name: 'Alex mobile', is_owner: true },
  { number: '+97144000000', name: 'Office landline', is_owner: false },
] }));
const checks: [string, boolean][] = [];
const ck = (n: string, ok: boolean, detail?: unknown) => { checks.push([n, ok]); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${detail !== undefined && !ok ? '  -- ' + detail : ''}`); };
const log: string[] = [];
const ari: any = Object.assign(new EventEmitter(), { connected: true,
  hangup: async (id: string, reason: string) => { log.push(`hangup:${id}:${reason}`); },
  ring: async () => { log.push('ring'); }, answer: async () => { log.push('answer'); throw new Error('ANSWER REACHED'); } });
const cm: any = new CallManager(ari);
(config as any).inboundAnswerDelayMs = 0; (config as any).maxConcurrent = 1000;

const hooks: any[] = [];
const hookSrv = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => { b += c; });
  req.on('end', () => {
    try { hooks.push(JSON.parse(b)); } catch { hooks.push({ _raw: b }); }
    res.writeHead(200); res.end('ok');
  });
});
await new Promise<void>((r) => hookSrv.listen(0, '127.0.0.1', r));
(config as any).callWebhookUrl = `http://127.0.0.1:${(hookSrv.address() as any).port}/hook`;
(config as any).callWebhookSecret = '';
(config as any).screenedCallDebounceMs = 80;
(config as any).timezone = 'Europe/London';
const waitHooks = async (n: number, ms = 400) => {
  const end = Date.now() + ms;
  while (hooks.length < n && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
  return hooks.slice();
};

{
  await cm.onInbound({ id: 'trunk', caller: { number: '1001' }, dialplan: { context: 'from-ht813-gw' } },
    ['inbound', '1001', 'unexpected', 'landline']);
  ck('PBX trunk context takes precedence over malformed arguments', log.includes('hangup:trunk:busy') && !log.includes('answer'));
}
const inbound = async (from: string, src = 'landline') => { log.length = 0; await cm.onInbound({ id: 'ch1', caller: { number: from }, dialplan: { exten: '1002' } }, ['inbound', from, src]); return [...log]; };

(config as any).inboundLandlineScreening = true;
for (const f of ['+971500000009', '0500000009', '00971500000009', '971500000009', '+971 50 000 0009']) ck(`trusted mobile in any format is answered: ${f}`, (await inbound(f)).includes('answer'));
for (const f of ['04 400 0000', '0097144000000', '+97144000000']) ck(`trusted landline caller ID is answered: ${f}`, (await inbound(f)).includes('answer'));
for (const f of ['+971555555555', '0555555555', '+14155550123']) { const l = await inbound(f); ck(`unknown number rejected busy, never answered: ${f}`, l.join().includes('hangup:ch1:busy') && !l.includes('answer') && !l.includes('ring')); }
for (const f of ['anonymous', '', 'unknown', 'ht813-gw']) { const l = await inbound(f); ck(`no/withheld caller ID rejected, never answered: "${f}"`, l.join().includes('hangup:ch1:busy') && !l.includes('answer')); }
{ const l = await inbound('1001'); ck('extension-style caller ID "1001" on the trunk cannot pass as the trusted extension', l.join().includes('hangup:ch1:busy') && !l.includes('answer')); }
ck('trunkCallerAllowed: trusted yes, unknown/withheld no', trunkCallerAllowed('0500000009') && !trunkCallerAllowed('0555555555') && !trunkCallerAllowed('anonymous'));
ck('Android screening is opt-in', (await inbound('anonymous', 'cellular')).includes('answer'));
config.inboundAndroidScreening = true;
ck('trusted Android caller is answered', (await inbound('0500000009', 'cellular')).includes('answer'));
ck('withheld Android caller is rejected', (await inbound('anonymous', 'cellular')).includes('hangup:ch1:busy'));
ck('internal calls bypass both filters', (await inbound('+971555555555', 'internal')).includes('answer'));
fs.rmSync(tmp);
{ const l = await inbound('+971500000009'); ck('missing trusted file: landline fails closed (rejected)', l.join().includes('hangup:ch1:busy') && !l.includes('answer')); }
fs.writeFileSync(tmp, JSON.stringify({ callers: [{ number: '1001', name: 'Ext', is_owner: true }] }));
(config as any).inboundLandlineScreening = false;
{ const l = await inbound('+971555555555'); ck('INBOUND_LANDLINE_SCREENING=false: screening off, unknown caller is answered', l.includes('answer')); }
{ const l = await inbound('anonymous'); ck('screening off: withheld number answered too', l.includes('answer')); }
log.length = 0;
await cm.onInbound({ id: 'mobile', caller: { number: '1001' }, dialplan: { context: 'from-android-gw' } },
  ['inbound', '1001', 'landline']);
ck('Android context overrides the source argument and rejects a trusted extension even with landline screening off',
  log.includes('hangup:mobile:busy') && !log.includes('answer'));

// gateway dial format
ck('e164 format unchanged', gwDialString('+971501234567', 'e164') === '+971501234567');
ck('pstn: home-country mobile +971501234567 -> 0501234567', gwDialString('+971501234567', 'pstn') === '0501234567');
ck('pstn: home-country landline +97144001234 -> 044001234', gwDialString('+97144001234', 'pstn') === '044001234');
ck('pstn: international +14155550123 -> 0014155550123', gwDialString('+14155550123', 'pstn') === '0014155550123');
config.pstnNationalPrefix = '';
config.pstnInternationalPrefix = '011';
ck('pstn: empty national prefix', gwDialString('+971501234567', 'pstn') === '501234567');
ck('pstn: custom international prefix', gwDialString('+14155550123', 'pstn') === '011' + '14155550123');

// ---- missed-call reporting (records + webhook, never answered, no Grok session) ----
fs.writeFileSync(tmp, JSON.stringify({ callers: [
  { number: '1001', name: 'Ext', is_owner: true },
  { number: '+971500000009', name: 'Alex mobile', is_owner: true },
] }));
(config as any).inboundLandlineScreening = true;
hooks.length = 0;
// Drain any webhooks from the earlier screening pass.
await new Promise((r) => setTimeout(r, 250));
hooks.length = 0;

// Give the local HTTP sink room to run on busy CI hosts.
config.screenedCallDebounceMs = 5000;
let firstScreenedId = '';
{
  const before = Date.now();
  const l = await inbound('+971555500001');
  const got = await waitHooks(1);
  const ev = got.find((h) => h.type === 'missed_call_screened');
  const rec = ev ? cm.get(ev.call_id) : undefined;
  firstScreenedId = rec?.id ?? '';
  ck('screened unknown: 486 busy, never answered or rung', l.join().includes('hangup:ch1:busy') && !l.includes('answer') && !l.includes('ring'));
  ck('screened unknown: one missed_call_screened webhook', !!ev && got.filter((h) => h.type === 'missed_call_screened').length === 1, got.map((h) => h.type));
  ck('webhook carries the source and full caller number', ev?.source === 'landline' && ev.caller === '+971555500001', ev?.caller);
  ck('webhook reason is screened_unknown_caller', ev?.reason === 'screened_unknown_caller');
  ck('webhook time is in Europe/London and matches formatOwnerTime', typeof ev?.time === 'string' && ev.time === formatOwnerTime(new Date(ev.started_at)) && ev.timezone === 'Europe/London', ev?.time);
  ck('webhook started_at is ISO and recent', typeof ev?.started_at === 'string' && Math.abs(Date.parse(ev.started_at) - before) < 5000, ev?.started_at);
  ck('call record status=rejected end_reason=screened_unknown_caller', rec?.status === 'rejected' && rec?.endReason === 'screened_unknown_caller' && rec?.direction === 'inbound', rec && { status: rec.status, end: rec.endReason });
  ck('call record stores a masked number, not the full caller ID', !!rec && rec.remoteParty !== '+971555500001' && rec.remoteParty.includes('001') && !JSON.stringify(rec).includes('+971555500001'), rec?.remoteParty);
  ck('list() and get() expose the screened call', !!rec && cm.list(50).some((r: any) => r.id === rec.id) && cm.get(rec.id)?.status === 'rejected');
  ck('no Grok / media / AI session on a screened call', rec?.aiSeconds === 0 && rec?.estimatedCostUsd === 0 && rec?.textItems === 0);
  ck('webhook count is 1 on the first ring', ev?.count === 1);
}

// Debounce: same number again within the window -> same record, count=2, no second webhook.
{
  hooks.length = 0;
  await inbound('+971555500001');
  await new Promise((r) => setTimeout(r, 200));
  const rec = cm.get(firstScreenedId);
  ck('repeat within debounce window fires no extra webhook', hooks.filter((h) => h.type === 'missed_call_screened').length === 0, hooks.map((h) => h.type));
  ck('repeat increments screened_count on the same record', rec?.screenedCount === 2 && rec?.id === firstScreenedId, rec && { id: rec.id, count: rec.screenedCount });
}

// After the window, a new event is sent (national format still matches the same E.164).
{
  config.screenedCallDebounceMs = 80; // the previous assertion already waited 200ms
  hooks.length = 0;
  await inbound('0555500001');
  const got = await waitHooks(1);
  const ev = got.find((h) => h.type === 'missed_call_screened');
  ck('after debounce window, a new missed_call_screened event is fired', !!ev && ev.caller === '+971555500001' && ev.count === 1, ev);
  ck('new event is a new call record', !!ev && ev.call_id !== firstScreenedId, ev?.call_id);
}

// Withheld / anonymous: webhook says "withheld number"; empty, unknown, anonymous share one debounce key.
{
  hooks.length = 0;
  config.screenedCallDebounceMs = 5000;
  await inbound('anonymous');
  const got = await waitHooks(1);
  const ev = got.find((h) => h.type === 'missed_call_screened');
  const rec = ev ? cm.get(ev.call_id) : undefined;
  ck('withheld caller webhook uses "withheld number"', ev?.caller === 'withheld number', ev?.caller);
  ck('withheld call record remote_party is "withheld number"', rec?.remoteParty === 'withheld number' && rec?.status === 'rejected');
  hooks.length = 0;
  await inbound('');
  await inbound('unknown');
  await new Promise((r) => setTimeout(r, 200));
  ck('withheld variants in the same window share one event (no extra webhook)', hooks.filter((h) => h.type === 'missed_call_screened').length === 0, hooks.map((h) => h.type));
  ck('withheld variants increment count on the same record', (cm.get(ev.call_id)?.screenedCount ?? 0) >= 3, cm.get(ev.call_id)?.screenedCount);
}

// Trusted caller still gets a call-start webhook (no type), not missed_call_screened, and is answered.
{
  hooks.length = 0;
  const l = await inbound('+971500000009');
  await new Promise((r) => setTimeout(r, 200));
  ck('trusted caller is still answered', l.includes('answer'));
  ck('trusted caller does not fire missed_call_screened', hooks.every((h) => h.type !== 'missed_call_screened'), hooks.map((h) => h.type ?? 'call-start'));
  ck('trusted caller fires a call-start webhook (no type field)', hooks.some((h) => !h.type && h.direction === 'inbound' && h.caller_known === true), hooks[0]);
}


// ---- SCREENED_RING_EXTENSION: webhook only if the fallback phone does not answer ----
(config as any).screenedRingExtension = '1005';
ari.continueInDialplan = async (id: string, context: string, exten: string, priority: number) => { log.push(`continue:${id}:${context}:${exten}:${priority}`); };
{
  hooks.length = 0;
  const l = await inbound('+971555599999');
  await new Promise((r) => setTimeout(r, 200));
  ck('unknown with SCREENED_RING_EXTENSION: continues to screened-ring, not 486, not answered', l.join().includes('continue:ch1:screened-ring:s:1') && !l.join().includes('hangup:ch1:busy') && !l.includes('answer') && !l.includes('ring'));
  ck('unknown with SCREENED_RING_EXTENSION: no webhook until the extension misses', hooks.filter((h) => h.type === 'missed_call_screened').length === 0, hooks.map((h) => h.type));
}
{
  hooks.length = 0;
  await cm.onAri({ type: 'StasisStart', channel: { id: 'ch1', caller: { number: '+971555599999' }, dialplan: { exten: 's' } }, args: ['screened-missed', '+971555599999'] });
  const got = await waitHooks(1);
  const ev = got.find((h) => h.type === 'missed_call_screened');
  const rec = ev ? cm.get(ev.call_id) : undefined;
  ck('no-answer from extension: missed_call_screened webhook with full number', ev?.caller === '+971555599999' && ev?.reason === 'screened_unknown_caller' && ev?.count === 1, ev);
  ck('no-answer from extension: record is rejected / screened_unknown_caller', rec?.status === 'rejected' && rec?.endReason === 'screened_unknown_caller' && rec?.aiSeconds === 0);
  ck('no-answer hangup is a normal hangup, not 486', log.includes('hangup:ch1:normal') || log.includes('hangup:ch1:undefined') || log.some((x: string) => x.startsWith('hangup:ch1')), log);
}
{
  hooks.length = 0;
  const cancel = { type: 'StasisStart', channel: { id: 'notify' }, args: ['screened-cancel', 'ch1'] };
  await cm.onAri(cancel);
  ck('completed fallback cannot be reported again', !cm.screening.screenedRings.has('ch1'));
  // A call to one line must not swallow a missed call to the other within the debounce window.
  for (const source of ['landline', 'cellular']) {
    hooks.length = 0;
    const l = await inbound('+971555577777', source);
    await cm.onAri(cancel);
    await cm.onAri(cancel);
    const missed = (await waitHooks(1)).filter(h => h.type === 'missed_call_screened');
    ck(`${source}: abandoned fallback records the original caller once`, l.includes('continue:ch1:screened-ring:s:1') &&
      missed.length === 1 && missed[0].source === source && missed[0].caller === '+971555577777' &&
      cm.get(missed[0].call_id)?.screenedCount === 1);
  }
}
{
  hooks.length = 0;
  const l = await inbound('+971500000009');
  await new Promise((r) => setTimeout(r, 200));
  ck('trusted caller still answered when SCREENED_RING_EXTENSION is set', l.includes('answer'));
  ck('trusted caller is not continued to screened-ring', !l.join().includes('continue:'));
  ck('trusted caller still does not fire missed_call_screened', hooks.every((h) => h.type !== 'missed_call_screened'), hooks.map((h) => h.type ?? 'call-start'));
}
(config as any).screenedRingExtension = '';
{
  hooks.length = 0;
  const l = await inbound('+971555588888');
  const got = await waitHooks(1);
  ck('empty SCREENED_RING_EXTENSION restores 486 reject', l.join().includes('hangup:ch1:busy') && !l.join().includes('continue:') && !l.includes('answer'));
  ck('empty SCREENED_RING_EXTENSION still fires missed_call_screened immediately', got.some((h) => h.type === 'missed_call_screened' && h.caller === '+971555588888'));
}

hookSrv.close(); hookSrv.closeAllConnections?.();
fs.rmSync(testDir, { recursive: true, force: true });
console.log(`${checks.filter(([, o]) => o).length}/${checks.length} passed`);
process.exit(checks.every(([, o]) => o) ? 0 : 1);
