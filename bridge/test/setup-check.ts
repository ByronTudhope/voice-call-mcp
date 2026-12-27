import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readEnv, updateEnv } from '../../scripts/env-file.ts';
import { Setup, portFree } from '../../scripts/setup/core.ts';
import { startWeb } from '../../scripts/setup/web.ts';
import { provisionDashboardPassword } from '../src/access-store.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-check-'));
try {
  for (const file of ['.env.example', 'scripts/init-env.sh', 'prompts/base.md', 'prompts/operator-rules.md']) {
    fs.mkdirSync(path.join(root, path.dirname(file)), { recursive: true });
    fs.copyFileSync(path.resolve(import.meta.dirname, '../..', file), path.join(root, file));
  }
  const setup = new Setup(root);
  const state = setup.state();
  assert.equal(state.exists, false);
  const values = { ...state.values, platform: 'Linux', HOST_LAN_IP: '192.168.1.22', OWNER_NAME: "D'Arcy" };
  assert.throws(() => setup.save({ ...values, OWNER_TIMEZONE: 'Bad/Zone' }, state.revision));
  assert.throws(() => setup.save({ ...values, MCP_LISTEN_PORT: '8091' }, state.revision));
  assert.throws(() => setup.save({ ...values, DASHBOARD_PASSWORD: 'short' }, state.revision));
  assert.throws(() => setup.save({ ...values, platform: 'Docker Desktop', PBX_SSH_HOST: '192.168.1.30', ARI_PASSWORD: 'bad' }, state.revision));
  assert.equal(fs.existsSync(setup.file), false);
  setup.save({ ...values, GROK_MODE: 'live', ENABLE_REAL_WORLD_DIALLING: 'true' }, state.revision);
  const original = readEnv(setup.file);
  assert.ok(original.MCP_TOKEN.length >= 32 && original.MEDIA_WS_PASSWORD && original.ARI_PASSWORD);
  assert.equal(original.OWNER_NAME, values.OWNER_NAME);
  assert.equal(original.GROK_MODE, 'mock');
  assert.equal(original.ENABLE_REAL_WORLD_DIALLING, 'false');
  assert.equal(fs.statSync(setup.file).mode & 0o777, 0o600);
  assert.ok(!JSON.stringify(setup.state()).includes(original.MCP_TOKEN));
  const prompt = path.join(root, 'data/prompts/base.md');
  fs.writeFileSync(prompt, 'custom');
  const literal = JSON.stringify([{ text: "It's $HOME and \\test." }]);
  updateEnv(setup.file, { EXTRA_SETTING: literal }, original);
  assert.throws(() => updateEnv(setup.file, { OWNER_NAME: 'stale' }, original));
  assert.throws(() => updateEnv(setup.file, { OWNER_NAME: 'a\nOTHER=true' }));
  assert.throws(() => setup.save(values, state.revision), /Settings changed/);
  fs.writeFileSync(setup.file, fs.readFileSync(setup.file, 'utf8').replace(/^HT813_GW_PASSWORD=.*\n/m, '').trimEnd());
  setup.save(setup.state().values, setup.state().revision);
  const after = readEnv(setup.file);
  assert.ok(after.HT813_GW_PASSWORD);
  assert.equal(after.MCP_TOKEN, original.MCP_TOKEN);
  assert.ok(!after.DASHBOARD_PASSWORD);
  const db = new DatabaseSync(path.join(root, 'data', 'voice.sqlite'));
  db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    INSERT INTO settings VALUES ('VOICE_LANGUAGE_POLICY', 'allowlist'), ('VOICE_LANGUAGES', 'fr'),
      ('INBOUND_VOICE_LANGUAGE', 'fr'), ('OUTBOUND_VOICE_LANGUAGE', 'fr');`);
  db.exec(`CREATE TABLE documents (key TEXT PRIMARY KEY, value TEXT NOT NULL, managed INTEGER NOT NULL);
    INSERT INTO documents VALUES ('dashboard-keys', '["AGENT_NAME"]', 1);
    INSERT INTO settings VALUES ('AGENT_NAME', 'Dashboard name');
    PRAGMA user_version=7;`);
  db.close();
  const managed = setup.state();
  assert.equal(managed.values.AGENT_NAME, 'Dashboard name');
  assert.throws(() => setup.save({ ...managed.values, AGENT_NAME:'Other' }, managed.revision), /dashboard/);
  updateEnv(setup.file, { VOICE_LANGUAGE_POLICY: null, VOICE_LANGUAGES: null,
    INBOUND_VOICE_LANGUAGE: null, OUTBOUND_VOICE_LANGUAGE: 'fr-CA' });
  const resumed = setup.state();
  assert.equal(resumed.values.INBOUND_VOICE_LANGUAGE, 'fr');
  assert.equal(resumed.values.OUTBOUND_VOICE_LANGUAGE, 'fr-CA');
  assert.throws(() => setup.save({ ...resumed.values, INBOUND_VOICE_LANGUAGE: 'en' }, resumed.revision), /not permitted/);
  assert.equal(readEnv(setup.file).INBOUND_VOICE_LANGUAGE, undefined);
  const admin = 'synthetic-dashboard-test';
  setup.save({ ...setup.state().values, platform: 'Docker Desktop', PBX_SSH_HOST: '192.168.1.26',
    DASHBOARD_PASSWORD: admin }, setup.state().revision);
  assert.ok(!JSON.stringify(setup.state()).includes(admin));
  assert.ok(setup.state().guide.some(line => line.includes('compose.desktop-dashboard.yml')));
  provisionDashboardPassword(path.join(root, 'data'), admin);
  updateEnv(setup.file, { DASHBOARD_PASSWORD: null });
  const secured = setup.state();
  assert.ok(secured.guide.some(line => line.includes('compose.desktop-dashboard.yml')));
  assert.ok(secured.guide.some(line => line.includes('Sign in to the dashboard')));
  assert.ok(!secured.fields.some(field => field.key === 'DASHBOARD_PASSWORD'));
  assert.throws(() => setup.save({ ...secured.values, DASHBOARD_PASSWORD:'synthetic-other-password' }, secured.revision), /Dashboard access/);
  assert.equal(after.EXTRA_SETTING, literal);
  assert.equal(fs.readFileSync(prompt, 'utf8'), 'custom');
  assert.throws(() => setup.enable('live', 'ENABLE LIVE VOICE', 'xai-synthetic-invalid'));
  fs.writeFileSync(setup.marker, '');
  assert.throws(() => setup.enable('live', 'ENABLE LIVE VOICE', 'invalid'));
  setup.enable('live', 'ENABLE LIVE VOICE', 'xai-synthetic-test-only');
  assert.equal(setup.state().dialling, false);
  assert.throws(() => setup.enable('dialling', 'ENABLE PAID CALLS'));
  updateEnv(setup.file, { EXTRA_SETTING: null, ANDROID_GW_ENABLED: 'true' });
  assert.throws(() => setup.enable('dialling', 'ENABLE LIVE VOICE'));
  setup.enable('dialling', 'ENABLE PAID CALLS');
  assert.equal(setup.state().dialling, true);
  assert.equal(readEnv(setup.file).EXTRA_SETTING, undefined);
  const occupied = createServer().listen(0, '127.0.0.1');
  await once(occupied, 'listening');
  const { port } = occupied.address() as { port: number };
  assert.equal(await portFree(port), false);
  occupied.close();
  await once(occupied, 'close');
  assert.equal(await portFree(port), true);
  let token = '';
  const server = startWeb(setup, 0, link => { token = link.split('#')[1]; });
  try {
    await once(server, 'listening');
    const address = 'http://127.0.0.1:' + (server.address() as { port: number }).port;
    assert.equal((await fetch(address)).status, 200);
    assert.equal((await fetch(address + '/api', { method: 'POST', body: '{}' })).status, 403);
    assert.equal((await fetch(address + '/.env')).status, 403);
    const post = (origin: string) => fetch(address + '/api', { method: 'POST', body: '{"action":"state"}',
      headers: { origin, 'Content-Type': 'application/json', authorization: 'Bearer ' + token } });
    assert.equal((await post('http://untrusted.invalid')).status, 403);
    const response = await post(address);
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(!text.includes(original.MCP_TOKEN) && !text.includes('xai-synthetic-test-only'));
  } finally { server.close(); }
  fs.appendFileSync(setup.file, '\nOWNER_NAME=duplicate\n');
  assert.throws(() => readEnv(setup.file), /duplicate/);
} finally { fs.rmSync(root, { recursive: true, force: true }); }
console.log('PASS setup, resume, private editing and opt-in gates');
