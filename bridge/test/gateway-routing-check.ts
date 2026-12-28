import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { testDataDir } from './test-data.ts';
import type { Ari } from '../src/ari.ts';
import { availableGateways, chooseGateway, gatewayCurrency, readGateways } from '../src/gateways.ts';

const destination = '+12025550123';
const defaults = {
  MCP_GATEWAY_MODE: 'auto', MCP_ANDROID_ENABLED: 'true', MCP_LANDLINE_ENABLED: 'true',
  MCP_ANDROID_RATES: '1:0.10', MCP_LANDLINE_RATES: '1:0.05',
};
const ready = { state: 'online', channel_ids: [] };
const ari = Object.assign(new EventEmitter(), {
  connected: true, endpoint: async (_tech: string, _name: string): Promise<unknown> => ready,
  hangup: async () => {}, originate: async () => {},
});
const preview = async (env: NodeJS.ProcessEnv = {}) => {
  const gateways = readGateways({ ...defaults, ...env });
  const policy = { androidGwEnabled: true, realWorldDialling: true, deniedPrefixes: [], gateways };
  return chooseGateway(destination, gateways, await availableGateways(destination, policy, ari));
};

assert.equal((await preview()).line.id, 'landline');
assert.equal((await preview({ MCP_LANDLINE_BLOCK_COUNTRIES: '1' })).line.id, 'android');
const tie = await preview({ MCP_GATEWAY: 'landline', MCP_ANDROID_RATES: '1:0.05' });
assert.equal(tie.line.id, 'landline');
assert.equal(tie.reason, 'primary_tie');
assert.equal((await preview({ MCP_ANDROID_RATES: '1:0', MCP_LANDLINE_RATES: '' })).rate?.perMinute, 0);
const unpriced = { MCP_ANDROID_RATES: '', MCP_LANDLINE_RATES: '' };
await assert.rejects(preview(unpriced), /matching price/);
const free = await preview({ ...unpriced, MCP_GATEWAY_MODE:'any', MCP_ANDROID_ENABLED:'false' });
assert.equal(free.line.id,'landline');
assert.equal(free.reason,'any_available');
const currencies = readGateways(defaults);
currencies.lines[1].currency = 'GBP';
assert.equal(gatewayCurrency(currencies.lines[1],currencies),'GBP');
assert.equal(gatewayCurrency(currencies.lines[0],currencies),currencies.currency);
assert.equal(chooseGateway(destination,currencies,currencies.lines).reason,'preferred_currency');
assert.throws(()=>chooseGateway(destination,{...currencies,fixed:''},currencies.lines),/different currencies/);
const fallback = { ...unpriced, MCP_GATEWAY_FALLBACK: 'landline' };
assert.equal((await preview(fallback)).reason, 'unpriced_fallback');
await assert.rejects(preview({ ...fallback, MCP_LANDLINE_BLOCK_COUNTRIES: '1' }), /fallback/);
await assert.rejects(preview({ ...fallback, MCP_LANDLINE_ENABLED: 'false' }), /fallback/);
await assert.rejects(preview({ MCP_ANDROID_ENABLED: 'false', MCP_LANDLINE_ENABLED: 'false' }), /No enabled/);
assert.throws(() => readGateways({ MCP_GATEWAY_MODE: 'other' }), /GATEWAY_MODE/);
assert.throws(() => readGateways({ MCP_GATEWAY_FALLBACK: 'other' }), /GATEWAY_FALLBACK/);
for (const state of [{ state: 'offline' }, { state: 'unknown' }, { state: 'online', channel_ids: ['busy'] }]) {
  ari.endpoint = async (_, name) => name === 'ht813-gw' ? state : ready;
  assert.equal((await preview()).line.id, 'android');
  await assert.rejects(preview(fallback), /fallback/);
}
ari.endpoint = async () => { throw new Error('timeout'); };
await assert.rejects(preview(), /online and idle/);
assert.equal((await preview({ MCP_GATEWAY_MODE: 'fixed' })).reason, 'fixed');

process.env.DATA_DIR = testDataDir();
process.env.CALL_WEBHOOK_URL = '';
const { config } = await import('../src/config.ts');
const { CallManager } = await import('../src/calls.ts');
const calls = new CallManager(ari as unknown as Ari);
Object.assign(config, { androidGwEnabled: true, realWorldDialling: true, gateways: readGateways(defaults), maxConcurrent: 1 });
const dial = () => calls.makeCall({ destination, confirm: true, objective: 'test' });
let attempts = 0;
try {
  ari.endpoint = async () => { ari.connected = false; return ready; };
  await assert.rejects(dial(), /disconnected/);
  ari.connected = true;
  ari.endpoint = async () => ready;
  ari.originate = async () => { attempts++; throw new Error('lost response'); };
  await assert.rejects(dial(), /Could not confirm/);
  assert.equal(attempts, 1);
  ari.originate = async () => { attempts++; };
  const first = dial();
  const second = dial();
  const record = await first;
  await assert.rejects(second, /Too many active/);
  assert.equal(record.gateway, 'landline');
  assert.equal(record.gatewayReason, 'lowest_rate');
  assert.equal(record.carrierRate?.perMinute, 0.05);
  ari.emit('event', { type: 'ChannelDestroyed', cause: 17, channel: { id: 'out-' + record.id } });
  assert.equal(record.status, 'busy');
  assert.equal(attempts, 2);
  config.maxConcurrent = 2;
  const simultaneous = await Promise.all([dial(), dial()]);
  assert.deepEqual(simultaneous.map(r => r.gateway).sort(), ['android', 'landline']);
  assert.equal(attempts, 4);
} finally {
  await calls.shutdown();
}
console.log('PASS automatic routing, admission and single originate');
