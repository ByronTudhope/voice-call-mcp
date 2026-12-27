import fs from 'node:fs';
import path from 'node:path';
import { applySettings, config, loadedPreference, parseConfig, settingKeys, validateConfig } from '../config.ts';
import { database, saveSetting, transaction, readDocument, saveDocument } from '../store.ts';
import { draftFile, fields, fingerprint, deploymentDraft, validateFields, readDraft, oldDraft, writeCredentials, type Draft } from './fields.ts';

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
  OWNER_NAME: 'the owner', AGENT_NAME: 'Ava', OWNER_TIMEZONE: 'UTC', AI_CALLER_ID_NUM: '1002',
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

const managedKeys = () => readDocument<string[]>('dashboard-keys') ?? [];
const pendingDraft = () => deploymentDraft(database(), draftPath());

function effective(saved: Record<string, string>) {
  const env = { ...saved, ...process.env };
  for (const key of managedKeys()) if (settingKeys.has(key) && key in saved) env[key] = saved[key];
  return env;
}

export function settingsView() {
  const saved = preferences();
  const { changes } = pendingDraft();
  const env = effective(saved);
  const managed = managedKeys();
  const rows = fields.map(field => {
    const { key, options } = field;
    const live = env[key] ?? (key === 'INBOUND_SCREENING' ? env.INBOUND_LANDLINE_SCREENING : undefined);
    const source = managed.includes(key) ? 'sqlite' : process.env[key] !== undefined ? 'environment' : saved[key] !== undefined ? 'sqlite' : 'default';
    const pending = key in changes || (settingKeys.has(key) && live !== loadedPreference(key));
    const raw = changes[key] ?? live ?? saved[key];
    const fallback = defaults[key] ?? (options?.[0] === 'true' ? 'false' : options?.[0] ?? '');
    let value = raw ?? fallback;
    if (!value && fallback && !['PSTN_NATIONAL_PREFIX','HANDOFF_ALLOWED_MODES','OUTBOUND_GREET_WAIT_MS'].includes(key)) value = fallback;
    if (value && options?.includes('false')) value = /^(1|true|yes|on)$/i.test(value) ? 'true' : 'false';
    return { ...field, ...(field.secret ? {} : { value, fallback }), configured: !!raw, source, pending, deployment: key in changes };
  });
  const apply = Object.keys(changes).length > 0;
  const restart = rows.some(f => f.pending);
  const pbx = rows.some(f => f.pending && f.pbx);
  const preferencesPending = rows.some(f => f.pending && settingKeys.has(f.key) && !(f.key in changes));
  const notices: string[] = [];
  if (apply) notices.push('Run node scripts/apply-dashboard.ts on the host to update .env.');
  if (pbx) notices.push('Render and install the new Asterisk configuration, then reload the PBX. Use the PBX host for a separate installation.');
  if (apply) notices.push('Recreate the bridge to use the new settings.');
  if (preferencesPending) notices.push('Apply your preferences when all calls have finished, or restart the call service when idle.');
  return { fields: rows, apply, restart, pbx, notices, preferences: preferencesPending };
}

function validateDraft(changes: Record<string, string>, saved: Record<string, string>, staged: Record<string, string> = {}, preview = false) {
  const env = { ...effective(saved), ...staged, ...changes };
  validateFields(changes, env, preview);
  const next = parseConfig(env);
  validateConfig(env, next);
  return next;
}

// Server-only. The parsed object includes credentials.
export function previewConfig(changes: Record<string, string> = {}) {
  const saved = preferences();
  return validateDraft(changes, saved, pendingDraft().changes, true);
}

function stageSettings(changes: Record<string, string>) {
  const saved = preferences();
  const previous = pendingDraft();
  validateDraft(changes, saved, previous.changes);
  const managed = new Set(managedKeys());
  const draft = structuredClone(previous);
  const prefs: Record<string, string> = {};
  for (const [key, value] of Object.entries(changes)) {
    if (settingKeys.has(key)) {
      prefs[key] = value;
      managed.add(key);
      delete draft.changes[key];
      delete draft.expected[key];
    } else if (process.env[key] === value) {
      delete draft.changes[key];
      delete draft.expected[key];
    } else {
      draft.changes[key] = value;
      draft.expected[key] = previous.expected[key] ?? fingerprint(process.env[key]);
    }
  }
  // A restart before applying the host file must still be safe.
  if (Object.keys(prefs).length) validateDraft(prefs, saved);
  const secrets: Draft = { changes: {}, expected: {} };
  for (const field of fields) {
    if (!field.secret || !(field.key in draft.changes)) continue;
    secrets.changes[field.key] = draft.changes[field.key];
    secrets.expected[field.key] = draft.expected[field.key];
    delete draft.changes[field.key];
    delete draft.expected[field.key];
  }
  for (const [key, value] of Object.entries(prefs)) saveSetting(key, value);
  saveDocument('dashboard-keys', JSON.stringify([...managed]));
  saveDocument('deployment', JSON.stringify(draft));
  return secrets;
}

export function saveSettings(changes: Record<string, string>) {
  return updateDraft(() => stageSettings(changes));
}

export function discardDeployment() {
  return updateDraft(() => {
    database().prepare("DELETE FROM documents WHERE key = 'deployment'").run();
    return { changes: {}, expected: {} };
  });
}

function updateDraft(write: () => Draft) {
  // Legacy JSON is read until applied. Convert it under the same SQLite write
  // lock as the main draft so host apply cannot race a replacement.
  const file = draftPath();
  const legacy = oldDraft(file);
  let rollback: Draft | undefined;
  try {
    transaction(() => {
      const previous = readDraft(file);
      const secrets = write();
      if (fs.existsSync(legacy) || JSON.stringify(previous) !== JSON.stringify(secrets)) {
        writeCredentials(file, secrets);
        rollback = previous;
      }
    });
  } catch (error) {
    if (rollback) writeCredentials(file, rollback);
    throw error;
  }
  if (fs.existsSync(file) && fs.existsSync(legacy)) fs.unlinkSync(legacy);
  return settingsView();
}

export function activatePreferences() {
  applySettings(preferences(), managedKeys());
  return settingsView();
}
