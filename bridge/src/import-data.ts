import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import type { Contact } from './phone-book.ts';
import { installedRevision, jsonFile, InstallationImportError, removeLegacyCopies } from './import-source.ts';
import { checkDatabase, checkedVoiceRecords, unresolvedLinks } from './import-verify.ts';

const preserveLocalSetting = (key: string) => !/^(?:DASHBOARD_(?!DATE_FORMAT$)|MCP_TOKEN$|MCP_LISTEN_|ARI_|PBX_|MEDIA_|COMPOSE_|AST_CONTAINER$|UPDATE_|ENABLE_REAL_WORLD_DIALLING$|HOST_LAN_IP$|E2E_ISOLATED$)/.test(key);

export async function prepareOwnerImport(stage: string, source: NodeJS.ProcessEnv) {
  const file = (name: string) => path.join(stage, name);
  const environment: NodeJS.ProcessEnv = {
    DATA_DIR: stage, PROMPT_FILE: file('base.md'), OPERATOR_RULES_FILE: file('operator-rules.md'),
    TRUSTED_CALLERS_FILE: file('trusted-callers.json'),
  };
  for (const key of ['HOME_COUNTRY_CODE', 'DENIED_PREFIXES', 'PSTN_NATIONAL_PREFIX', 'PSTN_INTERNATIONAL_PREFIX',
    'INBOUND_SCREENING', 'INBOUND_LANDLINE_SCREENING', 'SCREENED_RING_EXTENSION', 'LIVE_LISTEN_ENABLED',
    'HANDOFF_ALLOWED_MODES', 'HANDOFF_DEFAULT_MODE', 'HANDOFF_INBOUND_MODE']) environment[key] = source[key];
  const systemCopy = file('phone-system.sqlite');
  const voiceCopy = file('voice.sqlite');
  let original: ReturnType<typeof checkedVoiceRecords> | undefined;
  let saved: Record<string, string> = {};
  let managed: string[] = [];
  let aliases = jsonFile<Record<string, string>>(stage, 'device-names.json') ?? {};
  if (fs.existsSync(voiceCopy)) {
    const db = new DatabaseSync(voiceCopy);
    try {
      checkDatabase(db, 'source voice');
      if (db.prepare('PRAGMA application_id').get()?.application_id !== 0x564f4943) throw new InstallationImportError('Use a voice.sqlite from Voice Call MCP.');
      saved = Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(row => [String(row.key), String(row.value)]));
      const document = db.prepare('SELECT value FROM documents WHERE key = ?');
      managed = JSON.parse(String(document.get('dashboard-keys')?.value ?? '[]'));
      aliases = JSON.parse(String(document.get('device-names')?.value ?? JSON.stringify(aliases)));
      original = checkedVoiceRecords(db);
    } finally { db.close(); }
  }
  if (fs.existsSync(systemCopy)) {
    const { upgradeSystem } = await import('./system-schema.ts');
    const db = new DatabaseSync(systemCopy);
    try {
      db.exec('PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; BEGIN IMMEDIATE');
      upgradeSystem(db);
      checkDatabase(db, 'source phone system');
      db.exec('COMMIT');
    } finally { db.close(); }
  }

  let revision = installedRevision(stage);
  if (source.PHONE_SYSTEM_REVISION && source.PHONE_SYSTEM_REVISION !== revision) {
    throw new InstallationImportError('The source environment and installed phone system select different revisions.');
  }
  process.env = { ...environment, PHONE_SYSTEM_REVISION: revision };
  const { settingKeys, config } = await import('./config.ts');
  const { legacySystem, validateSystem } = await import('./phone-system.ts');
  const { installSystem, readSystem, stageSystem, unlinkedRoutes, incompleteAccounts } = await import('./system-store.ts');
  const { readPlan, readSchedule, previewLocal } = await import('./schedules.ts');
  const { normalizeNumber } = await import('./numbers.ts');
  const sourceEffective = { ...saved, ...source };
  for (const key of managed) if (settingKeys.has(key) && Object.hasOwn(saved, key)) sourceEffective[key] = saved[key];
  const existingVersion = readSystem(stage, revision ?? '', true);
  if (!existingVersion) {
    const legacy = legacySystem(sourceEffective, aliases);
    if ([legacy.extensions, legacy.gateways, legacy.providers, legacy.assistants].some(rows => rows.length)) {
      const profile = validateSystem(legacy, true);
      if (incompleteAccounts(profile).length) throw new InstallationImportError('The previous installation contains incomplete phone accounts. Complete them in the source or supply its matching environment file.');
      stageSystem(stage, '', '', profile);
      revision = installSystem(stage, '', next => next?.revision);
    }
  }
  const activeVersion = readSystem(stage, revision ?? '');
  const pendingVersion = readSystem(stage, revision ?? '', true);
  const active = activeVersion && validateSystem(activeVersion.data);
  const pending = pendingVersion && pendingVersion.revision !== revision ? validateSystem(pendingVersion.data, true) : undefined;
  if (active && unlinkedRoutes(active, sourceEffective).length) {
    throw new InstallationImportError('The installed source has unresolved phone or routing references. Review its screening, transfer and incoming rules.');
  }
  const schedule = readPlan(sourceEffective.INBOUND_SCHEDULE);
  if (sourceEffective.INBOUND_SCHEDULE !== undefined) sourceEffective.INBOUND_SCHEDULE = JSON.stringify(schedule);
  environment.PHONE_SYSTEM_REVISION = revision;
  for (const key of settingKeys) if (sourceEffective[key] !== undefined) environment[key] = sourceEffective[key];
  process.env = environment;
  const { adoptDocuments, closeStore, database, readDocument, saveDocument, saveSetting, transaction } = await import('./store.ts');
  const { draftFile, deploymentDraft, fields, readDraft, writeCredentials } = await import('./admin/fields.ts');
  const db = database();
  try {
    const publicFields = new Set(fields.filter(field => !field.secret).map(field => field.key));
    const permittedSecret = new Set(fields.filter(field => field.secret && preserveLocalSetting(field.key)).map(field => field.key));
    const draftPath = file(draftFile);
    const oldDraft = deploymentDraft(db, draftPath);
    const pendingEnv = { ...sourceEffective, ...oldDraft.changes };
    const unresolvedPending = (pending ?? active) ? unlinkedRoutes((pending ?? active)!, pendingEnv).length : 0;
    if (pendingEnv.INBOUND_SCHEDULE !== undefined) readSchedule(pendingEnv.INBOUND_SCHEDULE, pending ?? active, true);
    const privateDraft = readDraft(draftPath);
    const changes: Record<string, string> = {}, expected: Record<string, string> = {};
    const secretChanges: Record<string, string> = {}, secretExpected: Record<string, string> = {};
    for (const [key, value] of Object.entries({ ...oldDraft.changes, ...privateDraft.changes })) {
      if (!preserveLocalSetting(key)) continue;
      if (publicFields.has(key)) {
        changes[key] = value;
        expected[key] = oldDraft.expected[key];
      } else if (permittedSecret.has(key)) {
        secretChanges[key] = value;
        secretExpected[key] = oldDraft.expected[key];
      }
    }
    transaction(() => {
      for (const key of settingKeys) {
        if (sourceEffective[key] !== undefined) saveSetting(key, sourceEffective[key]!);
      }
      if (Object.keys(changes).length) saveDocument('deployment', JSON.stringify({ changes, expected }));
      else db.prepare("DELETE FROM documents WHERE key = 'deployment'").run();
      db.prepare("DELETE FROM documents WHERE key = 'update-check'").run();
      if (Object.keys(aliases).length) saveDocument('device-names', JSON.stringify(aliases));
      const legacyContacts = jsonFile<Contact[]>(stage, 'contacts.json');
      if (legacyContacts && !readDocument<Contact[]>('contacts')?.length) saveDocument('contacts', JSON.stringify(legacyContacts));
    });
    writeCredentials(draftPath, { changes: secretChanges, expected: secretExpected });
    if (source.XAI_API_KEY && !db.prepare('SELECT 1 FROM voice_providers LIMIT 1').get()) {
      const { saveProfile } = await import('./profiles.ts');
      saveProfile({ action: 'saveProfile', collection: 'accounts', values: {
        name: 'Previous voice account', adapter: config.voiceProvider,
        mode: source.GROK_MODE === 'live' ? 'live' : 'mock', key: source.XAI_API_KEY,
        minute: config.costPerMinute, item: config.costPerTextItem,
      } }, [], []);
    }
    const referencedVoiceKeys = db.prepare('SELECT id,api_key_ref FROM voice_providers WHERE api_key_ref IS NOT NULL').all();
    if (referencedVoiceKeys.length || fs.existsSync(file('voice-keys.sqlite'))) {
      if (!fs.existsSync(file('voice-keys.sqlite'))) throw new InstallationImportError('The source voice accounts reference a missing private key store.');
      const keys = new DatabaseSync(file('voice-keys.sqlite'));
      try {
        checkDatabase(keys, 'private voice key');
        const has = keys.prepare('SELECT 1 FROM credentials WHERE id = ? AND account_id = ?');
        if (referencedVoiceKeys.some(row => !has.get(row.api_key_ref, row.id))) {
          throw new InstallationImportError('Some source voice accounts reference missing keys.');
        }
      } finally { keys.close(); }
    }
    adoptDocuments();
    const contacts = readDocument<Contact[]>('contacts') ?? [];
    const numbers = contacts.flatMap(contact => contact.numbers.map(row => normalizeNumber(row.number)));
    if (numbers.some(number => !/^(?:[1-9]\d{1,5}|\+[1-9]\d{6,14})$/.test(number)) || new Set(numbers).size !== numbers.length ||
        contacts.some(c => !c.id || !c.name || !c.numbers.length) || new Set(contacts.map(c => c.id)).size !== contacts.length) {
      throw new InstallationImportError('The source contacts contain invalid or duplicate contact IDs or numbers.');
    }
    const { listContacts } = await import('./phone-book.ts');
    const final = checkedVoiceRecords(db);
    if (original && !isDeepStrictEqual(original, final)) throw new InstallationImportError('Call, transcript, question or callback records did not reconcile.');
    const sample = '2026-01-05T09:00';
    const sourceRules = readSchedule(sourceEffective.INBOUND_SCHEDULE, active);
    for (const gateway of active?.gateways ?? []) {
      if (!isDeepStrictEqual(previewLocal(sourceRules, gateway.id, sample, config.timezone),
          previewLocal(config.inboundSchedule, gateway.id, sample, config.timezone))) {
        throw new InstallationImportError('A representative incoming route did not match the source.');
      }
    }
    checkDatabase(db, 'local voice');
    const { digest: _digest, ...counts } = final;
    return { ...counts, installedRevision: revision, contacts: listContacts().length, extensions: active?.extensions.length ?? 0,
      gateways: active?.gateways.length ?? 0, schedules: schedule.schedules.length, hasPending: !!pending || !!Object.keys(oldDraft.changes).length,
      unresolvedHistory: unresolvedLinks(db), unresolvedPending };
  } finally {
    closeStore();
    removeLegacyCopies(stage);
  }
}
