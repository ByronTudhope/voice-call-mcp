import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readEnv } from '../../scripts/env-file.ts';
import { draftFile, fields } from '../src/admin/fields.ts';
import { testDataDir } from './test-data.ts';

const root = testDataDir();
function applyDashboard() {
  const result = spawnSync(process.execPath, [path.resolve(import.meta.dirname, '../../scripts/apply-dashboard.ts')], {
    cwd: root, encoding: 'utf8',
  });
  if (result.status) throw new Error(result.stderr);
  return result.stdout;
}
const dir = path.join(root, 'data');
const host = path.join(root, '.env');
const pending = path.join(dir, draftFile);
for (const f of fields) delete process.env[f.key];
const credentials = {
  ARI_URL: 'http://user:private-demo@localhost:8088', MCP_TOKEN: 'synthetic-credential-01234567890123456789',
  DASHBOARD_PASSWORD: 'private-demo-login', CALL_WEBHOOK_URL: 'https://example.invalid/private-demo',
  XAI_API_KEY: 'private-demo-key', ARI_PASSWORD: 'private-demo-pbx',
};
const env = { ...credentials, OWNER_NAME: 'Old', GROK_MODE: 'mock' };
fs.writeFileSync(host, '# preserve\n' + Object.entries(env).map(([k, v]) => k + '=' + v).join('\n') + '\n', { mode: 0o600 });
Object.assign(process.env, env, {
  DATA_DIR: dir, PROMPT_FILE: path.join(dir, 'base.md'), OPERATOR_RULES_FILE: path.join(dir, 'rules.md'),
  TRUSTED_CALLERS_FILE: path.join(dir, 'trusted.json'),
});
const { previewConfig, settingsView, saveSettings } = await import('../src/admin/settings.ts');
const { config } = await import('../src/config.ts');
const { closeStore, database } = await import('../src/store.ts');
const example = fs.readFileSync(new URL('../../.env.example', import.meta.url), 'utf8');
const initial = settingsView();
for (const [, key] of example.matchAll(/^#?([A-Z][A-Z0-9_]*)=/gm)) {
  assert.equal(initial.fields.filter(field => field.key === key).length, 1, key);
}
assert.ok(!initial.restart && !initial.apply);
for (const key of Object.keys(credentials)) {
  const f = initial.fields.find(field => field.key === key)!;
  assert.ok(f.secret && f.configured && !('value' in f));
}
assert.throws(() => previewConfig({ HANDOFF_ALLOWED_MODES: 'off,cold' }));
assert.throws(() => previewConfig({ DASHBOARD_PASSWORD: '' }));
assert.doesNotThrow(() => previewConfig({ DASHBOARD_PASSWORD: '', DASHBOARD_TAILSCALE_USER: 'owner@example.com',
  DASHBOARD_ORIGIN: 'https://calls.example.ts.net' }));
assert.deepEqual(previewConfig({ HANDOFF_ALLOWED_MODES: 'warm' }).handoffAllowedModes, ['warm']);
assert.equal(previewConfig({ MCP_ANDROID_RATES: '44:0.15' }).gateways.lines[0].rates[0].perMinute, 0.15);
assert.equal(previewConfig({ INBOUND_SCHEDULE: '[]' }).inboundSchedule.length, 0);
for (const [key, value] of Object.entries({
  DATA_DIR: '/invalid', OWNER_TIMEZONE: 'bad zone', MCP_ANDROID_RATES: 'invalid', DASHBOARD_PORT: '8790',
  DASHBOARD_PASSWORD: credentials.MCP_TOKEN, DASHBOARD_ORIGIN: 'https://user:private-demo@example.invalid',
  INBOUND_SCHEDULE: '[{}]', UPDATE_MAINTENANCE_WINDOW: '23:00-23:00', CALL_WEBHOOK_URL: 'file:///private-demo',
  SIP_1001_PASSWORD: 'private-demo\ninvalid', MCP_TOKEN: 'short', HANDOFF_TARGET: 'invalid',
})) {
  assert.throws(() => saveSettings({ AGENT_NAME: 'bad', [key]: value }), error => !String(error).includes('private-demo'));
}
assert.deepEqual(settingsView(), initial);
assert.equal(fs.existsSync(pending), false);
const prefs = saveSettings({ AGENT_NAME: 'Éva' });
assert.ok(prefs.restart && !prefs.apply && !prefs.pbx);
assert.equal(config.agentName, 'Ava');
assert.equal(previewConfig().agentName, 'Éva');
fs.writeFileSync(pending + '.new', 'busy');
assert.throws(() => saveSettings({ AGENT_NAME: 'blocked', OWNER_NAME: 'blocked' }));
fs.unlinkSync(pending + '.new');
assert.equal(previewConfig().agentName, 'Éva');
const updated = saveSettings({ OWNER_NAME: "L'été $USER", ARI_PASSWORD: 'private-demo-new' });
assert.ok(updated.restart && updated.apply && updated.pbx);
assert.equal(config.ownerName, 'Old');
assert.equal(config.ariPassword, credentials.ARI_PASSWORD);
assert.equal(fs.statSync(pending).mode & 0o777, 0o600);
assert.doesNotMatch(JSON.stringify(updated), /private-demo|synthetic-credential/);
assert.doesNotMatch(JSON.stringify(database().prepare('SELECT * FROM settings').all()), /private-demo/);
const original = fs.readFileSync(host, 'utf8');
fs.writeFileSync(host, original.replace('OWNER_NAME=Old', 'OWNER_NAME=Changed'));
assert.throws(() => applyDashboard(), /differs/);
assert.equal(readEnv(host).ARI_PASSWORD, credentials.ARI_PASSWORD);
assert.ok(fs.existsSync(pending));
fs.writeFileSync(host, original);
assert.match(applyDashboard(), /PBX/);
assert.equal(readEnv(host).OWNER_NAME, "L'été $USER");
assert.equal(readEnv(host).ARI_PASSWORD, 'private-demo-new');
assert.ok(fs.readFileSync(host, 'utf8').startsWith('# preserve\n'));
assert.equal(fs.statSync(host).mode & 0o777, 0o600);
assert.ok(!fs.existsSync(pending) && !fs.existsSync(host + '.pending'));
assert.match(applyDashboard(), /No pending/);
closeStore();
console.log('PASS dashboard field coverage, secret handling, preview, rollback and local apply');
