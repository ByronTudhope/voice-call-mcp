import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'node:net';
import WebSocket from 'ws';
import type { CallRecord } from '../src/call-types.ts';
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

const trusted = join(process.env.DATA_DIR!, 'trusted.json');
process.env.TRUSTED_CALLERS_FILE = trusted;
writeFileSync(trusted, JSON.stringify([{ name: 'Imported', number: '1001', is_owner: true }]));
const { database } = await import('../src/store.ts');
const { config } = await import('../src/config.ts');
const { lookupCaller } = await import('../src/callers.ts');
const { checkUpdates } = await import('../src/admin/updates.ts');
const { claimCallback, hasActiveCallback } = await import('../src/callbacks.ts');
const { startDashboard } = await import('../src/admin/server.ts');
const { dashboardAccess } = await import('../src/admin/fields.ts');
const { CallManager } = await import('../src/calls.ts');
const mock = Object.assign(new EventEmitter(), {
  connected: true, busy: false, app:'test-app', subscription:'',
  async req(method: string, route: string, query?: {eventSource:string}) {
    if (method==='POST' && route==='/applications/test-app/subscription') {
      this.subscription = query?.eventSource ?? '';
      return;
    }
    assert.equal(method, 'GET');
    if (route === '/channels') return this.busy ? [{}] : [];
    assert.equal(route, '/endpoints/PJSIP');
    return [{ resource: '1005', state: 'online', channel_ids: ['private-id'] }];
  },
});
const ari = mock as unknown as Ari;
const manager = new CallManager(ari);
let now = Date.now();
assert.equal(startDashboard(manager, ari, {}), undefined);
const lan = { DASHBOARD_LAN_ENABLED: 'true', HOST_LAN_IP: '192.168.1.8', UPDATE_TRACK: 'beta' };
assert.deepEqual(dashboardAccess(lan), { host:'127.0.0.1', password:undefined });
assert.equal(dashboardAccess({...lan, UPDATE_TRACK:'stable', DASHBOARD_PASSWORD:'local-demo-12'}).host, lan.HOST_LAN_IP);
assert.equal(dashboardAccess({...lan, DASHBOARD_DESKTOP:'true', DASHBOARD_PASSWORD:password}).host, '127.0.0.1');
assert.throws(() => startDashboard(manager, ari, { DASHBOARD_PASSWORD:'short' }));
assert.throws(() => startDashboard(manager, ari, { DASHBOARD_PASSWORD:'local-demo-12', DASHBOARD_ORIGIN:'https://private.example' }));
assert.equal(dashboardAccess({ ...lan, DASHBOARD_PASSWORD: password }).password, password);
assert.throws(() => dashboardAccess({ ...lan, HOST_LAN_IP: '0.0.0.0' }));
assert.equal(startDashboard(manager, ari, { ...lan, UPDATE_TRACK: 'stable' }), undefined);
assert.equal(startDashboard(manager, ari, { ...lan, DASHBOARD_ORIGIN: 'https://private.example' }), undefined);
const dev = startDashboard(manager, ari, { UPDATE_TRACK: 'development', DATA_DIR:process.env.DATA_DIR, DASHBOARD_PORT: String(address.port) }, () => now)!;
await once(dev, 'listening');
let cookie = '', browserOrigin = origin;
const socket = (source = browserOrigin) => new WebSocket(origin.replace('http:', 'ws:') + '/api/live', { headers: { cookie, origin: source } });
const events = (source = browserOrigin) => post('watch', {}, source);
assert.equal((await events()).status,401);
assert.equal((await post('login', { password: 'admin' })).status,401);
cookie = (await post('setupPassword', { password, confirmation:password })).headers.get('set-cookie')!.split(';')[0];
assert.equal((await events('https://invalid.example')).status,403);
assert.match(String((await once(socket(), 'error'))[0]), /403/);
const stream = await events();
assert.equal(stream.headers.get('content-type'),'text/event-stream');
const reader = stream.body!.getReader();
const read = async () => new TextDecoder().decode((await reader.read()).value);
assert.match(await read(),/^: connected/);
ari.emit('connected');
assert.equal(mock.subscription,'endpoint:PJSIP');
assert.equal(await read(),'data: change\n\n');
ari.emit('event',{type:'EndpointStateChange'});
assert.equal(await read(),'data: change\n\n');
manager.emit('event',{type:'status',call_id:'private-id'});
assert.equal(await read(),'data: change\n\n');
assert.equal((await post('logout')).status,200);
assert.match(await read(),/^event: expired/);
assert((await reader.read()).done);
assert.equal((await events()).status,401);
cookie = (await post('login', { password })).headers.get('set-cookie')!.split(';')[0];
now += 29 * 60_000;
const renewed = await post('activity');
assert.match(renewed.headers.get('set-cookie')!, /Max-Age=1800/);
now += 2 * 60_000;
assert.equal((await post('status')).status,200);
now += 28 * 60_000;
assert.equal((await events()).status,401);
assert.equal((await post('activity')).status,401);
await new Promise<void>(resolve => dev.close(() => resolve()));
assert.throws(() => startDashboard(manager, ari, { DASHBOARD_PASSWORD: password, MCP_TOKEN: password }));
// Simulate the loopback hop after HTTPS termination at the private proxy.
browserOrigin = origin.replace('http:', 'https:');
const server = startDashboard(manager, ari, { ...process.env, DASHBOARD_ORIGIN:browserOrigin }, () => now)!;
await once(server, 'listening');
async function post(action: string, params = {}, source = browserOrigin) {
  return fetch(origin + '/api', { method: 'POST', headers: { cookie, origin: source, 'content-type': 'application/json', connection:'close' },
    body: JSON.stringify({ action, ...params }), signal: AbortSignal.timeout(5000) });
}
let live: WebSocket | undefined;
try {
  assert.equal((await post('history')).status, 401);
  assert.match(String((await once(socket(), 'error'))[0]), /403/);
  assert.equal((await post('login', { password: process.env.MCP_TOKEN })).status, 401);
  const login = await post('login', { password });
  const auth = login.headers.get('set-cookie')!;
  assert.match(auth, /HttpOnly.*SameSite=Strict/);
  assert.match(auth, /; Secure/);
  cookie = auth.split(';')[0];
  assert.equal((await post('settings', {}, 'https://invalid.example')).status, 403);
  assert.match(String((await once(socket('https://invalid.example'), 'error'))[0]), /403/);
  live = socket();
  await once(live, 'open');
  const message = once(live, 'message', { signal: AbortSignal.timeout(2000) });
  manager.emit('event', { type: 'status', call_id: 'private-id' });
  assert.equal(String((await message)[0]), 'change');
  const fields = await (await post('settings')).text();
  assert.match(fields, /DASHBOARD_PASSWORD/);
  assert(!fields.includes(password) && !fields.includes(process.env.MCP_TOKEN!));
  const update = { checked_at: '2026-12-26T10:30:00+00:00', track: 'beta', current: 'local', revision: 'sha256:' + 'a'.repeat(64),
    target: 'v1.0.0-beta', target_revision: 'b'.repeat(40) };
  writeFileSync(join(process.env.DATA_DIR!, 'update-status.json'), JSON.stringify(update));
  const state = await (await post('status')).json();
  assert.deepEqual(state.update, update);
  assert.deepEqual(state.devices, [{ id:'1005', number:'1005', provider:'', state:'online', channels:1 }]);
  assert.equal(state.deviceNames['1005'], 'Owner phone');
  assert.equal((await post('renameDevice', { id: '1005', name: 'Desk' })).status, 200);
  const renamed = await (await post('status')).json();
  assert.equal(renamed.deviceNames['1005'], 'Desk');
  assert.equal((await post('renameDevice', { id: '9000', name: 'Missing' })).status, 400);
  mock.busy = true;
  const waiting = await (await post('saveSettings', { changes: { AGENT_NAME: 'New name' } })).json();
  assert(waiting.preferences && !waiting.apply);
  assert.notEqual(config.agentName, 'New name');
  mock.busy = false;
  assert.equal((await (await post('activatePreferences')).json()).restart, false);
  assert.equal(config.agentName, 'New name');
  assert.equal((await post('saveSettings', { changes: { OWNER_NAME:'Owner test' } })).status, 200);
  assert.match(manager.inbound.instructions, /Owner test/);
  const assistantSave = await post('saveSettings',{changes:{AGENT_NAME:'Reception'},instructions:{
    standing:'Use short sentences.',answering:'Take a message.',owner:'Private test background.',
  }});
  assert.equal(assistantSave.status,200);
  assert.equal(config.agentName,'Reception');
  assert.equal(manager.inbound.instructions,'Take a message.');
  assert.equal(manager.defaults.profile,'Private test background.');
  assert.equal((await post('saveSettings',{changes:{AGENT_NAME:'Rejected'},instructions:{base:' '.repeat(30)}})).status,400);
  assert.equal(config.agentName,'Reception');
  assert.equal(manager.defaults.instructions,'Use short sentences.');
  mock.connected = false;
  const stale = await (await post('status')).json();
  assert(!stale.connected && stale.stale && stale.refreshed === renamed.refreshed);
  const pending = await (await post('saveSettings', { changes:{ ARI_USER:'synthetic-ari', MEDIA_LISTEN_HOST:'127.0.0.2' } })).json();
  assert.equal((await (await post('status')).json()).pendingPbx,true);
  const version = pending.fields.find((field:{ key:string }) => field.key === 'ARI_USER').undo;
  const undone = await (await post('discardPendingSetting', { key:'ARI_USER', version })).json();
  assert.deepEqual(undone.fields.filter((field:{ deployment:boolean }) => field.deployment).map((field:{ key:string }) => field.key), ['MEDIA_LISTEN_HOST']);
  assert.equal((await post('discardPendingSetting', { key:'ARI_USER', version })).status,400);
  assert.equal((await post('discardDeployment')).status,200);
  assert.equal((await (await post('status')).json()).pendingPbx,false);
  const text = 'Check the booking before proceeding.';
  const marker = join(process.env.DATA_DIR!, '.update-maintenance');
  writeFileSync(marker, '');
  assert.equal((await post('savePrompt', { key: 'base', text })).status, 400);
  for (const action of ['deleteContact','activatePreferences','discardDeployment','renameDevice','checkUpdates']) {
    assert.equal((await post(action, { id: '1005', name: 'Ignore' })).status, 400);
  }
  unlinkSync(marker);
  assert.notEqual(manager.getBasePrompt().text, text);
  await post('savePrompt', { key: 'base', text });
  assert.equal(manager.getBasePrompt().text, text);
  assert.equal((await post('savePrompt', { key: 'base', text: '' })).status, 400);
  assert.equal(manager.getBasePrompt().text, text);
  // The dashboard adopts the imported trust list once, including revocations.
  unlinkSync(trusted);
  assert(lookupCaller('1001').isOwner);
  const imported = (await (await post('contacts')).json()).contacts[0];
  const edited = { id: imported.id, kind:'person', name:'Desk user', numbers:[{number:'1001'}] };
  const local = await (await post('editContact', {contact:edited, roles:['contact'], confirmed:false})).json();
  assert(!lookupCaller('1001').trusted);
  writeFileSync(trusted, JSON.stringify([{ number: '1001', is_owner:true }]));
  assert(!lookupCaller('1001').isOwner);
  const owner = { contact:local, roles:['owner'], confirmed:false };
  assert.equal((await post('editContact', owner)).status,400);
  assert(!lookupCaller('1001').isOwner);
  assert.equal((await post('editContact', { ...owner, confirmed:true, contact:{...local,kind:'business'} })).status,400);
  assert.equal((await post('editContact', { ...owner, confirmed:true })).status,200);
  assert(lookupCaller('1001').isOwner && !lookupCaller('1001',true).isOwner);
  assert.equal((await post('deleteContact',{ id:local.id })).status,200);
  assert(!lookupCaller('1001').known);
  const contact = { name: 'Sample', kind: 'business', numbers: [{ number: '1003' }] };
  const saved = await (await post('saveContact', { contact })).json();
  assert.equal((await (await post('contacts')).json()).contacts[0].id, saved.id);
  const db = database();
  const { writeCall } = await import('../src/history-schema.ts');
  for (let i = 0; i < 30; i++) {
    const id = 'call_20261220120000_' + i.toString(16).padStart(6,'0');
    const createdAt = new Date(Date.now() - (i === 29 ? 90000000 : i * 60000)).toISOString();
    const row = { id, createdAt, direction: i % 2 ? 'inbound' as const : 'outbound' as const, remoteParty: i % 2 ? '1005' : '1003',
      transcript: [], gateway:i % 3 ? 'landline':'android', status:i % 2 ? 'rejected' : 'completed' };
    writeCall(db,{...row,status:i % 2 ? 'rejected' : 'completed'},null);
  }
  const result = await (await post('history',{ search:'sample', direction:'outbound', sort:'createdAt', ascending:true })).json();
  assert.equal(result.rows.length,15);
  assert.equal(result.rows[0].name,'Sample');
  assert.equal(result.rows[0].contactId,saved.id);
  assert(result.rows[0].createdAt < result.rows[1].createdAt);
  assert.equal((await (await post('history',{ status:'rejected', recent:true })).json()).rows.length,14);
  assert.equal((await (await post('history',{offset:25})).json()).rows.length,5);
  const gatewayCalls = await (await post('history',{gateway:'android',direction:'inbound'})).json();
  assert.equal(gatewayCalls.rows.length,5);
  assert(gatewayCalls.rows.every((row:{gateway:string})=>row.gateway==='android'));
  assert.equal((await (await post('status')).json()).hourly.reduce((a:number,b:number) => a+b),29);
  assert.equal((await post('history',{sort:'unexpected'})).status,400);
  const voicemailRecord = { id:'call_20261220120100_abc123', createdAt:new Date().toISOString(), direction:'inbound' as const,
    status:'completed' as const, remoteParty:'1003', voicemail:true, outcome:'voicemail', summary:'Private test detail',
    transcript:[{role:'assistant' as const, text:'Leave a message', t:new Date().toISOString()},
      {role:'caller' as const, text:'Synthetic caller text', t:new Date().toISOString()}] };
  writeCall(db,voicemailRecord,null);
  writeCall(db,{...voicemailRecord, id:'empty', outcome:'voicemail_empty', transcript:[]},null);
  const messages = await (await post('history',{direction:'voicemail',sort:'createdAt'})).json();
  assert.deepEqual(messages.rows.map((row:{voicemailState:string})=>row.voicemailState).sort(),['empty','received']);
  assert(!JSON.stringify(messages).includes('Private test detail') && !JSON.stringify(messages).includes('Synthetic caller text'));
  const inbox = async (mailbox:string) => (await (await post('history',{mailbox})).json()).rows;
  const setRead = (read:boolean,id=voicemailRecord.id) => post('saveVoicemailRead',{id,read});
  assert.equal((await (await post('status')).json()).unreadVoicemails,1);
  const unread = await inbox('unread');
  assert.equal(unread.length,1);
  assert.equal(unread[0].preview,'Synthetic caller text');
  assert.equal((await setRead(true,'empty')).status,400);
  assert.equal((await setRead(true,'call_20261220120000_000000')).status,400);
  assert.equal((await (await setRead(true)).json()).unreadVoicemails,0);
  writeCall(db,voicemailRecord,null); // a late call save must not reset read status
  assert.equal((await inbox('unread')).length,0);
  assert.equal((await inbox('read')).length,1);
  assert.ok((await (await post('call',{id:voicemailRecord.id})).json()).call.voicemailReadAt);
  assert.equal((await (await setRead(false)).json()).unreadVoicemails,1);
  db.prepare('UPDATE call_records SET content_removed_at=? WHERE id=?').run(new Date().toISOString(),voicemailRecord.id);
  assert.equal((await inbox('all')).length,0);
  assert.equal((await (await post('status')).json()).unreadVoicemails,0);
  assert.equal((await post('deleteContact', { id: saved.id })).status, 200);
  const plan = { number:'+14155550123', objective:'Confirm timing for order 123456', request:{
    purpose:'Delivery time', permitted_actions:['Choose a slot'], constraints:'No fees', expires_in_hours:3,
  }};
  const expected = await (await post('expectCall',plan)).json();
  assert(hasActiveCallback(plan.number) && !lookupCaller(plan.number).trusted);
  assert.equal((await post('expectCall',plan)).status,400);
  const incoming = { direction:'inbound', id:'test', createdAt:new Date().toISOString(),
    callerInfo:{number:plan.number}, transcript:[{role:'caller', text:'Something else'}] } as CallRecord;
  assert.equal(claimCallback(incoming),undefined);
  incoming.transcript[0].text = 'I am calling about the delivery time.';
  assert.equal(claimCallback(incoming)?.id,expected.id);
  assert.equal((await post('closeTask',{id:expected.id,status:'completed'})).status,200);
  assert(!hasActiveCallback(plan.number));
  writeCall(db,{...incoming,transcript:[],status:'completed',callbackTaskId:expected.id,summary:'Timing confirmed for 123456.'},null);
  const past = (await (await post('tasks')).json()).find((task:{id:string})=>task.id===expected.id);
  assert.equal(past.objective,'Confirm timing for order ••••');
  assert.equal(past.last_inbound,incoming.createdAt);
  assert(!('pack' in past));
  const details = await (await post('task',{id:expected.id})).json();
  assert(!('pack' in details));
  assert.deepEqual(details.links,[{id:incoming.id,created_at:incoming.createdAt,direction:'inbound',
    status:'completed',summary:'Timing confirmed for ••••.'}]);
  const multi = await (await post('saveContact',{ contact:{ name:'Test studio', kind:'business',
    numbers:[{number:'2101'}, {number:'2102'}] } })).json();
  const adHoc = { contactId:multi.id, objective:'Arrange delivery', request:{
    permitted_actions:['Confirm an afternoon'], constraints:'No fees', expires_in_hours:2,
  }};
  const group = await (await post('expectCall',adHoc)).json();
  assert(group.id);
  const getGroup = async () => (await (await post('tasks')).json()).find((row:{id:string}) => row.id === group.id);
  const created = await getGroup();
  assert.deepEqual(created.numbers,['2101','2102']);
  assert(hasActiveCallback('2101') && hasActiveCallback('2102'));
  assert.equal((await post('expectCall',{...plan, number:'2102'})).status,400);
  const edit = { ...adHoc, id:group.id, revision:created.revision, objective:'Reschedule delivery',
    request:{ ...adHoc.request, expires_in_hours:undefined } };
  assert.equal((await post('expectCall',edit)).status,200);
  assert.equal((await getGroup()).expires_at,created.expires_at);
  assert.equal((await post('expectCall',edit)).status,400);
  assert.equal((await post('saveContact',{contact:{ ...multi, numbers:[{number:'2101'}, {number:'2103'}] }})).status,200);
  assert(!hasActiveCallback('2102') && !hasActiveCallback('2103'));
  const removed = await (await post('expectCall',{...plan,number:'2102'})).json();
  assert(removed.id && hasActiveCallback('2102'));
  assert.equal((await post('closeTask',{id:removed.id,status:'cancelled'})).status,200);
  assert(!hasActiveCallback('2102'));
  const savedEdit = { ...edit, revision:(await getGroup()).revision };
  assert.equal((await post('expectCall',savedEdit)).status,200);
  assert(hasActiveCallback('2103'));
  const fromOther = { ...incoming, id:'second-test', createdAt:new Date().toISOString(),
    callerInfo:{number:'2103'}, transcript:[] } as unknown as CallRecord;
  assert.equal(claimCallback(fromOther),undefined);
  fromOther.transcript = incoming.transcript;
  const claim = claimCallback(fromOther);
  assert.equal(claim?.pack.objective,edit.objective);
  assert.equal(claim?.id,group.id);
  assert(!hasActiveCallback('2101'));
  assert.equal(claimCallback({...fromOther, id:'third-test', callerInfo:{...fromOther.callerInfo!, number:'2101'}}),undefined);
  assert.equal((await post('expectCall',{...edit,revision:(await getGroup()).revision})).status,400);
  assert.equal((await post('closeTask',{id:group.id,status:'cancelled'})).status,200);
  assert.equal((await post('expectCall',{...edit,revision:(await getGroup()).revision})).status,400);
  const schedule = [{ line: 'android', name: 'Holiday', date: '2027-03-10', route: 'voicemail', callbackPriority: true }];
  const preview = await (await post('schedule', { line: 'android', at: '2027-03-10T12:00:00Z',
    changes: { INBOUND_SCHEDULE: JSON.stringify(schedule) } })).json();
  assert.equal(preview.ordinary, 'voicemail');
  assert.equal(preview.callback, 'agent');
  process.env.UPDATE_TRACK = 'stable';
  const releases = await checkUpdates(async path => path === 'releases?per_page=100' ?
    ['v2.9.0','v2.10.0','v3.0.0-beta'].map(tag_name => ({ tag_name, prerelease:tag_name.includes('beta'), draft:false })) :
    { sha:'a'.repeat(40) });
  assert.equal(releases.update?.target, 'v2.10.0');
  process.env.UPDATE_TRACK = 'development';
  const unverified = await checkUpdates(async path => path.startsWith('branches/') ?
    { commit:{sha:'a'.repeat(40)} } : { workflow_runs:[] });
  assert.match(unverified.message!, /awaiting/);
  const closed = once(live,'close', {signal:AbortSignal.timeout(2000)});
  assert.equal((await post('logout')).status,200);
  assert.equal((await closed)[0],4001);
  cookie = (await post('login',{password})).headers.get('set-cookie')!.split(';')[0];
  now += 30 * 60_000;
  assert.equal((await post('prompts')).status, 401);
  assert.match(String((await once(socket(), 'error'))[0]), /403/);
} finally {
  live?.terminate();
  server.close();
  await manager.shutdown();
}
console.log('PASS dashboard sessions, live updates, caller access, expected calls, history, preferences and routing');
