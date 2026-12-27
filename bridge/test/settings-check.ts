import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { readEnv } from '../../scripts/env-file.ts';
import { draftFile, fields, oldDraft, fingerprint } from '../src/admin/fields.ts';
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
const { previewConfig, settingsView, saveSettings, discardDeployment, discardPendingSetting } = await import('../src/admin/settings.ts');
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
assert.throws(() => saveSettings({ AGENT_NAME: 'blocked', OWNER_NAME: 'blocked', ARI_PASSWORD: 'private-demo-new' }));
fs.unlinkSync(pending + '.new');
assert.equal(previewConfig().agentName, 'Éva');
const updated = saveSettings({ OWNER_NAME: "L'été $USER", ARI_USER: 'new-user', ARI_PASSWORD: 'private-demo-new' });
assert.ok(updated.restart && updated.apply && updated.pbx);
assert.equal(config.ownerName, 'Old');
assert.equal(config.ariPassword, credentials.ARI_PASSWORD);
assert.equal(fs.statSync(pending).mode & 0o777, 0o600);
assert.doesNotMatch(JSON.stringify(updated), /private-demo|synthetic-credential/);
assert.doesNotMatch(JSON.stringify(database().prepare('SELECT * FROM settings').all()), /private-demo/);
const original = fs.readFileSync(host, 'utf8');
fs.writeFileSync(host, original + 'ARI_USER=Changed\n');
assert.throws(() => applyDashboard(), /differs/);
assert.equal(readEnv(host).ARI_PASSWORD, credentials.ARI_PASSWORD);
assert.ok(fs.existsSync(pending));
fs.writeFileSync(host, original);
assert.match(applyDashboard(), /PBX/);
assert.equal(readEnv(host).OWNER_NAME, 'Old');
assert.equal(readEnv(host).ARI_USER, 'new-user');
assert.equal(previewConfig().ownerName, "L'été $USER");
assert.equal(readEnv(host).ARI_PASSWORD, 'private-demo-new');
assert.ok(fs.readFileSync(host, 'utf8').startsWith('# preserve\n'));
assert.equal(fs.statSync(host).mode & 0o777, 0o600);
assert.ok(!fs.existsSync(pending) && !fs.existsSync(host + '.pending'));
assert.match(applyDashboard(), /No pending/);
closeStore();
database();
assert.equal(config.ownerName, "L'été $USER");
assert.equal(config.agentName, 'Éva');
assert.doesNotMatch(JSON.stringify(database().prepare('SELECT * FROM documents').all()), /private-demo/);
process.env.ANDROID_GW_ENABLED = 'true';
delete process.env.ANDROID_GW_PASSWORD;
assert.equal(previewConfig({ INBOUND_SCHEDULE: '[]' }).inboundSchedule.length, 0);
assert.equal(previewConfig({ ANDROID_GW_ENABLED: 'true' }).androidGwEnabled, true);
assert.equal(saveSettings({ AGENT_NAME: 'Renamed' }).apply, false);
assert.throws(() => saveSettings({ ANDROID_GW_ENABLED: 'true' }), /Android password/);
assert.throws(() => saveSettings({ ANDROID_GW_PASSWORD: '' }), /Android password/);
const hostOnly = saveSettings({ UPDATE_TRACK: 'beta' });
assert(!hostOnly.apply && hostOnly.fields.some(f=>f.key==='UPDATE_TRACK' && f.hostOnly));
assert(!fs.existsSync(pending));
assert.match(applyDashboard(), /Updated/);
assert.equal(readEnv(host).UPDATE_TRACK, 'beta');
fs.writeFileSync(oldDraft(pending), JSON.stringify({
  changes: { MEDIA_WS_PASSWORD:'private-demo-audio', ARI_USER:'edited-user' },
  expected: { MEDIA_WS_PASSWORD:fingerprint(), ARI_USER:fingerprint('new-user') },
}), {mode:0o600});
assert.doesNotMatch(JSON.stringify(saveSettings({ AGENT_NAME:'After import' })),/private-demo/);
assert(!fs.existsSync(oldDraft(pending)));
assert.equal(fs.readFileSync(pending).subarray(0,15).toString(), 'SQLite format 3');
assert.doesNotMatch(JSON.stringify(database().prepare('SELECT * FROM documents').all()), /private-demo/);
assert.match(applyDashboard(), /PBX/);
assert.equal(readEnv(host).MEDIA_WS_PASSWORD, 'private-demo-audio');
assert.equal(readEnv(host).ARI_USER, 'edited-user');
assert(!fs.existsSync(pending));
const deployment = saveSettings({ AGENT_NAME:'Keep this', ARI_USER:'discard-this', ARI_PASSWORD:'discard-password' });
assert(deployment.apply && fs.existsSync(pending));
assert.deepEqual(deployment.fields.filter(f => f.deployment).map(f => f.key), ['ARI_USER','ARI_PASSWORD']);
const changed = saveSettings({ARI_USER:'newer-user'});
const pendingVersion = (view: typeof initial, key:string) => view.fields.find(field => field.key === key)!.undo!;
assert.throws(() => discardPendingSetting('ARI_USER',pendingVersion(deployment,'ARI_USER')), /edited/);
assert.equal(previewConfig().ariUser,'newer-user');
const individual = discardPendingSetting('ARI_USER',pendingVersion(changed,'ARI_USER'));
assert.deepEqual(individual.fields.filter(field => field.deployment).map(field => field.key), ['ARI_PASSWORD']);
assert.equal(previewConfig().ariUser,config.ariUser);
assert(!discardPendingSetting('ARI_PASSWORD',pendingVersion(deployment,'ARI_PASSWORD')).apply);
assert.equal(fs.existsSync(pending),false);
assert.equal(previewConfig().agentName,'Keep this');
const linked = saveSettings({ ARI_URL:'http://example.invalid:8088',ARI_PASSWORD:'replacement',ARI_USER:'unchanged-user' });
const undone = discardPendingSetting('ARI_URL',pendingVersion(linked,'ARI_URL'));
assert.deepEqual(undone.fields.filter(f=>f.deployment).map(f=>f.key),['ARI_USER']);
discardDeployment();
assert(!discardDeployment().apply);
assert(!fs.existsSync(pending));
assert.equal(previewConfig().agentName, 'Keep this');
assert.equal(previewConfig().ariUser, config.ariUser);
assert.match(applyDashboard(), /No pending/);
const listening = saveSettings({HANDOFF_TARGET:'3201',LIVE_LISTEN_ENABLED:'true'});
assert(listening.apply && listening.fields.some(f=>f.key==='HANDOFF_TARGET' && f.deployment));
assert.throws(() => discardPendingSetting('HANDOFF_TARGET',pendingVersion(listening,'HANDOFF_TARGET')),/transfer phone/);
const hours = saveSettings({INBOUND_SCHEDULE:'[]'});
assert(!hours.fields.find(f=>f.key==='INBOUND_SCHEDULE')?.deployment);
const reverted = saveSettings({LIVE_LISTEN_ENABLED:'false'});
assert(!reverted.apply && reverted.preferences);
assert.equal(previewConfig().handoffTarget,'3201');
assert.match(applyDashboard(), /No pending/);
const voice = saveSettings({GROK_MODE:'live',XAI_API_KEY:'synthetic-fresh-key'});
assert(!voice.apply);
assert(!JSON.stringify(voice).includes('synthetic-fresh-key'));
closeStore();
database();
assert.equal(config.xaiKey,'synthetic-fresh-key');
assert.equal(config.mode,'live');
closeStore();
console.log('PASS dashboard field coverage, secret handling, preview, rollback and local apply');
