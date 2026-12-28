import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Access is independent of phone configuration revisions and ordinary exports.
export const accessFile = 'access.sqlite';

export const mcpScopes = {
  'calls:place': 'Place confirmed calls',
  'calls:read': 'Read call status and history',
  'calls:control': 'Control active calls',
  'calls:transcript': 'Read transcripts and results',
  'calls:context': 'Read private call context',
  'operator:read': 'Receive operator questions',
  'operator:reply': 'Answer operator questions',
  'callbacks:read': 'Read expected calls',
  'callbacks:write': 'Close expected calls',
  'system:read': 'Read service status and instructions',
  'system:write': 'Change shared instructions',
} as const;
export type McpScope = keyof typeof mcpScopes;
export type AgentLimits = { waitSeconds?: number; questionSeconds?: number; contextChars?: number };
const allScopes = Object.keys(mcpScopes) as McpScope[];
const bootstrapId = 'legacy';
const accessAppId = 0x56414343;
type Client = { id: string; name: string; agentId?: string; scopes: McpScope[]; createdAt: number; revokedAt?: number };
const revocationListeners = new Map<string, Set<() => void>>();

export function onMcpRevocation(dir: string, id: string, listener: () => void): () => void {
  const key = join(dir, id);
  const listeners = revocationListeners.get(key) ?? new Set();
  listeners.add(listener);
  revocationListeners.set(key, listeners);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) revocationListeners.delete(key);
  };
}

function accessStore<T>(dir: string, write: boolean, action: (db: DatabaseSync) => T): T | undefined {
  const path = join(dir, accessFile);
  const existing = fs.lstatSync(path, { throwIfNoEntry: false });
  if (!existing && !write) return;
  if (!existing) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    try { fs.closeSync(fs.openSync(path, 'wx', 0o600)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  const stat = fs.lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077)) throw new Error('Check access database permissions.');
  const db = new DatabaseSync(path, { readOnly: !write });
  try {
    db.exec('PRAGMA busy_timeout=3000');
    if (write) db.exec('BEGIN IMMEDIATE');
    const version = db.prepare('PRAGMA user_version').get()!.user_version;
    const appId = db.prepare('PRAGMA application_id').get()!.application_id;
    if (version === 0 && appId === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      if (!write) return;
      db.exec(`
        CREATE TABLE dashboard_access (
          id INTEGER PRIMARY KEY CHECK(id=1), password_verifier TEXT NOT NULL, updated_at INTEGER NOT NULL
        ) STRICT;
        CREATE TABLE mcp_clients (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, agent_id TEXT, token_verifier TEXT NOT NULL UNIQUE,
          scopes TEXT NOT NULL CHECK(json_valid(scopes)), created_at INTEGER NOT NULL, revoked_at INTEGER
        ) STRICT;
        PRAGMA application_id=${accessAppId}; PRAGMA user_version=1;
      `);
    } else if ((version !== 1 && version !== 2) || appId !== accessAppId) {
      throw new Error('Use the matching bridge version for the access database.');
    }
    // Older bridge releases can still read password and token records after
    // an application rollback. The additional policy table is independent.
    if (write) db.exec(`
      CREATE TABLE IF NOT EXISTS agent_service_limits (
        agent_id TEXT PRIMARY KEY, limits TEXT NOT NULL CHECK(json_valid(limits))
      ) STRICT;
    `);
    if (write && version === 2) db.exec('PRAGMA user_version=1');
    const result = action(db);
    if (write) db.exec('COMMIT');
    return result;
  } finally { db.close(); }
}

// Gateway identities and pairing credentials follow the access database's
// permissions and export policy. Older bridge versions ignore these tables.
export function androidGatewayAccess<T>(dir: string, write: boolean, action: (db: DatabaseSync) => T): T {
  return accessStore(dir, write, db => {
    if (write) db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS android_gateway_tls (
        id INTEGER PRIMARY KEY CHECK(id=1), key TEXT NOT NULL, cert TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS android_gateway_devices (
        gateway_id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL,
        model TEXT NOT NULL, incoming INTEGER NOT NULL CHECK(incoming IN (0,1)),
        outgoing INTEGER NOT NULL CHECK(outgoing IN (0,1))
      ) STRICT;
    `);
    return action(db);
  })!;
}

export function listAgentLimits(dir: string): Record<string, AgentLimits> {
  return accessStore(dir, false, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='agent_service_limits'").get()) return {};
    return Object.fromEntries(db.prepare('SELECT agent_id,limits FROM agent_service_limits').all()
      .map(row => [String(row.agent_id),JSON.parse(String(row.limits))]));
  }) ?? {};
}

export function readAgentLimits(dir: string, agentId?: string): AgentLimits {
  if (!agentId) return {};
  return accessStore(dir, false, db => {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='agent_service_limits'").get()) return {};
    const row = db.prepare('SELECT limits FROM agent_service_limits WHERE agent_id=?').get(agentId);
    return row ? JSON.parse(String(row.limits)) as AgentLimits : {};
  }) ?? {};
}

export function saveAgentLimits(dir: string, agentId: string, limits: AgentLimits) {
  return accessStore(dir, true, db => Object.values(limits).some(value => value !== undefined) ?
    db.prepare('INSERT OR REPLACE INTO agent_service_limits VALUES (?,?)').run(agentId,JSON.stringify(limits)) :
    db.prepare('DELETE FROM agent_service_limits WHERE agent_id=?').run(agentId));
}

export function readDashboardPassword(dir: string): string | undefined {
  return accessStore(dir, false, db => db.prepare('SELECT password_verifier FROM dashboard_access WHERE id=1').get()?.password_verifier as string | undefined);
}

const passwordKey = (password: string, salt: Buffer) => scryptSync(password, salt, 32);
export function dashboardPasswordMeets(verifier: string, minimum: number): boolean {
  return minimum <= 12 || verifier.startsWith('scrypt:long:');
}

export function validDashboardPassword(password: unknown, verifier: string): boolean {
  if (typeof password !== 'string' || Buffer.byteLength(password) > 1024) return false;
  const match = /^scrypt:(?:long:|local:)?([a-f0-9]{32}):([a-f0-9]{64})$/.exec(verifier);
  if (!match) return false;
  return timingSafeEqual(passwordKey(password, Buffer.from(match[1], 'hex')), Buffer.from(match[2], 'hex'));
}

export function provisionDashboardPassword(dir: string, password: string, minimum = 12, replace = true): string {
  if (typeof password !== 'string' || password.trim().length < minimum || Buffer.byteLength(password) > 1024) {
    throw new Error('Use a password of at least ' + minimum + ' characters and at most 1024 bytes.');
  }
  if (authenticateMcpClient(dir, 'Bearer ' + password)) throw new Error('Use a separate password for the dashboard.');
  const salt = randomBytes(16);
  const strength = password.trim().length >= 16 ? 'long' : 'local';
  const verifier = 'scrypt:' + strength + ':' + salt.toString('hex') + ':' + passwordKey(password, salt).toString('hex');
  return accessStore(dir, true, db => {
    const existing = db.prepare('SELECT password_verifier FROM dashboard_access WHERE id=1').get();
    if (!replace && existing) return String(existing.password_verifier);
    db.prepare('INSERT OR REPLACE INTO dashboard_access VALUES (1,?,?)').run(verifier, Date.now());
    return verifier;
  })!;
}

const tokenDigest = (token: string) => createHash('sha256').update(token).digest('hex');

function publicClient(row: Record<string, unknown>): Client {
  return {
    id: String(row.id), name: String(row.name), agentId: row.agent_id == null ? undefined : String(row.agent_id),
    scopes: JSON.parse(String(row.scopes)), createdAt: Number(row.created_at),
    revokedAt: row.revoked_at == null ? undefined : Number(row.revoked_at),
  };
}

const clientFields = 'id,name,agent_id,scopes,created_at,revoked_at';

export function listMcpClients(dir: string): Client[] {
  return accessStore(dir, false, db =>
    db.prepare(`SELECT ${clientFields} FROM mcp_clients ORDER BY created_at, id`).all().map(publicClient)) ?? [];
}

export function createMcpClient(dir: string, name: string, scopes: readonly McpScope[], agentId?: string) {
  const id = randomUUID();
  const token = 'vc_' + randomBytes(32).toString('base64url');
  const createdAt = Date.now();
  accessStore(dir, true, db =>
    db.prepare('INSERT INTO mcp_clients VALUES (?,?,?,?,?,?,NULL)').run(id, name, agentId ?? null, tokenDigest(token), JSON.stringify(scopes), createdAt));
  return { token, client: { id, name, scopes, agentId, createdAt } };
}

export function revokeMcpClient(dir: string, id: string): boolean {
  const changed = !!accessStore(dir, true, db =>
    db.prepare('UPDATE mcp_clients SET revoked_at=coalesce(revoked_at,?) WHERE id=?').run(Date.now(), id).changes);
  if (changed) for (const listener of revocationListeners.get(join(dir, id)) ?? []) listener();
  return changed;
}

export function bootstrapMcpClient(dir: string, token: string): void {
  if (!token || listMcpClients(dir).some(client => client.id === bootstrapId)) return;
  accessStore(dir, true, db => {
    db.prepare('INSERT OR IGNORE INTO mcp_clients VALUES (?,?,?,?,?,?,NULL)').run(
      bootstrapId, 'Existing MCP token', null, tokenDigest(token), JSON.stringify(allScopes), Date.now());
  });
}

export function authenticateMcpClient(dir: string, authorization?: string): Client | undefined {
  const token = /^Bearer ([\x21-\x7e]{1,1024})$/.exec(authorization ?? '')?.[1];
  if (!token) return;
  return accessStore(dir, false, db => {
    const row = db.prepare(`SELECT ${clientFields} FROM mcp_clients WHERE token_verifier=? AND revoked_at IS NULL`).get(tokenDigest(token));
    return row && publicClient(row);
  });
}

export function activeMcpClient(dir: string, id: string): boolean {
  return !!accessStore(dir, false, db => db.prepare('SELECT 1 FROM mcp_clients WHERE id=? AND revoked_at IS NULL').get(id));
}
