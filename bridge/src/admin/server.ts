import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { CallManager } from '../calls.ts';
import type { Ari } from '../ari.ts';
import { adminApi, InvalidEdit } from './api.ts';
import { validateDashboardAccess } from './fields.ts';

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/app.js', ['app.js', 'text/javascript']],
  ['/view.js', ['view.js', 'text/javascript']],
  ['/routing.js', ['routing.js', 'text/javascript']],
  ['/directory.js', ['directory.js', 'text/javascript']],
  ['/style.css', ['style.css', 'text/css']],
]);

const digest = (value: string) => createHash('sha256').update(value).digest();
const lifetime = 30 * 60 * 1000;

export function startDashboard(calls: CallManager, ari: Ari, env = process.env, now = Date.now) {
  const password = env.DASHBOARD_PASSWORD;
  const tailnetUser = env.DASHBOARD_TAILSCALE_USER;
  if (!password && !tailnetUser) return;
  validateDashboardAccess(env);
  const port = Number(env.DASHBOARD_PORT || 8789);
  const proxy = env.DASHBOARD_ORIGIN;
  if (password && (password.trim().length < 16 || password === env.MCP_TOKEN)) {
    throw new Error('Use a separate DASHBOARD_PASSWORD of at least 16 characters.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DASHBOARD_PORT');
  const origins = new Set(proxy ? [proxy] : [`http://127.0.0.1:${port}`, `http://localhost:${port}`]);
  const api = adminApi(calls, ari);
  let session = '', until = 0;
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
      const origin = (proxy ? 'https://' : 'http://') + req.headers.host;
      if (!origins.has(origin)) return send(403, { error: 'Unrecognised host.' });
      if (tailnetUser && req.headers['tailscale-user-login'] !== tailnetUser) {
        return send(403, { error: 'Use the administrator’s Tailscale account.' });
      }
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
      if (tailnetUser) {
        res.setHeader('X-Dashboard-Auth', 'tailscale');
        return send(200, (await api(input)) ?? {});
      }
      if (input?.action === 'login') {
        while (failures.length && failures[0] <= now() - 60_000) failures.shift();
        if (failures.length >= 6) return send(429, { error: 'Too many attempts. Try again in a minute.' });
        if (!password || typeof input.password !== 'string' || !timingSafeEqual(digest(input.password), digest(password))) {
          failures.push(now());
          return send(401, { error: 'Incorrect administrator password.' });
        }
        failures.length = 0;
        session = randomBytes(32).toString('hex');
        until = now() + lifetime;
        res.setHeader('Set-Cookie', cookie(session));
        return send(200, {});
      }
      const token = req.headers.cookie?.split(/;\s*/).find(c => c.startsWith('voice_admin='));
      if (!session || now() >= until || token !== 'voice_admin=' + session) return send(401, { error: 'Please sign in.' });
      if (input?.action === 'logout') {
        session = '';
        res.setHeader('Set-Cookie', cookie(''));
        return send(200, {});
      }
      const result = await api(input);
      if (token !== 'voice_admin=' + session || now() >= until) return send(401, { error: 'Session expired.' });
      res.setHeader('X-Session-Remaining', String(until - now()));
      send(200, result ?? {});
    } catch (error) {
      send(400, { error: error instanceof InvalidEdit ? error.message : 'Unable to process this request. Check the input and try again.' });
    }
  });
  server.listen(port, env.DASHBOARD_DESKTOP === 'true' ? '0.0.0.0' : '127.0.0.1');
  return server;
}
