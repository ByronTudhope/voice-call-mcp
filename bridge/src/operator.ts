// Operator-facing extras: the editable operator rules and the optional call-start / missed-call / handoff / call-ended webhooks.
import crypto from 'node:crypto';
import { editable, transaction } from './store.ts';
import { config, log } from './config.ts';
import { recordDelivery } from './history-schema.ts';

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

/** Final status, sent once for a subscribed recipient. Screened calls have a separate event. */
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
  transcript?: { t: string; role: string; text: string }[];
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

type WebhookEvent = 'call_started' | 'missed_call_screened' | 'handoff_unanswered' | 'call_ended' | 'voicemail';
type Recipient = {
  id: string; url: string; secret: string; auth: string; transcript: boolean;
  events?: WebhookEvent[]; timeoutSeconds?: number;
};

// A line can suppress events or assign a recipient before the call profile.
// A missing or incomplete selection must never send to another connection.
export function webhookFor(gateway?: string, profileRecipientId?: string): Recipient | undefined {
  const system = config.system;
  if (!system) return {
    id: 'legacy-webhook', url: config.callWebhookUrl, secret: config.callWebhookSecret,
    auth: process.env.CALL_WEBHOOK_AUTH || 'hmac', transcript: config.callEndedWebhook,
  };
  const line = system.gateways.find(g => g.id === gateway);
  if (gateway && !line?.notifications) return;
  const id = line?.assistantId || profileRecipientId || system.policy.assistantId;
  return system.assistants.find(agent => agent.id === id);
}

function subscribed(recipient: Recipient, event: WebhookEvent): boolean {
  if (!recipient.url || (recipient.auth !== 'none' && !recipient.secret && recipient.events !== undefined)) return false;
  if (recipient.events) return recipient.events.includes(event);
  // Existing installations use the old call-ended opt-in to select full
  // results in place of the voicemail-only notice.
  if (event === 'call_ended') return recipient.transcript;
  if (event === 'voicemail') return !recipient.transcript;
  return true;
}

export function webhookWants(gateway: string | undefined, event: WebhookEvent, profileRecipientId?: string): boolean {
  const recipient = webhookFor(gateway, profileRecipientId);
  return !!recipient && subscribed(recipient, event);
}

/** Delivery must never hold up the call or forward credentials across a redirect. */
function fireWebhook(payload: WebhookPayload, gateway?: string, profileRecipientId?: string): void {
  const recipient = webhookFor(gateway, profileRecipientId);
  const event = 'type' in payload ? payload.type : 'call_started';
  if (!recipient || !subscribed(recipient, event)) return;
  const { url, secret, auth } = recipient;
  const includedTranscript = event === 'call_ended' && recipient.transcript;
  let body: string;
  if ('type' in payload && payload.type === 'call_ended' && !includedTranscript) {
    const { transcript, ...result } = payload;
    body = JSON.stringify(result);
  } else if (!('type' in payload) && recipient.events !== undefined) {
    const { instructions, context_pack, ...start } = payload;
    body = JSON.stringify({ type: event, ...start });
  } else {
    body = JSON.stringify(payload);
  }
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (secret && auth === 'bearer') headers.authorization = 'Bearer ' + secret;
  if (secret && auth === 'hmac') {
    headers['x-hub-signature-256'] = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
  }
  const timeoutMs = recipient.timeoutSeconds ? recipient.timeoutSeconds * 1000 : config.callWebhookTimeoutMs;
  const t0 = Date.now();
  const label = event === 'call_started' ? 'call-start webhook' : event + ' webhook';
  const record = (status: 'delivered' | 'failed', httpStatus?: number) => {
    try {
      transaction(db => recordDelivery(db, {
        callId: payload.call_id, agentId: recipient.id, eventType: event, status,
        attemptedAt: new Date(t0).toISOString(), includedTranscript, httpStatus,
      }));
    } catch { log('webhook', `${payload.call_id} ${label} outcome could not be stored`); }
  };
  void fetch(url, { method: 'POST', redirect: 'error', headers, body, signal: AbortSignal.timeout(timeoutMs) })
    .then(response => {
      void response.body?.cancel().catch(() => undefined);
      record(response.ok ? 'delivered' : 'failed', response.status);
      log('webhook', `${payload.call_id} ${label} -> HTTP ${response.status} in ${Date.now() - t0}ms`);
    }, error => {
      const reason = error?.name === 'TimeoutError' ? 'timeout' : 'network error';
      record('failed');
      log('webhook', `${payload.call_id} ${label} failed after ${Date.now() - t0}ms: ${reason}`);
    });
}

export function fireCallWebhook(payload: CallContextPayload, gateway?: string, profileRecipientId?: string): void {
  fireWebhook(payload, gateway, profileRecipientId);
}

export function fireMissedCallWebhook(payload: MissedCallScreenedPayload, gateway?: string, profileRecipientId?: string): void {
  fireWebhook(payload, gateway, profileRecipientId);
}

export function fireHandoffUnansweredWebhook(payload: HandoffUnansweredPayload, gateway?: string, profileRecipientId?: string): void {
  fireWebhook(payload, gateway, profileRecipientId);
}

export function fireVoicemailWebhook(payload: VoicemailPayload, gateway?: string, profileRecipientId?: string): void {
  fireWebhook(payload, gateway, profileRecipientId);
}

export function fireCallEndedWebhook(payload: CallEndedPayload, gateway?: string, profileRecipientId?: string): void {
  fireWebhook(payload, gateway, profileRecipientId);
}
