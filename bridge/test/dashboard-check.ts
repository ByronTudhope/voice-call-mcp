import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { request } from 'node:http';
import type { Ari } from '../src/ari.ts';
import { testDataDir } from './test-data.ts';

const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const address = probe.address();
assert(address && typeof address === 'object');
await new Promise<void>(resolve => probe.close(() => resolve()));
const origin = 'http://127.0.0.1:' + address.port;
const password = 'synthetic-admin-password';
Object.assign(process.env, {
  DATA_DIR: testDataDir(), DASHBOARD_PORT: String(address.port), DASHBOARD_PASSWORD: password,
  MCP_TOKEN: 'synthetic-mcp-token-for-local-test', DASHBOARD_ORIGIN: '', DASHBOARD_TAILSCALE_USER: '', CALL_WEBHOOK_URL: '',
  GROK_MODE: 'mock', TRUSTED_CALLERS_FILE: '/nonexistent',
});

const { startDashboard } = await import('../src/admin/server.ts');
const { CallManager } = await import('../src/calls.ts');
const mock = Object.assign(new EventEmitter(), {
  connected: true,
  async req(method: string, route: string) {
    assert.equal(method, 'GET');
    assert.equal(route, '/endpoints/PJSIP');
    return [{ resource: '1005', state: 'online', channel_ids: ['private-id'] }];
  },
});
const ari = mock as unknown as Ari;
const manager = new CallManager(ari);
const owner = 'owner@example.com';
const host = 'calls.example.ts.net';
const serve = { DASHBOARD_TAILSCALE_USER: owner, DASHBOARD_ORIGIN: 'https://' + host, DASHBOARD_PORT: String(address.port) };
assert.throws(() => startDashboard(manager, ari, { ...serve, DASHBOARD_DESKTOP: 'true' }));
assert.throws(() => startDashboard(manager, ari, { ...serve, DASHBOARD_ORIGIN: '' }));
assert.throws(() => startDashboard(manager, ari, { ...serve, DASHBOARD_PASSWORD: password }));
const privateServer = startDashboard(manager, ari, serve)!;
await once(privateServer, 'listening');
function viaServe(login: string, source = serve.DASHBOARD_ORIGIN) {
  return new Promise<number | undefined>((resolve, reject) => {
    const req = request(origin + '/api', { method: 'POST', headers: {
      host, origin: source, 'content-type': 'application/json', ...(login && { 'Tailscale-User-Login': login }),
    } }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    req.on('error', reject);
    req.end('{"action":"status"}');
  });
}
try {
  assert.equal(await viaServe(''), 403);
  assert.equal(await viaServe('guest@example.com'), 403);
  assert.equal(await viaServe(owner, 'https://other.example'), 403);
  assert.equal(await viaServe(owner), 200);
} finally { await new Promise<void>(resolve => privateServer.close(() => resolve())); }
let now = Date.now();
assert.equal(startDashboard(manager, ari, {}), undefined);
assert.throws(() => startDashboard(manager, ari, { DASHBOARD_PASSWORD: password, MCP_TOKEN: password }));
const server = startDashboard(manager, ari, process.env, () => now)!;
await once(server, 'listening');
let cookie = '';
async function post(action: string, params = {}, source = origin) {
  return fetch(origin + '/api', { method: 'POST', headers: { cookie, origin: source, 'content-type': 'application/json' },
    body: JSON.stringify({ action, ...params }) });
}
try {
  assert.equal((await post('history')).status, 401);
  assert.equal((await post('login', { password: process.env.MCP_TOKEN })).status, 401);
  const login = await post('login', { password });
  const auth = login.headers.get('set-cookie')!;
  assert.match(auth, /HttpOnly.*SameSite=Strict/);
  cookie = auth.split(';')[0];
  assert.equal((await post('settings', {}, 'https://invalid.example')).status, 403);
  const fields = await (await post('settings')).text();
  assert.match(fields, /DASHBOARD_PASSWORD/);
  assert(!fields.includes(password) && !fields.includes(process.env.MCP_TOKEN!));
  const update = { checked_at: '2026-12-26T10:30:00+00:00', track: 'beta', current: 'local', revision: 'sha256:' + 'a'.repeat(64),
    target: 'v1.0.0-beta', target_revision: 'b'.repeat(40) };
  writeFileSync(join(process.env.DATA_DIR!, 'update-status.json'), JSON.stringify(update));
  const state = await (await post('status')).json();
  assert.deepEqual(state.update, update);
  assert.deepEqual(state.devices, [{ id: '1005', state: 'online', channels: 1 }]);
  mock.connected = false;
  const stale = await (await post('status')).json();
  assert(!stale.connected && stale.stale && stale.refreshed === state.refreshed);
  const text = 'Check the booking before proceeding.';
  const marker = join(process.env.DATA_DIR!, '.update-maintenance');
  writeFileSync(marker, '');
  assert.equal((await post('savePrompt', { key: 'base', text })).status, 400);
  unlinkSync(marker);
  assert.notEqual(manager.getBasePrompt().text, text);
  await post('savePrompt', { key: 'base', text });
  assert.equal(manager.getBasePrompt().text, text);
  assert.equal((await post('savePrompt', { key: 'base', text: '' })).status, 400);
  assert.equal(manager.getBasePrompt().text, text);
  const contact = { name: 'Sample', kind: 'business', numbers: [{ number: '1003' }] };
  const saved = await (await post('saveContact', { contact })).json();
  assert.equal((await (await post('contacts')).json()).contacts[0].id, saved.id);
  assert.equal((await post('deleteContact', { id: saved.id })).status, 200);
  const schedule = [{ line: 'android', name: 'Holiday', date: '2027-03-10', route: 'voicemail', callbackPriority: true }];
  const preview = await (await post('schedule', { line: 'android', at: '2027-03-10T12:00:00Z',
    changes: { INBOUND_SCHEDULE: JSON.stringify(schedule) } })).json();
  assert.equal(preview.ordinary, 'voicemail');
  assert.equal(preview.callback, 'agent');
  now += 30 * 60_000;
  assert.equal((await post('prompts')).status, 401);
} finally {
  server.close();
  await manager.shutdown();
}
console.log('PASS dashboard authentication, device freshness, edits and schedule preview');
