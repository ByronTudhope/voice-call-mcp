import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { readFileSync, statSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import type { Ari } from '../src/ari.ts';
import { testDataDir } from './test-data.ts';

const dir = testDataDir();
const bootstrap = 'synthetic-legacy-token-for-access-check';
process.env = {
  DATA_DIR: dir, MCP_TOKEN: bootstrap, CALL_WEBHOOK_URL: '', ALLOWED_EXTENSIONS:'1001', OPERATOR_QUESTION_TIMEOUT_SECONDS:'10',
  PROMPT_FILE: join(dir, 'base.md'), OPERATOR_RULES_FILE: join(dir, 'rules.md'),
};
const probe = createServer().listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = (probe.address() as {port:number}).port;
await close(probe);
const env = { ...process.env, DASHBOARD_PORT: String(port) };
const origin = 'http://127.0.0.1:' + port;
const { accessFile } = await import('../src/access-store.ts');
const { config } = await import('../src/config.ts');
const { closeStore } = await import('../src/store.ts');
const { CallManager } = await import('../src/calls.ts');
const { startDashboard } = await import('../src/admin/server.ts');
const { startMcp } = await import('../src/mcp.ts');
const { startMaintenanceSocket } = await import('../src/maintenance.ts');
const ari = Object.assign(new EventEmitter(), { connected: false }) as unknown as Ari;
const calls = new CallManager(ari);
let now = Date.now();
const firstPassword = 'synthetic-private-admin-password';
const nextPassword = 'synthetic-replacement-admin-password';
let dashboard = startDashboard(calls, ari, env, () => now)!;
await once(dashboard, 'listening');
Object.assign(config, { mcpHost: '127.0.0.1', mcpPort: 0 });
let mcp = startMcp(calls, ari);
await once(mcp, 'listening');
const maintenance = startMaintenanceSocket(calls, ari);
await once(maintenance, 'listening');
let cookie = '';
function post(action: string, data = {}, requestOrigin = origin) {
  return fetch(origin + '/api', {
    method: 'POST', headers: { cookie, origin: requestOrigin, connection:'close', 'content-type': 'application/json' },
    body: JSON.stringify({action,...data}), signal: AbortSignal.timeout(5000),
  });
}
function rpc(token: string, method: string, params = {}) {
  const { port } = mcp.address() as {port:number};
  return fetch('http://127.0.0.1:' + port + '/mcp', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, connection:'close', accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({jsonrpc:'2.0',id:1,method,params}), signal: AbortSignal.timeout(5000),
  });
}
function close(server: Server) {
  return new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
function signIn(response: Response) {
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie')!, /HttpOnly/);
  cookie = response.headers.get('set-cookie')!.split(';')[0];
}
async function result(response: Response) {
  assert.equal(response.status, 200);
  return (await response.json()).result;
}

try {
  assert.equal(startDashboard(calls, ari, process.env), undefined);
  assert.equal(startDashboard(calls, ari, { ...env, DASHBOARD_LAN_ENABLED: 'true', HOST_LAN_IP: '192.168.0.2' }), undefined);
  assert.equal(startDashboard(calls, ari, { ...env, DASHBOARD_DESKTOP: 'true' }), undefined);
  assert.equal(startDashboard(calls, ari, { ...env, DASHBOARD_ORIGIN: 'https://private.example' }), undefined);
  assert.equal((await post('settings')).status, 401);
  assert.deepEqual(await (await post('dashboardSetup')).json(), { required:true });
  assert.equal((await post('setupPassword', { password:firstPassword, confirmation:firstPassword }, 'http://attacker.invalid')).status, 403);
  assert.equal((await post('setupPassword', { password:firstPassword, confirmation:'different' })).status, 400);
  signIn(await post('setupPassword', { password:firstPassword, confirmation:firstPassword }));
  assert.deepEqual(await (await post('dashboardSetup')).json(), { required:false });
  assert.equal((await post('setupPassword', { password:nextPassword, confirmation:nextPassword })).status, 403);

  const beforeAgent = await (await post('settings')).json();
  const added = await post('saveEquipment',{
    collection:'assistants',revision:beforeAgent.system.revision,
    values:{name:'Synthetic agent',kind:'openclaw',url:'',auth:'none',secret:'',transcript:false,events:[]},
  });
  assert.equal(added.status,200);
  const agent = (await added.json()).system.assistants.find((item:{name:string})=>item.name==='Synthetic agent');
  assert.equal(agent.hasAddress,false);
  assert.equal((await post('saveAgentLimits',{agentId:agent.id,waitSeconds:0})).status,400);
  assert.equal((await post('saveAgentLimits',{agentId:agent.id,questionSeconds:0})).status,400);
  const longer = await post('saveAgentLimits',{agentId:agent.id,questionSeconds:15});
  assert.equal((await longer.json()).agentLimits[agent.id].questionSeconds,15);
  assert.equal(config.operatorQuestionTimeoutSec,10);
  const limits = await post('saveAgentLimits',{agentId:agent.id,waitSeconds:1,questionSeconds:1,contextChars:4});
  assert.equal(limits.status,200);
  assert.deepEqual((await limits.json()).agentLimits[agent.id],{waitSeconds:1,questionSeconds:1,contextChars:4});
  const linked = await (await post('createMcpClient',{name:'Synthetic linked client',agentId:agent.id,scopes:['calls:place','calls:read']})).json();
  const restricted = await result(await rpc(linked.token,'tools/call',{
    name:'make_call',arguments:{destination:'1001',objective:'Synthetic limit check',context_pack:'12345',confirm:true},
  }));
  assert.match(JSON.stringify(restricted), /max 4 characters/);
  const waited = await result(await rpc(linked.token,'tools/call',{name:'wait_for_call_event',arguments:{timeout_s:12}}));
  const polled = JSON.parse(waited.content[0].text);
  assert.equal(polled.timed_out,true);
  assert(polled.waited_ms < 3000);

  const grant = await post('createMcpClient', {name:'Status client', scopes:['calls:read']});
  assert.equal(grant.status, 200);
  const { token, client } = await grant.json();
  assert.match(token, /^vc_/);
  const settings = await (await post('settings')).text();
  for (const secret of [firstPassword, bootstrap, token]) assert(!settings.includes(secret));
  assert.equal(statSync(join(dir, accessFile)).mode & 0o777, 0o600);
  for (const secret of [firstPassword, bootstrap, token]) assert(!readFileSync(join(dir, accessFile)).includes(secret));
  assert.equal((await rpc('wrong-token','tools/list')).status, 401);
  assert.equal((await rpc(firstPassword,'tools/list')).status, 401);
  const tools = await result(await rpc(token,'tools/list'));
  assert.deepEqual(tools.tools.map((tool: {name:string}) => tool.name).sort(), ['get_call_status','list_calls','wait_for_call_event']);
  assert.equal((await result(await rpc(token,'tools/call',{name:'get_call_transcript',arguments:{call_id:'synthetic'}}))).isError,true);

  const place = await (await post('createMcpClient', {name:'Call client', scopes:['calls:place']})).json();
  const denied = await result(await rpc(place.token,'tools/call',{
    name:'make_call', arguments:{destination:'1001',objective:'Synthetic approval check',confirm:false},
  }));
  assert.equal(denied.isError,true);
  assert.match(JSON.stringify(denied), /confirm/i);

  const pending = rpc(token,'tools/call',{name:'wait_for_call_event',arguments:{timeout_s:10}}).catch(() => undefined);
  await wait(60);
  assert.equal((await post('revokeMcpClient', {id:client.id})).status, 200);
  assert.equal(await pending, undefined);
  assert.equal((await rpc(token,'tools/list')).status,401);
  assert.equal((await rpc(bootstrap,'tools/list')).status,200);
  assert.equal((await post('revokeMcpClient', {id:'legacy'})).status,200);
  await close(mcp);
  const restoredToken = 'synthetic-old-token-restored-in-configuration';
  config.mcpToken = restoredToken;
  mcp = startMcp(calls, ari);
  await once(mcp, 'listening');
  assert.equal((await rpc(bootstrap,'tools/list')).status,401);
  assert.equal((await rpc(restoredToken,'tools/list')).status,401);
  assert.equal((await rpc(token,'tools/list')).status,401);
  const socketPath = maintenance.address() as string;
  assert.equal(statSync(socketPath).mode & 0o777, 0o600);
  const socket = createConnection(socketPath);
  let status = '';
  socket.setEncoding('utf8').on('data', chunk => status += chunk);
  await once(socket,'end');
  assert.deepEqual(JSON.parse(status), {ari:false,calls:0,locked:false,idle:false});

  now += 30 * 60_000;
  assert.equal((await post('settings')).status,401);
  signIn(await post('login', {password:firstPassword}));
  assert.equal((await post('changeAdminPassword', {current:firstPassword, password:nextPassword, confirmation:nextPassword})).status,200);
  assert.equal((await post('settings')).status,401);
  await close(dashboard);
  dashboard = startDashboard(calls, ari, env, () => now)!;
  await once(dashboard, 'listening');
  assert.equal((await post('login', {password:firstPassword})).status,401);
  signIn(await post('login', {password:nextPassword}));
  assert.equal((await post('settings')).status,200);
} finally {
  await Promise.all([close(dashboard), close(mcp)]);
  maintenance.close();
  closeStore();
}

console.log('PASS private local setup, password rotation, scoped MCP access, confirmation and persistent revocation');
