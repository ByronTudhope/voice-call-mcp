import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { voiceCatalog } from '../voice-catalog.ts';
import { isIP } from 'node:net';
import { dashboardPasswordMeets, readDashboardPassword } from '../access-store.ts';

const groups = {
  Dashboard: 'DASHBOARD_DATE_FORMAT DASHBOARD_PASSWORD DASHBOARD_PORT DASHBOARD_LAN_ENABLED DASHBOARD_ORIGIN',
  Installation: 'COMPOSE_PROJECT_NAME AST_CONTAINER PBX_SSH_HOST PBX_SSH_USER UPDATE_TRACK UPDATE_AUTO_INSTALL UPDATE_MAINTENANCE_WINDOW',
  Asterisk: 'PBX_TYPE HOST_LAN_IP ANDROID_GATEWAY_HOST ANDROID_GATEWAY_BIND ANDROID_GATEWAY_PORT ARI_URL ARI_USER ARI_PASSWORD MEDIA_WS_PASSWORD MEDIA_LISTEN_HOST MEDIA_PORT SIP_1001_PASSWORD SIP_1003_PASSWORD SIP_1005_PASSWORD',
  Voice: 'VOICE_PROVIDER GROK_MODE XAI_API_KEY GROK_MODEL GROK_VOICE GROK_LANGUAGE_HINT GROK_TOOL_FORMAT XAI_REALTIME_URL MOCK_GROK_URL E2E_ISOLATED BARGE_IN_SEND_CANCEL OUTBOUND_GREET_WAIT_MS',
  Languages: 'INBOUND_VOICE_LANGUAGE OUTBOUND_VOICE_LANGUAGE VOICE_LANGUAGE_POLICY VOICE_LANGUAGES VOICE_GREETINGS',
  Identity: 'OWNER_NAME AGENT_NAME OWNER_TIMEZONE HOME_COUNTRY_CODE AI_CALLER_ID_NAME AI_CALLER_ID_NUM DISCLOSURE_GREETING DISCLOSURE_TEXT INBOUND_DISCLOSURE_TEXT',
  Calls: 'ALLOWED_EXTENSIONS DENIED_PREFIXES MAX_CONCURRENT_CALLS DEFAULT_CALL_SECONDS MAX_CALL_SECONDS RING_TIMEOUT_SECONDS INBOUND_ANSWER_DELAY_MS COST_PER_MINUTE_USD COST_PER_TEXT_ITEM_USD',
  Incoming: 'INBOUND_SCREENING SCREENED_RING_EXTENSION INBOUND_SCHEDULE VOICEMAIL_ENABLED VOICEMAIL_EXTENSION VOICEMAIL_MODE VOICEMAIL_GREETING VOICEMAIL_RING_SECONDS VOICEMAIL_MAX_SECONDS',
  Handoff: 'LIVE_LISTEN_ENABLED LIVE_LISTEN_TAKEOVER_KEY HANDOFF_ALLOWED_MODES HANDOFF_DEFAULT_MODE HANDOFF_INBOUND_MODE HANDOFF_TARGET HANDOFF_CONNECT_TONE HANDOFF_WAIT_AUDIO HANDOFF_RING_SECONDS HANDOFF_BRIEF_MAX_SECONDS HANDOFF_MONITOR_MAX_SECONDS',
  MCP: 'MCP_LISTEN_HOST MCP_LISTEN_PORT MCP_TOKEN WAIT_DEFAULT_SECONDS WAIT_MAX_SECONDS MAX_CONTEXT_PACK_CHARS OPERATOR_QUESTION_TIMEOUT_SECONDS',
  Webhooks: 'CALL_WEBHOOK_URL CALL_WEBHOOK_SECRET CALL_ENDED_WEBHOOK CALL_WEBHOOK_AUTH CALL_WEBHOOK_TIMEOUT_MS SCREENED_CALL_DEBOUNCE_MS',
  Gateways: 'ANDROID_GW_ENABLED ENABLE_REAL_WORLD_DIALLING ANDROID_GW_USERNAME ANDROID_GW_PASSWORD HT813_GW_ENABLED HT813_GW_USERNAME HT813_GW_PASSWORD ANDROID_GW_ENDPOINT GW_DIAL_FORMAT PSTN_NATIONAL_PREFIX PSTN_INTERNATIONAL_PREFIX MCP_GATEWAY_MODE MCP_GATEWAY MCP_GATEWAY_FALLBACK MCP_CARRIER_CURRENCY',
  Android: 'MCP_ANDROID_ENABLED MCP_ANDROID_ENDPOINT MCP_ANDROID_DIAL_FORMAT MCP_ANDROID_ALLOW_COUNTRIES MCP_ANDROID_BLOCK_COUNTRIES MCP_ANDROID_RATES MCP_ANDROID_CALLBACK_NUMBER',
  Landline: 'MCP_LANDLINE_ENABLED MCP_LANDLINE_ENDPOINT MCP_LANDLINE_DIAL_FORMAT MCP_LANDLINE_ALLOW_COUNTRIES MCP_LANDLINE_BLOCK_COUNTRIES MCP_LANDLINE_RATES MCP_LANDLINE_CALLBACK_NUMBER',
  Siperb: 'SIPERB_ENABLED SIPERB_HOST SIPERB_SBC_IP SIPERB_USERNAME SIPERB_PASSWORD',
};

const options: Record<string, string[]> = {
  PBX_TYPE:['asterisk'], VOICE_PROVIDER:Object.keys(voiceCatalog), DASHBOARD_DATE_FORMAT: ['browser','en-GB','en-US','en-CA','en-AU'],
  UPDATE_TRACK: ['stable', 'beta', 'development'], GROK_MODE: ['mock', 'live'], GROK_TOOL_FORMAT: ['flat', 'nested'],
  VOICE_LANGUAGE_POLICY: ['all', 'allowlist', 'blocklist'], VOICEMAIL_MODE: ['off', 'always', 'unavailable'],
  HANDOFF_DEFAULT_MODE: ['off', 'warm', 'cold', 'monitored'], HANDOFF_INBOUND_MODE: ['off', 'warm', 'cold', 'monitored'],
  HANDOFF_WAIT_AUDIO: ['ringback', 'music', 'silence'], CALL_WEBHOOK_AUTH: ['hmac', 'bearer'],
  GW_DIAL_FORMAT: ['e164', 'pstn'], MCP_GATEWAY_MODE: ['fixed', 'auto'],
  MCP_GATEWAY: ['', 'android', 'landline'], MCP_GATEWAY_FALLBACK: ['', 'android', 'landline'],
  MCP_ANDROID_DIAL_FORMAT: ['', 'e164', 'pstn'], MCP_LANDLINE_DIAL_FORMAT: ['', 'e164', 'pstn'],
};
const switches = /(?:_ENABLED|_SCREENING|_AUTO_INSTALL)$|^(?:DISCLOSURE_GREETING|CALL_ENDED_WEBHOOK|HANDOFF_CONNECT_TONE|ENABLE_REAL_WORLD_DIALLING|E2E_ISOLATED|BARGE_IN_SEND_CANCEL)$/;
const rendered = /^(?:HOST_LAN_IP|ARI_USER|ARI_PASSWORD|MEDIA_WS_PASSWORD|SIP_\d+_PASSWORD|ANDROID_GW_.*|HT813_GW_.*|SIPERB_.*|ENABLE_REAL_WORLD_DIALLING|GW_DIAL_FORMAT|SCREENED_RING_EXTENSION|VOICEMAIL_EXTENSION|HOME_COUNTRY_CODE|DENIED_PREFIXES|PSTN_.*)$/;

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
  SCREENED_RING_EXTENSION: /^(?:\d{3,7}|busy|agent|voicemail)$/, HANDOFF_TARGET: /^\d{3,7}$/, AI_CALLER_ID_NUM: /^\+?\d{1,15}$/,
  UPDATE_MAINTENANCE_WINDOW: /^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/,
};
const protocols: Record<string, string[]> = {
  XAI_REALTIME_URL: ['wss:'], MOCK_GROK_URL: ['ws:', 'wss:'], ARI_URL: ['http:', 'https:'],
  CALL_WEBHOOK_URL: ['http:', 'https:'], DASHBOARD_ORIGIN: ['https:'],
};

export function privateAddress(ip: string) {
  return isIP(ip) === 4 && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
}

export const passwordMinimum = (env:NodeJS.ProcessEnv) => env.DASHBOARD_ORIGIN ? 16 : 12;

export function dashboardAccess(env: NodeJS.ProcessEnv, hasVerifier = false) {
  const local = !env.DASHBOARD_ORIGIN && env.DASHBOARD_DESKTOP !== 'true';
  const lan = local && /^(1|true|yes|on)$/i.test(env.DASHBOARD_LAN_ENABLED ?? '');
  const host = lan ? env.HOST_LAN_IP : '127.0.0.1';
  if (!host || (lan && !privateAddress(host))) throw new Error('Use a private HOST_LAN_IP for the dashboard.');
  const password = env.DASHBOARD_PASSWORD || undefined;
  return { host: env.DASHBOARD_PASSWORD || hasVerifier ? host : '127.0.0.1', password };
}

export function validateFields(changes: Record<string, string>, env: NodeJS.ProcessEnv, preview = false): void {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new Error('Expected settings by name.');
  for (const [key, value] of Object.entries(changes)) {
    const field = byKey.get(key);
    if (!field) throw new Error('Unknown setting.');
    const invalid = new Error('Invalid ' + key);
    if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) throw invalid;
    if (switches.test(key) && /^(1|0|true|false|yes|no|on|off)$/i.test(value)) continue;
    if (field.options && !field.options.includes(value)) throw invalid;
    if (key === 'DASHBOARD_PASSWORD' && value.trim().length < passwordMinimum(env)) throw new Error('Use at least ' + passwordMinimum(env) + ' characters for the dashboard password.');
    if (key === 'MCP_TOKEN' && value.trim().length < 32) throw new Error('Use at least 32 characters for the assistant access token.');
    if (!value && /^(ARI_PASSWORD|MEDIA_WS_PASSWORD|SIP_\d+_PASSWORD|HOST_LAN_IP)$/.test(key)) throw invalid;
    if (!value) continue;
    if (field.pbx && !/^[a-zA-Z0-9_@+.,:%=/-]+$/.test(value)) throw invalid;
    if (formats[key] && !formats[key].test(value)) throw invalid;
    if (key.endsWith('_PORT') && (!/^\d+$/.test(value) || +value < 1 || +value > 65535)) throw invalid;
    if (/(_SECONDS|_MS|_CHARS|MAX_CONCURRENT_CALLS)$/.test(key) && (!/^\d+$/.test(value) || +value > 2147483647)) throw invalid;
    if (key === 'MAX_CONTEXT_PACK_CHARS' && +value === 0) throw invalid;
    if (key.startsWith('COST_') && (!Number.isFinite(+value) || +value < 0)) throw invalid;
    if (key.endsWith('_CALLBACK_NUMBER') && !/^\+[1-9]\d{7,14}$/.test(value.replace(/[ ().-]/g, ''))) throw invalid;
    if (/^(HOST_LAN_IP|SIPERB_SBC_IP)$/.test(key) && isIP(value) !== 4) throw invalid;
    if (key === 'ANDROID_GATEWAY_HOST' && !privateAddress(value)) throw invalid;
    if (key === 'ANDROID_GATEWAY_BIND' && !privateAddress(value) && value !== '127.0.0.1') throw invalid;
    if (key.endsWith('_HOST') && !isIP(value) && !/^[a-z\d][a-z\d.-]*$/i.test(value)) throw invalid;
    if (protocols[key]) {
      const url = URL.parse(value);
      if (!url || !protocols[key].includes(url.protocol) || !url.hostname) throw invalid;
      if (key === 'DASHBOARD_ORIGIN' && value !== url.origin) throw invalid;
    }
    if (key === 'UPDATE_MAINTENANCE_WINDOW' && value.slice(0, 5) === value.slice(6)) throw invalid;
  }
  // Simulations never deploy a service or connect a line.
  if (preview) return;
  const touched = (...keys: string[]) => keys.some(key => Object.hasOwn(changes, key));
  const examineDashboard = touched('DASHBOARD_LAN_ENABLED', 'DASHBOARD_ORIGIN', 'HOST_LAN_IP');
  const verifier = examineDashboard ? readDashboardPassword(env.DATA_DIR || '/data') : undefined;
  if (examineDashboard) dashboardAccess(env, !!verifier);
  if (touched('DASHBOARD_ORIGIN','DASHBOARD_LAN_ENABLED')) {
    const minimum = passwordMinimum(env);
    if (verifier ? !dashboardPasswordMeets(verifier, minimum) : env.DASHBOARD_PASSWORD && env.DASHBOARD_PASSWORD.trim().length < minimum) {
      throw new Error('Set a password of at least ' + minimum + ' characters for this connection.');
    }
  }
  if (touched('DASHBOARD_LAN_ENABLED') && /^(1|true|yes|on)$/i.test(env.DASHBOARD_LAN_ENABLED || '')) {
    if (!env.DASHBOARD_PASSWORD && !verifier) throw new Error('Set a dashboard password before allowing network access.');
    if (env.DASHBOARD_DESKTOP === 'true' || env.DASHBOARD_ORIGIN) throw new Error('Use the configured desktop or HTTPS address for this installation.');
  }
  if (touched('DASHBOARD_PASSWORD', 'MCP_TOKEN') && env.DASHBOARD_PASSWORD && env.DASHBOARD_PASSWORD === env.MCP_TOKEN) throw new Error('Use separate dashboard and MCP credentials.');
  if (touched('GROK_MODE', 'XAI_API_KEY') && env.GROK_MODE?.toLowerCase() === 'live' && !env.XAI_API_KEY) throw new Error('Live mode requires XAI_API_KEY.');
  if (touched('DASHBOARD_ORIGIN') && env.DASHBOARD_ORIGIN && !verifier && !dashboardAccess(env).password) {
    throw new Error('Set a dashboard password before using an HTTPS address.');
  }
  const enabled = (key: string) => /^(1|true|yes|on)$/i.test(env[key] ?? '');
  for (const prefix of ['ANDROID_GW', 'HT813_GW', 'SIPERB']) {
    if (touched(prefix + '_ENABLED', prefix + '_PASSWORD') && enabled(prefix + '_ENABLED') && !env[prefix + '_PASSWORD']) {
      const name = prefix === 'ANDROID_GW' ? 'Android' : prefix === 'HT813_GW' ? 'landline' : 'Siperb';
      throw new Error('Enter the ' + name + ' password before connecting this line.');
    }
  }
  if (Object.keys(changes).some(key => key.startsWith('SIPERB_')) && enabled('SIPERB_ENABLED') && (!env.SIPERB_HOST || !env.SIPERB_USERNAME || !env.SIPERB_SBC_IP)) throw new Error('Complete Siperb configuration.');
  if (touched('UPDATE_AUTO_INSTALL', 'UPDATE_MAINTENANCE_WINDOW') && enabled('UPDATE_AUTO_INSTALL') && !env.UPDATE_MAINTENANCE_WINDOW) throw new Error('Set UPDATE_MAINTENANCE_WINDOW.');
  const ports = [env.MCP_LISTEN_PORT || 8790, env.MEDIA_PORT || 9099, env.DASHBOARD_PORT || 8789, env.ANDROID_GATEWAY_PORT || 8791].map(Number);
  if (touched('MCP_LISTEN_PORT', 'MEDIA_PORT', 'DASHBOARD_PORT', 'ANDROID_GATEWAY_PORT') && new Set(ports).size !== ports.length) throw new Error('Choose distinct dashboard, Android gateway, media and MCP ports.');
}

// Keep preferences referencing a staged gateway or extension with that
// installation. The host commits them to voice.sqlite, never the environment.
export const routingPreferences = new Set(['INBOUND_SCHEDULE','HANDOFF_TARGET','VOICEMAIL_MODE']);
export const draftFile = 'dashboard-pending.sqlite';
export const oldDraft = (file: string) => file.replace(/\.sqlite$/, '.json');
export type Draft = { changes: Record<string, string>; expected: Record<string, string> };
export const fingerprint = (value?: string) => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');

function privateFile(file: string) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077))) throw new Error('Check pending settings permissions.');
  return !!stat;
}

export function readDraft(file: string): Draft {
  const changes: Record<string, string> = {}, expected: Record<string, string> = {};
  if (!privateFile(file)) {
    if (!privateFile(oldDraft(file))) return { changes, expected };
    try {
      const legacy: Draft = JSON.parse(fs.readFileSync(oldDraft(file), 'utf8'));
      for (const [key, value] of Object.entries(legacy.changes)) {
        if (!byKey.has(key) || typeof value !== 'string' || typeof legacy.expected[key] !== 'string') throw new Error();
        changes[key] = value;
        expected[key] = legacy.expected[key];
      }
      return { changes, expected };
    } catch { throw new Error('Check the previous dashboard draft.'); }
  }
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    for (const row of db.prepare('SELECT key, value, expected FROM pending').all()) {
      const key = String(row.key);
      if (!byKey.has(key)) throw new Error('Unexpected pending setting.');
      changes[key] = String(row.value);
      expected[key] = String(row.expected);
    }
  } finally { db.close(); }
  return { changes, expected };
}

export function clearDraft(file: string) {
  // Remove legacy data first, so an interrupted cleanup cannot restore an old credential.
  if (privateFile(oldDraft(file))) fs.unlinkSync(oldDraft(file));
  if (privateFile(file)) fs.unlinkSync(file);
}

// Keep replacement credentials outside the durable call database and its exports.
export function writeCredentials(file: string, draft: Draft) {
  if (!Object.keys(draft.changes).length) return clearDraft(file);
  const tmp = file + '.new';
  fs.closeSync(fs.openSync(tmp, 'wx', 0o600));
  try {
    const db = new DatabaseSync(tmp);
    try {
      db.exec('BEGIN; CREATE TABLE pending (key TEXT PRIMARY KEY, value TEXT NOT NULL, expected TEXT NOT NULL) STRICT');
      const insert = db.prepare('INSERT INTO pending VALUES (?,?,?)');
      for (const [key, value] of Object.entries(draft.changes)) insert.run(key, value, draft.expected[key]);
      db.exec('COMMIT');
    } finally { db.close(); }
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

// Host tooling runs outside the bridge with Node alone. Only write-only inputs
// (and old drafts awaiting their first apply) need the private credentials file.
export function deploymentDraft(db: DatabaseSync, file: string): Draft {
  const row = db.prepare("SELECT value FROM documents WHERE key = 'deployment'").get();
  const stored: Draft | undefined = row && JSON.parse(String(row.value));
  const legacy = readDraft(file);
  return {
    changes: { ...stored?.changes, ...legacy.changes },
    expected: { ...stored?.expected, ...legacy.expected },
  };
}
