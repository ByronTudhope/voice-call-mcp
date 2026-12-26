import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Setup } from './core.ts';

export function startWeb(setup: Setup, port: number, ready: (url: string) => void) {
  const token = randomBytes(32).toString('hex');
  let busy = false;
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const host = '127.0.0.1:' + port;
    if (req.headers.host !== host) return res.writeHead(403).end();
    if (req.method === 'GET' && ['/', '/setup.js', '/setup.css'].includes(req.url ?? '')) {
      const file = req.url === '/' ? '/index.html' : req.url!;
      const type = file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : 'text/css';
      return res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(readFileSync(import.meta.dirname + file));
    }
    if (req.method !== 'POST' || req.url !== '/api' || req.headers.origin !== 'http://' + host ||
        req.headers.authorization !== 'Bearer ' + token || req.headers['content-type'] !== 'application/json') {
      return res.writeHead(403).end();
    }
    if (busy) return res.writeHead(409).end();
    busy = true;
    res.setHeader('Content-Type', 'application/json');
    try {
      let body = '';
      req.setEncoding('utf8');
      for await (const part of req) {
        body += part;
        if (body.length > 16384) throw new Error('Request too large.');
      }
      const { action, values, revision, confirmation, key } = JSON.parse(body);
      let message = '';
      switch (action) {
        case 'state': break;
        case 'save': message = setup.save(values, revision); break;
        case 'check': message = await setup.check(); break;
        case 'mock': message = await setup.mock(); break;
        case 'diagnose': message = await setup.diagnose(); break;
        case 'live': case 'dialling': message = setup.enable(action, confirmation, key); break;
        default: throw new Error('Unknown action.');
      }
      res.end(JSON.stringify({ state: setup.state(), message }));
    } catch (e) {
      const message = e instanceof SyntaxError || e instanceof TypeError ? 'Invalid settings.' : (e as Error).message;
      res.writeHead(400).end(JSON.stringify({ message }));
    } finally { busy = false; }
  });
  server.on('error', () => { console.error('Cannot bind setup port. Try node scripts/setup.ts --web 8791.'); process.exitCode = 1; });
  server.listen(port, '127.0.0.1', () => {
    port = (server.address() as { port: number }).port;
    ready(`http://127.0.0.1:${port}/#${token}`);
  });
  return server;
}
