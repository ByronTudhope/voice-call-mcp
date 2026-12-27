import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type { PhoneSystem } from './phone-system.ts';
import { readRates } from './rates.ts';

export type SystemVersion = { revision: string; base: string; data: unknown };
export type SystemSlot = 'installed' | 'draft';
const applicationId = 0x564f5048;
const schemaVersion = 2;

const schema = `
  CREATE TABLE config_versions (
    id TEXT PRIMARY KEY, base_id TEXT REFERENCES config_versions(id),
    state TEXT NOT NULL CHECK(state IN ('draft','active','superseded')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, activated_at TEXT, legacy_base_id TEXT
  ) STRICT;
  CREATE UNIQUE INDEX config_active ON config_versions(state) WHERE state = 'active';
  CREATE UNIQUE INDEX config_draft ON config_versions(state) WHERE state = 'draft';
  CREATE TABLE credentials (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, purpose TEXT NOT NULL,
    binding TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0),
    protected_value TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, retired_at TEXT,
    UNIQUE(owner_id,purpose,version), UNIQUE(id,owner_id,purpose)
  ) STRICT;
  CREATE TABLE phone_server (
    version_id TEXT PRIMARY KEY REFERENCES config_versions(id) ON DELETE CASCADE,
    service_number TEXT NOT NULL CHECK(length(service_number) BETWEEN 3 AND 6
      AND service_number NOT GLOB '*[^0-9]*' AND service_number NOT GLOB '0*' AND service_number <> '600')
  ) STRICT;
  CREATE TABLE sip_providers (
    version_id TEXT NOT NULL REFERENCES config_versions(id) ON DELETE CASCADE,
    id TEXT NOT NULL, position INTEGER NOT NULL, name TEXT COLLATE NOCASE NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('sip','siperb')), host TEXT NOT NULL, ip TEXT NOT NULL,
    port INTEGER NOT NULL CHECK(port BETWEEN 1 AND 65535),
    PRIMARY KEY(version_id,id), UNIQUE(version_id,name)
  ) STRICT;
  CREATE TABLE extensions (
    version_id TEXT NOT NULL REFERENCES phone_server(version_id) ON DELETE CASCADE,
    id TEXT NOT NULL, position INTEGER NOT NULL, name TEXT NOT NULL,
    number TEXT NOT NULL CHECK(length(number) BETWEEN 3 AND 6
      AND number NOT GLOB '*[^0-9]*' AND number NOT GLOB '0*' AND number <> '600'),
    provider_id TEXT, username TEXT NOT NULL, credential_ref TEXT,
    credential_purpose TEXT GENERATED ALWAYS AS ('extension-password') STORED,
    owner INTEGER NOT NULL CHECK(owner IN (0,1)), callable INTEGER NOT NULL CHECK(callable IN (0,1)),
    local_only INTEGER NOT NULL CHECK(local_only IN (0,1)),
    dial_external INTEGER CHECK(dial_external IN (0,1)), dial_assistant INTEGER CHECK(dial_assistant IN (0,1)),
    PRIMARY KEY(version_id,id), UNIQUE(version_id,number),
    FOREIGN KEY(version_id,provider_id) REFERENCES sip_providers(version_id,id),
    FOREIGN KEY(credential_ref,id,credential_purpose) REFERENCES credentials(id,owner_id,purpose)
  ) STRICT;
  CREATE TRIGGER extension_service_reservation BEFORE INSERT ON extensions
    WHEN NEW.number = (SELECT service_number FROM phone_server WHERE version_id = NEW.version_id)
    BEGIN SELECT RAISE(ABORT,'This extension is already in use.'); END;
  CREATE TRIGGER extension_service_renumber BEFORE UPDATE OF version_id,number ON extensions
    WHEN NEW.number = (SELECT service_number FROM phone_server WHERE version_id = NEW.version_id)
    BEGIN SELECT RAISE(ABORT,'This extension is already in use.'); END;
  CREATE TRIGGER service_extension_reservation BEFORE UPDATE OF version_id,service_number ON phone_server
    WHEN EXISTS(SELECT 1 FROM extensions WHERE version_id = NEW.version_id AND number = NEW.service_number)
    BEGIN SELECT RAISE(ABORT,'This extension is already in use.'); END;
  CREATE TABLE agent_connections (
    version_id TEXT NOT NULL REFERENCES config_versions(id) ON DELETE CASCADE,
    id TEXT NOT NULL, position INTEGER NOT NULL, name TEXT COLLATE NOCASE NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('grok-bot','openclaw','dots','hermes','webhook')),
    url_ref TEXT NOT NULL, url_purpose TEXT GENERATED ALWAYS AS ('event-url') STORED,
    auth TEXT NOT NULL CHECK(auth IN ('hmac','bearer','none')), auth_ref TEXT,
    auth_purpose TEXT GENERATED ALWAYS AS ('event-secret') STORED,
    share_transcript INTEGER NOT NULL CHECK(share_transcript IN (0,1)),
    has_events INTEGER NOT NULL CHECK(has_events IN (0,1)), timeout_seconds INTEGER CHECK(timeout_seconds > 0),
    PRIMARY KEY(version_id,id), UNIQUE(version_id,name),
    FOREIGN KEY(url_ref,id,url_purpose) REFERENCES credentials(id,owner_id,purpose),
    FOREIGN KEY(auth_ref,id,auth_purpose) REFERENCES credentials(id,owner_id,purpose)
  ) STRICT;
  CREATE TABLE agent_events (
    version_id TEXT NOT NULL, agent_id TEXT NOT NULL, position INTEGER NOT NULL, event_type TEXT NOT NULL,
    PRIMARY KEY(version_id,agent_id,position),
    FOREIGN KEY(version_id,agent_id) REFERENCES agent_connections(version_id,id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE gateways (
    version_id TEXT NOT NULL REFERENCES phone_server(version_id) ON DELETE CASCADE,
    id TEXT NOT NULL, position INTEGER NOT NULL, name TEXT COLLATE NOCASE NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('android','landline')),
    endpoint TEXT COLLATE NOCASE NOT NULL, username TEXT COLLATE NOCASE NOT NULL,
    credential_ref TEXT, credential_purpose TEXT GENERATED ALWAYS AS ('gateway-password') STORED,
    incoming INTEGER NOT NULL CHECK(incoming IN (0,1)), outgoing INTEGER NOT NULL CHECK(outgoing IN (0,1)),
    dial_format TEXT NOT NULL CHECK(dial_format IN ('pstn','e164')),
    PRIMARY KEY(version_id,id), UNIQUE(version_id,name), UNIQUE(version_id,username), UNIQUE(version_id,endpoint),
    FOREIGN KEY(credential_ref,id,credential_purpose) REFERENCES credentials(id,owner_id,purpose)
  ) STRICT;
  CREATE TABLE lines (
    version_id TEXT NOT NULL, id TEXT NOT NULL, gateway_id TEXT NOT NULL,
    callback_number TEXT, event_agent_id TEXT, assistant_profile_id TEXT,
    notifications INTEGER NOT NULL CHECK(notifications IN (0,1)),
    PRIMARY KEY(version_id,id), UNIQUE(version_id,gateway_id),
    FOREIGN KEY(version_id,gateway_id) REFERENCES gateways(version_id,id) ON DELETE CASCADE,
    FOREIGN KEY(version_id,event_agent_id) REFERENCES agent_connections(version_id,id)
  ) STRICT;
  CREATE TABLE gateway_limits (
    version_id TEXT NOT NULL, gateway_id TEXT NOT NULL,
    initial_s INTEGER NOT NULL CHECK(initial_s > 0 AND initial_s <= max_s),
    max_s INTEGER NOT NULL CHECK(max_s BETWEEN 1 AND 2147483),
    ring_s INTEGER NOT NULL CHECK(ring_s BETWEEN 1 AND 3600),
    capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 128),
    PRIMARY KEY(version_id,gateway_id),
    FOREIGN KEY(version_id,gateway_id) REFERENCES gateways(version_id,id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE gateway_restrictions (
    version_id TEXT NOT NULL, gateway_id TEXT NOT NULL, position INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('allow','block','denied')), prefix TEXT NOT NULL,
    PRIMARY KEY(version_id,gateway_id,kind,position),
    FOREIGN KEY(version_id,gateway_id) REFERENCES gateways(version_id,id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE gateway_rates (
    version_id TEXT NOT NULL, gateway_id TEXT NOT NULL, position INTEGER NOT NULL,
    prefix TEXT NOT NULL, decimal_price TEXT NOT NULL, micros_per_min INTEGER CHECK(micros_per_min >= 0),
    PRIMARY KEY(version_id,gateway_id,prefix),
    FOREIGN KEY(version_id,gateway_id) REFERENCES gateways(version_id,id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE device_setup (
    version_id TEXT NOT NULL, gateway_id TEXT NOT NULL, confirmed_fingerprint TEXT NOT NULL,
    PRIMARY KEY(version_id,gateway_id),
    FOREIGN KEY(version_id,gateway_id) REFERENCES gateways(version_id,id) ON DELETE CASCADE
  ) STRICT;
  CREATE TABLE screening_overrides (
    version_id TEXT NOT NULL, line_id TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('shared','busy','ring')),
    extension_id TEXT, CHECK((action = 'ring') = (extension_id IS NOT NULL)),
    PRIMARY KEY(version_id,line_id),
    FOREIGN KEY(version_id,line_id) REFERENCES lines(version_id,id) ON DELETE CASCADE,
    FOREIGN KEY(version_id,extension_id) REFERENCES extensions(version_id,id)
  ) STRICT;
  CREATE TABLE outgoing_policy (
    version_id TEXT PRIMARY KEY REFERENCES config_versions(id) ON DELETE CASCADE,
    mode TEXT NOT NULL CHECK(mode IN ('fixed','auto')), preferred_line_id TEXT, unpriced_line_id TEXT, event_agent_id TEXT,
    FOREIGN KEY(version_id,preferred_line_id) REFERENCES lines(version_id,id),
    FOREIGN KEY(version_id,unpriced_line_id) REFERENCES lines(version_id,id),
    FOREIGN KEY(version_id,event_agent_id) REFERENCES agent_connections(version_id,id)
  ) STRICT;
  CREATE TRIGGER outgoing_enabled BEFORE INSERT ON outgoing_policy
    WHEN EXISTS (SELECT 1 FROM lines JOIN gateways USING (version_id)
      WHERE lines.version_id = NEW.version_id AND gateways.id = lines.gateway_id
        AND lines.id IN (NEW.preferred_line_id, NEW.unpriced_line_id) AND gateways.outgoing = 0)
    BEGIN SELECT RAISE(ABORT,'Choose a gateway with outgoing calls enabled.'); END;
  CREATE TABLE apply_results (
    version_id TEXT NOT NULL REFERENCES config_versions(id),
    target TEXT NOT NULL CHECK(target IN ('host')), attempt INTEGER NOT NULL CHECK(attempt > 0),
    state TEXT NOT NULL CHECK(state IN ('succeeded','failed')),
    checked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY(version_id,target,attempt)
  ) STRICT;
`;

export function systemFormat(db: DatabaseSync): 'fresh' | 'legacy' | 'normalized' {
  const version = Number(db.prepare('PRAGMA user_version').get()!.user_version);
  const app = Number(db.prepare('PRAGMA application_id').get()!.application_id);
  if (version >= 1 && version <= schemaVersion && app === applicationId) return 'normalized';
  if (version === 0 && app === 0) {
    const objects = db.prepare("SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all();
    if (!objects.length) return 'fresh';
    if (objects.length === 1 && objects[0].name === 'profiles') {
      const columns = db.prepare('PRAGMA table_info(profiles)').all().map(row => row.name);
      if (columns.join(',') === 'slot,revision,base,data') return 'legacy';
    }
  }
  throw new Error('Incompatible phone settings database. Use the matching bridge version.');
}

function migrateGatewayOptions(db:DatabaseSync) {
  db.exec(`
    ALTER TABLE gateways ADD COLUMN currency TEXT CHECK(length(currency)=3);
    ALTER TABLE gateways ADD COLUMN national_prefix TEXT CHECK(length(national_prefix)<=5 AND national_prefix NOT GLOB '*[^0-9]*');
    ALTER TABLE gateways ADD COLUMN international_prefix TEXT
      CHECK(length(international_prefix) BETWEEN 1 AND 5 AND international_prefix NOT GLOB '*[^0-9]*');
    ALTER TABLE gateways ADD COLUMN device_address TEXT;
    ALTER TABLE gateways ADD COLUMN ata_ip TEXT;
    ALTER TABLE gateways ADD COLUMN transport TEXT CHECK(transport IN ('udp','tcp'));
    ALTER TABLE gateway_limits RENAME TO previous_gateway_limits;
    CREATE TABLE gateway_limits (
      version_id TEXT NOT NULL, gateway_id TEXT NOT NULL,
      initial_s INTEGER NOT NULL CHECK(initial_s BETWEEN 1 AND 2147483 AND (max_s=0 OR initial_s<=max_s)),
      max_s INTEGER NOT NULL CHECK(max_s BETWEEN 0 AND 2147483),
      ring_s INTEGER NOT NULL CHECK(ring_s BETWEEN 1 AND 3600),
      capacity INTEGER NOT NULL CHECK(capacity BETWEEN 1 AND 128),
      PRIMARY KEY(version_id,gateway_id),
      FOREIGN KEY(version_id,gateway_id) REFERENCES gateways(version_id,id) ON DELETE CASCADE
    ) STRICT;
    INSERT INTO gateway_limits SELECT * FROM previous_gateway_limits;
    DROP TABLE previous_gateway_limits;
    ALTER TABLE screening_overrides RENAME TO previous_screening_overrides;
    CREATE TABLE screening_overrides (
      version_id TEXT NOT NULL, line_id TEXT NOT NULL,
      action TEXT NOT NULL CHECK(action IN ('shared','busy','ring','agent','voicemail')),
      extension_id TEXT, CHECK((action = 'ring') = (extension_id IS NOT NULL)),
      PRIMARY KEY(version_id,line_id),
      FOREIGN KEY(version_id,line_id) REFERENCES lines(version_id,id) ON DELETE CASCADE,
      FOREIGN KEY(version_id,extension_id) REFERENCES extensions(version_id,id)
    ) STRICT;
    INSERT INTO screening_overrides SELECT * FROM previous_screening_overrides;
    DROP TABLE previous_screening_overrides;
    DROP TRIGGER outgoing_enabled;
    ALTER TABLE outgoing_policy RENAME TO previous_outgoing_policy;
    CREATE TABLE outgoing_policy (
      version_id TEXT PRIMARY KEY REFERENCES config_versions(id) ON DELETE CASCADE,
      mode TEXT NOT NULL CHECK(mode IN ('fixed','auto','any')), preferred_line_id TEXT, unpriced_line_id TEXT, event_agent_id TEXT,
      FOREIGN KEY(version_id,preferred_line_id) REFERENCES lines(version_id,id),
      FOREIGN KEY(version_id,unpriced_line_id) REFERENCES lines(version_id,id),
      FOREIGN KEY(version_id,event_agent_id) REFERENCES agent_connections(version_id,id)
    ) STRICT;
    INSERT INTO outgoing_policy SELECT * FROM previous_outgoing_policy;
    DROP TABLE previous_outgoing_policy;
    CREATE TRIGGER outgoing_enabled BEFORE INSERT ON outgoing_policy
      WHEN EXISTS (SELECT 1 FROM lines JOIN gateways USING (version_id)
        WHERE lines.version_id = NEW.version_id AND gateways.id = lines.gateway_id
          AND lines.id IN (NEW.preferred_line_id, NEW.unpriced_line_id) AND gateways.outgoing = 0)
      BEGIN SELECT RAISE(ABORT,'Choose a gateway with outgoing calls enabled.'); END;
    PRAGMA user_version = 2;
  `);
}

export function upgradeSystem(db: DatabaseSync): void {
  const format = systemFormat(db);
  if (format === 'normalized') {
    if (db.prepare('PRAGMA user_version').get()?.user_version === 1) migrateGatewayOptions(db);
    return;
  }
  const installed = format === 'legacy' ? readLegacy(db, 'installed') : undefined;
  const draft = format === 'legacy' ? readLegacy(db, 'draft') : undefined;
  db.exec(schema);
  migrateGatewayOptions(db);
  if (installed) {
    writeSystem(db, installed.revision, '', 'active', installed.data as PhoneSystem);
    if (installed.base) db.prepare('UPDATE config_versions SET legacy_base_id = ? WHERE id = ?')
      .run(installed.base,installed.revision);
  }
  if (draft) writeSystem(db, draft.revision, draft.base, 'draft', draft.data as PhoneSystem);
  retireUnusedCredentials(db);
  if (format === 'legacy') db.exec('DROP TABLE profiles');
  db.exec(`PRAGMA application_id = ${applicationId}; PRAGMA user_version = ${schemaVersion}`);
}

export function readLegacy(db: DatabaseSync, slot: SystemSlot): SystemVersion | undefined {
  const row = db.prepare('SELECT revision, base, data FROM profiles WHERE slot=?').get(slot);
  return row && { revision: String(row.revision), base: String(row.base), data: JSON.parse(String(row.data)) };
}

export function readNormalized(db: DatabaseSync, slot: SystemSlot): SystemVersion | undefined {
  const version = db.prepare('SELECT id,coalesce(base_id,legacy_base_id) AS base_id FROM config_versions WHERE state = ?')
    .get(slot === 'installed' ? 'active' : 'draft');
  if (!version) return;
  const id = String(version.id);
  const select = (sql: string) => db.prepare(sql).all(id);
  const str = (v: SQLOutputValue) => v === null ? '' : String(v);
  const bool = (v: SQLOutputValue) => Boolean(v);
  const optionalBool = (v: SQLOutputValue) => v === null ? undefined : bool(v);
  const credentials = new Map(select(`
    SELECT id,protected_value FROM credentials WHERE retired_at IS NULL AND id IN (
      SELECT credential_ref FROM gateways WHERE version_id = ?1 UNION
      SELECT credential_ref FROM extensions WHERE version_id = ?1 UNION
      SELECT url_ref FROM agent_connections WHERE version_id = ?1 UNION
      SELECT auth_ref FROM agent_connections WHERE version_id = ?1
    )`).map(row => [str(row.id),str(row.protected_value)]));
  const credential = (value: SQLOutputValue) => value === null ? '' : credentials.get(str(value)) ?? '';
  const extensions: PhoneSystem['extensions'] = select('SELECT * FROM extensions WHERE version_id = ? ORDER BY position').map(row => ({
    id:str(row.id), name:str(row.name), number:str(row.number), providerId:str(row.provider_id), username:str(row.username),
    password:credential(row.credential_ref), owner:bool(row.owner), callable:bool(row.callable), localOnly:bool(row.local_only),
    dialExternal:optionalBool(row.dial_external), dialAssistant:optionalBool(row.dial_assistant),
  }));
  const providers: PhoneSystem['providers'] = select('SELECT * FROM sip_providers WHERE version_id = ? ORDER BY position').map(row => ({
    id:str(row.id), name:str(row.name), kind:str(row.kind) as PhoneSystem['providers'][number]['kind'],
    host:str(row.host), ip:str(row.ip), port:Number(row.port),
  }));
  const events = select('SELECT * FROM agent_events WHERE version_id = ? ORDER BY position');
  const assistants: PhoneSystem['assistants'] = select('SELECT * FROM agent_connections WHERE version_id = ? ORDER BY position').map(row => ({
    id:str(row.id), name:str(row.name), kind:str(row.kind) as PhoneSystem['assistants'][number]['kind'],
    auth:str(row.auth) as PhoneSystem['assistants'][number]['auth'], url:credential(row.url_ref),
    secret:credential(row.auth_ref), transcript:bool(row.share_transcript),
    events: bool(row.has_events) ? events.filter(event => event.agent_id === row.id).map(event =>
      str(event.event_type) as NonNullable<PhoneSystem['assistants'][number]['events']>[number]) : undefined,
    timeoutSeconds:row.timeout_seconds === null ? undefined : Number(row.timeout_seconds),
  }));
  const restrictions = select('SELECT * FROM gateway_restrictions WHERE version_id = ? ORDER BY position');
  const rates = select('SELECT * FROM gateway_rates WHERE version_id = ? ORDER BY position');
  const gateways: PhoneSystem['gateways'] = select(`
    SELECT g.*, l.callback_number,l.event_agent_id,l.assistant_profile_id,l.notifications,
      lim.initial_s,lim.max_s,lim.ring_s,lim.capacity, s.action,s.extension_id,d.confirmed_fingerprint
    FROM gateways g JOIN lines l ON (l.version_id,l.gateway_id) = (g.version_id,g.id)
    JOIN gateway_limits lim ON (lim.version_id,lim.gateway_id) = (g.version_id,g.id)
    LEFT JOIN screening_overrides s ON (s.version_id,s.line_id) = (l.version_id,l.id)
    LEFT JOIN device_setup d ON (d.version_id,d.gateway_id) = (g.version_id,g.id)
    WHERE g.version_id = ? ORDER BY g.position`).map(row => {
    const prefixes = (kind: string) => restrictions.filter(rule => rule.gateway_id === row.id && rule.kind === kind).map(rule => str(rule.prefix));
    return {
      id:str(row.id), name:str(row.name), kind:str(row.kind) as PhoneSystem['gateways'][number]['kind'],
      endpoint:str(row.endpoint), username:str(row.username), password:credential(row.credential_ref),
      incoming:bool(row.incoming), outgoing:bool(row.outgoing), callback:str(row.callback_number),
      dialFormat:str(row.dial_format) as PhoneSystem['gateways'][number]['dialFormat'],
      currency:row.currency == null ? undefined : str(row.currency),
      nationalPrefix:row.national_prefix == null ? undefined : str(row.national_prefix),
      internationalPrefix:row.international_prefix == null ? undefined : str(row.international_prefix),
      deviceAddress:row.device_address == null ? undefined : str(row.device_address),
      ataIp:row.ata_ip == null ? undefined : str(row.ata_ip),
      transport:row.transport === 'tcp' || row.transport === 'udp' ? row.transport : undefined,
      assistantId:str(row.event_agent_id), notifications:bool(row.notifications),
      profileId:row.assistant_profile_id === null ? undefined : str(row.assistant_profile_id),
      setupFingerprint:row.confirmed_fingerprint === null ? undefined : str(row.confirmed_fingerprint),
      screening:row.action === 'ring' ? extensions.find(item => item.id === row.extension_id)?.number : str(row.action) || undefined,
      allow:prefixes('allow'), block:prefixes('block'), denied:prefixes('denied'),
      rates:rates.filter(rate => rate.gateway_id === row.id).map(rate => str(rate.prefix) + ':' + str(rate.decimal_price)).join(','),
      limits:{defaultSeconds:Number(row.initial_s),maxSeconds:Number(row.max_s),simultaneous:Number(row.capacity),ringSeconds:Number(row.ring_s)},
    };
  });
  const server = select('SELECT service_number FROM phone_server WHERE version_id = ?')[0];
  const policy = select('SELECT * FROM outgoing_policy WHERE version_id = ?')[0];
  if (!server || !policy || gateways.length !== select('SELECT 1 FROM gateways WHERE version_id = ?').length) {
    throw new Error('Phone settings database is incomplete.');
  }
  const data: PhoneSystem = {
    serviceNumber:str(server.service_number), extensions, providers, assistants, gateways,
    policy:{ mode:str(policy.mode) as PhoneSystem['policy']['mode'], fixed:str(policy.preferred_line_id),
      fallback:str(policy.unpriced_line_id), assistantId:str(policy.event_agent_id) },
  };
  return { revision:id, base:str(version.base_id), data };
}

export function writeSystem(db:DatabaseSync, id:string, base:string, state:'draft' | 'active', profile:PhoneSystem): void {
  const ref = (owner:string, purpose:string, scope:unknown, value:string, required = false) => {
    if (!value && !required) return null;
    const binding = createHash('sha256').update(JSON.stringify(scope)).digest('hex');
    // Compare only the current credential. Re-entering a retired secret creates a new revision.
    const old = db.prepare(`SELECT id, protected_value, binding, retired_at, version FROM credentials
      WHERE owner_id=? AND purpose=? ORDER BY version DESC LIMIT 1`).get(owner,purpose);
    if (old && old.retired_at === null && old.binding === binding && old.protected_value === value) return String(old.id);
    const credential = randomUUID();
    db.prepare('INSERT INTO credentials(id,owner_id,purpose,binding,version,protected_value) VALUES (?,?,?,?,?,?)')
      .run(credential,owner,purpose,binding,Number(old?.version ?? 0) + 1,value);
    return credential;
  };
  const ids = [...profile.gateways,...profile.extensions,...profile.providers,...profile.assistants].map(row => row.id.toLowerCase());
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate phone settings.');
  db.prepare('INSERT INTO config_versions(id,base_id,state,activated_at) VALUES (?,?,?,CASE WHEN ? = \'active\' THEN CURRENT_TIMESTAMP END)')
    .run(id,base || null,state,state);
  db.prepare('INSERT INTO phone_server VALUES (?,?)').run(id,profile.serviceNumber);
  for (const [position,p] of profile.providers.entries()) {
    db.prepare('INSERT INTO sip_providers VALUES (?,?,?,?,?,?,?,?)').run(id,p.id,position,p.name,p.kind,p.host,p.ip,p.port);
  }
  for (const [position,e] of profile.extensions.entries()) {
    const provider = profile.providers.find(p => p.id === e.providerId);
    const binding = provider ? [provider.id,provider.kind,provider.host,provider.ip,provider.port,e.username] : [e.number];
    db.prepare('INSERT INTO extensions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,e.id,position,e.name,e.number,e.providerId || null,
      e.username,ref(e.id,'extension-password',binding,e.password),Number(e.owner),Number(e.callable),Number(e.localOnly),
      e.dialExternal === undefined ? null : Number(e.dialExternal),e.dialAssistant === undefined ? null : Number(e.dialAssistant));
  }
  for (const [position,a] of profile.assistants.entries()) {
    db.prepare('INSERT INTO agent_connections VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(id,a.id,position,a.name,a.kind,
      ref(a.id,'event-url',a.kind,a.url,true),a.auth,ref(a.id,'event-secret',[a.kind,a.url,a.auth],a.secret),Number(a.transcript),
      Number(a.events !== undefined),a.timeoutSeconds ?? null);
    for (const [index,event] of (a.events ?? []).entries()) {
      db.prepare('INSERT INTO agent_events VALUES (?,?,?,?)').run(id,a.id,index,event);
    }
  }
  for (const [position,g] of profile.gateways.entries()) {
    db.prepare(`INSERT INTO gateways (version_id,id,position,name,kind,endpoint,username,credential_ref,incoming,outgoing,dial_format,
      currency,national_prefix,international_prefix,device_address,ata_ip,transport) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id,g.id,position,g.name,g.kind,g.endpoint,g.username,ref(g.id,'gateway-password',[g.kind,g.username,g.endpoint],g.password),
        Number(g.incoming),Number(g.outgoing),g.dialFormat,g.currency ?? null,g.nationalPrefix ?? null,g.internationalPrefix ?? null,
        g.deviceAddress ?? null,g.ataIp ?? null,g.transport ?? null);
    db.prepare('INSERT INTO lines VALUES (?,?,?,?,?,?,?)').run(id,g.id,g.id,g.callback || null,g.assistantId || null,
      g.profileId ?? null,Number(g.notifications ?? true));
    db.prepare('INSERT INTO gateway_limits VALUES (?,?,?,?,?,?)').run(id,g.id,g.limits.defaultSeconds,g.limits.maxSeconds,g.limits.ringSeconds,g.limits.simultaneous);
    for (const kind of ['allow','block','denied'] as const) {
      for (const [index,prefix] of g[kind].entries()) {
        db.prepare('INSERT INTO gateway_restrictions VALUES (?,?,?,?,?)').run(id,g.id,index,kind,prefix);
      }
    }
    if (g.block.some(prefix => g.allow.includes(prefix))) throw new Error('Remove calling codes that are both allowed and blocked.');
    readRates(g.rates,'gateway prices');
    for (const [index,rate] of (g.rates ? g.rates.split(',') : []).entries()) {
      const [prefix,price] = rate.trim().split(':');
      const amount = Number(price) * 1e6;
      const micros = Number.isSafeInteger(Math.round(amount)) && Math.abs(amount - Math.round(amount)) < 1e-6 ? Math.round(amount) : null;
      db.prepare('INSERT INTO gateway_rates VALUES (?,?,?,?,?,?)')
        .run(id,g.id,index,prefix.startsWith('+') ? prefix : '+' + prefix,price,micros);
    }
    if (g.setupFingerprint) db.prepare('INSERT INTO device_setup VALUES (?,?,?)').run(id,g.id,g.setupFingerprint);
    if (g.screening) {
      const phone = profile.extensions.find(e => e.number === g.screening);
      const action = ['shared','busy','agent','voicemail'].includes(g.screening) ? g.screening : 'ring';
      db.prepare('INSERT INTO screening_overrides VALUES (?,?,?,?)').run(id,g.id,action,phone?.id ?? null);
    }
  }
  db.prepare('INSERT INTO outgoing_policy VALUES (?,?,?,?,?)')
    .run(id,profile.policy.mode,profile.policy.fixed || null,profile.policy.fallback || null,profile.policy.assistantId || null);
}

export function retireUnusedCredentials(db: DatabaseSync, schema:'main'|'managed_phone' = 'main'): void {
  db.exec(`UPDATE ${schema}.credentials SET retired_at = CURRENT_TIMESTAMP, protected_value = '' WHERE retired_at IS NULL AND id NOT IN (
    SELECT credential_ref FROM ${schema}.gateways JOIN ${schema}.config_versions v ON v.id=version_id WHERE v.state <> 'superseded' AND credential_ref IS NOT NULL
    UNION SELECT credential_ref FROM ${schema}.extensions JOIN ${schema}.config_versions v ON v.id=version_id WHERE v.state <> 'superseded' AND credential_ref IS NOT NULL
    UNION SELECT url_ref FROM ${schema}.agent_connections JOIN ${schema}.config_versions v ON v.id=version_id WHERE v.state <> 'superseded'
    UNION SELECT auth_ref FROM ${schema}.agent_connections JOIN ${schema}.config_versions v ON v.id=version_id WHERE v.state <> 'superseded' AND auth_ref IS NOT NULL
  )`);
}
