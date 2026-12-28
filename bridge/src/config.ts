import { phoneContexts, loadPhoneSettings, voicemailExtension } from './system-store.ts';
import { isVoiceProvider } from './voice-catalog.ts';
import { readSchedule } from './schedules.ts';
import { installedSystem, managedGateways, type PhoneSystem } from './phone-system.ts';
import { readGateways } from './gateways.ts';
import { languagePolicy } from './languages.ts';
import { readGreetings } from './greetings.ts';

// Only bridge preferences can come from SQLite. Keep deployment, credentials,
// dialling permissions and features requiring explicit opt-in in the environment.
export const settingKeys = new Set([
  'PBX_TYPE', 'GROK_MODE', 'VOICEMAIL_ENABLED', 'VOICE_PROVIDER', 'DASHBOARD_DATE_FORMAT', 'VOICEMAIL_MODE', 'HANDOFF_TARGET', 'LIVE_LISTEN_TAKEOVER_KEY',
  'MCP_ANDROID_CALLBACK_NUMBER', 'MCP_LANDLINE_CALLBACK_NUMBER',
  'MCP_ANDROID_RATES', 'MCP_LANDLINE_RATES', 'MCP_CARRIER_CURRENCY',
  'INBOUND_SCHEDULE', 'GROK_MODEL', 'GROK_VOICE', 'GROK_LANGUAGE_HINT', 'GROK_TOOL_FORMAT', 'OUTBOUND_GREET_WAIT_MS',
  'BARGE_IN_SEND_CANCEL', 'OWNER_NAME', 'AGENT_NAME', 'OWNER_TIMEZONE', 'AI_CALLER_ID_NAME', 'AI_CALLER_ID_NUM',
  'DISCLOSURE_GREETING', 'DISCLOSURE_TEXT', 'INBOUND_DISCLOSURE_TEXT', 'DEFAULT_CALL_SECONDS',
  'MAX_CALL_SECONDS', 'RING_TIMEOUT_SECONDS', 'INBOUND_ANSWER_DELAY_MS', 'VOICEMAIL_GREETING',
  'VOICEMAIL_RING_SECONDS', 'VOICEMAIL_MAX_SECONDS', 'MAX_CONCURRENT_CALLS', 'COST_PER_MINUTE_USD',
  'COST_PER_TEXT_ITEM_USD', 'CALL_WEBHOOK_TIMEOUT_MS', 'SCREENED_CALL_DEBOUNCE_MS', 'WAIT_DEFAULT_SECONDS',
  'WAIT_MAX_SECONDS', 'MAX_CONTEXT_PACK_CHARS', 'OPERATOR_QUESTION_TIMEOUT_SECONDS', 'HANDOFF_CONNECT_TONE', 'HANDOFF_WAIT_AUDIO',
  'INBOUND_VOICE_LANGUAGE', 'OUTBOUND_VOICE_LANGUAGE', 'VOICE_LANGUAGE_POLICY', 'VOICE_LANGUAGES', 'VOICE_GREETINGS',
  'HANDOFF_RING_SECONDS', 'HANDOFF_BRIEF_MAX_SECONDS', 'HANDOFF_MONITOR_MAX_SECONDS',
]);

loadPhoneSettings(process.env);
let env: NodeJS.ProcessEnv = process.env;
const bool = (v: string | undefined, d = false) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const int = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Math.trunc(Number(v)) : d);
const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);
const str = (v: string | undefined, d: string) => (v === undefined || v === '' ? d : v);
export const maxTimerSeconds = 2147483;
export function callDurationLimit(...limits: (number | undefined)[]): number {
  const finite = limits.filter((value): value is number => value !== undefined && value > 0);
  return finite.length ? Math.min(...finite) : 0;
}
const TRANSFER_MODES = ['warm', 'cold', 'monitored'] as const;
export type HandoffMode = 'off' | (typeof TRANSFER_MODES)[number];
const handoffMode = (v: string | undefined): HandoffMode =>
  TRANSFER_MODES.find(mode => mode === v?.trim().toLowerCase()) ?? 'off';
function requestedHandoffModes(env: NodeJS.ProcessEnv): string[] | undefined {
  const value = env.HANDOFF_ALLOWED_MODES?.trim().toLowerCase();
  return value === 'off' ? [] : value?.split(',').map(mode => mode.trim()).filter(Boolean);
}

export function parseCallbackNumber(value: string): string | undefined {
  const number = value.trim().replace(/[ ().-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(number) ? number : undefined;
}

function lineCallbackNumber(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const value = env[key]?.trim();
  if (!value) return undefined;
  const number = parseCallbackNumber(value);
  if (!number) throw new Error(`Invalid ${key}: use an E.164 callback number`);
  return number;
}

export const parseConfig = (env: NodeJS.ProcessEnv, system:PhoneSystem | undefined = installedSystem(env), draft = false) => ({
  system,
  ...phoneContexts(env.PBX_INSTALLATION_MODE==='external' && !!env.PBX_INCLUDE_REVISION && env.PBX_INCLUDE_REVISION===env.PHONE_SYSTEM_REVISION),
  dateFormat: str(env.DASHBOARD_DATE_FORMAT, 'browser'),
  voiceProvider:str(env.VOICE_PROVIDER,'xai'),
  mode: (str(env.GROK_MODE, 'mock').toLowerCase() === 'live' ? 'live' : 'mock') as 'live' | 'mock',
  xaiKey: env.XAI_API_KEY ?? '',
  liveUrl: str(env.XAI_REALTIME_URL, 'wss://api.x.ai/v1/realtime'),
  mockUrl: str(env.MOCK_GROK_URL, 'ws://127.0.0.1:8091/v1/realtime'),
  model: str(env.GROK_MODEL, 'grok-voice-latest'),
  voice: str(env.GROK_VOICE, 'eve'),
  outboundGreetWaitMs: Number(env.OUTBOUND_GREET_WAIT_MS ?? 2500),
  languageHint: str(env.GROK_LANGUAGE_HINT, 'en'),
  languages: languagePolicy(env),
  greetings: readGreetings(env.VOICE_GREETINGS),
  toolFormat: (str(env.GROK_TOOL_FORMAT, 'flat') === 'nested' ? 'nested' : 'flat') as 'flat' | 'nested',
  bargeInCancel: bool(env.BARGE_IN_SEND_CANCEL),

  ariUrl: str(env.ARI_URL, 'http://127.0.0.1:8088'),
  ariUser: str(env.ARI_USER, 'grokbridge'),
  ariPassword: env.ARI_PASSWORD ?? '',
  ariApp: 'grok-bridge',
  mediaPort: int(env.MEDIA_PORT, 9099),
  // Listen addresses. Loopback by default (host networking, Asterisk on the same machine).
  mediaHost: str(env.MEDIA_LISTEN_HOST, '127.0.0.1'),
  mediaUser: 'asterisk',
  mediaPassword: env.MEDIA_WS_PASSWORD ?? '',

  mcpPort: int(env.MCP_LISTEN_PORT, 8790),
  mcpHost: str(env.MCP_LISTEN_HOST, '127.0.0.1'),
  mcpToken: env.MCP_TOKEN ?? '',
  dataDir: str(env.DATA_DIR, '/data'),

  ownerName: str(env.OWNER_NAME, 'the owner'),
  allowedExtensions: system ? system.extensions.filter(e=>e.callable).map(e=>e.number) : str(env.ALLOWED_EXTENSIONS, env.SIP_1001_PASSWORD ? '1001' : '').split(',').map((s) => s.trim()).filter(Boolean),
  deniedPrefixes: str(env.DENIED_PREFIXES, '+1900,+1976,+449,+4470,+971900,+881,+882,+883,+979').split(',').map((x) => x.trim()).filter(Boolean),
  siperbEnabled: bool(env.SIPERB_ENABLED),
  androidGwEnabled: bool(env.ANDROID_GW_ENABLED),
  realWorldDialling: bool(env.ENABLE_REAL_WORLD_DIALLING),
  gateways: system ? managedGateways(system,env.MCP_CARRIER_CURRENCY || 'USD') : readGateways(env),
  outboundCallbackNumbers: system ? Object.fromEntries(system.gateways.map(g=>[g.id,g.callback || undefined])) : {
    android: lineCallbackNumber(env, 'MCP_ANDROID_CALLBACK_NUMBER'),
    landline: lineCallbackNumber(env, 'MCP_LANDLINE_CALLBACK_NUMBER'),
  } as Record<string,string | undefined>,
  // Home country calling code (digits, e.g. 44). Used to normalise national-format numbers (0...) and for pstn dialling.
  homeCountryCode: str(env.HOME_COUNTRY_CODE, '').replace(/\D/g, ''),
  pstnNationalPrefix: env.PSTN_NATIONAL_PREFIX ?? '0',
  pstnInternationalPrefix: str(env.PSTN_INTERNATIONAL_PREFIX, '00'),
  gwDialFormat: str(env.GW_DIAL_FORMAT, 'e164'),                 // e164 | pstn (landline trunk wants national/00 dialling)
  // Honour the old landline setting on upgrades. One policy covers both gateways.
  inboundSchedule: readSchedule(env.INBOUND_SCHEDULE,system,draft),
  inboundScreening: bool(env.INBOUND_SCREENING || env.INBOUND_LANDLINE_SCREENING, true),
  // Both gateways share a fallback extension. Empty means 486 Busy.
  unknownCallerAction: !bool(env.INBOUND_SCREENING || env.INBOUND_LANDLINE_SCREENING,true) ? undefined : env.SCREENED_RING_EXTENSION === 'voicemail' ? 'voicemail' as const : env.SCREENED_RING_EXTENSION === 'agent' ? 'agent' as const : undefined,
  screenedRingExtension: (() => { const s = str(env.SCREENED_RING_EXTENSION, '').trim(); return /^\d{3,7}$/.test(s) ? s : ''; })(),
  callerIdName: str(env.AI_CALLER_ID_NAME, str(env.AGENT_NAME, 'Ava')),
  callerIdNum: system?.serviceNumber || str(env.AI_CALLER_ID_NUM, '1002'),
  agentName: str(env.AGENT_NAME, 'Ava'),
  // Forced spoken AI-disclosure line at the start of calls. OFF by default (set DISCLOSURE_GREETING=on to restore it).
  disclosureGreeting: bool(env.DISCLOSURE_GREETING, false),
  disclosure: str(env.DISCLOSURE_TEXT, "Hi, this is an AI assistant. Just so you know, I'm an automated AI voice and this call is transcribed."),
  inboundDisclosure: str(env.INBOUND_DISCLOSURE_TEXT, "Hi, you've reached an AI assistant. I'm an automated AI voice and this call is transcribed."),
  defaultCallSeconds: int(env.DEFAULT_CALL_SECONDS, 300),
  maxCallSeconds: int(env.MAX_CALL_SECONDS, 3600),
  ringTimeout: int(env.RING_TIMEOUT_SECONDS, 30),
  // Inbound calls ring this long (ARI ringing indication) before the bridge answers. 0 = answer immediately.
  inboundAnswerDelayMs: Math.max(0, int(env.INBOUND_ANSWER_DELAY_MS, 5000)),
  voicemailEnabled: bool(env.VOICEMAIL_ENABLED,true),
  voicemailExtension: voicemailExtension(env.VOICEMAIL_EXTENSION,system),
  voicemailMode: bool(env.VOICEMAIL_ENABLED,true) ? str(env.VOICEMAIL_MODE, 'off').trim().toLowerCase() : 'off',
  voicemailGreeting: str(env.VOICEMAIL_GREETING, 'Please leave your name, number and a message.').trim(),
  voicemailRingSeconds: int(env.VOICEMAIL_RING_SECONDS, 20),
  voicemailMaxSeconds: int(env.VOICEMAIL_MAX_SECONDS, 45),
  maxConcurrent: int(env.MAX_CONCURRENT_CALLS, 2),
  costPerMinute: num(env.COST_PER_MINUTE_USD, 0.08),
  costPerTextItem: num(env.COST_PER_TEXT_ITEM_USD, 0.004),
  timezone: str(env.OWNER_TIMEZONE, 'UTC'),
  promptFile: str(env.PROMPT_FILE, '/prompts/base.md'),
  trustedCallersFile: str(env.TRUSTED_CALLERS_FILE, '/prompts/trusted-callers.json'),
  operatorRulesFile: str(env.OPERATOR_RULES_FILE, '/prompts/operator-rules.md'),
  // Optional call-start wake-up webhook. Unset = disabled. The URL and secret are never logged.
  callWebhookUrl: str(env.CALL_WEBHOOK_URL, ''),
  callWebhookSecret: str(env.CALL_WEBHOOK_SECRET, ''),
  callWebhookTimeoutMs: int(env.CALL_WEBHOOK_TIMEOUT_MS, 3000),
  // Also POST a call_ended event (with the full transcript) to CALL_WEBHOOK_URL when a call finishes. Off by default.
  callEndedWebhook: bool(env.CALL_ENDED_WEBHOOK),
  // Coalesce repeat screened calls from the same number into one webhook (default 2 minutes).
  screenedCallDebounceMs: Math.max(0, int(env.SCREENED_CALL_DEBOUNCE_MS, 120_000)),
  waitDefaultSec: int(env.WAIT_DEFAULT_SECONDS, 20),
  waitMaxSec: int(env.WAIT_MAX_SECONDS, 25),
  maxPackChars: int(env.MAX_CONTEXT_PACK_CHARS, 200000),
  operatorQuestionTimeoutSec: int(env.OPERATOR_QUESTION_TIMEOUT_SECONDS, 300),
  liveListen: bool(env.LIVE_LISTEN_ENABLED),
  takeoverKey: str(env.LIVE_LISTEN_TAKEOVER_KEY, '*'),
  // Handoff to the owner mid-call (the agent's handoff_to_owner tool / MCP handoff_call). off | warm | cold | monitored.
  handoffAllowedModes: TRANSFER_MODES.filter(mode => requestedHandoffModes(env)?.includes(mode) ?? true),
  handoffDefaultMode: handoffMode(env.HANDOFF_DEFAULT_MODE),   // outbound make_call when no handoff param is given
  handoffInboundMode: handoffMode(env.HANDOFF_INBOUND_MODE),   // inbound calls answered by the agent
  handoffTarget: env.HANDOFF_TARGET?.trim() || '',
  handoffConnectTone: bool(env.HANDOFF_CONNECT_TONE, true),
  handoffWaitAudio: str(env.HANDOFF_WAIT_AUDIO, 'ringback').trim().toLowerCase(),
  handoffRingSeconds: Math.max(5, int(env.HANDOFF_RING_SECONDS, 30)),
  handoffBriefMaxSec: Math.max(5, int(env.HANDOFF_BRIEF_MAX_SECONDS, 30)),     // warm/monitored: connect anyway after this
  handoffMonitorMaxSec: Math.max(60, int(env.HANDOFF_MONITOR_MAX_SECONDS, 3600)), // monitored: stop monitoring (call continues) after this
});

// Load deployment paths and credentials first. A partial override may depend on a saved preference.
const bootstrap = Object.fromEntries(Object.entries(env).filter(([key]) => !settingKeys.has(key) || key.endsWith('_CALLBACK_NUMBER')));
export const config = parseConfig(bootstrap);

export function loadedPreference(key: string): string | undefined {
  return settingKeys.has(key) ? env[key] : undefined;
}

export function applySettings(saved: Record<string, string>, managed: string[] = [], voiceKey?:string): void {
  const effective = { ...process.env };
  if (voiceKey !== undefined) effective.XAI_API_KEY = voiceKey;
  for (const [key, value] of Object.entries(saved)) {
    if (!settingKeys.has(key)) throw new Error('Unsupported stored setting');
    if (managed.includes(key) || effective[key] === undefined) effective[key] = value;
  }
  const next = parseConfig(effective);
  validateConfig(effective, next);
  env = effective;
  Object.assign(config, next);
}

export const realWorldEnabled = () => (config.gateways.managed || config.androidGwEnabled) && config.realWorldDialling
  && config.gateways.lines.some(line => line.enabled && (config.gateways.mode !== 'fixed' || line.id === config.gateways.fixed));

export const transfersEnabled = () => !!config.handoffTarget && config.handoffAllowedModes.length > 0;

export function assertHandoffModeAllowed(mode: HandoffMode): void {
  if (mode !== 'off' && !config.handoffTarget) throw new Error('Choose a transfer phone before enabling transfers.');
  if (mode !== 'off' && !config.handoffAllowedModes.includes(mode)) {
    throw new Error(`Handoff mode "${mode}" is not allowed by HANDOFF_ALLOWED_MODES.`);
  }
}

export function outboundHandoffDefault(): HandoffMode {
  const mode = config.handoffDefaultMode;
  return mode !== 'off' && transfersEnabled() && config.handoffAllowedModes.includes(mode) ? mode : 'off';
}

export function validateConfig(values = env, current = config, draft = false): void {
  const env = values, config = current;
  if (env.PBX_TYPE && env.PBX_TYPE !== 'asterisk') throw new Error('Choose a supported phone server.');
  if (!isVoiceProvider(config.voiceProvider)) throw new Error('Choose an installed voice provider.');
  if (requestedHandoffModes(env)?.some(mode => !TRANSFER_MODES.some(valid => valid === mode))) {
    throw new Error('Invalid HANDOFF_ALLOWED_MODES: use warm, cold, monitored, or off by itself');
  }
  for (const key of ['ANDROID_GW_ENABLED', 'ENABLE_REAL_WORLD_DIALLING', 'INBOUND_SCREENING', 'INBOUND_LANDLINE_SCREENING', 'SIPERB_ENABLED',
    'VOICEMAIL_ENABLED', 'LIVE_LISTEN_ENABLED', 'HANDOFF_CONNECT_TONE', 'DISCLOSURE_GREETING', 'CALL_ENDED_WEBHOOK', 'BARGE_IN_SEND_CANCEL']) {
    if (env[key] && !/^(1|0|true|false|yes|no|on|off)$/i.test(env[key])) throw new Error('Invalid ' + key);
  }
  if (!/^[0-9*#]$/.test(config.takeoverKey)) throw new Error('Invalid LIVE_LISTEN_TAKEOVER_KEY');
  const service = config.system?.serviceNumber ?? '1002';
  if (!draft && config.handoffTarget && (!/^[1-9]\d{2,6}$/.test(config.handoffTarget) || [service,'600'].includes(config.handoffTarget))) {
    throw new Error('Choose a phone extension for HANDOFF_TARGET.');
  }
  const phones = [config.handoffTarget,config.screenedRingExtension].filter(Boolean);
  if (!draft && phones.some(n=>n === service || n === config.voicemailExtension || n === '600' || (config.system && !config.system.extensions.some(e=>e.number === n)))) {
    throw new Error('Select a configured phone for screening and transfers.');
  }
  if (config.liveListen && !config.handoffTarget) throw new Error('Choose a transfer phone before listening in.');
  if (!['browser','en-GB','en-US','en-CA','en-AU'].includes(config.dateFormat)) throw new Error('Invalid date format.');
  if (env.GROK_MODE && !/^(mock|live)$/i.test(env.GROK_MODE)) throw new Error('Invalid GROK_MODE');
  if (!['e164', 'pstn'].includes(config.gwDialFormat)) throw new Error('Invalid GW_DIAL_FORMAT');
  if (!['ringback', 'music', 'silence'].includes(config.handoffWaitAudio)) throw new Error('Invalid HANDOFF_WAIT_AUDIO');
  if (!['off', 'always', 'unavailable'].includes(config.voicemailMode)) throw new Error('Invalid VOICEMAIL_MODE');
  if (!config.voicemailGreeting || config.voicemailGreeting.length > 1000) throw new Error('Invalid VOICEMAIL_GREETING');
  if (config.voicemailMode === 'unavailable' && !config.handoffTarget) throw new Error('Choose a transfer phone for voicemail.');
  try { new Intl.DateTimeFormat('en', { timeZone: config.timezone }); }
  catch { throw new Error('Invalid OWNER_TIMEZONE'); }
  if (!/^\d{0,5}$/.test(config.pstnNationalPrefix) || !/^\d{1,5}$/.test(config.pstnInternationalPrefix)) {
    throw new Error('Invalid PSTN dialling prefix');
  }
  for (const key of ['DEFAULT_CALL_SECONDS', 'MAX_CALL_SECONDS', 'RING_TIMEOUT_SECONDS',
    'HANDOFF_RING_SECONDS', 'HANDOFF_BRIEF_MAX_SECONDS', 'HANDOFF_MONITOR_MAX_SECONDS',
    'VOICEMAIL_MAX_SECONDS', 'VOICEMAIL_RING_SECONDS',
    'WAIT_DEFAULT_SECONDS', 'WAIT_MAX_SECONDS', 'OPERATOR_QUESTION_TIMEOUT_SECONDS',
    'CALL_WEBHOOK_TIMEOUT_MS', 'MAX_CONCURRENT_CALLS', 'INBOUND_ANSWER_DELAY_MS']) {
    if (!env[key]) continue;
    const value = Number(env[key]);
    const min = key === 'MAX_CALL_SECONDS' || key === 'INBOUND_ANSWER_DELAY_MS' ||
      (key === 'VOICEMAIL_RING_SECONDS' && config.voicemailMode !== 'unavailable') ? 0 : 1;
    const max = key.endsWith('_MS') ? 2147483647 : maxTimerSeconds;
    if (!Number.isInteger(value) || value < min || value > max) throw new Error('Invalid ' + key);
  }
}

export function log(scope: string, msg: string, extra?: Record<string, unknown>): void {
  const line = `${new Date().toISOString()} [${scope}] ${msg}`;
  console.log(extra ? `${line} ${JSON.stringify(extra)}` : line);
}
