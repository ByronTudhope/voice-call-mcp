// End-to-end test: MCP client -> bridge -> Asterisk -> SIP test UA (as 1003),
// with the mock Grok realtime server standing in for xAI. No API key needed.
//   cd bridge && node test/e2e.ts
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SipUA, loadEnv } from './sip-ua.ts';
import { tone } from '../src/audio.ts';

const env = loadEnv();
const MCP_URL = process.env.MCP_URL ?? `http://127.0.0.1:${env.MCP_LISTEN_PORT || env.MCP_PORT || 8790}/mcp`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: { name: string; pass: boolean; detail: string }[] = [];
const check = (name: string, pass: boolean, detail: unknown = '') => {
  const d = typeof detail === 'string' ? detail : JSON.stringify(detail);
  results.push({ name, pass, detail: d });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${d ? '  -- ' + d : ''}`);
};
async function waitUntil<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, timeoutMs: number, every = 200): Promise<T | undefined> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) { const v = await fn(); if (v) return v as T; await sleep(every); }
  return undefined;
}

let client: Client;
async function tool(name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean; data: any; text: string }> {
  const r: any = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text ?? '';
  let data: any; try { data = JSON.parse(text); } catch { data = undefined; }
  return { isError: !!r.isError, data, text };
}

async function main(): Promise<void> {
  if (env.E2E_ISOLATED !== 'true' || !/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(MCP_URL)) {
    throw new Error('Use an isolated local stack with E2E_ISOLATED=true and a loopback MCP URL');
  }
  // ---- MCP auth
  const unauth = await fetch(MCP_URL, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
  check('MCP rejects requests without the bearer token', unauth.status === 401, `HTTP ${unauth.status}`);
  const bad = await fetch(MCP_URL, { method: 'POST', headers: { authorization: 'Bearer wrong', 'content-type': 'application/json' }, body: '{}' });
  check('MCP rejects a wrong bearer token', bad.status === 401, `HTTP ${bad.status}`);

  client = new Client({ name: 'mcp-voice-calls-e2e', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL), { requestInit: { redirect: 'error', headers: { Authorization: `Bearer ${env.MCP_TOKEN}` } } }));
  const tools = (await client.listTools()).tools.map((t) => t.name);
  const need = ['wait_for_question', 'wait_for_call_event', 'set_default_context', 'make_call', 'get_call_status', 'get_call_transcript', 'update_call_context', 'hang_up', 'get_call_result', 'send_dtmf', 'get_pending_questions', 'answer_question'];
  check('MCP lists all required tools', need.every((n) => tools.includes(n)), tools.join(', '));
  const sys = await tool('get_system_status');
  const status = sys.data;
  if (sys.isError || status?.e2e_isolated !== true || status.ari_connected !== true ||
      status.voice_mode !== 'mock' || status.real_world_dialling !== false || status.active_calls !== 0 ||
      !Array.isArray(status.allowed_extensions) || !status.allowed_extensions.includes('1003') ||
      status.allowed_extensions.includes('*') || status.allowed_extensions.includes('1005') || results.some(r => !r.pass)) {
    throw new Error('Refusing E2E on an unverified bridge. Use a dedicated mock stack with E2E_ISOLATED=true (docs/setup.md).');
  }
  await exercise(status);
}

async function exercise(status: any): Promise<void> {
  const prior = await tool('set_default_context');
  if (prior.isError || typeof prior.data?.profile !== 'string' || typeof prior.data?.instructions !== 'string') {
    throw new Error('Cannot snapshot the default context');
  }
  const ua = new SipUA({ user: '1003', password: env.SIP_1003_PASSWORD });
  await ua.start();
  try {
    await runScenarios(ua, status);
  } finally {
    try {
      const restored = await tool('set_default_context', { profile: prior.data.profile, instructions: prior.data.instructions });
      if (restored.isError) throw new Error('Could not restore default context');
    } finally {
      try { await ua.register(0); } finally { ua.close(); }
    }
  }
}

async function runScenarios(ua: SipUA, status: any): Promise<void> {
  // clock skew between this client and the bridge container (so event timestamps can be compared end to end)
  const skews: number[] = [];
  const rtts: number[] = [];
  for (let i = 0; i < 5; i++) { const a = Date.now(); const st = await tool('get_system_status'); const b = Date.now(); rtts.push(b - a); skews.push(Date.parse(st.data.server_time) - (a + b) / 2); }
  const skew = skews.sort((x, y) => x - y)[2];
  const rtt = rtts.sort((x, y) => x - y)[2];
  console.log(`(client<->bridge: median MCP round trip ${rtt} ms, clock skew ${Math.round(skew)} ms, via ${MCP_URL.replace(/\/\/[^/]+/, '//<host>')})`);

  // standing profile (persisted) + per-call context pack
  const dc = await tool('set_default_context', { profile: 'E2E-PROFILE-MARKER: Alex prefers afternoons.', instructions: 'E2E-STANDING-INSTRUCTION' });
  check('set_default_context stores a standing profile', !dc.isError && dc.data?.profile?.includes('E2E-PROFILE-MARKER') && !!dc.data?.updatedAt, dc.data?.updatedAt);

  // ---- SIP test client registers as 1003 (test phone; 1001 stays free for Linphone) (stands in for Linphone)
  check('test UA registers as 1003 (test phone; 1001 stays free for Linphone)', (await ua.register()) === 200);

  // ---- guard rails
  const g1 = await tool('make_call', { destination: '1003', objective: 'x', confirm: false });
  check('make_call refuses without confirm=true', g1.isError, g1.text.slice(0, 90));
  const g2 = await tool('make_call', { destination: '1005', objective: 'x', confirm: true });
  check('make_call refuses extensions outside the allowlist', g2.isError, g2.text.slice(0, 90));
  // Real-world numbers: NEVER send a valid E.164 with confirm:true from a test (it would dial for real). Only refusals here.
  const g3 = await tool('make_call', { destination: '+971501234567', objective: 'x', confirm: false });
  check('make_call refuses a real-world number without confirm=true', g3.isError && /confirm/.test(g3.text), g3.text.slice(0, 90));
  const g4a = await tool('make_call', { destination: '+9715', objective: 'x', confirm: true });
  const g4b = await tool('make_call', { destination: '971500000000', objective: 'x', confirm: true });
  check('make_call refuses malformed numbers (too short, no +) even with confirm=true (premium ranges: see outbound-gate-check.ts)', g4a.isError && g4b.isError, [g4a.text, g4b.text].map((t) => t.slice(0, 50)));

  // ---- outbound call to 1003
  ua.answerMode = { delayMs: 1500 };
  const mc = await tool('make_call', {
    destination: '1003', objective: 'Test call: confirm the audio path and tools work.',
    instructions: 'Be brief.', conversation_context: 'Alex is testing the self-hosted Grok phone bridge.', context_pack: 'E2E-PACK-MARKER ' + 'Calendar today: dentist 3pm. '.repeat(2000), maximum_duration: 180, confirm: true,
  });
  check('make_call to 1003 returns a call_id', !mc.isError && !!mc.data?.call_id, mc.data ?? mc.text);
  const callId: string = mc.data?.call_id;
  await sleep(600);
  const st1 = await tool('get_call_status', { call_id: callId });
  check('status is "ringing" while 1003 rings', st1.data?.status === 'ringing', st1.data?.status);
  await ua.waitFor('established', 10000);
  const tAns = Date.now();
  const st2 = await waitUntil(async () => { const s = await tool('get_call_status', { call_id: callId }); return s.data?.status === 'answered' ? s : undefined; }, 3000);
  check('status becomes "answered" after the UA answers', !!st2, st2?.data?.status);
  const rtp = () => ua.dialog!.rtp;

  const greeted = await waitUntil(() => rtp().heard(1200, tAns).frames > 40, 8000);
  check(`caller hears the agent open the call (${status.disclosure_greeting ? 'disclosure line on' : 'no scripted disclosure'})`, !!greeted, `${rtp().heard(1200, tAns).frames} frames of 1200 Hz`);
  const tr0 = (await tool('get_call_transcript', { call_id: callId })).data?.entries?.filter((e: any) => e.role === 'assistant') ?? [];
  const first0: string = tr0[0]?.text ?? '';
  const discOn = !!status.disclosure_greeting;
  check(discOn ? 'DISCLOSURE_GREETING=on: first utterance is the scripted AI disclosure' : 'DISCLOSURE_GREETING=off (default): no scripted disclosure; the agent opens as its persona', discOn ? /AI voice/.test(first0) : !/automated AI|AI voice/.test(first0) && first0.includes(status.agent_name), first0);
  const quiet = async () => waitUntil(() => { const l = rtp().lastEnergyAt(); return !l || Date.now() - l > 800; }, 12000);
  await quiet();

  // audio round trip: caller speech -> AI -> caller
  let t = Date.now();
  rtp().play(tone(400, 1000));
  const echo = await waitUntil(() => rtp().heard(400, t + 1000).frames >= 30, 7000);
  const eh = rtp().heard(400, t + 1000);
  check('bidirectional audio: caller utterance reaches the AI and its reply reaches the caller', !!echo, `${eh.frames} frames echoed, reply started ${eh.first ? eh.first - (t + 1000) : '-'} ms after caller stopped`);
  await quiet();

  // barge-in: interrupt a 2 s reply
  t = Date.now();
  rtp().play(tone(400, 2000));
  const echoStart = await waitUntil(() => rtp().heard(400, t + 2000).first, 7000);
  if (echoStart) {
    await sleep(400);
    rtp().play(tone(400, 600));
    await sleep(1800);
    const leaked = rtp().heard(400, echoStart + 900, echoStart + 1400).frames;
    const r = await tool('get_call_result', { call_id: callId });
    check('barge-in: caller speech flushes AI playback and truncates the item', r.data?.barge_ins >= 1 && leaked < 6, `barge_ins=${r.data?.barge_ins}, 400 Hz frames in the window that should be silent=${leaked}`);
  } else check('barge-in', false, 'no echo to interrupt');
  await quiet();

  // live steering
  t = Date.now();
  const up = await tool('update_call_context', { call_id: callId, instructions: 'Mention that Alex prefers afternoons.', additional_context: 'Alex is free Thursday.', mode: 'both', respond_now: true });
  const spoke = await waitUntil(() => rtp().heard(1200, t).frames > 20, 6000);
  const tr1 = await tool('get_call_transcript', { call_id: callId });
  check('update_call_context steers the live call (session.update + system message) and the AI responds', !up.isError && !!spoke && tr1.data?.entries?.some((e: any) => e.role === 'operator'), up.data);
  await quiet();

  // ask_operator round trip, driven by the long-poll the way Grok Bot will use it
  const wt = Date.now();
  const w0 = await tool('wait_for_question', { call_id: callId, timeout_s: 1 });
  check('wait_for_question times out cleanly with timed_out=true when nothing is asked', w0.data?.timed_out === true && Date.now() - wt >= 900 && Date.now() - wt < 1900, `${Date.now() - wt} ms`);
  let seq: number = w0.data.next_seq;
  const t600 = Date.now();
  rtp().play(tone(600, 800));
  const w = await tool('wait_for_question', { call_id: callId, since_seq: seq, timeout_s: 15 });
  const tGot = Date.now();
  const qEv = w.data?.events?.find((e: any) => e.type === 'question');
  const e2eLat = tGot - (Date.parse(qEv?.at) - skew);
  check('wait_for_question returns the question < 1 s after it was queued (client-observed, incl. MCP round trip)', !!qEv && e2eLat < 1000, `server wake ${w.data?.wake_latency_ms} ms; end-to-end ${Math.round(e2eLat)} ms`);
  check('question arrives while the agent is still saying its filler line (before the turn ends)', !!qEv && w.data.pending_questions?.length === 1, w.data?.pending_questions?.[0]?.question);
  seq = w.data.next_seq;
  const pq = w.data?.pending_questions;
  {
    const rulesPath = new URL('../../data/prompts/operator-rules.md', import.meta.url);
    const fs = await import('node:fs');
    const orig = fs.readFileSync(rulesPath, 'utf8');
    const base = pq?.[0]?.operator_rules;
    check('operator_rules is on questions from wait_for_question (pending + event)', typeof base === 'string' && base.length > 0 && qEv?.operator_rules === base, base);
    try {
      fs.writeFileSync(rulesPath, 'EDITED-RULE-MARKER be brief\n');
      const g = await tool('get_pending_questions', { call_id: callId });
      const e2 = await tool('wait_for_call_event', { call_id: callId, since_seq: 0, timeout_s: 2 });
      const evq = e2.data?.events?.find((e: any) => e.type === 'question');
      check('editing operator-rules.md takes effect on the next serve with no restart (get_pending_questions + events)', g.data?.questions?.[0]?.operator_rules === 'EDITED-RULE-MARKER be brief' && evq?.operator_rules === 'EDITED-RULE-MARKER be brief', g.data?.questions?.[0]?.operator_rules);
    } finally { fs.writeFileSync(rulesPath, orig); }
    const tR = Date.now(); let g2: any;
    const back = await waitUntil(async () => { g2 = await tool('get_pending_questions', { call_id: callId }); return g2.data?.questions?.[0]?.operator_rules === orig.trim(); }, 3000, 50);
    check('rules restored and served again', !!back, `${Date.now() - tR} ms after restore; got ${JSON.stringify(g2?.data?.questions?.[0]?.operator_rules)}`);
    const cc = await tool('get_call_context', { call_id: callId });
    const keys = Object.keys(cc.data ?? {}).sort().join(',');
    check('get_call_context returns the webhook payload shape', !cc.isError && keys === 'call_id,callee,caller,caller_is_owner,caller_known,caller_name,caller_trusted,context_pack,direction,instructions,objective,started_at' && cc.data.caller_trusted === null, keys);
    check('questions do not carry call context beyond call_id/operator_rules', !('objective' in (pq?.[0] ?? {})) && !('context_pack' in (pq?.[0] ?? {})));
  }
  if (pq?.length) {
    // answer IMMEDIATELY, while the agent may still be mid-sentence: it must finish the sentence and then speak the answer
    const tAns = Date.now();
    const ans = await tool('answer_question', { question_id: pq[0].question_id, answer: 'Thursday at 3pm works' });
    const relayed = await waitUntil(async () => { const tr = await tool('get_call_transcript', { call_id: callId }); return tr.data?.entries?.find((e: any) => e.role === 'assistant' && /Thursday at 3pm/.test(e.text)); }, 8000, 100);
    const tr = (await tool('get_call_transcript', { call_id: callId })).data?.entries ?? [];
    const fi = tr.findIndex((e: any) => e.role === 'assistant' && /Let me find out/.test(e.text));
    const ai = tr.findIndex((e: any) => e.role === 'assistant' && /Thursday at 3pm/.test(e.text));
    check('answer sent mid-sentence: agent finishes its filler (not cut off), then speaks the answer', !ans.isError && !!relayed && fi >= 0 && ai > fi && !/interrupted/.test(tr[fi].text), `filler@${fi} answer@${ai}`);
    const heardAnswer = await waitUntil(() => rtp().heard(1200, tAns).frames > 60, 6000);
    check('the answer is actually audible to the caller', !!heardAnswer, `${rtp().heard(1200, tAns).frames} frames`);
  }
  await quiet();
  // second question, answered once the line is quiet: time from answer_question to the first audible frame
  rtp().play(tone(600, 800));
  const w2 = await tool('wait_for_question', { call_id: callId, since_seq: seq, timeout_s: 15 });
  seq = w2.data.next_seq;
  await quiet();
  const tA2 = Date.now();
  const a2 = await tool('answer_question', { question_id: w2.data.pending_questions[0].question_id, answer: 'Friday works too' });
  const first = await waitUntil(() => rtp().heard(1200, tA2).first, 5000, 20);
  check('answer is spoken immediately: first audio reaches the caller < 1.2 s after answer_question', !a2.isError && !!first && first - tA2 < 1200, `${first ? first - tA2 : '-'} ms (includes ${rtt} ms MCP round trip)`);
  const ev2 = await tool('wait_for_call_event', { call_id: callId, since_seq: 0, timeout_s: 2 });
  check('wait_for_call_event returns the call\'s events (status + questions) without waiting', ev2.data?.timed_out === false && ev2.data.events.some((e: any) => e.type === 'status' && e.status === 'answered') && ev2.data.events.filter((e: any) => e.type === 'question').length >= 2, ev2.data?.events?.map((e: any) => e.type + (e.status ? ':' + e.status : '')).join(','));
  await quiet();

  // steering mid-call also speaks right away (default respond_now)
  t = Date.now();
  await tool('update_call_context', { call_id: callId, additional_context: 'Alex is also free Friday.' });
  const spoke2 = await waitUntil(() => rtp().heard(1200, t).first, 3000, 20);
  check('update_call_context triggers an immediate spoken response by default', !!spoke2 && spoke2 - t < 1200, `${spoke2 ? spoke2 - t : '-'} ms`);
  await quiet();

  // DTMF out (operator), DTMF out (agent function), DTMF in (caller)
  let n0 = rtp().dtmfRx.length;
  const d1 = await tool('send_dtmf', { call_id: callId, digits: '345' });
  const gotOp = await waitUntil(() => rtp().dtmfRx.slice(n0).map((d) => d.digit).join('') === '345', 5000);
  check('send_dtmf (MCP) reaches the caller as RFC 4733 digits', !d1.isError && !!gotOp, rtp().dtmfRx.slice(n0).map((d) => d.digit).join(''));
  await quiet();
  n0 = rtp().dtmfRx.length;
  rtp().play(tone(800, 800));
  const gotAgent = await waitUntil(() => rtp().dtmfRx.slice(n0).map((d) => d.digit).join('') === '12', 8000);
  check('voice agent send_dtmf function presses keys on the call', !!gotAgent, rtp().dtmfRx.slice(n0).map((d) => d.digit).join(''));
  await quiet();
  rtp().sendDtmf('7#');
  const dIn = await waitUntil(async () => { const tr = await tool('get_call_transcript', { call_id: callId }); return tr.data?.entries?.find((e: any) => e.role === 'dtmf_in'); }, 6000);
  check('caller keypresses are forwarded to the agent (buffered, flushed on #)', !!dIn, dIn?.text);
  await quiet();

  // agent ends the call
  rtp().play(tone(1000, 800));
  const ended = await ua.waitFor('ended', 12000).catch(() => undefined);
  check('voice agent end_call hangs up (caller gets BYE)', ended === 'remote-bye', String(ended));
  await sleep(800);
  const res = await tool('get_call_result', { call_id: callId });
  const r = res.data ?? {};
  check('get_call_result: completed with outcome, summary, follow-ups, duration and cost', r.status === 'completed' && r.outcome === 'success' && !!r.summary && r.follow_up_actions?.length >= 1 && r.duration_seconds > 5 && r.estimated_cost_usd > 0,
    { status: r.status, outcome: r.outcome, duration_seconds: r.duration_seconds, ai_session_seconds: r.ai_session_seconds, text_inputs: r.text_inputs, estimated_cost_usd: r.estimated_cost_usd, transcript_entries: r.transcript?.length });

  const sctx = r.session_context ?? {};
  check('profile excluded, standing instructions and per-call context present', !sctx.has_default_profile && sctx.has_default_instructions && sctx.has_context_pack && sctx.has_conversation_context, { ...sctx });

  // ---- inbound call to 1002 (Phase 5)
  await sleep(500);
  const code = await ua.call('1002');
  check('inbound: dialling 1002 is answered by the bridge', code === 200, `SIP ${code}`);
  if (code === 200) {
    const tIn = Date.now();
    const disc = await waitUntil(() => rtp().heard(1200, tIn).frames > 40, 8000);
    check('inbound: caller hears the agent open the call', !!disc);
    await quiet();
    t = Date.now();
    rtp().play(tone(400, 1000));
    const e2 = await waitUntil(() => rtp().heard(400, t + 1000).frames >= 30, 7000);
    check('inbound: bidirectional audio', !!e2);
    const lc = await tool('list_calls', { limit: 5 });
    const inbound = lc.data?.calls?.find((c: any) => c.direction === 'inbound' && c.status === 'answered');
    check('inbound call is visible via list_calls', !!inbound, inbound);
    if (inbound) {
      // ARI can deliver BYE before the MCP tool returns.
      const bye = ua.waitFor('ended', 6000).catch(() => undefined);
      const result = await tool('hang_up', { call_id: inbound.call_id });
      const end2 = await bye;
      check('hang_up (MCP) terminates the inbound call', !result.isError && end2 === 'remote-bye', String(end2));
      await sleep(600);
      const r2 = (await tool('get_call_result', { call_id: inbound.call_id })).data ?? {};
      check('inbound result recorded, standing profile excluded from inbound calls', r2.status === 'completed' && r2.direction === 'inbound' && r2.session_context?.has_default_profile === false, { status: r2.status, end_reason: r2.end_reason, transcript_entries: r2.transcript?.length });
    }
  }

  // The disposable CI dialplan reserves 3199 for direct voicemail.
  if (env.VOICEMAIL_EXTENSION === '3199') {
    const code = await ua.call('3199');
    check('voicemail extension answers', code === 200);
    if (code === 200) {
      const start = Date.now();
      const beep = await waitUntil(() => {
        const heard = rtp().heard(1000, start);
        return heard.frames >= 15 && heard.first;
      }, 8000);
      check('caller hears the voicemail greeting followed by a beep', !!beep && rtp().heard(1200, start, beep).frames > 40);
      const list = (await tool('list_calls', { limit: 5 })).data;
      const id = list?.calls?.find((c: any) => c.direction === 'inbound' && c.status === 'answered')?.call_id;
      await sleep(350);
      rtp().play(tone(400, 900));
      await sleep(1100);
      await ua.hangup();
      const saved = id && await waitUntil(async () => {
        const result = (await tool('get_call_result', { call_id: id })).data;
        return result?.status === 'completed' && result;
      }, 6000);
      check('voicemail saves the caller message after hangup', saved?.outcome === 'voicemail' &&
        saved.transcript?.some((entry: any) => entry.role === 'caller' && entry.text.includes('400 Hz')));
    }
  }

  // ---- busy
  await sleep(500);
  ua.answerMode = { delayMs: 0, reject: 486 };
  const mb = await tool('make_call', { destination: '1003', objective: 'busy test', confirm: true });
  const busy = await waitUntil(async () => { const s = await tool('get_call_status', { call_id: mb.data?.call_id }); return ['busy', 'failed', 'no_answer'].includes(s.data?.status) ? s.data : undefined; }, 10000);
  check('busy callee is reported as "busy"', busy?.status === 'busy', busy);

  const failed = results.filter((x) => !x.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed. Outbound call: ${callId}`);
  process.exitCode = failed.length ? 1 : 0;
}

main().finally(async () => { await client?.close(); }).catch((e) => { console.error(e); process.exitCode = 1; });
