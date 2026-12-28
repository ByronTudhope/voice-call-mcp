import { attachKeys, sharedVoiceKey } from '../voice-keys.ts';
import { voiceLibrary, saveProfile, selectedProfile } from '../profiles.ts';
import { retentionPolicy } from './history.ts';
import { countryRegions } from '../gateways.ts';
import { hasManager } from './manager.ts';
import { missingRule, phoneSettings, unlinkedRoutes } from '../system-store.ts';
import { readPlan } from '../schedules.ts';
import { voiceProviders } from '../voice-catalog.ts';
import { syncPbxExtensions, publicEquipment, equipment, editEquipment, discardEquipment } from './equipment.ts';
import fs from 'node:fs';
import path from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { applySettings, config, loadedPreference, parseConfig, settingKeys, validateConfig } from '../config.ts';
import { database, saveSetting, transaction, readDocument, saveDocument } from '../store.ts';
import { routingPreferences, draftFile, fields, fingerprint, deploymentDraft, validateFields, readDraft, oldDraft, writeCredentials, type Draft } from './fields.ts';

const draftPath = () => path.join(config.dataDir, draftFile);
const preferences = (): Record<string, string> => Object.fromEntries(
  database().prepare('SELECT key, value FROM settings').all().map(row => [row.key, row.value]),
);

const builtIn = parseConfig({});
const defaults: Record<string, string> = {
  COMPOSE_PROJECT_NAME: 'mcp-voice-calls', DASHBOARD_PORT: '8789',
  UPDATE_TRACK: 'stable', MEDIA_LISTEN_HOST: '127.0.0.1', MEDIA_PORT: '9099',
  GROK_MODEL: 'grok-voice-latest', GROK_VOICE: 'eve', GROK_LANGUAGE_HINT: 'en', OUTBOUND_GREET_WAIT_MS: '2500',
  INBOUND_VOICE_LANGUAGE: 'en', OUTBOUND_VOICE_LANGUAGE: 'en', VOICE_GREETINGS: '[]', INBOUND_SCHEDULE: '[]',
  OWNER_NAME: 'the owner', AGENT_NAME: 'Ava', OWNER_TIMEZONE: 'UTC', AI_CALLER_ID_NUM: '1002',
  ALLOWED_EXTENSIONS: '1001', DENIED_PREFIXES: '+1900,+1976,+449,+4470,+971900,+881,+882,+883,+979',
  MAX_CONCURRENT_CALLS: '2', DEFAULT_CALL_SECONDS: '300', MAX_CALL_SECONDS: '3600', RING_TIMEOUT_SECONDS: '30',
  INBOUND_ANSWER_DELAY_MS: '5000', COST_PER_MINUTE_USD: '0.08', COST_PER_TEXT_ITEM_USD: '0.004',
  DISCLOSURE_TEXT: builtIn.disclosure, INBOUND_DISCLOSURE_TEXT: builtIn.inboundDisclosure, VOICEMAIL_GREETING: builtIn.voicemailGreeting,
  VOICEMAIL_ENABLED:'true', INBOUND_SCREENING: 'true', VOICEMAIL_RING_SECONDS: '20', VOICEMAIL_MAX_SECONDS: '45',
  LIVE_LISTEN_TAKEOVER_KEY: '*', HANDOFF_ALLOWED_MODES: 'warm,cold,monitored', HANDOFF_TARGET: '',
  HANDOFF_CONNECT_TONE: 'true', HANDOFF_RING_SECONDS: '30', HANDOFF_BRIEF_MAX_SECONDS: '30', HANDOFF_MONITOR_MAX_SECONDS: '3600',
  MCP_LISTEN_HOST: '127.0.0.1', MCP_LISTEN_PORT: '8790', WAIT_DEFAULT_SECONDS: '20', WAIT_MAX_SECONDS: '25',
  MAX_CONTEXT_PACK_CHARS: '200000', OPERATOR_QUESTION_TIMEOUT_SECONDS: '300', CALL_WEBHOOK_TIMEOUT_MS: '3000',
  SCREENED_CALL_DEBOUNCE_MS: '120000', ANDROID_GW_USERNAME: 'android-gw', HT813_GW_USERNAME: 'ht813-gw',
  ANDROID_GW_ENDPOINT: 'android-gw', PSTN_NATIONAL_PREFIX: '0', PSTN_INTERNATIONAL_PREFIX: '00', MCP_CARRIER_CURRENCY: 'USD',
};

const managedKeys = () => readDocument<string[]>('dashboard-keys') ?? [];
const phoneChange = (key:string) => phoneSettings.has(key) || settingKeys.has(key) || key==='XAI_API_KEY';
export function pendingPhoneSettings(changes = pendingDraft().changes) {
  return Object.keys(changes).some(phoneChange);
}
function keepChanges(draft:Draft, keep:(key:string)=>boolean) {
  for (const key of Object.keys(draft.changes)) if (!keep(key)) {
    delete draft.changes[key];
    delete draft.expected[key];
  }
  return draft;
}

export function pendingDraft() {
  const draft = deploymentDraft(database(),draftPath());
  // Older desktop builds offered the container bind address as a user setting.
  // A reset to the already published loopback endpoint needs no deployment.
  if (hasManager() && process.env.MCP_LISTEN_HOST==='0.0.0.0' && draft.changes.MCP_LISTEN_HOST==='127.0.0.1') {
    delete draft.changes.MCP_LISTEN_HOST;
    delete draft.expected.MCP_LISTEN_HOST;
  }
  return draft;
}
const undoKey = randomBytes(32);
const credentialPairs = [
  ['CALL_WEBHOOK_URL','CALL_WEBHOOK_SECRET'], ['XAI_REALTIME_URL','XAI_API_KEY'], ['ARI_URL','ARI_PASSWORD'],
];
const undoFields = (key:string,draft:Draft) => credentialPairs.find(pair =>
  pair.includes(key) && pair.every(field => Object.hasOwn(draft.changes,field))) ?? [key];
const undoVersion = (key:string,draft:Draft,env:NodeJS.ProcessEnv) => createHmac('sha256',undoKey)
  .update(JSON.stringify(undoFields(key,draft).map(k=>[k,draft.changes[k],draft.expected[k],env[k]]))).digest('hex');

function effective(saved: Record<string, string>) {
  const env = { ...saved, ...process.env };
  env.XAI_API_KEY = sharedVoiceKey(database()) ?? process.env.XAI_API_KEY;
  for (const key of managedKeys()) if (settingKeys.has(key) && key in saved) env[key] = saved[key];
  return env;
}

export function settingsView() {
  const saved = preferences();
  const draft = pendingDraft();
  const { changes } = draft;
  const env = effective(saved);
  const managed = managedKeys();
  const rows = fields.map(field => {
    const { key, options } = field;
    const live = env[key] ?? (key === 'INBOUND_SCREENING' ? env.INBOUND_LANDLINE_SCREENING : undefined);
    const source = managed.includes(key) ? 'sqlite' : process.env[key] !== undefined ? 'environment' : saved[key] !== undefined ? 'sqlite' : 'default';
    const pending = key in changes || (key==='XAI_API_KEY' ? (live??'')!==config.xaiKey : settingKeys.has(key) && live !== loadedPreference(key));
    const raw = changes[key] ?? live ?? saved[key];
    const fallback = defaults[key] ?? (options?.[0] === 'true' ? 'false' : options?.[0] ?? '');
    let value = raw ?? fallback;
    if (!value && fallback && !['PSTN_NATIONAL_PREFIX','HANDOFF_ALLOWED_MODES','OUTBOUND_GREET_WAIT_MS'].includes(key)) value = fallback;
    if (value && options?.includes('false')) value = /^(1|true|yes|on)$/i.test(value) ? 'true' : 'false';
    return { ...field, ...(field.secret ? {} : { value, fallback }), configured: !!raw, source, pending,
      deployment: key in changes, hostOnly: key in changes && !phoneChange(key), ...(key in changes ? { undo: undoVersion(key,draft,env), undoFields:undoFields(key,draft) } : {}) };
  });
  const system = publicEquipment({ ...env, ...changes }, env);
  const apply = system.pending || pendingPhoneSettings(changes);
  const restart = system.pending || rows.some(f => f.pending);
  const pbx = system.pending || rows.some(f => f.pending && f.pbx);
  const preferencesPending = rows.some(f => f.pending && (settingKeys.has(f.key) || f.key==='XAI_API_KEY') && !(f.key in changes));
  const deploymentVersion = createHmac('sha256',undoKey).update(JSON.stringify([draft,system.revision])).digest('hex');
  const plan = readPlan(changes.INBOUND_SCHEDULE ?? env.INBOUND_SCHEDULE);
  return { firstSetup:!config.ariPassword && !config.system, fields: rows, system, plan, library:voiceLibrary(), retention:retentionPolicy(), voiceProviders, countryRegions, desktop:env.DASHBOARD_DESKTOP === 'true', apply, restart, pbx, deploymentVersion, preferences: preferencesPending };
}

function validateDraft(changes: Record<string, string>, saved: Record<string, string>, staged: Record<string, string> = {}, preview = false, useDraft = preview) {
  const env = { ...effective(saved), ...staged, ...changes };
  validateFields(changes, env, preview);
  const stagedSystem = useDraft ? equipment(env) : undefined;
  const profile = stagedSystem?.pending ? stagedSystem.data : undefined;
  const next = parseConfig(env,profile,!!profile);
  validateConfig(env,next,!!profile);
  if (profile) for (const key of unlinkedRoutes(profile,env)) {
    if (!Object.hasOwn(changes,key)) continue;
    if (key === 'INBOUND_SCHEDULE') {
      const previous = readPlan(staged.INBOUND_SCHEDULE ?? effective(saved).INBOUND_SCHEDULE);
      const broken = readPlan(env.INBOUND_SCHEDULE).rules.filter(r=>missingRule(profile,r));
      if (broken.every(r=>previous.rules.some(old=>old.line===r.line && old.target===r.target && old.scheduleId===r.scheduleId))) continue;
      throw new Error('Choose a configured gateway and phone for the rule.');
    }
    throw new Error('Choose a configured phone for screening or transfers.');
  }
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
  const active = effective(saved);
  if (changes.ARI_PASSWORD && !active.ARI_PASSWORD && !(changes.ARI_USER || previous.changes.ARI_USER || active.ARI_USER)) {
    throw new Error('Enter the phone control username.');
  }
  const phones = equipment({...active,...previous.changes});
  if ((active.PHONE_SYSTEM_REVISION || phones.pending) && Object.keys(changes).some(key =>
    /^(?:AI_CALLER_ID_NUM|ALLOWED_EXTENSIONS|CALL_WEBHOOK_(?:URL|SECRET|AUTH)|CALL_ENDED_WEBHOOK|GW_DIAL_FORMAT|SIP_.*|SIPERB_.*|ANDROID_GW_.*|HT813_GW_.*|MCP_(?:ANDROID|LANDLINE)_.*|MCP_GATEWAY(?:_.*)?)$/.test(key))) {
    throw new Error('Edit this item in Gateways, Extensions or Assistants.');
  }
  validateDraft(changes, saved, previous.changes, false, true);
  const managed = new Set(managedKeys());
  const draft = structuredClone(previous);
  const prefs: Record<string, string> = {};
  // Listening requires a transfer phone. Keep related changes together, but
  // release them if the user reverts the switch before installation.
  const on = (value?:string) => /^(true|yes|1|on)$/i.test(value ?? '');
  const listening = changes.LIVE_LISTEN_ENABLED ?? previous.changes.LIVE_LISTEN_ENABLED;
  const listenChanged = listening !== undefined && on(listening) !== on(active.LIVE_LISTEN_ENABLED);
  const updates = { ...changes };
  if (!phones.pending && !listenChanged) {
    for (const key of routingPreferences) if (key in draft.changes) updates[key] ??= draft.changes[key];
  }
  for (const [key, value] of Object.entries(updates)) {
    const paired = phones.pending || (listenChanged && key !== 'INBOUND_SCHEDULE');
    if (paired && routingPreferences.has(key)) {
      if (active[key] === value) {
        delete draft.changes[key];
        delete draft.expected[key];
      } else {
        draft.changes[key] = value;
        draft.expected[key] ??= fingerprint(active[key]);
      }
    } else if (key==='XAI_API_KEY') {
      database().prepare("INSERT OR REPLACE INTO voice_keys.credentials VALUES ('shared','shared',?)").run(value);
      delete draft.changes[key];
      delete draft.expected[key];
    } else if (settingKeys.has(key)) {
      prefs[key] = value;
      managed.add(key);
      delete draft.changes[key];
      delete draft.expected[key];
    } else if (process.env[key] === value || (key === 'VOICEMAIL_EXTENSION' && !value && !process.env[key]) ||
               (key === 'LIVE_LISTEN_ENABLED' && !listenChanged)) {
      delete draft.changes[key];
      delete draft.expected[key];
    } else {
      draft.changes[key] = value;
      draft.expected[key] = previous.expected[key] ?? fingerprint(process.env[key]);
    }
  }
  // A restart before applying the host file must still be safe.
  if (Object.keys(prefs).length) validateDraft(prefs, saved);
  for (const [key, value] of Object.entries(prefs)) saveSetting(key, value);
  saveDocument('dashboard-keys', JSON.stringify([...managed]));
  return saveDraft(draft);
}

function saveDraft(draft: Draft): Draft {
  const secrets: Draft = { changes: {}, expected: {} };
  for (const field of fields) {
    if (!field.secret || !(field.key in draft.changes)) continue;
    secrets.changes[field.key] = draft.changes[field.key];
    secrets.expected[field.key] = draft.expected[field.key];
    delete draft.changes[field.key];
    delete draft.expected[field.key];
  }
  saveDocument('deployment', JSON.stringify(draft));
  return secrets;
}

export function editProfile(input:Parameters<typeof saveProfile>[0]) {
  const live = effective(preferences());
  const next = {...live,...pendingDraft().changes};
  const profiles = [next,live].flatMap(env=>readPlan(env.INBOUND_SCHEDULE).rules.map(rule=>rule.profileId || ''));
  saveProfile(input,[equipment(next).data,equipment(live,false).data],profiles);
  return settingsView();
}

export function syncExtensions(resources:string[]) {
  syncPbxExtensions(resources,{...effective(preferences()),...pendingDraft().changes});
  return settingsView();
}

export function saveEquipment(input:Parameters<typeof editEquipment>[0]) {
  transaction(() => {
    if (input.collection==='assistants' && input.remove && voiceLibrary().profiles.some(p=>p.agentId===input.id || p.recipientId===input.id))
      throw new Error('Choose a different agent on the assistant profile first.');
    if (input.collection==='gateways' && input.values?.profileId) selectedProfile(undefined,undefined,String(input.values.profileId));
    const related = editEquipment(input,{ ...effective(preferences()), ...pendingDraft().changes });
    if (Object.keys(related).length) stageSettings(related);
  });
  return settingsView();
}

export function saveSettings(changes: Record<string, string>, previousSchedule?:string, previous?:Record<string,string>, saveInstructions?:()=>void) {
  if (changes.INBOUND_SCHEDULE) {
    for (const rule of readPlan(changes.INBOUND_SCHEDULE).rules) if (rule.profileId) selectedProfile(undefined,undefined,rule.profileId);
  }
  if ('XAI_API_KEY' in changes) attachKeys(database(),config.dataDir);
  if (hasManager() && Object.keys(changes).some(key=>key.startsWith('ANDROID_GATEWAY_'))) {
    throw new Error('The installation manager sets the Android pairing address and port.');
  }
  if (hasManager() && ['MCP_LISTEN_HOST','MCP_LISTEN_PORT','DASHBOARD_PORT','DASHBOARD_ORIGIN','DASHBOARD_LAN_ENABLED'].some(key=>key in changes)) {
    throw new Error('The installation manager sets the dashboard and MCP addresses.');
  }
  if ('COMPOSE_PROJECT_NAME' in changes) throw new Error('The installation name is managed by the host.');
  return updateDraft(() => {
    if (previous) {
      for (const field of settingsView().fields) {
        if (Object.hasOwn(changes,field.key) && Object.hasOwn(previous,field.key) &&
            'value' in field && previous[field.key] !== field.value) {
          throw new Error('Someone changed this setting. Reopen the section to see the latest value.');
        }
      }
    }
    if (previousSchedule !== undefined && 'INBOUND_SCHEDULE' in changes &&
        previousSchedule !== (pendingDraft().changes.INBOUND_SCHEDULE || effective(preferences()).INBOUND_SCHEDULE || '[]')) {
      throw new Error('Another edit changed your schedules. Reopen this page to review the new hours.');
    }
    if ('XAI_API_KEY' in changes || 'GROK_MODE' in changes) {
      const pending = pendingDraft().changes;
      if (pending.XAI_REALTIME_URL || changes.XAI_REALTIME_URL) throw new Error('Finish the voice service address change before replacing its credentials.');
      changes = {...Object.fromEntries(Object.entries(pending).filter(([k])=>k==='GROK_MODE' || k==='XAI_API_KEY')),...changes};
      if ('XAI_API_KEY' in changes) attachKeys(database(),config.dataDir);
    }
    const draft = Object.keys(changes).length ? stageSettings(changes) : saveDraft(pendingDraft());
    saveInstructions?.();
    return draft;
  });
}

export function discardDeployment() {
  return updateDraft(() => {
    discardEquipment(effective(preferences()));
    database().prepare("DELETE FROM documents WHERE key = 'deployment'").run();
    return { changes: {}, expected: {} };
  });
}

export function discardPendingSetting(key: string, version: string) {
  return updateDraft(() => {
    const draft = pendingDraft();
    const saved = preferences();
    const active = effective(saved);
    if (!fields.some(field => field.key === key) || !Object.hasOwn(draft.changes,key) ||
        undoVersion(key,draft,active) !== version) {
      throw new Error('Someone edited this setting. Reopen Settings and try again.');
    }
    for (const field of undoFields(key,draft)) {
      delete draft.changes[field];
      delete draft.expected[field];
    }
    const env = { ...active, ...draft.changes };
    validateFields(draft.changes,env);
    validateDraft({},saved,draft.changes,false,true);
    if (routingPreferences.has(key)) {
      const phones = equipment(env);
      if (phones.pending && unlinkedRoutes(phones.data,env).includes(key)) {
        throw new Error('This change is needed by the pending phone settings.');
      }
    }
    return saveDraft(draft);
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

export function reloadPreferences() {
  applySettings(preferences(), managedKeys(),sharedVoiceKey(database()));
}

export function activatePreferences() {
  reloadPreferences();
  return settingsView();
}

export function installationSettings(overrides:NodeJS.ProcessEnv = {}, includeDraft = true) {
  const draft = includeDraft ? keepChanges(pendingDraft(),phoneChange) : {changes:{},expected:{}} as Draft;
  const active = effective(preferences());
  for (const [key,value] of Object.entries(draft.changes)) {
    if (active[key] !== value && fingerprint(active[key]) !== draft.expected[key]) {
      throw new Error('Settings changed during setup. Review the saved changes first.');
    }
  }
  const env = {...active,...draft.changes,...overrides};
  validateFields(draft.changes,env);
  const system = equipment(env,includeDraft);
  const next = parseConfig(env,system.data);
  validateConfig(env,next);
  return {draft,env,system,next};
}

export function commitPhonePreferences(changes:Record<string,string>) {
  const managed = new Set(managedKeys());
  if ('XAI_API_KEY' in changes) attachKeys(database(),config.dataDir);
  for (const [key,value] of Object.entries(changes)) {
    if (key==='XAI_API_KEY') {
      database().prepare("INSERT OR REPLACE INTO voice_keys.credentials VALUES ('shared','shared',?)").run(value);
    } else if (settingKeys.has(key)) {
      // The schedule was validated against the new phones, not the old revision.
      database().prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run(key,value);
      managed.add(key);
    }
  }
  saveDocument('dashboard-keys', JSON.stringify([...managed]));
  const remaining = keepChanges(pendingDraft(),key=>!phoneChange(key));
  // saveDraft separates credentials from the main database. The credential
  // file is updated only after the phone transaction commits.
  saveDraft(remaining);
}

export function finishPhoneCredentials() {
  const file = draftPath();
  const secrets = keepChanges(readDraft(file),key=>!phoneChange(key) && fields.some(field=>field.key===key && field.secret));
  writeCredentials(file,secrets);
  if (fs.existsSync(oldDraft(file))) fs.unlinkSync(oldDraft(file));
}
