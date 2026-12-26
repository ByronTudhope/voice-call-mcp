import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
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
  MCP_TOKEN: 'synthetic-mcp-token-for-local-test', DASHBOARD_ORIGIN: '', CALL_WEBHOOK_URL: '',
  GROK_MODE: 'mock', TRUSTED_CALLERS_FILE: '/nonexistent',
});

const { startDashboard } = await import('../src/admin/server.ts');
const { dashboardAccess } = await import('../src/admin/fields.ts');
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
let now = Date.now();
assert.equal(startDashboard(manager, ari, {}), undefined);
const lan = { DASHBOARD_LAN_ENABLED: 'true', HOST_LAN_IP: '192.168.1.8', UPDATE_TRACK: 'beta' };
assert.deepEqual(dashboardAccess(lan), { host: lan.HOST_LAN_IP, password: 'admin' });
assert.equal(dashboardAccess({ ...lan, DASHBOARD_PASSWORD: password }).password, password);
assert.throws(() => dashboardAccess({ ...lan, HOST_LAN_IP: '0.0.0.0' }));
assert.equal(startDashboard(manager, ari, { ...lan, UPDATE_TRACK: 'stable' }), undefined);
assert.equal(startDashboard(manager, ari, { ...lan, DASHBOARD_ORIGIN: 'https://private.example' }), undefined);
const dev = startDashboard(manager, ari, { UPDATE_TRACK: 'development', DASHBOARD_PORT: String(address.port) })!;
await once(dev, 'listening');
let cookie = '';
assert.equal((await post('login', { password: 'admin' })).status, 200);
await new Promise<void>(resolve => dev.close(() => resolve()));
assert.throws(() => startDashboard(manager, ari, { DASHBOARD_PASSWORD: password, MCP_TOKEN: password }));
const server = startDashboard(manager, ari, process.env, () => now)!;
await once(server, 'listening');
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
