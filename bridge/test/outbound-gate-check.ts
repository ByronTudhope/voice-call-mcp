// Offline outbound routing tests. The only ARI implementation here is a local stub.
import { carrierEstimate, lookupRate } from '../src/rates.ts';
import { readGateways, eligibleGateways, fixedGateway } from '../src/gateways.ts';
import { testDataDir } from './test-data.ts';
import assert from 'node:assert/strict';
process.env.DATA_DIR = testDataDir();
import { EventEmitter } from 'node:events';
const { config } = await import('../src/config.ts');
const { CallManager } = await import('../src/calls.ts');
const ari: any = Object.assign(new EventEmitter(), { connected: false, originate: () => { throw new Error('ORIGINATE CALLED'); } });
const cm: any = new CallManager(ari);
(config as any).allowedExtensions = ['1001', '1003']; (config as any).androidGwEnabled = true; (config as any).realWorldDialling = true;
const tryCall = async (dest: string, confirm = true) => { try { await cm.makeCall({ destination: dest, objective: 'x', confirm }); return 'OK'; } catch (e: any) { return e.message as string; } };
const checks: [string, boolean][] = [];
const ck = (n: string, ok: boolean, d = '') => { checks.push([n, ok]); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}${d ? '  -- ' + d : ''}`); };
const PASSES = /ARI is not connected/; // got past every gate; stops before originate
for (const d of ['+14155550123', '+971500000001', '+442071234567', '+1 (415) 555-0123', '+971 4 123 4567']) { const r = await tryCall(d); ck(`any valid E.164 passes the gate with confirm=true: ${d}`, PASSES.test(r), r.slice(0, 50)); }
let r = await tryCall('+14155550123', false); ck('confirm=false is refused (the one gate)', /confirm=true/.test(r), r.slice(0, 60));
r = await tryCall('1003', false); ck('confirm=false refused for extensions too', /confirm=true/.test(r));
for (const d of ['+971900123456', '+19005551234', '+19765551234', '+449012345678', '+447012345678', '+8821234567890']) { r = await tryCall(d); ck(`premium/short range refused: ${d}`, /premium/.test(r), r.slice(0, 50)); }
for (const d of ['+9715', '+0123456789', '971500000001', '0500000001', '+1415555012345678', '+abc1234567', '+1415 555']) { r = await tryCall(d); ck(`malformed refused: ${d}`, /E\.164|Invalid destination/.test(r), r.slice(0, 50)); }
r = await tryCall('1005'); ck('extension outside ALLOWED_EXTENSIONS refused', /ALLOWED_EXTENSIONS/.test(r));
for (const d of ['1001', '1003']) { r = await tryCall(d); ck(`internal extension ${d} passes the gate`, PASSES.test(r)); }
(config as any).realWorldDialling = false; r = await tryCall('+14155550123'); ck('ENABLE_REAL_WORLD_DIALLING=false: refused', /Real-world dialling is disabled/.test(r));
(config as any).realWorldDialling = true; (config as any).androidGwEnabled = false; r = await tryCall('+14155550123'); ck('ANDROID_GW_ENABLED=false: refused', /Real-world dialling is disabled/.test(r));
config.androidGwEnabled = true;
const legacy = readGateways({ ANDROID_GW_ENDPOINT: 'ht813-gw', GW_DIAL_FORMAT: 'pstn' });
assert.equal(legacy.fixed, 'landline');
config.gateways = legacy;
const oldRoute = fixedGateway('+12025550123', config);
assert.equal(oldRoute.endpoint, 'ht813-gw');
assert.equal(oldRoute.dialFormat, 'pstn');
assert.equal(readGateways({ ANDROID_GW_ENDPOINT: 'ht813-gw' }).lines[1].dialFormat, 'e164');
assert.equal(readGateways({ ANDROID_GW_ENDPOINT: 'my-trunk' }).lines[0].endpoint, 'my-trunk');

const settings = {
  MCP_ANDROID_ALLOW_COUNTRIES: '1, +44', MCP_ANDROID_BLOCK_COUNTRIES: '+44',
  MCP_LANDLINE_ENABLED: 'true', MCP_LANDLINE_BLOCK_COUNTRIES: '1',
  MCP_LANDLINE_ENDPOINT: 'test-fxo', MCP_LANDLINE_DIAL_FORMAT: 'pstn',
};
config.gateways = readGateways(settings);
const eligible = (number: string) => eligibleGateways(number, config).map(g => g.id);
for (const number of ['+12025550123', '+14165550123']) assert.deepEqual(eligible(number), ['android']);
assert.deepEqual(eligible('+442079460123'), ['landline']);
assert.deepEqual(eligible('+61255500123'), ['landline']);
assert.throws(() => eligible('+19005550123'), /premium/);
assert.match(await tryCall('+44 (20) 7946-0123'), /does not permit/);
assert.match(await tryCall('1001'), PASSES);
config.gateways = readGateways({ ...settings, MCP_ANDROID_ENABLED: 'false' });
assert.deepEqual(eligible('+12025550123'), []);
assert.match(await tryCall('+12025550123'), /disabled/);
for (const invalid of ['0', '12', '999', '1234', '1,,44', '++44', 'US', '*']) {
  assert.throws(() => readGateways({ MCP_ANDROID_ALLOW_COUNTRIES: invalid }), /ALLOW_COUNTRIES/);
  assert.throws(() => readGateways({ MCP_LANDLINE_BLOCK_COUNTRIES: invalid }), /BLOCK_COUNTRIES/);
}
for (const invalid of [{ MCP_GATEWAY: 'other' }, { MCP_ANDROID_ENABLED: 'maybe' },
  { MCP_LANDLINE_DIAL_FORMAT: 'bad' }, { MCP_ANDROID_ENDPOINT: 'bad@trunk' },
  { MCP_LANDLINE_ENABLED: 'true', MCP_LANDLINE_ENDPOINT: 'android-gw' }]) {
  assert.throws(() => readGateways(invalid));
}

// Use a local stub to verify the allowlisted virtual extension uses its dialplan.
config.siperbEnabled = true;
config.allowedExtensions = ['1006'];
let route = '';
ari.connected = true;
ari.originate = async ({ endpoint }: { endpoint: string }) => { route = endpoint; };
ari.hangup = async () => {};
config.callWebhookUrl = '';
const { languagePolicy } = await import('../src/languages.ts');
config.languages = languagePolicy({ VOICE_LANGUAGE_POLICY: 'blocklist', VOICE_LANGUAGES: 'fr' });
const params = { destination: '1006', objective: 'test', confirm: true };
await assert.rejects(cm.makeCall({ ...params, language: 'fr-CA' }), /not permitted/);
ck('blocked before dialling', !route);
const call = await cm.makeCall({ ...params, language: 'es' });
cm.updateContext(call.id, { language: 'de' });
ck('active language override is isolated', call.language === 'de' && config.languages.defaults.outbound === 'en');
await cm.hangUp(call.id);
ck('Siperb extension respects the PBX group limit', route === 'Local/1006@from-internal/n');
for (const rates of ['1:-0.1', '44:', '0:1', '44:1,+44:0', '44:Infinity', '44:1.1.1']) {
  assert.throws(() => readGateways({ MCP_ANDROID_RATES: rates }), /MCP_ANDROID_RATES/);
}
assert.throws(() => readGateways({ MCP_CARRIER_CURRENCY: 'invalid' }), /MCP_CARRIER_CURRENCY/);
config.gateways = readGateways({
  ...settings, MCP_GATEWAY: 'landline', MCP_CARRIER_CURRENCY: 'GBP',
  MCP_ANDROID_RATES: '44:0', MCP_LANDLINE_RATES: '44:0.20,+4420:0.10',
});
const [android, landline] = config.gateways.lines;
assert.equal(lookupRate(android, '+442079460123')?.perMinute, 0);
assert.equal(lookupRate(landline, '+447700900123')?.perMinute, 0.2);
assert.equal(lookupRate(landline, '+12025550123'), undefined);
assert.equal(carrierEstimate({}), undefined);
assert.equal(carrierEstimate({ carrierRate: { currency: 'GBP', prefix: null, perMinute: null } })?.estimated_cost, null);
config.homeCountryCode = '44';
assert.match(await tryCall('+12025550123'), /does not permit/);
assert.equal(route, 'Local/1006@from-internal/n');
const placed = await cm.makeCall({ destination: '+44 (20) 7946-0123', objective: 'test', confirm: true });
assert.equal(placed.gateway, 'landline');
assert.equal(route, 'PJSIP/02079460123@test-fxo');
assert.equal(cm.result(placed.id).carrier.estimated_cost, 0);
config.gateways = readGateways({ MCP_LANDLINE_RATES: '4420:9' });
placed.answeredAt = '2026-01-01T12:00:00Z';
placed.endedAt = '2026-01-01T12:00:30Z';
assert.equal(cm.result(placed.id).carrier.estimated_cost, 0.05);
placed.handoff = { state: 'connected', connectedAt: placed.endedAt };
placed.aiSeconds = 30;
placed.endedAt = '2026-01-01T12:01:30Z';
assert.deepEqual(cm.result(placed.id).carrier, {
  currency: 'GBP', prefix: '+4420', per_minute: 0.1, connected_seconds: 90, estimated_cost: 0.15,
});
await cm.shutdown();
console.log(`${checks.filter(([, o]) => o).length}/${checks.length} passed`);
process.exit(checks.every(([, o]) => o) ? 0 : 1);
