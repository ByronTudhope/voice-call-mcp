import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encode } from 'uqr';
import { z } from 'zod';
import { androidGatewayAccess } from './access-store.ts';
import { privateAddress } from './admin/fields.ts';
import { config } from './config.ts';
import { legacySystem } from './phone-system.ts';
import { incompleteAccounts } from './system-store.ts';

const pairLifetime = 5 * 60_000;
const tokenLifetime = 30 * 24 * 60 * 60_000;
const onlineWindow = 90_000;
const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest();
const tokenHash = (token: string) => sha256(token).toString('hex');
const id = z.string().min(1).max(51).regex(/^[a-z][a-z0-9-]*$/);
const model = z.string().trim().min(1).max(100).regex(/^[^\p{C}]+$/u);
const pairRequest = z.strictObject({ code: z.string().regex(/^[A-Za-z0-9_-]{22}$/), model });
const changes = z.strictObject({ incoming: z.boolean().optional(), outgoing: z.boolean().optional() });
const mobile = z.strictObject({
  state: z.enum(['ready','no_service','absent','locked','permission','unknown']),
  carrier: model.optional(), network: z.enum(['2G','3G','4G LTE','5G NR','Wi-Fi calling']).optional(),
  level: z.int().min(0).max(4).optional(), dbm: z.int().min(-160).max(-1).optional(),
  roaming: z.boolean().optional(),
});
const telemetry = z.strictObject({
  model, version: z.string().trim().max(64).regex(/^[^\p{C}]*$/u), battery: z.int().min(0).max(100).nullable(),
  charging: z.boolean(), registered: z.boolean(), privileged: z.boolean(), cellular: z.boolean(),
  callState: z.enum(['idle', 'ringing', 'dialling', 'active', 'busy']), mobile: mobile.optional(),
});
const localSetup = z.strictObject({
  requestId:z.uuid(), seconds:z.int().min(1).max(180), portFound:z.boolean(),
});
const syncRequest = telemetry.extend({ changes:changes.optional(), localSetup:localSetup.optional() });
export const androidGatewayRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal(['androidGateway','startAndroidPairing','revokeAndroidGateway']), id }),
  z.strictObject({ action: z.literal('saveAndroidInterception'), id, changes }),
  z.strictObject({ action:z.literal('submitAndroidCode'), id, requestId:z.uuid(),
    code:z.string().regex(/^[0-9]{6}$/), port:z.int().min(1024).max(65535).optional() }),
]);
type GatewayRequest = z.infer<typeof androidGatewayRequest>;
type Health = z.infer<typeof telemetry>;
type Changes = z.infer<typeof changes>;
type Device = { gateway_id: string; token_hash: string; expires_at: number; model: string; incoming: number; outgoing: number };
type Pairing = { hash: string; expiresAt: number };
type LocalSetup = {
  token:string; requestId:string; expiresAt:number; portFound:boolean; submitted:boolean;
  reply?:{ code:string; port?:number; expiresAt:number };
};

export class AndroidGatewayError extends Error {
  readonly status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function tlsIdentity(dir: string) {
  return androidGatewayAccess(dir, true, db => {
    const saved = db.prepare('SELECT key,cert FROM android_gateway_tls WHERE id=1').get();
    if (saved) return { key: String(saved.key), cert: String(saved.cert) };
    const { privateKey: key } = generateKeyPairSync('ec', {
      namedCurve: 'prime256v1', privateKeyEncoding: { type:'pkcs8', format:'pem' },
      publicKeyEncoding: { type:'spki', format:'pem' },
    });
    // OpenSSL needs a reopenable key file. Node's stdio pipes use
    // socket descriptors on Linux.
    const temp = mkdtempSync(join(tmpdir(), 'voice-gateway-tls-'));
    const file = join(temp, 'key.pem');
    let cert: string;
    try {
      writeFileSync(file, key, { mode:0o600, flag:'wx' });
      cert = execFileSync('openssl', [
        'req','-new','-x509','-key',file,'-sha256','-days','3650','-subj','/CN=Voice Calls MCP Gateway',
        '-addext','basicConstraints=critical,CA:FALSE','-addext','extendedKeyUsage=serverAuth',
      ], { encoding:'utf8', timeout:5000, stdio:['ignore','pipe','pipe'] });
    } finally { rmSync(temp, { recursive:true, force:true }); }
    db.prepare('INSERT INTO android_gateway_tls VALUES (1,?,?)').run(key,cert);
    return { key, cert };
  });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new AndroidGatewayError('Expected JSON.', 415);
  }
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn:false })) {
    length += chunk.length;
    if (length > 4096) throw new AndroidGatewayError('Request is too large.', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new AndroidGatewayError('Invalid JSON.'); }
}

export function startAndroidGateway(env = process.env, now = Date.now) {
  const configuredHost = () => (env.ANDROID_GATEWAY_HOST || env.HOST_LAN_IP || '').trim();
  const host = () => privateAddress(configuredHost()) ? configuredHost() : '';
  const bind = env.ANDROID_GATEWAY_BIND?.trim() || host();
  if (!bind) return;
  if (bind !== '0.0.0.0' && bind !== '127.0.0.1' && !privateAddress(bind)) {
    throw new Error('Use a private IPv4 address for ANDROID_GATEWAY_BIND.');
  }
  if (env.ANDROID_GATEWAY_HOST && !host()) throw new Error('Use a private IPv4 address for ANDROID_GATEWAY_HOST.');
  const port = Number(env.ANDROID_GATEWAY_PORT || 8791);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid ANDROID_GATEWAY_PORT.');
  const authority = () => host() && host() + ':' + port;
  const dir = env.DATA_DIR || '/data';
  const identity = tlsIdentity(dir);
  const pin = sha256(new X509Certificate(identity.cert).raw).subarray(0, 16).toString('base64url');
  const events = new EventEmitter();
  const pending = new Map<string, Pairing>();
  // Only a phone can open a setup window. Never persist, log or echo its reply.
  const windows = new Map<string,LocalSetup>();
  function setupFor(row:Device) {
    const setup = windows.get(row.gateway_id);
    if (setup && setup.token === row.token_hash && setup.expiresAt > now()) return setup;
    windows.delete(row.gateway_id);
  }
  function localReply(row:Device, request?:z.infer<typeof localSetup>) {
    const key = row.gateway_id;
    let setup = setupFor(row);
    if (!request) {
      if (windows.delete(key)) events.emit('change');
      return;
    }
    if (!setup || setup.requestId !== request.requestId) {
      setup = { token:row.token_hash, requestId:request.requestId, expiresAt:now() + request.seconds * 1000,
        portFound:request.portFound, submitted:false };
      windows.set(key,setup);
      const active = setup;
      setTimeout(() => { if (windows.get(key) === active) { windows.delete(key); events.emit('change'); } },
        request.seconds * 1000).unref();
      events.emit('change');
    } else if (request.portFound !== setup.portFound) {
      setup.portFound = request.portFound;
      events.emit('change');
    }
    const reply = setup.reply;
    delete setup.reply;
    if (reply && reply.expiresAt > now()) return { requestId:setup.requestId, code:reply.code, port:reply.port };
  }
  const observed = new Map<string, { token: string; at: number; health: Health }>();
  const currentSystem = () => config.system ?? legacySystem(env, {});

  // Runtime configuration tracks the installed PBX revision. A dashboard
  // draft is never a source of SIP credentials or permissions.
  function line(gatewayId: string, system = currentSystem()) {
    const row = system.gateways.find(g => g.id === gatewayId && g.kind === 'android');
    if (!row) return;
    return {
      name: row.name, host: row.deviceAddress || env.HOST_LAN_IP || host(), port: 5070, transport: row.transport || 'tcp',
      username: row.username, password: row.password, target: system.serviceNumber,
      allowIncoming: row.incoming, allowOutgoing: row.outgoing,
      configured: !incompleteAccounts(system).includes(gatewayId),
    };
  }

  function deviceConfig(gatewayId: string, state: Pick<Device, 'incoming' | 'outgoing'>) {
    const active = line(gatewayId);
    if (!active || !active.configured) throw new AndroidGatewayError('Gateway is no longer active.', 403);
    const { configured, ...settings } = active;
    if (!settings.host) throw new AndroidGatewayError('The SIP address is unavailable.', 503);
    return { ...settings, incoming: !!state.incoming, outgoing: !!state.outgoing };
  }

  function device(gatewayId: string) {
    return androidGatewayAccess(dir, false, db => db.prepare(
      'SELECT * FROM android_gateway_devices WHERE gateway_id=? AND expires_at>?',
    ).get(gatewayId, now()) as Device | undefined);
  }

  function status(row?: Device) {
    if (!row) return { paired:false, online:false, incoming:false, outgoing:false };
    const sample = observed.get(row.gateway_id);
    const seen = sample?.token === row.token_hash ? sample : undefined;
    const setup = setupFor(row);
    return {
      paired:true, model:row.model, lastSeen:seen?.at, health:seen?.health,
      online: !!seen && now() - seen.at < onlineWindow,
      incoming:!!row.incoming, outgoing:!!row.outgoing,
      localSetup:setup && seen && now()-seen.at < 20_000 ? {
        requestId:setup.requestId, expiresAt:setup.expiresAt, portFound:setup.portFound, submitted:setup.submitted,
      } : undefined,
    };
  }

  function view(active: ReturnType<typeof line>, row?: Device) {
    let unavailable = '';
    if (!active?.configured || !active.allowIncoming && !active.allowOutgoing) {
      unavailable = 'Apply an Android gateway with at least one phone server direction enabled.';
    } else if (!authority() || !active.host) {
      unavailable = 'Set the phone server’s private LAN IPv4 address to pair an Android phone.';
    } else if (!server.listening) {
      unavailable = 'The Android gateway listener is unavailable. Check its LAN address and port.';
    }
    return {
      ...status(row), name:active?.name,
      ready:!unavailable, unavailable,
      allowIncoming:active?.allowIncoming ?? false, allowOutgoing:active?.allowOutgoing ?? false,
    };
  }

  function revoke(gatewayId: string, token?: string) {
    const deleted = androidGatewayAccess(dir, true, db => db.prepare(
      'DELETE FROM android_gateway_devices WHERE gateway_id=? AND (? IS NULL OR token_hash=?)',
    ).run(gatewayId, token ?? null, token ?? null));
    if (token && !deleted.changes) throw new AndroidGatewayError('Pair the phone again.', 401);
    pending.delete(gatewayId);
    windows.delete(gatewayId);
    observed.delete(gatewayId);
    events.emit('change');
  }

  function admin(input: GatewayRequest) {
    const { id: gatewayId } = input;
    switch (input.action) {
      case 'androidGateway': return view(line(gatewayId), device(gatewayId));
      case 'startAndroidPairing': {
        const current = view(line(gatewayId), device(gatewayId));
        if (!current.ready) throw new AndroidGatewayError(current.unavailable);
        if (current.paired) throw new AndroidGatewayError('Revoke the paired phone before pairing another.');
        const code = randomBytes(16).toString('base64url');
        const expiresAt = now() + pairLifetime;
        for (const [id, item] of pending) if (item.expiresAt <= now()) pending.delete(id);
        pending.set(gatewayId, { hash:tokenHash(code), expiresAt });
        const endpoint = 'https://' + authority();
        const key = pin + '.' + code;
        const qr = encode('vcm1://' + authority() + '/' + key, { border:4, ecc:'M' });
        const path = qr.data.flatMap((row, y) => row.flatMap((dark, x) => dark ? ['M' + x + ' ' + y + 'h1v1h-1z'] : [])).join('');
        return { ...current, pairing:{ endpoint, key, expiresAt, size:qr.size, path } };
      }
      case 'revokeAndroidGateway': revoke(gatewayId); return view(line(gatewayId));
      case 'submitAndroidCode': {
        const current = device(gatewayId);
        const setup = current && setupFor(current);
        if (!current || !line(gatewayId) || !setup || setup.requestId !== input.requestId ||
            setup.submitted || !status(current).localSetup) {
          throw new AndroidGatewayError('Start a new call access setup on the paired phone.');
        }
        const expiresAt = Math.min(now()+30_000,setup.expiresAt);
        setup.reply = { code:input.code, port:input.port, expiresAt };
        setup.submitted = true;
        setTimeout(() => {
          if (setup.reply?.expiresAt === expiresAt) {
            delete setup.reply;
            setup.submitted = false;
            events.emit('change');
          }
        },expiresAt-now()).unref();
        events.emit('change');
        return view(line(gatewayId),current);
      }
      case 'saveAndroidInterception': {
        const current = device(gatewayId);
        if (!current || !line(gatewayId)) throw new AndroidGatewayError('This phone is no longer paired.');
        updateDevice(current, input.changes);
        events.emit('change');
        return view(line(gatewayId), device(gatewayId));
      }
    }
  }

  function updateDevice(row: Device, patch?: Changes, model?: string) {
    const incoming = patch?.incoming ?? !!row.incoming, outgoing = patch?.outgoing ?? !!row.outgoing;
    const updated = { ...row, incoming:Number(incoming), outgoing:Number(outgoing), model:model ?? row.model };
    // At most one expiry extension per day. A regularly syncing phone stays paired.
    if (model !== undefined && row.expires_at - now() <= tokenLifetime - 24 * 60 * 60_000) updated.expires_at = now() + tokenLifetime;
    if (updated.incoming !== row.incoming || updated.outgoing !== row.outgoing || updated.model !== row.model || updated.expires_at !== row.expires_at) {
      const result = androidGatewayAccess(dir, true, db => db.prepare(`UPDATE android_gateway_devices SET
        incoming=COALESCE(?,incoming), outgoing=COALESCE(?,outgoing), model=?, expires_at=?
        WHERE gateway_id=? AND token_hash=? AND expires_at>?`).run(
          patch?.incoming === undefined ? null : updated.incoming, patch?.outgoing === undefined ? null : updated.outgoing,
          updated.model, updated.expires_at, row.gateway_id,row.token_hash,now(),
      ));
      if (!result.changes) throw new AndroidGatewayError('Pair the phone again.', 401);
    }
    return updated;
  }

  function pair(input: z.infer<typeof pairRequest>) {
    const hash = tokenHash(input.code);
    const entry = [...pending].find(([,item]) => item.hash === hash && item.expiresAt > now());
    if (!entry) throw new AndroidGatewayError('This pairing code has expired or was already used.', 401);
    const [gatewayId] = entry;
    pending.delete(gatewayId);
    const active = line(gatewayId);
    if (!active || !active.allowIncoming && !active.allowOutgoing) throw new AndroidGatewayError('Gateway is no longer active.', 403);
    const incoming = Number(active?.allowIncoming ?? false), outgoing = Number(active?.allowOutgoing ?? false);
    const settings = deviceConfig(gatewayId, { incoming, outgoing });
    const token = randomBytes(32).toString('base64url');
    androidGatewayAccess(dir, true, db => {
      db.prepare('DELETE FROM android_gateway_devices WHERE gateway_id=? AND expires_at<=?').run(gatewayId, now());
      if (db.prepare('SELECT 1 FROM android_gateway_devices WHERE gateway_id=?').get(gatewayId)) {
        throw new AndroidGatewayError('This gateway already has a paired phone.', 409);
      }
      db.prepare('INSERT INTO android_gateway_devices VALUES (?,?,?,?,?,?)')
        .run(gatewayId,tokenHash(token),now() + tokenLifetime,input.model,incoming,outgoing);
    });
    events.emit('change');
    return { token, config:settings };
  }

  function authenticate(req: IncomingMessage) {
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization || '');
    const row = bearer && androidGatewayAccess(dir, false, db => db.prepare(
      'SELECT * FROM android_gateway_devices WHERE token_hash=? AND expires_at>?',
    ).get(tokenHash(bearer[1]), now()) as Device | undefined);
    if (!row) throw new AndroidGatewayError('Pair the phone again.', 401);
    return row;
  }

  const server = createServer({
    ...identity, minVersion:'TLSv1.2', handshakeTimeout:10_000, requestTimeout:10_000, headersTimeout:5_000,
  }, async (req,res) => {
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type':'application/json', 'Cache-Control':'no-store', 'Connection':'close' });
      res.end(JSON.stringify(value));
    };
    try {
      const remote = req.socket.remoteAddress?.replace(/^::ffff:/, '') ?? '';
      const expectedHost = req.headers.host === authority() || (port === 443 && req.headers.host === host());
      if ((!privateAddress(remote) && remote !== '127.0.0.1') || !authority() || !expectedHost || req.headers.origin) {
        return send(403, { error:'Use the configured local network address.' });
      }
      if (req.method !== 'POST') return send(404, {});
      switch (req.url) {
        case '/v1/pair': return send(200, pair(pairRequest.parse(await readJson(req))));
        case '/v1/reset': {
          const row = authenticate(req);
          revoke(row.gateway_id, row.token_hash);
          return send(200, {});
        }
        case '/v1/sync': {
          const { changes, localSetup, ...health } = syncRequest.parse(await readJson(req));
          const row = authenticate(req);
          const settings = deviceConfig(row.gateway_id, row);
          const updated = updateDevice(row, changes, health.model);
          const previous = observed.get(row.gateway_id);
          observed.set(row.gateway_id, { token:row.token_hash, at:now(), health });
          if (!previous || now()-previous.at >= onlineWindow || JSON.stringify(previous.health) !== JSON.stringify(health) || changes) events.emit('change');
          const androidReply = localReply(row,localSetup);
          return send(200, { config:{ ...settings, incoming:!!updated.incoming, outgoing:!!updated.outgoing }, androidReply, mobileStats:true });
        }
        default: return send(404, {});
      }
    } catch (error) {
      const status = error instanceof AndroidGatewayError ? error.status : error instanceof z.ZodError ? 400 : 503;
      send(status, { error: error instanceof AndroidGatewayError ? error.message : status === 400 ? 'Check the gateway request.' : 'Gateway is unavailable.' });
    }
  });
  server.maxConnections = 64;
  server.setTimeout(10_000);
  server.listen(port, bind);
  function states() {
    const system = currentSystem();
    const gateways = system.gateways.filter(row => row.kind === 'android');
    if (!gateways.length) return {};
    const rows = androidGatewayAccess(dir, false, db => db.prepare('SELECT * FROM android_gateway_devices WHERE expires_at>?').all(now())) as Device[];
    return Object.fromEntries(gateways.map(({id}) =>
      [id, view(line(id,system), rows.find(row => row.gateway_id === id))]));
  }

  return { server, events, admin, states };
}

export type AndroidGateway = NonNullable<ReturnType<typeof startAndroidGateway>>;
