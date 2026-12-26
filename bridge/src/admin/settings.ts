import fs from 'node:fs';
import path from 'node:path';
import { config, loadedPreference, parseConfig, settingKeys, validateConfig } from '../config.ts';
import { database, saveSetting, transaction } from '../store.ts';
import { draftFile, fields, fingerprint, readDraft, validateFields, type Draft } from './fields.ts';

const draftPath = () => path.join(config.dataDir, draftFile);
const preferences = (): Record<string, string> => Object.fromEntries(
  database().prepare('SELECT key, value FROM settings').all().map(row => [row.key, row.value]),
);

const builtIn = parseConfig({});
const defaults: Record<string, string> = {
  COMPOSE_PROJECT_NAME: 'mcp-voice-calls', DASHBOARD_PORT: '8789', PBX_SSH_USER: 'voice-tunnel',
  UPDATE_TRACK: 'stable', ARI_USER: 'grokbridge', MEDIA_LISTEN_HOST: '127.0.0.1', MEDIA_PORT: '9099',
  GROK_MODEL: 'grok-voice-latest', GROK_VOICE: 'eve', GROK_LANGUAGE_HINT: 'en', OUTBOUND_GREET_WAIT_MS: '2500',
  INBOUND_VOICE_LANGUAGE: 'en', OUTBOUND_VOICE_LANGUAGE: 'en', VOICE_GREETINGS: '[]', INBOUND_SCHEDULE: '[]',
  OWNER_NAME: 'the owner', AGENT_NAME: 'Ava', OWNER_TIMEZONE: 'UTC', AI_CALLER_ID_NAME: 'Grok AI', AI_CALLER_ID_NUM: '1002',
  ALLOWED_EXTENSIONS: '1001', DENIED_PREFIXES: '+1900,+1976,+449,+4470,+971900,+881,+882,+883,+979',
  MAX_CONCURRENT_CALLS: '2', DEFAULT_CALL_SECONDS: '300', MAX_CALL_SECONDS: '900', RING_TIMEOUT_SECONDS: '30',
  INBOUND_ANSWER_DELAY_MS: '5000', COST_PER_MINUTE_USD: '0.08', COST_PER_TEXT_ITEM_USD: '0.004',
  DISCLOSURE_TEXT: builtIn.disclosure, INBOUND_DISCLOSURE_TEXT: builtIn.inboundDisclosure, VOICEMAIL_GREETING: builtIn.voicemailGreeting,
  INBOUND_SCREENING: 'true', VOICEMAIL_RING_SECONDS: '20', VOICEMAIL_MAX_SECONDS: '45',
  LIVE_LISTEN_TAKEOVER_KEY: '*', HANDOFF_ALLOWED_MODES: 'warm,cold,monitored', HANDOFF_TARGET: '1006',
  HANDOFF_CONNECT_TONE: 'true', HANDOFF_RING_SECONDS: '30', HANDOFF_BRIEF_MAX_SECONDS: '30', HANDOFF_MONITOR_MAX_SECONDS: '3600',
  MCP_LISTEN_HOST: '127.0.0.1', MCP_LISTEN_PORT: '8790', WAIT_DEFAULT_SECONDS: '20', WAIT_MAX_SECONDS: '25',
  MAX_CONTEXT_PACK_CHARS: '200000', OPERATOR_QUESTION_TIMEOUT_SECONDS: '300', CALL_WEBHOOK_TIMEOUT_MS: '3000',
  SCREENED_CALL_DEBOUNCE_MS: '120000', ANDROID_GW_USERNAME: 'android-gw', HT813_GW_USERNAME: 'ht813-gw',
  ANDROID_GW_ENDPOINT: 'android-gw', PSTN_NATIONAL_PREFIX: '0', PSTN_INTERNATIONAL_PREFIX: '00', MCP_CARRIER_CURRENCY: 'USD',
};

export function settingsView() {
  const saved = preferences();
  const { changes } = readDraft(draftPath());
  const rows = fields.map(field => {
    const { key, options } = field;
    const live = process.env[key] ?? (key === 'INBOUND_SCREENING' ? process.env.INBOUND_LANDLINE_SCREENING : undefined);
    const source = live !== undefined ? 'environment' : saved[key] !== undefined ? 'sqlite' : 'default';
    const pending = key in changes || (live === undefined && saved[key] !== loadedPreference(key));
    const raw = changes[key] ?? live ?? saved[key];
    const fallback = defaults[key] ?? (options?.[0] === 'true' ? 'false' : options?.[0] ?? '');
    let value = raw ?? fallback;
    if (value && options?.includes('false')) value = /^(1|true|yes|on)$/i.test(value) ? 'true' : 'false';
    return { ...field, ...(field.secret ? {} : { value }), configured: !!raw, source, pending };
  });
  const apply = Object.keys(changes).length > 0;
  const restart = rows.some(f => f.pending);
  const pbx = rows.some(f => f.pending && f.pbx);
  const notices: string[] = [];
  if (apply) notices.push('Run node scripts/apply-dashboard.ts on the host to update .env.');
  if (pbx) notices.push('Render and install the new Asterisk configuration, then reload the PBX. Use the PBX host for a separate installation.');
  if (restart) notices.push('Recreate the bridge to use the new settings.');
  return { fields: rows, apply, restart, pbx, notices };
}

function validateDraft(changes: Record<string, string>, saved: Record<string, string>) {
  const env = { ...saved, ...process.env, ...changes };
  validateFields(changes, env);
  const next = parseConfig(env);
  validateConfig(env, next);
  return next;
}

// Server-only. The parsed object includes credentials.
export function previewConfig(changes: Record<string, string> = {}) {
  const saved = preferences();
  return validateDraft({ ...readDraft(draftPath()).changes, ...changes }, saved);
}

function writeDraft(draft: Draft) {
  const file = draftPath();
  if (!Object.keys(draft.changes).length) {
    fs.rmSync(file, { force: true });
    return;
  }
  const tmp = file + '.new';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(draft));
    fs.fsyncSync(fd);
    fs.renameSync(tmp, file);
  } finally {
    fs.closeSync(fd);
    fs.rmSync(tmp, { force: true });
  }
}

export function saveSettings(changes: Record<string, string>) {
  const saved = preferences();
  const previous = readDraft(draftPath());
  validateDraft({ ...previous.changes, ...changes }, saved);
  const draft = structuredClone(previous);
  const prefs: Record<string, string> = {};
  for (const [key, value] of Object.entries(changes)) {
    if (settingKeys.has(key) && process.env[key] === undefined) prefs[key] = value;
    else if (process.env[key] === value) {
      delete draft.changes[key];
      delete draft.expected[key];
    } else {
      draft.changes[key] = value;
      draft.expected[key] = previous.expected[key] ?? fingerprint(process.env[key]);
    }
  }
  // A restart before applying the host file must still be safe.
  if (Object.keys(prefs).length) validateDraft(prefs, saved);
  let staged = false;
  try {
    transaction(() => {
      for (const [key, value] of Object.entries(prefs)) saveSetting(key, value);
      if (Object.keys(changes).some(key => !(key in prefs))) {
        writeDraft(draft);
        staged = true;
      }
    });
  } catch (error) {
    if (staged) writeDraft(previous);
    throw error;
  }
  return settingsView();
}
