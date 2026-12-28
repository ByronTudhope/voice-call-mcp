import http from 'node:http';
import { WebSocketServer } from 'ws';
import { config } from '../config.ts';
import { adoptDocuments } from '../store.ts';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { CallManager } from '../calls.ts';
import { pbxStatus } from './pbx.ts';
import type { Ari } from '../ari.ts';
import { adminApi, InvalidEdit } from './api.ts';
import { dashboardAccess, privateAddress, passwordMinimum } from './fields.ts';
import { dashboardPasswordMeets, provisionDashboardPassword, readDashboardPassword, validDashboardPassword } from '../access-store.ts';
import { hasManager, validSetupClaim, managerPoll, managerStatus, manage } from './manager.ts';
import { changeAgentLimits, clientView, disableClient, issueClient } from './clients.ts';
import { AndroidGatewayError, androidGatewayRequest, type AndroidGateway } from '../android-gateway.ts';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/review.js', ['review.js', 'text/javascript']],
  ['/manager.js', ['manager.js', 'text/javascript']],
  ['/pbx.js', ['pbx.js', 'text/javascript']],
  ['/settings.js', ['settings.js', 'text/javascript']],
  ['/labels.js', ['labels.js', 'text/javascript']],
  ['/equipment.js', ['equipment.js','text/javascript']],
  ['/android-gateway.js', ['android-gateway.js','text/javascript']],
  ['/clients.js', ['clients.js','text/javascript']],
  ['/profiles.js', ['profiles.js','text/javascript']],
  ['/calendar.js', ['calendar.js','text/javascript']],
  ['/controls.js', ['controls.js','text/javascript']],
  ['/picker.js', ['picker.js', 'text/javascript']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/view.js', ['view.js', 'text/javascript']],
  ['/routing.js', ['routing.js', 'text/javascript']],
  ['/directory.js', ['directory.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
]);

const lifetime = 30 * 60 * 1000;

export function startDashboard(calls: CallManager, ari: Ari, env = process.env, now = Date.now, android?: AndroidGateway) {
  const dir = env.DATA_DIR || '/data';
  const setupOnLoopback = !!env.DASHBOARD_PORT && env.DASHBOARD_DESKTOP !== 'true' && !env.DASHBOARD_ORIGIN &&
    !/^(1|true|yes|on)$/i.test(env.DASHBOARD_LAN_ENABLED ?? '');
  let verifier = readDashboardPassword(dir);
  const { host, password } = dashboardAccess(env, !!verifier);
  const managed = hasManager(env) && env.DASHBOARD_DESKTOP==='true' && !env.DASHBOARD_ORIGIN;
  if (!password && !verifier && !setupOnLoopback && !managed) return;
  const port = Number(env.DASHBOARD_PORT || 8789);
  const proxy = env.DASHBOARD_ORIGIN;
  if (verifier ? !dashboardPasswordMeets(verifier, passwordMinimum(env)) :
    env.DASHBOARD_PASSWORD && (env.DASHBOARD_PASSWORD.trim().length < passwordMinimum(env) || env.DASHBOARD_PASSWORD === env.MCP_TOKEN)) {
    throw new Error('Use a separate DASHBOARD_PASSWORD of at least ' + passwordMinimum(env) + ' characters.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DASHBOARD_PORT');
  if (proxy && (!proxy.startsWith('https://') || URL.parse(proxy)?.origin !== proxy)) {
    throw new Error('Use a private HTTPS origin in DASHBOARD_ORIGIN');
  }
  if (!verifier && env.DASHBOARD_PASSWORD) {
    verifier = provisionDashboardPassword(dir, env.DASHBOARD_PASSWORD, passwordMinimum(env), false);
  }
  const lan = host !== '127.0.0.1';
  const origins = new Set([proxy || 'http://' + host + ':' + port]);
  if (!proxy && !lan) origins.add('http://localhost:' + port);
  // Opening first-time setup must not take ownership of a CLI installation.
  if (verifier) adoptDocuments();
  const api = adminApi(calls, ari);
  const live = new WebSocketServer({ noServer: true, maxPayload: 128 });
  const streams = new Set<http.ServerResponse>();
  const expired = 'event: expired\ndata: sign-in\n\n';
  let expiry: NodeJS.Timeout | undefined;
  function revoke() {
    clearTimeout(expiry);
    session = '';
    for (const client of live.clients) client.close(4001, 'Sign in again');
    for (const stream of streams) stream.end(expired);
    streams.clear();
  }
  let session = '', until = 0;
  const tokenFor = (req: http.IncomingMessage) => req.headers.cookie?.split(/;\s*/).find(c => c.startsWith('voice_admin='));
  const valid = (token?: string) => !!session && now() < until && token === 'voice_admin=' + session;
  const failures: number[] = [];
  const cookie = (id: string) => `voice_admin=${id}; HttpOnly; Path=/api; SameSite=Strict; Max-Age=${id ? lifetime / 1000 : 0}${proxy ? '; Secure' : ''}`;
  function renew(res: http.ServerResponse) {
    clearTimeout(expiry);
    until = now() + lifetime;
    res.setHeader('Set-Cookie', cookie(session));
    res.setHeader('X-Session-Remaining', String(lifetime));
    expiry = setTimeout(revoke, lifetime);
  }
  function signIn(res: http.ServerResponse) {
    revoke();
    session = randomBytes(32).toString('hex');
    renew(res);
  }
  function currentVerifier() {
    const actual = readDashboardPassword(dir);
    if (actual !== verifier) {
      verifier = actual;
      revoke();
    }
    return actual;
  }
  function setPassword(input: { password?: unknown; confirmation?: unknown }, replace: boolean) {
    if (typeof input.password !== 'string' || input.password !== input.confirmation) {
      throw new InvalidEdit('Enter the same new password twice.');
    }
    if (input.password === env.MCP_TOKEN) throw new InvalidEdit('Use a separate password for the dashboard.');
    try { verifier = provisionDashboardPassword(dir, input.password, passwordMinimum(env), replace); }
    catch { throw new InvalidEdit('Use at least ' + passwordMinimum(env) + ' characters and check the private data directory.'); }
  }

  const server = http.createServer({ requestTimeout: 15_000 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    try {
      if (lan && !privateAddress(req.socket.remoteAddress ?? '')) return send(403, { error: 'Use the local network.' });
      const origin = (proxy ? 'https://' : 'http://') + req.headers.host;
      if (!origins.has(origin)) return send(403, { error: 'Unrecognised host.' });
      if (managed && req.url==='/api/manager') return await managerPoll(req,res,env,()=>({
        setupRequired:!password && !currentVerifier(),
        phoneState:pbxStatus(ari).connected?'connected':config.ariPassword?'disconnected':'absent',
      }));
      const file = assets.get(req.url ?? '');
      if (req.method === 'GET' && file) {
        const bytes = readFileSync(new URL(file[0], import.meta.url));
        res.writeHead(200, { 'Content-Type': file[1] + '; charset=utf-8' });
        res.end(bytes);
        return;
      }
      if (req.method !== 'POST' || req.url !== '/api') return send(404, {});
      if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
        return send(403, { error: 'Use the dashboard on its configured origin.' });
      }
      const chunks: Buffer[] = [];
      let length = 0;
      for await (const chunk of req) {
        length += chunk.length;
        if (length > 2_000_000) return send(413, { error: 'Edit is too large.' });
        chunks.push(chunk);
      }
      const input = JSON.parse(Buffer.concat(chunks).toString());
      const activeVerifier = currentVerifier();
      const canSetUp = !password && !activeVerifier && ((setupOnLoopback && req.socket.remoteAddress === '127.0.0.1') ||
        (managed && validSetupClaim(input?.claim,env)));
      if (input?.action === 'dashboardSetup') return send(200, { required: canSetUp, ...(managed && !activeVerifier && !canSetUp ? {openFromManager:true} : {}) });
      if (input?.action === 'setupPassword') {
        if (!canSetUp) return send(403, { error: 'Dashboard setup is closed.' });
        setPassword(input, false);
        // Another local bridge may have finished setup first.
        if (!verifier || !validDashboardPassword(input.password, verifier)) {
          return send(403, { error: 'Dashboard setup is closed.' });
        }
        adoptDocuments();
        signIn(res);
        return send(200, {});
      }
      if (input?.action === 'login') {
        while (failures.length && failures[0] <= now() - 60_000) failures.shift();
        if (failures.length >= 6) return send(429, { error: 'Too many attempts. Try again in a minute.' });
        if (!activeVerifier || !validDashboardPassword(input.password, activeVerifier)) {
          failures.push(now());
          return send(401, { error: 'Incorrect administrator password.' });
        }
        failures.length = 0;
        signIn(res);
        return send(200, {});
      }
      const token = tokenFor(req);
      if (!valid(token)) return send(401, { error: 'Please sign in.' });
      // Only explicit user activity renews access. Polls and live streams cannot
      // extend an unattended session.
      if (input?.action === 'activity') {
        renew(res);
        return send(200, {});
      }
      if (input?.action === 'changeAdminPassword') {
        if (!activeVerifier || !validDashboardPassword(input.current, activeVerifier)) {
          return send(400, { error: 'Incorrect current password.' });
        }
        setPassword(input, true);
        revoke();
        res.setHeader('Set-Cookie', cookie(''));
        return send(200, {});
      }
      // Subscribe via the authenticated POST so even a plain HTTP LAN browser
      // supplies the same Origin as every other dashboard action.
      if (input?.action === 'watch' && !proxy) {
        res.writeHead(200, { 'Content-Type':'text/event-stream', 'X-Accel-Buffering':'no' });
        res.write(': connected\n\n');
        streams.add(res);
        const heartbeat = setInterval(() => { if (!res.writableNeedDrain) res.write(': live\n\n'); }, 20_000);
        res.once('close', () => {
          clearInterval(heartbeat);
          streams.delete(res);
        });
        return;
      }
      if (input?.action === 'logout') {
        revoke();
        res.setHeader('Set-Cookie', cookie(''));
        return send(200, {});
      }
      if (['androidGateway','startAndroidPairing','revokeAndroidGateway','saveAndroidInterception','submitAndroidCode'].includes(input?.action)) {
        const request = androidGatewayRequest.parse(input);
        if (!android) {
          if (request.action === 'androidGateway') return send(200, { ready:false, paired:false });
          throw new InvalidEdit('The Android gateway listener is unavailable.');
        }
        try { return send(200, android.admin(request)); }
        catch (error) {
          if (error instanceof AndroidGatewayError) throw new InvalidEdit(error.message);
          throw new InvalidEdit('Could not update the Android gateway. Check its private data directory.');
        }
      }
      if (['createMcpClient','revokeMcpClient','mcpClients','saveAgentLimits'].includes(input?.action)) {
        const action = input.action;
        try {
          const result = action === 'createMcpClient' ? issueClient(dir, input) :
            action === 'revokeMcpClient' ? disableClient(dir, input.id) :
            action === 'saveAgentLimits' ? changeAgentLimits(dir,input) : clientView(dir);
          if (action !== 'mcpClients') invalidate();
          return send(200, result);
        } catch (error) {
          const safe = error instanceof Error && error.constructor === Error && !('code' in error);
          return send(400, { error: safe ? error.message : 'Unable to save client access.' });
        }
      }
      if (managed && input.action==='manageInstallation') {
        try {
          const result = await manage(input.request);
          if(!valid(token))return send(401,{error:'Session expired.'});
          invalidate();
          return send(200,result??{});
        } catch(error) { throw new InvalidEdit(error instanceof Error ? error.message : 'Could not reach the manager.'); }
      }
      const result = await api(input);
      if (/^(syncExtensions|applyPhones|activate|save|discard|edit|rename|expect|delete|suggestion|closeTask|checkUpdates)/.test(input.action)) invalidate();
      if (!valid(token)) return send(401, { error: 'Session expired.' });
      res.setHeader('X-Session-Remaining', String(until - now()));
      const hasSettings = result && typeof result === 'object' && Object.hasOwn(result, 'fields');
      const manager=managerStatus();
      if (hasSettings) return send(200,{...result,...clientView(dir),manager,pbx:pbxStatus(ari)});
      if (input.action==='status' && (managed || android)) {
        let androidGateways;
        try { androidGateways = android?.states(); }
        catch { /* A gateway storage error does not prevent call and PBX status. */ }
        const state = { ...result, androidGateways };
        if (!managed) return send(200,state);
        const pbx = pbxStatus(ari);
        return send(200,{...state,manager,pbx,connected:pbx.connected,...(!pbx.connected ? {stale:true} : {})});
      }
      send(200,result ?? {});
    } catch (error) {
      send(400, { error: error instanceof InvalidEdit ? error.message : 'Unable to process this request. Check the input and try again.' });
    }
  });
  // Send only invalidations. Every data request still passes through the
  // authenticated API and an expired session cannot keep receiving changes.
  server.on('upgrade', (req, socket, head) => {
    const origin = (proxy ? 'https://' : 'http://') + req.headers.host;
    if (!proxy || req.url !== '/api/live' || req.headers.origin !== origin ||
        !origins.has(origin) || !valid(tokenFor(req))) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    live.handleUpgrade(req, socket, head, ws => {
      ws.on('error', () => ws.terminate());
      ws.on('message', () => ws.close(1008));
    });
  });
  let pending: NodeJS.Timeout | undefined;
  function invalidate() {
    if (pending || (!live.clients.size && !streams.size)) return;
    pending = setTimeout(() => {
      pending = undefined;
      if (now() >= until) return revoke();
      for (const client of live.clients) if (client.readyState === client.OPEN && !client.bufferedAmount) client.send('change');
      for (const stream of streams) if (!stream.writableEnded && !stream.writableNeedDrain) stream.write('data: change\n\n');
    }, 150);
  }
  const deviceChange = (ev: { type: string }) => {
    if (['DeviceStateChanged', 'EndpointStateChange', 'PeerStatusChange', 'ContactStatusChange'].includes(ev.type)) invalidate();
  };
  function watchPhones() {
    // Endpoint events need a subscription even when no call is active.
    // Keep the regular status refresh for PBXs that deny subscriptions.
    void ari.req('POST', '/applications/' + encodeURIComponent(ari.app) + '/subscription',
      {eventSource:'endpoint:PJSIP'}).catch(() => {});
    invalidate();
  }
  calls.on('event', invalidate);
  android?.events.on('change', invalidate);
  ari.on('event', deviceChange);
  ari.on('connected', watchPhones);
  server.once('close', () => {
    clearTimeout(pending);
    calls.off('event', invalidate);
    android?.events.off('change', invalidate);
    ari.off('event', deviceChange);
    ari.off('connected', watchPhones);
    revoke();
    live.close();
  });
  server.listen(port, env.DASHBOARD_DESKTOP === 'true' ? '0.0.0.0' : host);
  return server;
}
