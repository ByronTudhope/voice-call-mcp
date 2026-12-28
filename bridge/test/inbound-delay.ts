// Inbound answer delay (INBOUND_ANSWER_DELAY_MS): the caller hears ringing for ~the delay before the 200,
// and a hang-up during the delay is cleaned up (no_answer, no leftover channel/call).
//   cd bridge && node test/inbound-delay.ts (uses INBOUND_ANSWER_DELAY_MS from the test .env)
import { SipUA, loadEnv } from './sip-ua.ts';
import { Ari } from '../src/ari.ts';
import { DatabaseSync } from 'node:sqlite';
import type { CallRecord } from '../src/call-types.ts';
const env = loadEnv();
const DELAY = Number(process.env.DELAY_MS ?? env.INBOUND_ANSWER_DELAY_MS ?? 5000);
if (env.E2E_ISOLATED !== 'true' || env.GROK_MODE !== 'mock') throw new Error('Use the isolated mock stack');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = true;
const check = (n: string, ok: boolean, d: unknown = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d !== '' ? '  -- ' + JSON.stringify(d) : ''}`); if (!ok) pass = false; };
const db = new DatabaseSync(new URL('../../data/voice.sqlite', import.meta.url), { readOnly: true });
const records = () => db.prepare('SELECT record FROM calls ORDER BY created_at DESC').all()
  .map(row => JSON.parse(String(row.record)) as CallRecord)
  .filter(r => r.direction === 'inbound' && r.remoteParty === '1003');
const latest = () => records()[0];
// The test phone shares Asterisk's isolated network. No Docker socket or sudo access is needed.
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(env.ARI_URL)) throw new Error('Expected a loopback ARI URL');
const ari = new Ari(env.ARI_URL, env.ARI_USER, env.ARI_PASSWORD, 'grok-bridge');
type Channel = { id: string; name: string; dialplan?: { app_name?: string } };
const channels = (): Promise<Channel[]> => ari.req('GET', '/channels');

const ua = new SipUA({ user: '1003', password: env.SIP_1003_PASSWORD });
await ua.start(); await ua.register();

// 1) delayed answer
let t = Date.now();
const code = await ua.call('1002');
const took = Date.now() - t;
check('inbound answered with 200 only after the delay', code === 200 && took >= DELAY - 100 && took < DELAY + 2500, `${took} ms for delay ${DELAY}`);
check('caller got a 180 Ringing during the delay', ua.provisionals.includes(180), ua.provisionals);
await sleep(500);
await ua.hangup(); await sleep(1500);
const rec = latest();
check('delayed call completes normally', rec.direction === 'inbound' && rec.status === 'completed' && !!rec.answeredAt && Date.parse(rec.answeredAt) - Date.parse(rec.createdAt) >= DELAY - 150, { status: rec.status, ringMs: Date.parse(rec.answeredAt ?? '') - Date.parse(rec.createdAt) });

// 2) caller hangs up during the delay (hang up the caller's channel from Asterisk's side after ~0.5 s)
const before = latest().id;
const pending = ua.call('1002');
await sleep(Math.min(600, DELAY / 2));
const chan = (await channels()).find(c => c.name.startsWith('PJSIP/1003-') && c.dialplan?.app_name === 'Stasis');
check('caller channel is up and ringing before the hang-up', !!chan, chan?.name);
if (chan) await ari.hangup(chan.id);
const code2 = await pending;
await sleep(1500);
const r2 = latest();
check('hang-up during delay: call recorded as no_answer / caller_hung_up_before_answer, never answered', r2.id !== before && r2.status === 'no_answer' && !r2.answeredAt && r2.endReason === 'caller_hung_up_before_answer', { status: r2.status, endReason: r2.endReason, invite: code2 });
const left = (await channels()).filter(c => c.dialplan?.app_name === 'Stasis' || c.name.startsWith('WebSocket/'));
check('no leftover channels after the abandoned call', left.length === 0, left.length);
await sleep(Math.max(0, DELAY + 500 - 2100)); // let the old answer timer expire; the bridge must not answer a dead channel
const r3 = latest();
check('abandoned call record unchanged after the delay would have expired', r3.id === r2.id && r3.status === 'no_answer' && !r3.answeredAt);
await ua.register(0); ua.close();
console.log(JSON.stringify({ pass })); process.exit(pass ? 0 : 1);
