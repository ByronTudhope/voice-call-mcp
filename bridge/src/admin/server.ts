import http from 'node:http';
import { WebSocketServer } from 'ws';
import { adoptDocuments } from '../store.ts';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { CallManager } from '../calls.ts';
import type { Ari } from '../ari.ts';
import { adminApi, InvalidEdit } from './api.ts';
import { dashboardAccess, privateAddress, passwordMinimum } from './fields.ts';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/settings.js', ['settings.js', 'text/javascript']],
  ['/labels.js', ['labels.js', 'text/javascript']],
  ['/equipment.js', ['equipment.js','text/javascript']],
  ['/calendar.js', ['calendar.js','text/javascript']],
  ['/controls.js', ['controls.js','text/javascript']],
  ['/picker.js', ['picker.js', 'text/javascript']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/view.js', ['view.js', 'text/javascript']],
  ['/routing.js', ['routing.js', 'text/javascript']],
  ['/directory.js', ['directory.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
]);

const digest = (value: string) => createHash('sha256').update(value).digest();
const lifetime = 30 * 60 * 1000;

export function startDashboard(calls: CallManager, ari: Ari, env = process.env, now = Date.now) {
  const { host, password } = dashboardAccess(env);
  if (!password) return;
  const port = Number(env.DASHBOARD_PORT || 8789);
  const proxy = env.DASHBOARD_ORIGIN;
  if ((env.DASHBOARD_PASSWORD && password.trim().length < passwordMinimum(env)) || password === env.MCP_TOKEN) {
    throw new Error('Use a separate DASHBOARD_PASSWORD of at least ' + passwordMinimum(env) + ' characters.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DASHBOARD_PORT');
  if (proxy && (!proxy.startsWith('https://') || URL.parse(proxy)?.origin !== proxy)) {
    throw new Error('Use a private HTTPS origin in DASHBOARD_ORIGIN');
  }
  const lan = host !== '127.0.0.1';
  const origins = new Set([proxy || 'http://' + host + ':' + port]);
  if (!proxy && !lan) origins.add('http://localhost:' + port);
  adoptDocuments();
  const api = adminApi(calls, ari);
  const live = new WebSocketServer({ noServer: true, maxPayload: 128 });
  const streams = new Set<http.ServerResponse>();
  const expired = 'event: expired\ndata: sign-in\n\n';
  function revoke() {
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
      if (input?.action === 'login') {
        while (failures.length && failures[0] <= now() - 60_000) failures.shift();
        if (failures.length >= 6) return send(429, { error: 'Too many attempts. Try again in a minute.' });
        if (typeof input.password !== 'string' || !timingSafeEqual(digest(input.password), digest(password))) {
          failures.push(now());
          return send(401, { error: 'Incorrect administrator password.' });
        }
        failures.length = 0;
        revoke();
        session = randomBytes(32).toString('hex');
        until = now() + lifetime;
        res.setHeader('Set-Cookie', cookie(session));
        return send(200, {});
      }
      const token = tokenFor(req);
      if (!valid(token)) return send(401, { error: 'Please sign in.' });
      // Subscribe via the authenticated POST so even a plain HTTP LAN browser
      // supplies the same Origin as every other dashboard action.
      if (input?.action === 'watch' && !proxy) {
        res.writeHead(200, { 'Content-Type':'text/event-stream', 'X-Accel-Buffering':'no' });
        res.write(': connected\n\n');
        streams.add(res);
        const timer = setTimeout(() => res.end(expired), until - now());
        const heartbeat = setInterval(() => { if (!res.writableNeedDrain) res.write(': live\n\n'); }, 20_000);
        res.once('close', () => {
          clearTimeout(timer);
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
      const result = await api(input);
      if (/^(activate|save|discard|edit|rename|expect|delete|suggestion|closeTask|checkUpdates)/.test(input.action)) invalidate();
      if (!valid(token)) return send(401, { error: 'Session expired.' });
      res.setHeader('X-Session-Remaining', String(until - now()));
      send(200, result ?? {});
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
      const timer = setTimeout(() => ws.close(4001), until - now());
      ws.once('close', () => clearTimeout(timer));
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
  calls.on('event', invalidate);
  ari.on('event', deviceChange);
  ari.on('connected', invalidate);
  server.once('close', () => {
    clearTimeout(pending);
    calls.off('event', invalidate);
    ari.off('event', deviceChange);
    ari.off('connected', invalidate);
    revoke();
    live.close();
  });
  server.listen(port, env.DASHBOARD_DESKTOP === 'true' ? '0.0.0.0' : host);
  return server;
}
