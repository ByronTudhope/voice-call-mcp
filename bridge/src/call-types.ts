import type { CallbackPack } from './callbacks.ts';
import type { PhoneMatch } from './phone-book.ts';
import type { GatewayChoice, GatewayId } from './gateways.ts';
import type { CallerInfo } from './callers.ts';
import type { HandoffMode } from './config.ts';
import type { BaseTemplate } from './prompt.ts';
import type { MediaConn } from './media.ts';
import type { VoiceSession } from './voice-provider.ts';
import type { Greeting } from './greetings.ts';
import type { OutboundAnswer, OutboundVoicemailResult } from './outbound-voicemail.ts';

export type CallStatus = 'queued' | 'ringing' | 'answered' | 'completed' | 'failed' | 'busy' | 'no_answer' | 'rejected';
export type Role = 'assistant' | 'caller' | 'operator' | 'system' | 'dtmf_in' | 'dtmf_out' | 'event';
export interface TranscriptEntry { t: string; role: Role; text: string }
export type HandoffState = 'ringing' | 'briefing' | 'connected' | 'failed' | 'cancelled';
export interface HandoffInfo {
  mode: Exclude<HandoffMode, 'off'>;
  state: HandoffState;
  requestedBy: 'agent' | 'operator' | 'owner';
  target: string;
  brief?: string;
  requestedAt: string;
  answeredAt?: string;
  connectedAt?: string;
  failedAt?: string;
  failedReason?: string;
  monitoringEndedAt?: string;
  message?: { from: string; message: string; callback_number: string | null };
  messageSentAt?: string;   // handoff_unanswered webhook fired
}

export interface CallDecision {
  versionId?: string;
  route?: string;
  ruleId?: string;
  ruleName?: string;
  extensionId?: string;
  extensionName?: string;
  extensionNumber?: string;
  lineName?: string;
  gatewayName?: string;
  assistantId?: string;
  assistantName?: string;
  recipientId?: string;
  recipientName?: string;
  provider?: string;
  model?: string;
  voice?: string;
  language?: string;
  currency?: string;
  ringSeconds?: number;
  fallback?: string;
  maxSeconds?: number;
  contactName?: string;
  transferExtensionId?: string;
  transferNumber?: string;
  transferName?: string;
}

export interface CallRecord {
  id: string;
  direction: 'outbound' | 'inbound';
  gateway?: GatewayId;
  gatewayReason?: GatewayChoice['reason'];
  decision?: CallDecision;
  ringAttempt?: { startedAt:string; state:string; answeredAt?:string; endedAt?:string };
  carrierRate?: { currency: string; prefix: string | null; perMinute: number | null };
  destination: string;           // dialled extension/number (outbound) or 1002 (inbound)
  remoteParty: string;           // who is on the other end
  voicemail?: boolean;
  outboundVoicemail?: OutboundVoicemailResult;
  humanHandoffMode?: 'warm' | 'cold';
  language?: string;
  greetingId?: string;
  objective: string;
  instructions: string;
  conversationContext: string;
  contextPack: string;
  contact: string;
  calleeIsOwner: boolean;
  handoffMode?: HandoffMode;    // whether/how the agent may hand this call to the owner (handoff_to_owner)
  handoff?: HandoffInfo;        // the latest handoff attempt on this call
  contactId?: string;
  callbackTaskId?: string;
  callerInfo?: CallerInfo;
  liveUpdates: string[];
  maxDurationSec: number;
  mode: 'mock' | 'live';
  status: CallStatus;
  createdAt: string;
  ringingAt?: string;
  answeredAt?: string;
  endedAt?: string;
  endReason?: string;
  screenedCount?: number;   // coalesced repeats on the same gateway
  hangupCause?: number;
  outcome?: string;
  summary?: string;
  followUps: string[];
  transcript: TranscriptEntry[];
  aiSeconds: number;
  textItems: number;
  bargeIns: number;
  estimatedCostUsd: number;
  sessionContext?: { chars: number; has_default_profile: boolean; has_default_instructions: boolean; has_context_pack: boolean; has_conversation_context: boolean; prompt_source?: string; prompt_hash?: string; persona_name?: string; has_persona?: boolean; has_ai_honesty_guardrail?: boolean; has_privacy_rules?: boolean; has_contact?: boolean; callee_is_owner?: boolean; has_non_owner_rule?: boolean };
}

export interface OperatorQuestion {
  id: string;
  callId: string;
  question: string;
  urgency: string;
  askedAt: string;
  status: 'pending' | 'answered' | 'expired';
  answer?: string;
  answeredAt?: string;
}

export interface InboundContext { instructions: string; context: string; updatedAt?: string }
/** Standing instructions are global. Profile is only for outbound calls to the owner. */
export interface DefaultContext { profile: string; instructions: string; updatedAt?: string }
export interface CallEvent {
  seq: number; at: string; call_id: string;
  type: 'status' | 'question' | 'call_ended' | 'handoff';
  status?: CallStatus; question_id?: string; question?: string; urgency?: string; end_reason?: string;
  handoff_status?: HandoffState | 'unanswered_message'; handoff_mode?: string; reason?: string;
  message?: HandoffInfo['message'] | null;
  summary?: string;
  callback_task_id?: string;
}
export const BUSY_CAUSES = new Set([17]);
export const NOANSWER_CAUSES = new Set([18, 19, 20]);
export const TERMINAL: CallStatus[] = ['completed', 'failed', 'busy', 'no_answer', 'rejected'];

export interface Runtime {
  speech?: import('./profiles.ts').Speech;
  answerWait?: () => void;      // set while an inbound call is ringing before the answer delay ends
  abandoned?: boolean;          // caller hung up during the answer delay
  voicemailListening?: boolean;
  outboundAnswer?: OutboundAnswer;
  humanHandoffCallbackNumber?: string;
  greetTimer?: NodeJS.Timeout;
  greetingChoices?: Greeting[];
  rec: CallRecord;
  callerChannelId?: string;
  mediaChannelId?: string;
  bridgeId?: string;
  media?: MediaConn;
  grok?: VoiceSession;
  timers: NodeJS.Timeout[];
  play: { itemId?: string; startedAt?: number; sentBytes: number; buffering: boolean; playing: boolean };
  interrupted: Set<string>;
  respHadAudio: boolean;
  respCount: number;
  callerSpeaking: boolean;
  afterSpeechTimer?: NodeJS.Timeout;
  deferredResponse: boolean;
  fnQuestions: Set<string>;     // questions whose function_call_output has not been sent yet
  lastStatus?: CallStatus;
  baseTemplate?: BaseTemplate;
  phoneMatch?: PhoneMatch;
  expectedCallback?: boolean;
  callbackPack?: CallbackPack;
  callbackProgress?: string;
  responseActive: boolean;
  wantResponse: boolean;
  responseQueued: boolean;
  fnCalls: { call_id: string; name: string; arguments: string; question?: OperatorQuestion }[];
  assistantText: Map<string, string>;
  dtmfBuf: string;
  dtmfTimer?: NodeJS.Timeout;
  lastDtmf?: { digit: string; at: number };
  ending: boolean;
  disclosed: boolean;
  drainWaiters: (() => void)[];
  ended: boolean;
  endedWebhookSent?: boolean;
  listeningAgentId?: string;
  listenerRequested?: boolean;
  handoff?: {
    ownerChannelId: string; holdBridgeId?: string; timer?: NodeJS.Timeout; briefResp?: number;
    ownerGone?: boolean; connecting?: boolean; callerHeld?: boolean;
    humanAnswer?: boolean; holding?: boolean;
    listener?: 'ringing' | 'joining' | 'listening';
  };
  protectedSpeech?: boolean;
  muted?: boolean;              // monitored handoff or voicemail: transcription only
  aiDetached?: boolean;         // the voice AI left the call (handoff) but the call itself goes on
}
