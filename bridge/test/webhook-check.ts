// Call-start webhook: signature, payload, fire-and-forget (never blocks), failure logging without secrets.
//   cd bridge && node test/webhook-check.ts
import http from 'node:http';
import crypto from 'node:crypto';
import { testDataDir } from './test-data.ts';
let pass = 0, fail = 0;
const check = (n: string, ok: boolean, d: unknown = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  -- ' + JSON.stringify(d) : ''}`); ok ? pass++ : fail++; };
let got = undefined as { headers: http.IncomingHttpHeaders; body: string } | undefined;
let forwarded = false;
let mode: 'ok' | 'hang' | 'redirect' = 'ok';
const srv = http.createServer((req, res) => {
  if (req.url === '/other') { forwarded = true; res.end(); return; }
  if (mode === 'redirect') { res.writeHead(307, { location: '/other' }); res.end(); return; }
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { got = { headers: req.headers, body: b }; if (mode === 'ok') { res.end('ok'); } });
}).listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const port = (srv.address() as any).port;
const SECRET = 'test-secret-value-xyz';
process.env.HOME_COUNTRY_CODE = '971';
process.env.DATA_DIR = testDataDir();
process.env.CALL_WEBHOOK_URL = `http://127.0.0.1:${port}/hook?token=URLSECRET123`;
process.env.CALL_WEBHOOK_SECRET = SECRET;
process.env.CALL_WEBHOOK_TIMEOUT_MS = '500';
const { applySettings, config } = await import('../src/config.ts');
applySettings({});
const logs: string[] = []; const ol = console.log; console.log = (...a: any[]) => { logs.push(a.join(' ')); ol(...a); };
const { fireCallWebhook } = await import('../src/operator.ts');
const payload = { call_id: 'call_x', direction: 'inbound' as const, caller: '1001', callee: null, caller_known: true, caller_name: 'Alex', caller_is_owner: true, objective: 'o', instructions: 'i', context_pack: 'c', started_at: new Date().toISOString() };
// First fetch includes Node's lazy HTTP initialization. Check synchronous
// return before delivery, then separately bound dispatch against a stalled peer.
const sent = fireCallWebhook(payload);
check('fireCallWebhook returns immediately (does not await the request)', sent === undefined && got === undefined);
await new Promise((r) => setTimeout(r, 300));
const sig = crypto.createHmac('sha256', SECRET).update((got as any)?.body ?? '').digest('hex');
check('POST received with JSON body matching the payload', !!got && JSON.stringify(JSON.parse((got as any).body)) === JSON.stringify(payload));
check('X-Hub-Signature-256 = sha256=<hex HMAC-SHA256 of the raw body>', (got as any)?.headers['x-hub-signature-256'] === `sha256=${sig}` && !('x-signature' in (got?.headers ?? {})), (got as any)?.headers['x-hub-signature-256']);
mode = 'hang'; got = undefined; const t = Date.now(); fireCallWebhook({ ...payload, call_id: 'call_hang' });
check('hanging endpoint does not block', Date.now() - t < 250); // Less than half the receiver timeout
await new Promise((r) => setTimeout(r, 900));
check('timeout is logged', logs.some((l) => /call_hang call-start webhook failed .*timeout/.test(l)), logs.filter((l) => /webhook/.test(l)).pop());
mode = 'ok'; got = undefined;
const { fireMissedCallWebhook, formatOwnerTime } = await import('../src/operator.ts');
const started = new Date().toISOString();
const missed = { type: 'missed_call_screened' as const, source: 'landline' as const, call_id: 'call_miss', direction: 'inbound' as const, status: 'rejected' as const, caller: '+971555500001', time: formatOwnerTime(new Date(started)), timezone: 'Europe/London', reason: 'screened_unknown_caller' as const, count: 1, started_at: started };
fireMissedCallWebhook(missed);
await new Promise((r) => setTimeout(r, 300));
const missSig = crypto.createHmac('sha256', SECRET).update((got as any)?.body ?? '').digest('hex');
check('missed_call_screened POST body matches the payload', !!(got as any) && JSON.stringify(JSON.parse((got as any).body)) === JSON.stringify(missed));
check('missed_call_screened is also signed with X-Hub-Signature-256', (got as any)?.headers['x-hub-signature-256'] === `sha256=${missSig}`);
check('missed-call success log names the event type, not call-start', logs.some((l) => /call_miss missed_call_screened webhook -> HTTP/.test(l)));
mode = 'redirect';
fireCallWebhook({ ...payload, call_id: 'call_redirect' });
await new Promise((r) => setTimeout(r, 300));
check('redirect rejected before forwarding the body', !forwarded && logs.some(l => l.includes('call_redirect call-start webhook failed')));
const { legacySystem } = await import('../src/phone-system.ts');
const { fireCallEndedWebhook, webhookFor } = await import('../src/operator.ts');
const system = legacySystem({}, {});
const receiver = { id:'receiver', name:'Receiver', kind:'webhook' as const, url:process.env.CALL_WEBHOOK_URL!,
  auth:'bearer' as const, secret:SECRET, transcript:false, events:['call_ended' as const], timeoutSeconds:1 };
system.assistants.push(receiver, { ...receiver, id:'profile', name:'Profile receiver' });
system.policy.assistantId = receiver.id;
config.system = system;
mode = 'ok'; got = undefined;
check('explicit profile takes precedence over the unassigned recipient', webhookFor(undefined, 'profile')?.id === 'profile');
check('an unresolved selection never falls back', webhookFor(undefined, 'missing') === undefined);
fireCallWebhook({ ...payload, call_id:'call_unsubscribed' });
await new Promise(resolve => setTimeout(resolve, 100));
check('unsubscribed call-start is suppressed', got === undefined);
const ended = {
  type:'call_ended' as const, call_id:'call_without_transcript', direction:'outbound' as const, remote_party:'1001',
  remote_name:null, objective:'synthetic', status:'completed', outcome:'completed', end_reason:null, summary:null,
  follow_up_actions:[], duration_seconds:1, transcript:[{t:started, role:'assistant', text:'synthetic turn'}],
  time:started, timezone:'UTC', started_at:started, answered_at:started, ended_at:started,
};
fireCallEndedWebhook(ended);
await new Promise(resolve => setTimeout(resolve, 100));
check('managed bearer recipient receives an opted-in event', (got as any)?.headers.authorization === 'Bearer ' + SECRET);
check('transcript is omitted by default', !!got && !('transcript' in JSON.parse((got as any).body)));
receiver.transcript = true;
fireCallEndedWebhook({ ...ended, call_id:'call_with_transcript' });
await new Promise(resolve => setTimeout(resolve, 100));
check('transcript is present after explicit permission', JSON.parse((got as any)?.body ?? '{}').transcript?.length === 1);
config.system = undefined;
srv.close(); srv.closeAllConnections?.();
fireCallWebhook({ ...payload, call_id: 'call_refused' });
await new Promise((r) => setTimeout(r, 400));
const all = logs.join('\n');
check('failure is logged', /call_refused call-start webhook failed/.test(all));
check('logs contain neither the secret nor the URL token', !all.includes(SECRET) && !all.includes('URLSECRET123'));
console.log = ol; console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
