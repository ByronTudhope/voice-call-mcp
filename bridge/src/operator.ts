// Operator-facing extras: the editable operator rules and the optional call-start / missed-call / handoff / call-ended webhooks.
import crypto from 'node:crypto';
import { editable } from './store.ts';
import { config, log } from './config.ts';

export const DEFAULT_OPERATOR_RULES = 'Be brief: answer in as few words as possible.';

/** Read fresh on every call (no caching) so edits apply immediately. Falls back to the built-in line. */
export function readOperatorRules(): string {
  try {
    const t = editable('rules')?.text.trim();
    if (t) return t;
    log('operator', `WARNING: ${config.operatorRulesFile} is empty; using built-in rule`);
  } catch (e: any) {
    log('operator', `WARNING: cannot read operator rules file (${e.code ?? e.message}); using built-in rule`);
  }
  return DEFAULT_OPERATOR_RULES;
}

export interface CallContextPayload {
  call_id: string; direction: 'inbound' | 'outbound';
  caller: string | null;   // inbound: number/extension of the caller
  callee: string | null;   // outbound: who is being dialled
  caller_known: boolean | null; caller_trusted?: boolean | null; caller_name: string | null; caller_is_owner: boolean | null; // null for outbound calls
  objective: string; instructions: string; context_pack: string; started_at: string;
}

export interface MissedCallScreenedPayload {
  type: 'missed_call_screened';
  source: 'landline' | 'cellular';
  call_id: string;
  direction: 'inbound';
  status: 'rejected';
  caller: string;          // full +E.164, or "withheld number"
  time: string;            // owner timezone, human-readable
  timezone: string;
  reason: 'screened_unknown_caller';
  count: number;
  started_at: string;      // ISO
}

/** the agent tried to hand an active call to the owner and they did not answer; she took a message (or the call ended). */
export interface HandoffUnansweredPayload {
  type: 'handoff_unanswered';
  call_id: string;
  direction: 'inbound' | 'outbound';
  remote_party: string;    // number/extension of the other party (full)
  remote_name: string | null;
  objective: string;
  handoff_mode: string;    // warm | cold | monitored
  callback_task_id?: string;
  reason: string;          // why the handoff failed: no_answer, busy, unavailable, owner_hung_up, ...
  message: { from: string; message: string; callback_number: string | null } | null; // null = no message taken
  summary: string | null;  // the agent's end_call summary, when the call has ended
  time: string;            // owner timezone, human-readable
  timezone: string;
  started_at: string;      // ISO
  instruction: string;
}

/** A call has ended (any direction, answered or not). Sent once per call, after the final status is known.
 *  Opt-in (CALL_ENDED_WEBHOOK) because it carries the full transcript. Screened gateway calls never reach this
 *  event: they are covered by missed_call_screened. */
export interface CallEndedPayload {
  type: 'call_ended';
  call_id: string;
  direction: 'inbound' | 'outbound';
  remote_party: string;    // number/extension of the other party (full)
  remote_name: string | null;
  objective: string;
  status: string;          // completed | failed | busy | no_answer | rejected
  outcome: string;         // the agent's end_call outcome, else derived from status
  end_reason: string | null;
  summary: string | null;  // the agent's end_call summary, when given
  follow_up_actions: string[];
  duration_seconds: number; // answered -> ended; 0 if never answered
  transcript: { t: string; role: string; text: string }[];
  time: string;            // owner timezone, human-readable (end time)
  timezone: string;
  started_at: string;      // ISO
  answered_at: string | null;
  ended_at: string;        // ISO
}

/** Owner-local time for webhook/operator messages (OWNER_TIMEZONE, default UTC). */
export function formatOwnerTime(d: Date = new Date()): string {
  return d.toLocaleString('en-GB', { timeZone: config.timezone, dateStyle: 'full', timeStyle: 'short' });
}

interface VoicemailPayload {
  type: 'voicemail';
  call_id: string;
  remote_party: string;
  remote_name: string | null;
  ended_at: string;
}

type WebhookPayload = VoicemailPayload | CallContextPayload | MissedCallScreenedPayload | HandoffUnansweredPayload | CallEndedPayload;

function webhookLabel(payload: WebhookPayload): string {
  return 'type' in payload ? `${payload.type} webhook` : 'call-start webhook';
}

// Resolve exactly one recipient for this gateway. Never fall back to a
// different URL or reuse the global secret for a managed assistant.
export function webhookFor(gateway?:string) {
  const system = config.system;
  if (!system) return { url:config.callWebhookUrl, secret:config.callWebhookSecret,
    auth:process.env.CALL_WEBHOOK_AUTH || 'hmac', transcript:config.callEndedWebhook };
  const line = system.gateways.find(g=>g.id === gateway);
  if (gateway && !line?.notifications) return;
  const id = line?.assistantId || system.policy.assistantId;
  return system.assistants.find(a=>a.id === id);
}

/** Fire-and-forget POST. Never awaited by callers, short timeout, failures logged without URL or secret. */
function fireWebhook(payload: WebhookPayload, gateway?:string): void {
  const recipient = webhookFor(gateway);
  if (!recipient?.url) return;
  const { url, secret, auth } = recipient;
  const body = JSON.stringify(payload);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (secret) {
    if (auth === 'bearer') headers['authorization'] = 'Bearer ' + secret;
    else headers['x-hub-signature-256'] = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
  }
  const t0 = Date.now();
  const label = webhookLabel(payload);
  fetch(url, { method: 'POST', redirect: 'error', headers, body, signal: AbortSignal.timeout(config.callWebhookTimeoutMs) })
    .then((r) => log('webhook', `${payload.call_id} ${label} -> HTTP ${r.status} in ${Date.now() - t0}ms`))
    .catch((e: any) => log('webhook', `${payload.call_id} ${label} failed after ${Date.now() - t0}ms: ${e.name === 'TimeoutError' ? 'timeout' : (e.cause?.code ?? e.name ?? 'error')}`));
}

export function fireCallWebhook(payload: CallContextPayload, gateway?:string): void {
  fireWebhook(payload,gateway);
}

export function fireMissedCallWebhook(payload: MissedCallScreenedPayload, gateway?:string): void {
  fireWebhook(payload,gateway);
}

export function fireHandoffUnansweredWebhook(payload: HandoffUnansweredPayload, gateway?:string): void {
  fireWebhook(payload,gateway);
}

export function fireVoicemailWebhook(payload: VoicemailPayload, gateway?:string): void {
  fireWebhook(payload,gateway);
}

export function fireCallEndedWebhook(payload: CallEndedPayload, gateway?:string): void {
  if (!webhookFor(gateway)?.transcript) return;
  fireWebhook(payload,gateway);
}
