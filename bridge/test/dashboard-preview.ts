// Loopback-only interactive fixture. Never load an installation, start the MCP
// listener, connect to a PBX or send a webhook.
import { EventEmitter, once } from 'node:events';
import { join } from 'node:path';
import { legacySystem, validateSystem } from '../src/phone-system.ts';
import { installSystem, stageSystem } from '../src/system-store.ts';
import { testDataDir } from './test-data.ts';
import type { Ari } from '../src/ari.ts';

const dir = testDataDir();
process.env = {
  DATA_DIR: dir, PROMPT_FILE: join(dir, 'base.md'), TRUSTED_CALLERS_FILE: join(dir, 'trusted.json'),
  OPERATOR_RULES_FILE: join(dir, 'rules.md'), GROK_MODE: 'mock', UPDATE_TRACK: 'development',
  DASHBOARD_PORT: process.argv[2] || '48879', HOST_LAN_IP: '192.168.1.2',
  ANDROID_GW_ENABLED:'true', HT813_GW_ENABLED:'true', MCP_LANDLINE_ENABLED:'true',
  ANDROID_GW_PASSWORD:'demo-gateway', HT813_GW_PASSWORD:'demo-adapter',
  SIP_1001_PASSWORD:'demo-office', SIP_1005_PASSWORD:'demo-desk',
  SIPERB_ENABLED:'true',SIPERB_USERNAME:'demo-mobile',SIPERB_HOST:'sbc.example.invalid',SIPERB_SBC_IP:'192.0.2.1',SIPERB_PASSWORD:'demo-sip',
  HOME_COUNTRY_CODE:'971', VOICE_LANGUAGES:'en,ar', VOICE_LANGUAGE_POLICY:'allowlist', DASHBOARD_DATE_FORMAT:'en-GB',
  MCP_LANDLINE_RATES:'1:0.07,44:0.03',
  ENABLE_REAL_WORLD_DIALLING: 'false', OWNER_NAME: 'Alex', AGENT_NAME: 'Ava', OWNER_TIMEZONE: 'Asia/Dubai',
  HANDOFF_TARGET: '1005', VOICEMAIL_MODE: 'unavailable', MCP_ANDROID_RATES: '1:0.05,44:0.08',
  INBOUND_SCHEDULE: JSON.stringify([
    { name: 'Office hours', days: [1,2,3,4,5], start: '09:00', end: '17:00', line: 'landline', route: 'ring-first',
      target: '1005', ringSeconds: 20, fallback: 'agent', callbackPriority: true },
    { name: 'Weekends', days: [6,7], line: 'android', route: 'agent' },
  ]),
};
const names = { '1005':'Office phone', '2001':'Front desk', siperb:'Alex’s mobile', '1001':'Laptop' };
const system = legacySystem(process.env,names);
system.extensions.push({ ...system.extensions[0],name:'Front desk',number:'2001',id:'ext-reception' });
system.assistants.push({ id:'demo',name:'Office assistant',kind:'openclaw',url:'https://example.invalid/events',
  secret:'demo-only',auth:'hmac',transcript:false });
system.policy.assistantId = 'demo';
stageSystem(dir,'','',validateSystem(system));
process.env.PHONE_SYSTEM_REVISION = installSystem(dir,'',next=>next!.revision);
const { database, saveDocument, closeStore } = await import('../src/store.ts');
const { startDashboard } = await import('../src/admin/server.ts');
const { CallManager } = await import('../src/calls.ts');
const { saveContact } = await import('../src/phone-book.ts');
const { expectCall } = await import('../src/callbacks.ts');
const { DEFAULT_BASE } = await import('../src/prompt.ts');
const devices = ['1005', '2001', 'ext-siperb', '1001', 'android-gw', 'ht813-gw'];
const ari = Object.assign(new EventEmitter(), {
  connected: true,
  async endpoint() { return {state:'online',channel_ids:[]}; },
  async req(method: string, path: string) {
    if (method === 'GET' && path === '/channels') return [];
    if (method !== 'GET' || path !== '/endpoints/PJSIP') throw new Error('Unsupported in preview');
    return devices.map(resource => ({ resource, state: resource === '1001' ? 'offline' : 'online', channel_ids: [] }));
  },
}) as unknown as Ari;
const db = database();
saveDocument('device-names', JSON.stringify(names));
saveDocument('base', DEFAULT_BASE);
saveDocument('rules', 'Keep replies short. Ask before committing to a payment or changing an appointment.');
const people = ['Maya Chen', 'Harbor Dental', '', 'Elliot Park', 'Nora Ellis', 'Westside Studio', 'Theo Grant', 'Julian Brooks'];
const phone = (i: number) => '+141555501' + (20 + i);
people.forEach((name, i) => {
  if (name) saveContact({ name, kind: i === 1 || i === 5 ? 'business' : 'person', numbers: i === 0 ? [{number:phone(i),label:'Mobile'},{number:phone(8),label:'Office'}] : [{number:phone(i)}] });
});
saveDocument('trusted', JSON.stringify([{ number: phone(0), name: people[0] }, { number: phone(4), name: people[4] }]));
for (const i of [1,5]) expectCall(phone(i), 'Confirm a new appointment time', {
  purpose: 'appointment time', permitted_actions: ['Confirm an afternoon appointment'],
  constraints: 'Ask before agreeing to fees.', expires_in_hours: i === 1 ? 5 : 24,
});
const now = Date.now();
for (let i = 0; i < 42; ++i) {
  const t = now - [4,17,36,64,87,130,182,217,223,310,330,452,522,711,864,975,1160,1164,1166,1280][i] * 60000;
  const at = Number.isFinite(t) ? t : now - i * 4800000;
  const date = (s = 0) => new Date(at + s * 1000).toISOString();
  const id = 'call_' + date().replace(/\D/g,'').slice(0,14) + '_' + i.toString(16).padStart(6,'0');
  const direction = [1,3,5].includes(i % 7) ? 'outbound' : 'inbound';
  const status = i % 8 === 2 ? 'rejected' : i % 8 === 5 ? 'no_answer' : 'completed';
  const answered = status === 'completed';
  const record = { id, direction, status, gateway:i % 3 === 1 ? 'android' : 'landline',
    remoteParty: phone(i % people.length), createdAt: date(),
    answeredAt: answered ? date(3) : undefined, endedAt: date(answered ? 37 + i * 23 % 180 : 10),
    summary: answered ? 'Confirmed the time for a follow-up next week.' : undefined,
    transcript: answered ? [{ role: 'assistant', t: date(4), text: 'Hi, this is Ava. How can I help?' },
      { role: 'caller', t: date(8), text: 'I’m calling to confirm our appointment for next week.' }] : [] };
  const { writeCall } = await import('../src/history-schema.ts');
  writeCall(db,record as import('../src/call-types.ts').CallRecord,null);
}
const manager = new CallManager(ari);
const server = startDashboard(manager, ari)!;
await once(server, 'listening');
console.log('Preview at http://127.0.0.1:' + process.env.DASHBOARD_PORT);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  server.close();
  closeStore();
  process.exit(0);
});
