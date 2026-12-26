import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';

const groups = {
  Dashboard: 'DASHBOARD_PASSWORD DASHBOARD_PORT DASHBOARD_LAN_ENABLED DASHBOARD_ORIGIN',
  Installation: 'COMPOSE_PROJECT_NAME AST_CONTAINER PBX_SSH_HOST PBX_SSH_USER UPDATE_TRACK UPDATE_AUTO_INSTALL UPDATE_MAINTENANCE_WINDOW',
  Asterisk: 'HOST_LAN_IP ARI_URL ARI_USER ARI_PASSWORD MEDIA_WS_PASSWORD MEDIA_LISTEN_HOST MEDIA_PORT SIP_1001_PASSWORD SIP_1003_PASSWORD SIP_1005_PASSWORD',
  Voice: 'GROK_MODE XAI_API_KEY GROK_MODEL GROK_VOICE GROK_LANGUAGE_HINT GROK_TOOL_FORMAT XAI_REALTIME_URL MOCK_GROK_URL E2E_ISOLATED BARGE_IN_SEND_CANCEL OUTBOUND_GREET_WAIT_MS',
  Languages: 'INBOUND_VOICE_LANGUAGE OUTBOUND_VOICE_LANGUAGE VOICE_LANGUAGE_POLICY VOICE_LANGUAGES VOICE_GREETINGS',
  Identity: 'OWNER_NAME AGENT_NAME OWNER_TIMEZONE HOME_COUNTRY_CODE AI_CALLER_ID_NAME AI_CALLER_ID_NUM DISCLOSURE_GREETING DISCLOSURE_TEXT INBOUND_DISCLOSURE_TEXT',
  Calls: 'ALLOWED_EXTENSIONS DENIED_PREFIXES MAX_CONCURRENT_CALLS DEFAULT_CALL_SECONDS MAX_CALL_SECONDS RING_TIMEOUT_SECONDS INBOUND_ANSWER_DELAY_MS COST_PER_MINUTE_USD COST_PER_TEXT_ITEM_USD',
  Incoming: 'INBOUND_SCREENING SCREENED_RING_EXTENSION INBOUND_SCHEDULE VOICEMAIL_MODE VOICEMAIL_GREETING VOICEMAIL_RING_SECONDS VOICEMAIL_MAX_SECONDS',
  Handoff: 'LIVE_LISTEN_ENABLED LIVE_LISTEN_TAKEOVER_KEY HANDOFF_ALLOWED_MODES HANDOFF_DEFAULT_MODE HANDOFF_INBOUND_MODE HANDOFF_TARGET HANDOFF_CONNECT_TONE HANDOFF_WAIT_AUDIO HANDOFF_RING_SECONDS HANDOFF_BRIEF_MAX_SECONDS HANDOFF_MONITOR_MAX_SECONDS',
  MCP: 'MCP_LISTEN_HOST MCP_LISTEN_PORT MCP_TOKEN WAIT_DEFAULT_SECONDS WAIT_MAX_SECONDS MAX_CONTEXT_PACK_CHARS OPERATOR_QUESTION_TIMEOUT_SECONDS',
  Webhooks: 'CALL_WEBHOOK_URL CALL_WEBHOOK_SECRET CALL_ENDED_WEBHOOK CALL_WEBHOOK_AUTH CALL_WEBHOOK_TIMEOUT_MS SCREENED_CALL_DEBOUNCE_MS',
  Gateways: 'ANDROID_GW_ENABLED ENABLE_REAL_WORLD_DIALLING ANDROID_GW_USERNAME ANDROID_GW_PASSWORD HT813_GW_ENABLED HT813_GW_USERNAME HT813_GW_PASSWORD ANDROID_GW_ENDPOINT GW_DIAL_FORMAT PSTN_NATIONAL_PREFIX PSTN_INTERNATIONAL_PREFIX MCP_GATEWAY_MODE MCP_GATEWAY MCP_GATEWAY_FALLBACK MCP_CARRIER_CURRENCY',
  Android: 'MCP_ANDROID_ENABLED MCP_ANDROID_ENDPOINT MCP_ANDROID_DIAL_FORMAT MCP_ANDROID_ALLOW_COUNTRIES MCP_ANDROID_BLOCK_COUNTRIES MCP_ANDROID_RATES MCP_ANDROID_CALLBACK_NUMBER',
  Landline: 'MCP_LANDLINE_ENABLED MCP_LANDLINE_ENDPOINT MCP_LANDLINE_DIAL_FORMAT MCP_LANDLINE_ALLOW_COUNTRIES MCP_LANDLINE_BLOCK_COUNTRIES MCP_LANDLINE_RATES MCP_LANDLINE_CALLBACK_NUMBER',
  Siperb: 'SIPERB_ENABLED SIPERB_HOST SIPERB_SBC_IP SIPERB_USERNAME SIPERB_PASSWORD',
};

const options: Record<string, string[]> = {
  UPDATE_TRACK: ['stable', 'beta', 'development'], GROK_MODE: ['mock', 'live'], GROK_TOOL_FORMAT: ['flat', 'nested'],
  VOICE_LANGUAGE_POLICY: ['all', 'allowlist', 'blocklist'], VOICEMAIL_MODE: ['off', 'always', 'unavailable'],
  HANDOFF_DEFAULT_MODE: ['off', 'warm', 'cold', 'monitored'], HANDOFF_INBOUND_MODE: ['off', 'warm', 'cold', 'monitored'],
  HANDOFF_WAIT_AUDIO: ['ringback', 'music', 'silence'], CALL_WEBHOOK_AUTH: ['hmac', 'bearer'],
  GW_DIAL_FORMAT: ['e164', 'pstn'], MCP_GATEWAY_MODE: ['fixed', 'auto'],
  MCP_GATEWAY: ['', 'android', 'landline'], MCP_GATEWAY_FALLBACK: ['', 'android', 'landline'],
  MCP_ANDROID_DIAL_FORMAT: ['', 'e164', 'pstn'], MCP_LANDLINE_DIAL_FORMAT: ['', 'e164', 'pstn'],
};
const switches = /(?:_ENABLED|_SCREENING|_AUTO_INSTALL)$|^(?:DISCLOSURE_GREETING|CALL_ENDED_WEBHOOK|HANDOFF_CONNECT_TONE|ENABLE_REAL_WORLD_DIALLING|E2E_ISOLATED|BARGE_IN_SEND_CANCEL)$/;
const rendered = /^(?:HOST_LAN_IP|ARI_USER|ARI_PASSWORD|MEDIA_WS_PASSWORD|SIP_\d+_PASSWORD|ANDROID_GW_.*|HT813_GW_.*|SIPERB_.*|ENABLE_REAL_WORLD_DIALLING|GW_DIAL_FORMAT|SCREENED_RING_EXTENSION|HOME_COUNTRY_CODE|DENIED_PREFIXES|PSTN_.*)$/;

export const fields = Object.entries(groups).flatMap(([group, keys]) => keys.split(' ').map(key => ({
  key, group, secret: /_(PASSWORD|API_KEY|TOKEN|SECRET|URL)$/.test(key), pbx: rendered.test(key),
  options: switches.test(key) ? (key.startsWith('MCP_') ? ['', 'true', 'false'] : ['true', 'false']) : options[key],
})));

const byKey = new Map(fields.map(field => [field.key, field]));
const formats: Record<string, RegExp> = {
  COMPOSE_PROJECT_NAME: /^[a-z0-9][a-z0-9_-]*$/, AST_CONTAINER: /^[A-Za-z0-9][A-Za-z0-9_.-]*$/,
  ARI_USER: /^[A-Za-z0-9_.-]+$/, ANDROID_GW_ENDPOINT: /^[A-Za-z0-9_.-]+$/,
  PBX_SSH_USER: /^[A-Za-z_][\w.-]*$/, HOME_COUNTRY_CODE: /^[1-9]\d{0,2}$/,
  ALLOWED_EXTENSIONS: /^(?:\*|\d{2,6}(?:,\s*\d{2,6})*)$/, DENIED_PREFIXES: /^\+[1-9]\d{0,14}(?:,\+[1-9]\d{0,14})*$/,
  SCREENED_RING_EXTENSION: /^\d{3,7}$/, HANDOFF_TARGET: /^\d{3,7}$/, AI_CALLER_ID_NUM: /^\+?\d{1,15}$/,
  UPDATE_MAINTENANCE_WINDOW: /^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/,
};
const protocols: Record<string, string[]> = {
  XAI_REALTIME_URL: ['wss:'], MOCK_GROK_URL: ['ws:', 'wss:'], ARI_URL: ['http:', 'https:'],
  CALL_WEBHOOK_URL: ['http:', 'https:'], DASHBOARD_ORIGIN: ['https:'],
};

export function privateAddress(ip: string) {
  return isIP(ip) === 4 && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

export function dashboardAccess(env: NodeJS.ProcessEnv) {
  const preview = env.UPDATE_TRACK === 'development' || env.UPDATE_TRACK === 'beta';
  const local = preview && !env.DASHBOARD_ORIGIN && env.DASHBOARD_DESKTOP !== 'true';
  const lan = local && /^(1|true|yes|on)$/i.test(env.DASHBOARD_LAN_ENABLED ?? '');
  const host = lan ? env.HOST_LAN_IP : '127.0.0.1';
  if (!host || (lan && !privateAddress(host))) throw new Error('Use a private HOST_LAN_IP for the dashboard.');
  const password = env.DASHBOARD_PASSWORD || (local ? 'admin' : undefined);
  return { host, password };
}

export function validateFields(changes: Record<string, string>, env: NodeJS.ProcessEnv): void {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('Expected settings by name.');
  for (const [key, value] of Object.entries(changes)) {
    const field = byKey.get(key);
    if (!field) throw new Error('Unknown setting.');
    const invalid = new Error('Invalid ' + key);
    if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) throw invalid;
    if (switches.test(key) && /^(1|0|true|false|yes|no|on|off)$/i.test(value)) continue;
    if (field.options && !field.options.includes(value)) throw invalid;
    if (key === 'DASHBOARD_PASSWORD' && value.trim().length < 16) throw invalid;
    if (key === 'MCP_TOKEN' && value.trim().length < 32) throw invalid;
    if (!value && /^(ARI_PASSWORD|MEDIA_WS_PASSWORD|SIP_\d+_PASSWORD|HOST_LAN_IP|HANDOFF_TARGET)$/.test(key)) throw invalid;
    if (!value) continue;
    if (field.pbx && !/^[a-zA-Z0-9_@+.,:%=/-]+$/.test(value)) throw invalid;
    if (formats[key] && !formats[key].test(value)) throw invalid;
    if (key.endsWith('_PORT') && (!/^\d+$/.test(value) || +value < 1 || +value > 65535)) throw invalid;
    if (/(_SECONDS|_MS|_CHARS|MAX_CONCURRENT_CALLS)$/.test(key) && (!/^\d+$/.test(value) || +value > 2147483647)) throw invalid;
    if (key === 'MAX_CONTEXT_PACK_CHARS' && +value === 0) throw invalid;
    if (key.startsWith('COST_') && (!Number.isFinite(+value) || +value < 0)) throw invalid;
    if (key.endsWith('_CALLBACK_NUMBER') && !/^\+[1-9]\d{7,14}$/.test(value.replace(/[ ().-]/g, ''))) throw invalid;
    if (/^(HOST_LAN_IP|SIPERB_SBC_IP)$/.test(key) && isIP(value) !== 4) throw invalid;
    if (key.endsWith('_HOST') && !isIP(value) && !/^[a-z\d][a-z\d.-]*$/i.test(value)) throw invalid;
    if (protocols[key]) {
      const url = URL.parse(value);
      if (!url || !protocols[key].includes(url.protocol) || !url.hostname) throw invalid;
      if (key === 'DASHBOARD_ORIGIN' && value !== url.origin) throw invalid;
    }
    if (key === 'UPDATE_MAINTENANCE_WINDOW' && value.slice(0, 5) === value.slice(6)) throw invalid;
  }
  dashboardAccess(env);
  if (env.DASHBOARD_PASSWORD && env.DASHBOARD_PASSWORD === env.MCP_TOKEN) throw new Error('Use separate dashboard and MCP credentials.');
  if (env.GROK_MODE?.toLowerCase() === 'live' && !env.XAI_API_KEY) throw new Error('Live mode requires XAI_API_KEY.');
  const enabled = (key: string) => /^(1|true|yes|on)$/i.test(env[key] ?? '');
  for (const prefix of ['ANDROID_GW', 'HT813_GW', 'SIPERB']) {
    if (enabled(prefix + '_ENABLED') && !env[prefix + '_PASSWORD']) throw new Error('Missing ' + prefix + '_PASSWORD.');
  }
  if (enabled('SIPERB_ENABLED') && (!env.SIPERB_HOST || !env.SIPERB_USERNAME || !env.SIPERB_SBC_IP)) throw new Error('Complete Siperb configuration.');
  if (enabled('UPDATE_AUTO_INSTALL') && !env.UPDATE_MAINTENANCE_WINDOW) throw new Error('Set UPDATE_MAINTENANCE_WINDOW.');
  const ports = [env.MCP_LISTEN_PORT || 8790, env.MEDIA_PORT || 9099, env.DASHBOARD_PORT || 8789].map(Number);
  if (new Set(ports).size !== ports.length) throw new Error('Choose distinct dashboard, media and MCP ports.');
}

export const draftFile = 'dashboard-pending.json';
export type Draft = { changes: Record<string, string>; expected: Record<string, string> };
export const fingerprint = (value?: string) => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');

export function readDraft(file: string): Draft {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) throw new Error();
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { changes: {}, expected: {} };
    throw new Error('Check permissions and contents of ' + draftFile);
  }
}
