// Phase 3: authenticated Streamable HTTP MCP server so Grok Bot can drive calls.
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { config, log, maxTimerSeconds, outboundHandoffDefault, realWorldEnabled, transfersEnabled } from './config.ts';
import type { CallManager } from './calls.ts';
import { callbackSchema, listCallbacks } from './callbacks.ts';
import { MENU_LABEL } from './answer-detector.ts';
import { readOperatorRules } from './operator.ts';
import { maintenanceLocked } from './maintenance.ts';
import type { Ari } from './ari.ts';
import { activeMcpClient, authenticateMcpClient, bootstrapMcpClient, onMcpRevocation, readAgentLimits, type McpScope } from './access-store.ts';

const ok = (data: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] });
const fail = (e: unknown) => ({ isError: true, content: [{ type: 'text' as const, text: `Error: ${(e as Error).message ?? String(e)}` }] });
function buildServer(calls: CallManager, ari: Ari, disconnected: AbortSignal, allowed: (scope: McpScope) => boolean, active: () => boolean, agentId?: string): McpServer {
  const limits = readAgentLimits(config.dataDir,agentId);
  const eventWait = Math.min(config.waitMaxSec, limits.waitSeconds ?? config.waitMaxSec);
  const defaultWait = Math.min(config.waitDefaultSec,eventWait);
  const maxContext = Math.min(config.maxPackChars,limits.contextChars ?? config.maxPackChars);
  const wrap = <A>(fn: (a: A, signal?: AbortSignal) => Promise<unknown> | unknown) => async (a: A, extra?: { signal: AbortSignal }) => {
    try {
      if (!active()) throw new Error('Client access was revoked.');
      const value = await fn(a, extra?.signal);
      if (!active()) throw new Error('Client access was revoked.');
      return ok(value);
    } catch (error) { return fail(error); }
  };

  const readOperator = allowed('operator:read');
  const readTranscript = allowed('calls:transcript');
  const readEvents = async (args: Parameters<CallManager['waitForEvents']>[0]) => {
    const result = await calls.waitForEvents(args);
    return {
      ...result,
      pending_questions: readOperator ? result.pending_questions : [],
      events: result.events.filter(event => readOperator || event.type !== 'question').map(event => {
        if (readTranscript) return event;
        const { message, summary, ...publicEvent } = event;
        return publicEvent;
      }),
    };
  };
  const s = new McpServer({ name: 'mcp-voice-calls', version: '0.2.0-beta.1' });
  const handoffDescriptions = {
    warm: `"warm" briefs ${config.ownerName} privately, connects them and leaves.`,
    cold: '"cold" connects them as soon as they answer, with no brief.',
    monitored: '"monitored" gives a private brief and then stays silent on the line, transcribing.',
  };
  const allowedHandoffs = config.handoffAllowedModes.map(mode => handoffDescriptions[mode]).join(' ');
  const humanHandoffs = config.handoffAllowedModes.filter(mode => mode !== 'monitored');

  if (allowed('calls:place')) s.registerTool('make_call', {
    title: 'Place a phone call with the Grok voice agent',
    description: `Dial a destination and let the Grok voice agent hold the conversation. ONLY local test extensions in the allowlist (${config.allowedExtensions.join(', ')}) can be called; real-world numbers are ${realWorldEnabled() ? `ENABLED subject to gateway country rules: pass the number in full E.164 with a leading + (e.g. +14155550123), still only with confirm=true; malformed and premium-rate numbers are refused` : 'disabled'}. Get explicit user approval for this specific call first, then pass confirm=true. Returns a call_id. Then loop wait_for_question(call_id, since_seq) to receive the agent's questions within ~100 ms and answer_question immediately.`,
    inputSchema: {
      destination: z.string().describe('Local extension ("1001") or, real-world numbers in full E.164 with a leading +, e.g. "+14155550123"'),
      objective: z.string().describe('What the call should achieve'),
      language: z.string().optional().describe('Preferred spoken language for this call, e.g. fr or pt-BR. Subject to the configured language policy.'),
      profile_id: z.string().optional().describe('Use an authorised speaking profile. Omit to use the selected line or shared profile.'),
      greeting_id: z.string().optional().describe('Use this saved outbound greeting in the selected language.'),
      instructions: z.string().optional().describe('How the voice agent should behave / what it may say'),
      conversation_context: z.string().optional().describe('Background facts the voice agent may use'),
      callee_is_owner: z.boolean().optional().describe('true ONLY when the person being called is the owner themselves. Default false: the voice agent then shares no personal information about the owner beyond what the objective explicitly requires.'),
      contact: z.string().optional().describe('APPROVED contact details the voice agent may give when explicitly asked, e.g. "Phone: +1...; Email: ...; Surname: ...". She gives one item at a time, only on request, with no ask_operator round trip. Needed for bookings. Include only what you are happy to share with this callee.'),
      context_pack: z.string().optional().describe('PRIVATE reference for THIS call, loaded into the voice session from the start. Include ONLY what the objective needs (minimum necessary: e.g. just the one fact or time slot, not a full calendar or message). The agent is told never to recite it, but anything you put here can leak, so keep it minimal. Up to ~200k chars.'),
      callback: callbackSchema.optional().describe('Only with explicit authorisation, allow this exact number to call back about the task. Supply minimum permitted context and a distinctive phrase to check before resuming.'),
      maximum_duration: z.number().int().min(0).max(maxTimerSeconds).optional()
        .describe(`Seconds; omit to use the gateway default or ${config.defaultCallSeconds} seconds. Use 0 to request no per-call limit. Installation and gateway limits still apply.`),
      outbound_voicemail: z.object({
        name: z.string().trim().min(1).max(64),
        reason: z.string().trim().min(1).max(180),
        callback_number: z.string().optional(),
      }).optional().describe('Opt in to leaving an approved name and brief reason after a confirmed recording cue. Enable a callback task. Omit callback_number to use the selected line’s number.'),
      handoff: z.enum(['off', ...config.handoffAllowedModes]).optional().describe(transfersEnabled()
        ? `How the voice agent may put the call through to ${config.ownerName} (extension ${config.handoffTarget}). Default "${outboundHandoffDefault()}". "off" disables handoff for the voice agent. ${allowedHandoffs} If the owner doesn't answer, the agent takes a message.`
        : 'Transfers are disabled. Omit this argument or use "off".'),
      handoff_on_human: (humanHandoffs.length ? z.enum(humanHandoffs) : z.never()).optional()
        .describe('Ring the owner once only after a likely person answers. Use warm for a private brief or cold to connect directly.'),
      menu_choices: z.array(z.string().trim().regex(MENU_LABEL)).min(1).max(3).optional()
        .describe('With handoff_on_human, navigate announced department or language labels in order, e.g. ["English", "reservations"]. Never use for payments, confirmations or account credentials.'),
      confirm: z.boolean().describe('Must be true, and only after the user approved this call'),
    },
  }, wrap(async (a: any) => {
    const voicemail = a.outbound_voicemail;
    const r = await calls.makeCall({ destination: a.destination, objective: a.objective, language: a.language, greetingId: a.greeting_id, instructions: a.instructions, conversationContext: a.conversation_context, contextPack: a.context_pack, contact: a.contact, calleeIsOwner: a.callee_is_owner, handoff: a.handoff, maxDurationSec: a.maximum_duration, callback: a.callback, confirm: a.confirm,
      outboundVoicemail: voicemail && { name: voicemail.name, reason: voicemail.reason, callbackNumber: voicemail.callback_number },
      handoffOnHuman: a.handoff_on_human, menuChoices: a.menu_choices,
      profileId: a.profile_id, agentId,
    });
    return { call_id: r.id, callback_task_id: r.callbackTaskId, status: r.status, gateway: r.gateway, gateway_reason: r.gatewayReason, carrier_rate: r.carrierRate && { currency: r.carrierRate.currency, prefix: r.carrierRate.prefix, per_minute: r.carrierRate.perMinute }, mode: r.mode, language: r.language, handoff_mode: r.handoffMode, handoff_on_human: r.humanHandoffMode, note: r.mode === 'mock' ? 'GROK_MODE=mock: the voice is the local mock, not Grok.' : undefined };
  }));

  if (allowed('callbacks:read')) s.registerTool('list_callbacks', {
    title: 'List return-call tasks',
    description: 'Task IDs, numbers, states and return-call deadlines. Times are Unix milliseconds. Excludes private task details.',
    inputSchema: {},
  }, wrap(() => ({ callbacks: listCallbacks() })));

  if (allowed('callbacks:write')) s.registerTool('close_callback', {
    title: 'Close a return-call task',
    description: 'With owner approval, mark a task completed or cancelled. This stops any active AI call using the task.',
    inputSchema: { task_id: z.string(), status: z.enum(['completed', 'cancelled']) },
  }, wrap((a: any) => {
    calls.closeCallback(a.task_id, a.status);
    return { task_id: a.task_id, status: a.status };
  }));

  if (allowed('calls:read')) s.registerTool('get_call_status', {
    title: 'Get call status',
    description: 'Status of a call: queued, ringing, answered, completed, failed, busy, no_answer or rejected (screened gateway call), plus timing, end_reason, screened_count and pending operator questions.',
    inputSchema: { call_id: z.string() },
  }, wrap((a: any) => {
    const r = calls.get(a.call_id);
    if (!r) throw new Error(`Unknown call ${a.call_id}`);
    return { call_id: r.id, status: r.status, gateway: r.gateway, gateway_reason: r.gatewayReason, direction: r.direction, remote_party: r.remoteParty, created_at: r.createdAt, ringing_at: r.ringingAt, answered_at: r.answeredAt, ended_at: r.endedAt, end_reason: r.endReason, screened_count: r.screenedCount, handoff_mode: r.handoffMode, handoff_on_human: r.humanHandoffMode, handoff: readTranscript ? r.handoff : r.handoff && { mode: r.handoff.mode, state: r.handoff.state },
      outbound_voicemail: readTranscript ? r.outboundVoicemail : undefined,
      pending_questions: readOperator ? calls.pendingQuestions(r.id).map((q) => ({ question_id: q.id, question: q.question, urgency: q.urgency })) : [] };
  }));

  if (allowed('calls:transcript')) s.registerTool('get_call_transcript', {
    title: 'Get call transcript',
    description: 'Transcript so far (works during and after the call). Roles: assistant (AI), caller (other party), operator, dtmf_in, dtmf_out, event.',
    inputSchema: { call_id: z.string(), since_index: z.number().int().optional().describe('Only entries from this index on') },
  }, wrap((a: any) => {
    const r = calls.get(a.call_id);
    if (!r) throw new Error(`Unknown call ${a.call_id}`);
    const from = a.since_index ?? 0;
    return { call_id: r.id, status: r.status, next_index: r.transcript.length, entries: r.transcript.slice(from) };
  }));

  if (allowed('calls:control')) s.registerTool('update_call_context', {
    title: 'Steer an active call',
    description: 'Give the voice agent new instructions or facts mid-call. Send only what it needs for this call (minimal), nothing more. mode "session" rewrites its system prompt (session.update), "inject" adds a tagged [OPERATOR MESSAGE] to the conversation, "both" (default) does both. respond_now (default true) makes the agent speak it right away, after finishing its current sentence.',
    inputSchema: {
      call_id: z.string(),
      instructions: z.string().optional(),
      additional_context: z.string().optional(),
      language: z.string().optional().describe('Switch this call to a permitted language, e.g. es.'),
      greeting_id: z.string().optional().describe('Choose a saved greeting before the voice session starts.'),
      mode: z.enum(['session', 'inject', 'both']).optional(),
      respond_now: z.boolean().optional(),
    },
  }, wrap((a: any) => {
    const additional = (a.instructions?.length ?? 0) + (a.additional_context?.length ?? 0);
    if (additional && limits.contextChars !== undefined) {
      const record = calls.get(a.call_id);
      const existing = (record?.contextPack?.length ?? 0) + (record?.conversationContext?.length ?? 0) +
        (record?.liveUpdates.reduce((length,text)=>length + text.length,0) ?? 0);
      if (existing + additional > maxContext) throw new Error(`Context too large (max ${maxContext} characters per call).`);
    }
    const r = calls.updateContext(a.call_id, { instructions: a.instructions, additionalContext: a.additional_context, language: a.language, greetingId: a.greeting_id, mode: a.mode, respondNow: a.respond_now });
    return { call_id: r.id, status: r.status, live_updates: r.liveUpdates.length };
  }));

  if (transfersEnabled()) {
    if (allowed('calls:control')) s.registerTool('handoff_call', {
      title: `Put an active call through to ${config.ownerName}`,
      description: `Put an answered call through to ${config.ownerName}'s phone now, only when they ask for it. The agent asks the other party to hold. ${allowedHandoffs} Omit mode to use the call's mode if allowed. Follow progress on wait_for_call_event. If unanswered, the agent takes a message and sends a handoff_unanswered webhook.`,
      inputSchema: {
        call_id: z.string(),
        mode: z.enum(config.handoffAllowedModes).optional(),
        brief: z.string().optional().describe(`One or two sentences for the voice agent to brief ${config.ownerName}`),
      },
    }, wrap(async (a: any) => { const h = await calls.handoff(a.call_id, { mode: a.mode, brief: a.brief }); return { call_id: a.call_id, handoff: h }; }));
  }

  if (allowed('calls:control') && config.liveListen && config.handoffTarget) s.registerTool('listen_call', {
    title: 'Invite the owner to listen on mute',
    description: 'Ring the configured private phone once for an answered call, only after the owner explicitly asks to listen to that call. The owner starts muted and the voice conversation continues.',
    inputSchema: { call_id: z.string(), confirm: z.boolean().describe('Must be true after the owner asks to listen to this specific call.') },
  }, wrap(async (a: any) => ({ call_id: a.call_id, status: await calls.listen(a.call_id, a.confirm, agentId) })));

  if (allowed('calls:control')) s.registerTool('send_dtmf', {
    title: 'Press keypad keys on the call',
    description: 'Send DTMF digits (0-9, *, #) on an answered call, e.g. to navigate a phone menu.',
    inputSchema: { call_id: z.string(), digits: z.string() },
  }, wrap(async (a: any) => { await calls.sendDtmf(a.call_id, a.digits, 'operator'); return { call_id: a.call_id, sent: a.digits }; }));

  if (allowed('calls:control')) s.registerTool('say', {
    title: 'Make the voice agent say exact words',
    description: `Make the voice agent speak exactly the given text on an answered call, word for word (text-to-speech of the literal string, no model rewrite). Use when wording matters (a number, a name, a confirmation, a correction); for steering her behaviour use update_call_context instead. By default she finishes what she is saying first; interrupt=true cuts her off at once. The line is recorded in the transcript as an operator entry. Not available while a handoff to ${config.ownerName} is in progress.`,
    inputSchema: {
      call_id: z.string(),
      text: z.string().describe('Exact words to speak, max 1000 characters'),
      interrupt: z.boolean().optional().describe('Cut off whatever she is saying right now and speak this instead. Default false: wait until she has finished.'),
      interruptible: z.boolean().optional().describe('Whether the other party may talk over this line. Default true; false drops their audio until the line has finished.'),
    },
  }, wrap(async (a: any) => { const r = await calls.say(a.call_id, a.text, { interrupt: a.interrupt, interruptible: a.interruptible }); return { call_id: a.call_id, said: a.text.trim(), interrupted: r.interrupted }; }));

  if (allowed('calls:control')) s.registerTool('hang_up', {
    title: 'Hang up a call',
    description: 'Terminate an active (or still ringing) call.',
    inputSchema: { call_id: z.string() },
  }, wrap(async (a: any) => { const r = await calls.hangUp(a.call_id); return { call_id: r.id, status: 'hanging_up' }; }));

  if (allowed('calls:transcript')) s.registerTool('get_call_result', {
    title: 'Get call result',
    description: 'Outcome, summary, transcript, caller details for voicemail, duration, separate AI and carrier cost estimates and follow-up actions.',
    inputSchema: { call_id: z.string() },
  }, wrap((a: any) => calls.result(a.call_id)));

  if (allowed('operator:read')) s.registerTool('get_pending_questions', {
    title: 'Questions from the voice agent',
    description: 'Snapshot (no waiting; prefer wait_for_question). Questions the voice agent asked the operator (via its ask_operator function) that still need an answer. Answer them with answer_question.',
    inputSchema: { call_id: z.string().optional() },
  }, wrap((a: any) => { const rules = readOperatorRules(); return { questions: calls.pendingQuestions(a.call_id).map((q) => calls.serveQuestion(q, rules)) }; }));

  if (allowed('operator:reply')) s.registerTool('answer_question', {
    title: 'Answer the voice agent',
    description: 'Answer a pending ask_operator question. The answer text is spoken to the other person as given, with nothing added, so answer ONLY what was asked, as minimally as possible (e.g. just the balance figure, not the whole SMS or message; just the time slot, not the calendar). No extra personal details.',
    inputSchema: { question_id: z.string(), answer: z.string() },
  }, wrap((a: any) => { const q = calls.answerQuestion(a.question_id, a.answer); return { question_id: q.id, call_id: q.callId, status: q.status }; }));

  const waitArgs = {
    call_id: z.string().optional().describe('Limit to one call; omit to watch all calls'),
    since_seq: z.number().int().optional().describe('next_seq from the previous response; passing it makes the loop gap-free'),
    timeout_s: z.number().optional().describe(`Seconds to wait, default ${defaultWait}, max ${eventWait}. Keep it under your MCP client timeout.`),
  };
  const toMs = (t?: number) => Math.round(Math.min(Math.max(t ?? defaultWait, 0.1), eventWait) * 1000);

  if (allowed('operator:read')) s.registerTool('wait_for_question', {
    title: 'Long-poll for a question from the voice agent',
    description: 'Blocks until the voice agent queues an ask_operator question (returned within ~100 ms of being asked), or the call is answered / ends, or timeout_s passes (then timed_out=true). Returns immediately if a question is already pending. Loop: call again with since_seq=next_seq. Answer each question at once with answer_question.',
    inputSchema: { ...waitArgs, ignore_question_ids: z.array(z.string()).optional().describe('Pending questions you already handled or decided to skip') },
  }, wrap((a: any, signal) => readEvents({ signal: signal ? AbortSignal.any([disconnected, signal]) : disconnected, callId: a.call_id, sinceSeq: a.since_seq, timeoutMs: toMs(a.timeout_s), wake: 'question', ignoreQuestionIds: a.ignore_question_ids })));

  if (allowed('calls:read')) s.registerTool('wait_for_call_event', {
    title: 'Long-poll for any call event',
    description: 'Like wait_for_question but wakes on EVERY event: status changes (ringing, answered), questions, handoff progress (type "handoff": ringing, briefing, connected, failed, unanswered_message with the message taken), and the call ending (status completed/failed/busy/no_answer, with end_reason). Use it to wait for the call to end. wait_for_question also wakes on handoff failed / unanswered_message.',
    inputSchema: waitArgs,
  }, wrap((a: any, signal) => readEvents({ signal: signal ? AbortSignal.any([disconnected, signal]) : disconnected, callId: a.call_id, sinceSeq: a.since_seq, timeoutMs: toMs(a.timeout_s), wake: 'any' })));

  if (allowed('calls:context')) s.registerTool('get_call_context', {
    title: 'Call context (same payload as the call-start webhook)',
    description: 'call_id, direction, caller (inbound) / callee (outbound), objective, instructions, context_pack, started_at. Questions only carry call_id and operator_rules, so fetch this when you need the call background.',
    inputSchema: { call_id: z.string() },
  }, wrap((a: any) => { const r = calls.get(a.call_id); if (!r) throw new Error(`Unknown call ${a.call_id}`); return calls.callContext(r); }));

  if (allowed('system:write')) s.registerTool('set_default_context', {
    title: 'Set owner profile and global instructions',
    description: `Profile is only sent on outbound calls marked callee_is_owner=true. Instructions apply to agent conversations, excluding voicemail. Keep them free of private data. Omit both fields to read the current values. append=true adds to the existing text instead of replacing it.`,
    inputSchema: { profile: z.string().optional(), instructions: z.string().optional(), append: z.boolean().optional() },
  }, wrap((a: any) => (a.profile === undefined && a.instructions === undefined ? calls.defaults : calls.setDefaultContext(a))));

  if (allowed('system:read')) s.registerTool('get_base_prompt', {
    title: 'Read the base prompt',
    description: 'The agent\'s persona and rules (editable Markdown, read fresh for each agent conversation, excluding voicemail). Placeholders: {{AGENT_NAME}} {{OWNER}} {{NOW}} {{TZ}}, blocks {{#outbound}}..{{/outbound}} {{#inbound}} {{#disclosure_on}} {{#disclosure_off}}, and the code-filled sections {{CALL}} {{INSTRUCTIONS}} {{PROFILE}} {{CALLEE_RULE}} {{CONTEXT}} {{CONTACT}} {{PACK}} {{LIVE_UPDATES}}.',
    inputSchema: {},
  }, wrap(() => calls.getBasePrompt()));

  if (allowed('system:write')) s.registerTool('set_base_prompt', {
    title: 'Replace the base prompt',
    description: 'Store the base prompt in SQLite. This takes precedence over future file edits. Applies from the next call, no restart. Keep the {{...}} placeholders so call context still lands where you want it (any dropped section is appended at the end). reset=true restores the built-in default.',
    inputSchema: { text: z.string().optional(), reset: z.boolean().optional() },
  }, wrap((a: any) => calls.setBasePrompt(a.text, a.reset)));

  if (allowed('calls:read')) s.registerTool('list_calls', {
    title: 'List recent calls',
    description: 'Recent calls, newest first, inbound and outbound. Includes screened (rejected) gateway calls that were never answered.',
    inputSchema: { limit: z.number().int().optional() },
  }, wrap((a: any) => ({ calls: calls.list(a.limit ?? 20).map((r) => ({ call_id: r.id, direction: r.direction, remote_party: r.remoteParty, status: r.status, outcome: r.outcome, created_at: r.createdAt, ended_at: r.endedAt, end_reason: r.endReason, screened_count: r.screenedCount })) })));

  if (allowed('system:write')) s.registerTool('set_inbound_context', {
    title: 'Set context for inbound calls',
    description: 'Standing instructions and context for calls the agent answers from an extension or gateway. Omit both to read the current values.',
    inputSchema: { instructions: z.string().optional(), context: z.string().optional() },
  }, wrap((a: any) => (a.instructions === undefined && a.context === undefined ? calls.inbound : calls.setInboundContext(a))));

  if (allowed('system:read')) s.registerTool('get_system_status', {
    title: 'Telephony system status',
    description: 'Health of Asterisk/ARI, voice mode (mock or live), allowlist, real-world dialling flag and active calls.',
    inputSchema: {},
  }, wrap(async () => {
    let ext1001: unknown = 'unknown';
    const primary = config.system?.extensions.find(e=>e.number === '1001');
    if (!config.system || primary) {
      try { ext1001 = (await ari.endpoint('PJSIP', primary?.providerId ? primary.id : '1001')).state; } catch { /* unavailable */ }
    }
    const channels = await ari.req('GET', '/channels').catch(() => undefined);
    return {
      e2e_isolated: process.env.E2E_ISOLATED === 'true' && config.mode === 'mock'
        && config.mockUrl === 'ws://127.0.0.1:8091/v1/realtime'
        && !config.system && !config.callWebhookUrl && !config.androidGwEnabled && !config.realWorldDialling
        && config.handoffDefaultMode === 'off' && config.handoffInboundMode === 'off',
      ari_connected: ari.connected, voice_mode: config.mode, model: config.model, live_key_present: !!config.xaiKey, agent_name: config.agentName, disclosure_greeting: config.disclosureGreeting,
      allowed_extensions: config.allowedExtensions, real_world_dialling: realWorldEnabled(), real_world_gate: 'make_call confirm=true; E.164 only; premium ranges and gateway country rules enforced', extension_1001_state: ext1001,
      extensions: config.system?.extensions.map(e=>({ number:e.number, name:e.name })),
      maintenance_locked: maintenanceLocked(),
      maintenance_idle: calls.idleForUpdate() && ari.connected && Array.isArray(channels) && channels.length === 0,
      active_calls: calls.activeCount(), pending_questions: calls.pendingQuestions().length, event_seq: calls.eventSeq, server_time: new Date().toISOString(), default_context_chars: calls.defaults.profile.length + calls.defaults.instructions.length,
    };
  }));

  return s;
}

export function startMcp(calls: CallManager, ari: Ari): http.Server {
  const dir = config.dataDir;
  bootstrapMcpClient(dir, config.mcpToken);
  const server = http.createServer(async (req, res) => {
    const pathname = req.url?.split('?', 1)[0];
    if (pathname === '/healthz') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, ari: ari.connected })); return; }
    if (pathname !== '/mcp') { res.writeHead(404); res.end(); return; }
    const unauthorized = () => {
      res.writeHead(401, { 'content-type': 'application/json', 'www-authenticate': 'Bearer' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
    };
    let client: ReturnType<typeof authenticateMcpClient>;
    try { client = authenticateMcpClient(dir, req.headers.authorization); }
    catch { return unauthorized(); }
    if (!client) return unauthorized();
    const clientId = client.id;
    const active = () => {
      try { return activeMcpClient(dir, clientId); }
      catch { return false; }
    };
    if (req.method !== 'POST') { res.writeHead(405, { allow: 'POST' }); res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed (stateless server: POST only)' }, id: null })); return; }
    let body = '';
    let bytes = 0;
    req.setEncoding('utf8');
    try {
      for await (const chunk of req) {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 1_000_000) { res.writeHead(413); res.end(); return; }
        body += chunk;
      }
    } catch {
      // A client may disconnect mid-upload. Keep serving other calls.
      res.destroy();
      return;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(body); } catch { res.writeHead(400); res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null })); return; }
    // Stateless: new server + transport per request (state lives in CallManager).
    if (!active()) return unauthorized();
    const disconnected = new AbortController();
    let mcp: McpServer;
    try {
      mcp = buildServer(calls, ari, disconnected.signal, scope => client.scopes.includes(scope), active, client.agentId);
    } catch {
      res.writeHead(500);
      res.end();
      return;
    }
    const stopWatching = onMcpRevocation(dir, clientId, () => {
      disconnected.abort();
      res.destroy();
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      stopWatching();
      disconnected.abort();
      void transport.close();
      void mcp.close();
    });
    try {
      await mcp.connect(transport);
      await transport.handleRequest(req, res, parsed);
    } catch {
      log('mcp', 'Unable to process MCP request.');
      if (!res.headersSent) { res.writeHead(500); res.end(); }
    }
  });
  server.requestTimeout = 30_000; server.keepAliveTimeout = 65_000; // cap request uploads only, allow long-poll responses; single JSON response (no SSE) so proxies never buffer
  server.listen(config.mcpPort, config.mcpHost, () => log('mcp', `MCP (Streamable HTTP) on ${config.mcpHost}:${config.mcpPort}/mcp - bearer auth required`));
  return server;
}
