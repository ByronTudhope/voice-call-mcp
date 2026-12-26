import assert from "node:assert/strict";
// Outbound gate: make_call(confirm=true) is the single gate; any well-formed E.164 passes (with both flags on) except
// premium/short-code ranges. Fake ARI that THROWS if originate is called: no call can be placed from this test.
//   cd bridge && node test/outbound-gate-check.ts
process.env.DATA_DIR = '/tmp/mcp-voice-calls-gate-test';
import fs from 'node:fs'; fs.mkdirSync('/tmp/mcp-voice-calls-gate-test', { recursive: true });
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
await cm.shutdown();
fs.rmSync('/tmp/mcp-voice-calls-gate-test', { recursive: true, force: true });
console.log(`${checks.filter(([, o]) => o).length}/${checks.length} passed`);
process.exit(checks.every(([, o]) => o) ? 0 : 1);
