import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter, once } from 'node:events';
import { statSync } from 'node:fs';
import { request } from 'node:https';
import { createServer, type AddressInfo, type Server } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { connect, type TLSSocket } from 'node:tls';
import type { Ari } from '../src/ari.ts';
import type { CallManager } from '../src/calls.ts';
import { testDataDir } from './test-data.ts';

const dir = testDataDir();
const lanHost = '192.168.73.41';
const activePassword = 'synthetic-installed-sip';
const draftPassword = 'synthetic-draft-sip';
const dashboardPassword = 'synthetic-dashboard-access';
process.env = {
  DATA_DIR:dir, HOST_LAN_IP:lanHost, ANDROID_GATEWAY_BIND:'127.0.0.1',
  ANDROID_GW_ENABLED:'true', MCP_ANDROID_ENABLED:'false', ANDROID_GW_PASSWORD:activePassword,
  HT813_GW_ENABLED:'true', HT813_GW_PASSWORD:'synthetic-landline-sip',
  PROMPT_FILE:join(dir,'base.md'), OPERATOR_RULES_FILE:join(dir,'rules.md'), DASHBOARD_PASSWORD:dashboardPassword,
};
const { legacySystem } = await import('../src/phone-system.ts');
const { stageSystem, installSystem } = await import('../src/system-store.ts');
const fixture = legacySystem(process.env,{});
stageSystem(dir,'','',fixture);
const revision = installSystem(dir,'',next => next!.revision);
process.env.PHONE_SYSTEM_REVISION = revision;
stageSystem(dir,revision,revision,{
  ...fixture,
  gateways:[...fixture.gateways.map(row => row.id === 'android' ? {...row,password:draftPassword} : row),
    {...fixture.gateways[0],id:'draft-gateway',name:'Draft gateway',username:'draft-gateway',endpoint:'draft-gateway',password:draftPassword}],
});
const { config } = await import('../src/config.ts');
const { closeStore } = await import('../src/store.ts');
const { startAndroidGateway } = await import('../src/android-gateway.ts');
const { startDashboard } = await import('../src/admin/server.ts');

async function freePort() {
  const server = createServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const { port } = server.address() as AddressInfo;
  await close(server);
  return port;
}

function close(server: Server) {
  return new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}

const gatewayPort = await freePort();
const dashboardPort = await freePort();
const origin = 'http://127.0.0.1:' + dashboardPort;
const authority = lanHost + ':' + gatewayPort;
Object.assign(process.env,{ ANDROID_GATEWAY_PORT:String(gatewayPort), DASHBOARD_PORT:String(dashboardPort) });
let now = Date.now();
let gateway = startAndroidGateway(process.env, () => now)!;
await once(gateway.server,'listening');
const ari = Object.assign(new EventEmitter(),{ connected:false }) as unknown as Ari;
const calls = Object.assign(new EventEmitter(),{ activeCount:() => 0 }) as unknown as CallManager;
let dashboard = startDashboard(calls,ari,process.env,Date.now,gateway)!;
await once(dashboard,'listening');

let cookie = '';
function post(action: string, payload = {}, headers = {}) {
  return fetch(origin+'/api',{
    method:'POST',
    body:JSON.stringify({action,...payload}),
    headers:{ origin, cookie, 'content-type':'application/json', connection:'close', ...headers },
    signal:AbortSignal.timeout(5000),
  });
}

async function signIn() {
  const login = await post('login',{password:dashboardPassword});
  assert.equal(login.status,200);
  cookie = login.headers.get('set-cookie')!.split(';')[0];
}

// Obtain the fixture's certificate for an independent fingerprint check.
const certificate = async () => {
  const socket = connect({ host:'127.0.0.1', port:gatewayPort, rejectUnauthorized:false });
  try {
    await once(socket,'secureConnect');
    return socket.getPeerCertificate().raw;
  } finally { socket.destroy(); }
};
const leaf = await certificate();
const pin = createHash('sha256').update(leaf).digest().subarray(0,16).toString('base64url');
function phone(path: string, body: object, token?: string, headers = {}) {
  return new Promise<{ status: number; value: Record<string, unknown> }>((resolve, reject) => {
    const req = request({
      hostname:'127.0.0.1', port:gatewayPort, path, method:'POST', rejectUnauthorized:false, agent:false,
      headers:{ host:authority, 'content-type':'application/json', ...(token ? { authorization:'Bearer '+token } : {}), ...headers },
      timeout:5000,
    }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({status:res.statusCode!,value:JSON.parse(Buffer.concat(chunks).toString())}));
      res.once('error',reject);
    });
    req.on('socket', socket => {
      socket.once('secureConnect', () => {
        const peer = (socket as TLSSocket).getPeerCertificate().raw;
        if (!peer?.equals(leaf)) req.destroy(new Error('Unexpected synthetic peer certificate'));
      });
    });
    req.once('error', reject);
    req.once('timeout', () => req.destroy(new Error('Synthetic device timeout')));
    req.end(JSON.stringify(body));
  });
}

const health = {
  model:'Synthetic Android', version:'1.0-test', battery:83, charging:true,
  registered:true, privileged:true, cellular:true, callState:'idle',
};
async function issue() {
  const response = await post('startAndroidPairing',{id:'android'});
  assert.equal(response.status,200);
  const { pairing } = await response.json();
  assert.equal(pairing.endpoint,'https://'+authority);
  assert.match(pairing.key,new RegExp('^'+pin+'\\.[A-Za-z0-9_-]{22}$'));
  assert.ok(pairing.size > 20 && pairing.path.startsWith('M'));
  return pairing.key.split('.')[1] as string;
}

try {
  assert.equal((await post('startAndroidPairing',{id:'android'})).status,401);
  await signIn();
  assert.equal((await post('startAndroidPairing',{id:'android'},{origin:'http://not-local.invalid'})).status,403);
  assert.equal((await post('startAndroidPairing',{id:'landline'})).status,400);
  assert.equal((await post('startAndroidPairing',{id:'draft-gateway'})).status,400);

  const expiredCode = await issue();
  now += 5 * 60_000;
  assert.equal((await phone('/v1/pair',{code:expiredCode,model:health.model})).status,401);
  const superseded = await issue();
  const code = await issue();
  assert.equal((await phone('/v1/pair',{code:superseded,model:health.model})).status,401);
  assert.equal((await phone('/v1/pair',{code,model:health.model},undefined,{host:'unrelated.invalid'})).status,403);
  assert.equal((await phone('/v1/pair',{code,model:health.model},undefined,{origin:'http://not-local.invalid'})).status,403);
  assert.equal((await phone('/api',{action:'settings'})).status,404);

  const paired = await phone('/v1/pair',{code,model:health.model});
  assert.equal(paired.status,200);
  const token = String(paired.value.token);
  assert.match(token,/^[A-Za-z0-9_-]{43}$/);
  const installed = {
    name:'Android', host:lanHost, port:5070, transport:'tcp', username:'android-gw', password:activePassword,
    target:'1002', incoming:true, outgoing:false, allowIncoming:true, allowOutgoing:false,
  };
  assert.deepEqual(paired.value.config,installed);
  assert.equal((await phone('/v1/pair',{code,model:health.model})).status,401);
  assert.equal((await post('startAndroidPairing',{id:'android'})).status,400);
  assert.equal((await phone('/v1/sync',health)).status,401);
  assert.equal((await phone('/v1/sync',{...health,changes:{allowOutgoing:true}},token)).status,400);
  assert.deepEqual((await phone('/v1/sync',{...health,changes:{outgoing:true}},token)).value.config,{...installed,outgoing:true});

  const statusResponse = await post('status');
  const statusText = await statusResponse.text();
  for (const secret of [activePassword,draftPassword,token,pin,code]) assert.ok(!statusText.includes(secret));
  const state = JSON.parse(statusText).androidGateways.android;
  assert.equal(state.online,true);
  assert.deepEqual(state.health,health);
  const mobile = {state:'ready',carrier:'Test Carrier',network:'4G LTE',level:3,dbm:-94,roaming:false};
  assert.equal((await phone('/v1/sync',{...health,mobile},token)).value.mobileStats,true);
  assert.deepEqual((await (await post('status')).json()).androidGateways.android.health.mobile,mobile);
  assert.equal((await phone('/v1/sync',{...health,mobile:{...mobile,level:5}},token)).status,400);
  const absent = {...health,cellular:false,registered:false,mobile:{state:'absent'}};
  assert.equal((await phone('/v1/sync',absent,token)).status,200);
  assert.deepEqual((await (await post('status')).json()).androidGateways.android.health,absent);
  const localSetup = {requestId:'aa945f0e-adf1-4558-bbc8-461cc972c473',seconds:120,portFound:true};
  const codeInput = {id:'android',requestId:localSetup.requestId,code:'002713',port:32456};
  assert.equal((await post('submitAndroidCode',codeInput)).status,400);
  assert.equal((await phone('/v1/sync',{...health,localSetup},token)).status,200);
  assert.equal((await post('submitAndroidCode',{...codeInput,code:'invalid'})).status,400);
  const submitted = await post('submitAndroidCode',codeInput);
  assert.equal(submitted.status,200);
  assert.ok(!(await submitted.text()).includes(codeInput.code));
  assert.ok(!(await (await post('status')).text()).includes(codeInput.code));
  assert.equal((await post('submitAndroidCode',codeInput)).status,400);
  const reply = await phone('/v1/sync',{...health,localSetup},token);
  assert.deepEqual(reply.value.androidReply,{requestId:localSetup.requestId,code:codeInput.code,port:codeInput.port});
  assert.equal((await phone('/v1/sync',{...health,localSetup},token)).value.androidReply,undefined);
  await phone('/v1/sync',health,token);
  assert.equal((await post('submitAndroidCode',codeInput)).status,400);
  await phone('/v1/sync',{...health,localSetup},token);
  assert.equal((await post('submitAndroidCode',codeInput)).status,200);
  now += 31_000;
  assert.equal((await phone('/v1/sync',{...health,localSetup},token)).value.androidReply,undefined);
  await phone('/v1/sync',health,token);
  const settingsText = await (await post('settings')).text();
  for (const secret of [activePassword,draftPassword,token,pin,code]) assert.ok(!settingsText.includes(secret));

  const change = await post('saveAndroidInterception',{id:'android',changes:{incoming:false}});
  assert.equal(change.status,200);
  const changed = await change.json();
  assert.equal(changed.incoming,false);
  assert.equal(changed.outgoing,true);
  const installedSystem = config.system!;
  config.system = {...installedSystem,gateways:installedSystem.gateways.map(g => g.id === 'android' ? {...g,incoming:false,outgoing:false} : g)};
  const disabled = await phone('/v1/sync',health,token);
  assert.equal(disabled.status,200);
  assert.deepEqual(disabled.value.config,{...installed,incoming:false,outgoing:true,allowIncoming:false,allowOutgoing:false});
  config.system = installedSystem;

  const accessPath = join(dir,'access.sqlite');
  assert.equal(statSync(accessPath).mode & 0o077,0);
  const db = new DatabaseSync(accessPath,{readOnly:true});
  try {
    const row = db.prepare('SELECT token_hash FROM android_gateway_devices').get();
    assert.equal(row?.token_hash,createHash('sha256').update(token).digest('hex'));
  } finally { db.close(); }

  now += 90_000;
  const offline = await (await post('androidGateway',{id:'android'})).json();
  assert.equal(offline.online,false);
  assert.equal(offline.paired,true);
  await close(dashboard);
  await close(gateway.server);
  gateway = startAndroidGateway(process.env,() => now)!;
  await once(gateway.server,'listening');
  dashboard = startDashboard(calls,ari,process.env,Date.now,gateway)!;
  await once(dashboard,'listening');
  await signIn();
  assert.deepEqual(await certificate(),leaf);
  assert.deepEqual((await phone('/v1/sync',health,token)).value.config,{...installed,incoming:false,outgoing:true});
  // Dashboard and HTTPS share the persistent store across bridge restarts.
  assert.equal((await post('revokeAndroidGateway',{id:'android'})).status,200);
  assert.equal((await phone('/v1/sync',health,token)).status,401);

  const next = await phone('/v1/pair',{code:(await issue()),model:health.model});
  assert.equal(next.status,200);
  const nextToken = String(next.value.token);
  assert.equal((await phone('/v1/reset',{},nextToken)).status,200);
  assert.equal((await phone('/v1/sync',health,nextToken)).status,401);

  const recurring = await phone('/v1/pair',{code:(await issue()),model:health.model});
  assert.equal(recurring.status,200);
  const recurringToken = String(recurring.value.token);
  const day = 24 * 60 * 60_000;
  now += 29 * day;
  assert.equal((await phone('/v1/sync',health,recurringToken)).status,200);
  now += 29 * day;
  assert.equal((await phone('/v1/sync',health,recurringToken)).status,200);
  now += 30 * day;
  assert.equal((await phone('/v1/sync',health,recurringToken)).status,401);
} finally {
  await close(gateway.server);
  await close(dashboard);
  closeStore();
}
console.log('Android gateway pairing, pinned identity, active settings, interception and revocation checks passed');
