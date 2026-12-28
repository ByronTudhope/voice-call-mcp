import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import { join } from 'node:path';
import type { CallManager } from '../src/calls.ts';
import type { Ari as AriInstance } from '../src/ari.ts';
import { setTimeout as delay } from 'node:timers/promises';
import type { PbxServices } from '../src/admin/pbx.ts';
import { testDataDir } from './test-data.ts';

const dir = testDataDir();
const files = join(dir,'managed');
const trusted = join(dir,'trusted.json');
fs.writeFileSync(trusted,'[]',{mode:0o600});
process.env = {DATA_DIR:dir, TRUSTED_CALLERS_FILE:trusted, PBX_CONFIG_DIR:files, VOICE_MANAGER_TOKEN:'b'.repeat(64), GROK_MODE:'mock'};
const { validSetupClaim } = await import('../src/admin/manager.ts');
for (const id of ['a'.repeat(24), '1600000000000']) {
  const mac = createHmac('sha256', process.env.VOICE_MANAGER_TOKEN!).update('setup:'+id).digest('hex');
  assert(validSetupClaim(id+'.'+mac));
  assert(!validSetupClaim('c'.repeat(24)+'.'+mac));
}
const { readSystem, pendingEquipment, loadPhoneSettings, readManagedPbxTransition, writeManagedPbxTransition,
  markManagedPbxRemoval } = await import('../src/system-store.ts');
const { managedPbxFiles } = await import('../src/render-phones.ts');
const { currentPbxGeneration, renderPbxGeneration, selectPbxGeneration } = await import('../src/pbx-generation.ts');
const { Ari } = await import('../src/ari.ts');
const { config } = await import('../src/config.ts');
const { adminApi } = await import('../src/admin/api.ts');
const { maintenanceStatus } = await import('../src/maintenance.ts');
const { closeStore,saveDocument } = await import('../src/store.ts');
const { settingsView, saveEquipment, saveSettings } = await import('../src/admin/settings.ts');
const { createManagedPbx, applyManagedPbx, restartManagedPbx, repairManagedPbx, removeManagedPbx,
  connectExternalPbx, pbxStatus, startPbxRecovery } = await import('../src/admin/pbx.ts');

let state: 'absent'|'running' = 'absent';
let address = '';
let loaded = { phone:'',render:'' };
let open = false, directCall = false, failedAudio = false;
let audioChecks = 0;
const external = 'http://192.168.40.46:8088';
const calls = {idleForUpdate:()=>true,activeCount:()=>0} as CallManager;
const operations:string[] = [];
const read = (name:string) => fs.readFileSync(join(files,'current',name),'utf8');
function boot() {
  const body = read('extensions.conf');
  loaded = {
    phone:/^VOICE_CALL_REVISION=(.+)$/m.exec(body)![1],
    render:/^VOICE_RENDER_REVISION=(.+)$/m.exec(body)![1],
  };
  open = false;
}

class SyntheticAri extends Ari {
  override async req(method:string, path:string, query:Record<string,string|number|undefined>={}) {
    const outside = this.base===external;
    if (!outside && state!=='running') throw new Error('Synthetic service offline');
    if (outside && path==='/endpoints/PJSIP') return [{resource:'4300',state:'offline'}];
    if (path==='/channels') return !outside && directCall ? [{id:'local-direct-call'}] : [];
    if (path==='/asterisk/modules/res_pjsip.so' && method==='PUT') return;
    if (path==='/asterisk/modules/pbx_config.so' && method==='PUT') {boot(); return;}
    if (path==='/asterisk/variable') {
      if (method==='POST') {
        assert(!outside,'do not operate the external server');
        assert.equal(query.variable,'VOICE_CALL_ADMISSION');
        open = query.value==='open';
        return;
      }
      if (query.variable==='VOICE_CALL_REVISION') return {value:loaded.phone};
      if (query.variable==='VOICE_RENDER_REVISION') return {value:loaded.render};
    }
    if (path==='/asterisk/info') return {system:{version:'22.12.0'}};
    throw new Error('Unexpected synthetic ARI request');
  }
  override reconnect(next:AriInstance, phone:string, rendering = '') {
    assert.equal(phone,loaded.phone);
    assert.equal(rendering,next.base===external ? '' : loaded.render);
    this.base = next.base;
    this.connected = true;
    this.emit('connected');
  }
}

const ari = new SyntheticAri('http://127.0.0.1:8088','','','grok-bridge');
const svc:PbxServices = {
  manager:()=>({
    address:'192.168.40.45',connected:true,pbx:{address,version:'22.12.0',state},
    app:{address:'',version:'test',state:'running'},manager:{address:'',version:'test',state:'running'},
    policy:{channel:'stable',automatic:false,window:'03:00-04:00'},
  }),
  send:async(action,body)=>{
    operations.push(action);
    address = body.address;
    assert(!directCall);
    if (action==='remove-pbx') {state='absent';return;}
    state = 'running';
    boot();
  },
  connect:(target,app)=>new SyntheticAri(target.url,target.user,target.controlPassword,app),
  checkAudio:async(target,password)=>{
    assert.equal(target.base,'http://pbx:8088');
    assert.equal(target.app,'voice-call-health');
    assert.match(read('extensions.conf'),/^\[voice-call-health\]$/m);
    assert.match(read('websocket_client.conf'),/^password=[a-f0-9]{64}$/m);
    assert.equal(password,/^password=(.+)$/m.exec(read('websocket_client.conf'))?.[1]);
    assert.equal(open,false);
    audioChecks++;
    if (failedAudio) {failedAudio=false;throw new Error('Synthetic media timeout');}
  },
};

try {
  const created = await createManagedPbx(calls,ari,{address:'192.168.40.45',version:settingsView().deploymentVersion},svc);
  assert.deepEqual(operations,['create-pbx']);
  assert.equal(audioChecks,1);
  assert.equal(open,true);
  assert.equal(created.apply,false);
  assert.equal(pbxStatus(ari,svc).mode,'managed');
  await assert.rejects(adminApi(calls,ari)({action:'syncExtensions',version:settingsView().deploymentVersion}),/existing Asterisk/);
  assert.equal(pbxStatus(ari,{...svc,manager:()=>undefined}).connected,false);
  const first = currentPbxGeneration(files)!;
  assert.deepEqual(fs.readdirSync(join(files,first)).sort(),[...managedPbxFiles].sort());
  for (const file of managedPbxFiles) assert.equal(fs.statSync(join(files,first,file)).mode & 0o777,0o600);
  assert.match(read('http.conf'),/^bindaddr=0\.0\.0\.0$/m);
  assert.match(read('websocket_client.conf'),/^uri=wss:\/\/bridge:9100\/media$/m);
  assert.match(read('rtp.conf'),/^rtpend=10099$/m);
  assert.equal(read('pjsip.conf').match(/^bind=0\.0\.0\.0:(5060|5070)$/gm)?.length,4);
  assert.doesNotMatch(read('pjsip.conf'),/^\[100[1356]\]$/m);
  assert.doesNotMatch(read('extensions.conf'),/^exten\s*=>\s*(600|100[12356]),/m);
  assert(!JSON.stringify(created).includes(config.ariPassword));
  assert.equal(readManagedPbxTransition(dir),undefined);
  const credentials = [config.ariUser,config.ariPassword,config.mediaPassword];

  // Previously a desktop reset queued the published MCP address as a bind change.
  process.env.MCP_LISTEN_HOST = '0.0.0.0';
  saveDocument('deployment',JSON.stringify({changes:{MCP_LISTEN_HOST:'127.0.0.1',DASHBOARD_PORT:'48123'},expected:{}}));
  assert(!settingsView().fields.find(f=>f.key==='MCP_LISTEN_HOST')?.deployment);
  assert.throws(()=>saveSettings({MCP_LISTEN_HOST:'127.0.0.1'}),/installation manager/);
  assert.equal(config.voicemailExtension,'');
  assert.throws(()=>saveSettings({VOICEMAIL_EXTENSION:'600'}),/voicemail extension/);
  assert.throws(()=>saveSettings({VOICEMAIL_EXTENSION:config.system!.serviceNumber}),/in use/);
  const number = settingsView().system.nextExtensionNumber;
  const mailbox = saveSettings({VOICEMAIL_EXTENSION:number});
  assert(mailbox.apply && mailbox.system.nextExtensionNumber !== number);
  assert.throws(()=>saveEquipment({action:'saveEquipment',collection:'serviceNumber',revision:phoneRevision(),
    values:{number}}),/in use/);
  const edit = saveEquipment({action:'saveEquipment',collection:'extensions',revision:phoneRevision(),
    values:{id:'ignored',name:'Office',number:'3100',providerId:'',username:'',password:'synthetic-device',owner:false,
      callable:true,localOnly:false,dialAssistant:true}});
  assert.deepEqual(pendingEquipment(dir),{pending:true,extensions:[{extensionId:edit.system.extensions[0].id,name:'Office',number:'3100',provider:''}]});
  assert.throws(()=>saveSettings({VOICEMAIL_EXTENSION:'3100'}),/in use/);
  directCall = true;
  await assert.rejects(applyManagedPbx(calls,ari,edit.deploymentVersion,svc),/call is in progress/);
  directCall = false;
  assert.equal(currentPbxGeneration(files),first);
  assert(settingsView().system.pending);
  failedAudio = true;
  await assert.rejects(applyManagedPbx(calls,ari,edit.deploymentVersion,svc),/audio check failed/);
  assert.equal(currentPbxGeneration(files),first);
  assert.equal(open,true);
  assert.equal(readManagedPbxTransition(dir),undefined);
  const applied = await applyManagedPbx(calls,ari,edit.deploymentVersion,svc);
  assert.equal(applied.apply,false);
  assert.equal(config.voicemailExtension,number);
  assert(read('extensions.conf').includes(`exten => ${number},1,Stasis(grok-bridge,voicemail)`));
  assert.deepEqual(pendingEquipment(dir),{pending:false,extensions:[]});
  assert(applied.fields.some(f=>f.key==='DASHBOARD_PORT' && f.hostOnly && 'value' in f && f.value==='48123'));
  assert.equal(process.env.MCP_LISTEN_HOST,'0.0.0.0');
  assert.match(read('pjsip.conf'),/^\[3100\]\(ep-common\)/m);
  assert.match(read('pjsip.conf'),/^\[3100\]\(aor-common\)\ndefault_expiration=60\nmaximum_expiration=60$/m);
  assert.match(read('pjsip.conf'),/^context=admit-from-internal$/m);
  assert.match(read('extensions.conf'),/^exten => 3100,1,/m);
  assert.notEqual(currentPbxGeneration(files),first);
  assert(!fs.existsSync(join(files,first)));
  assert.deepEqual([config.ariUser,config.ariPassword,config.mediaPassword],credentials);
  const installed = phoneRevision();

  const moved = saveSettings({HOST_LAN_IP:'192.168.40.47',VOICEMAIL_EXTENSION:''});
  await applyManagedPbx(calls,ari,moved.deploymentVersion,svc);
  assert.equal(address,'192.168.40.47');
  assert.equal(config.voicemailExtension,'');
  assert(!read('extensions.conf').includes('Stasis(grok-bridge,voicemail)'));
  assert.equal(phoneRevision(),installed);
  assert.match(read('pjsip.conf'),/^external_signaling_address=192\.168\.40\.47$/m);
  assert(operations.includes('restart-pbx'));
  await restartManagedPbx(calls,ari,svc);
  await repairManagedPbx(calls,ari,svc);
  assert.deepEqual([config.ariUser,config.ariPassword,config.mediaPassword],credentials);
  assert.equal(phoneRevision(),installed);
  assert.equal(readSystem(dir,installed)?.revision,installed);

  const verifiedRendering = currentPbxGeneration(files)!;
  const uncommitted = renderPbxGeneration(files,config.system!,installed,{
    ...process.env,PSTN_NATIONAL_PREFIX:'0',PSTN_INTERNATIONAL_PREFIX:'00',DENIED_PREFIXES_RE:'1900',
  });
  writeManagedPbxTransition(dir,{renderRevision:uncommitted,previousRender:verifiedRendering,previousState:'running',
    address,user:config.ariUser,controlPassword:config.ariPassword,mediaPassword:config.mediaPassword});
  selectPbxGeneration(files,uncommitted);
  boot();
  fs.writeFileSync(join(dir,'.update-maintenance'),'voice-managed-pbx/previous-process',{mode:0o600});
  startPbxRecovery(calls,ari,svc);
  for (let i=0;i<30 && readManagedPbxTransition(dir);i++) await delay(80);
  assert.equal(readManagedPbxTransition(dir),undefined);
  assert.equal(currentPbxGeneration(files),verifiedRendering);
  assert.equal(loaded.render,verifiedRendering);
  assert(!fs.existsSync(join(files,uncommitted)));
  assert.equal(open,true);

  await assert.rejects(removeManagedPbx(calls,ari,false,svc),/Confirm/);
  await removeManagedPbx(calls,ari,true,svc);
  assert.equal(state,'absent');
  assert(!ari.connected);
  assert.equal(readSystem(dir,installed)?.revision,installed);
  const processRestart:NodeJS.ProcessEnv = {DATA_DIR:dir};
  loadPhoneSettings(processRestart);
  assert.equal(processRestart.PHONE_SYSTEM_REVISION,installed);
  assert.equal(processRestart.HOST_LAN_IP,'192.168.40.47');
  assert.equal(processRestart.PBX_INSTALLATION_MODE,'detached');
  assert.equal(processRestart.PBX_RENDER_REVISION,currentPbxGeneration(files));
  assert.deepEqual([processRestart.ARI_USER,processRestart.ARI_PASSWORD,processRestart.MEDIA_WS_PASSWORD],['','','']);
  assert.equal(config.ariPassword,'');
  assert.equal(config.mediaPassword,'');
  assert.equal((await maintenanceStatus(calls,ari)).idle,true);

  await createManagedPbx(calls,ari,{address:'192.168.40.47',version:settingsView().deploymentVersion},svc);
  assert.deepEqual([config.ariUser,config.ariPassword,config.mediaPassword],credentials);
  assert.equal(phoneRevision(),installed);
  markManagedPbxRemoval(dir,true);
  state = 'absent';
  startPbxRecovery(calls,ari,svc);
  for (let i=0;i<30 && config.ariPassword;i++) await delay(80);
  assert.equal(config.ariPassword,'');
  assert.equal((await maintenanceStatus(calls,ari)).idle,true);

  const count = operations.length;
  await connectExternalPbx(calls,ari,{
    url:external,user:'outside',controlPassword:'synthetic-external-control',mediaPassword:'synthetic-external-media',
    confirm:true,version:settingsView().deploymentVersion,
  },svc);
  assert.equal(operations.length,count);
  assert.equal(pbxStatus(ari,svc).mode,'external');
  assert.equal(config.ariUrl,external);
  assert.equal(config.internalContext,'from-internal');
  await assert.rejects(removeManagedPbx(calls,ari,true,svc),/Only a managed/);
  assert.equal(operations.length,count);
  await adminApi(calls,ari)({action:'syncExtensions',version:settingsView().deploymentVersion});
  assert(settingsView().system.extensions.some(e=>e.number==='4300' && e.external));
  await createManagedPbx(calls,ari,{address:'192.168.40.47',confirm:true,version:settingsView().deploymentVersion},svc);
  assert(!settingsView().system.extensions.some(e=>e.external));
  assert(!read('extensions.conf').includes('PJSIP/4300'));
  assert(!fs.existsSync(join(dir,'.update-maintenance')));
} finally {
  closeStore();
}

function phoneRevision() {return process.env.PHONE_SYSTEM_REVISION || '';}
console.log('PASS managed startup, private settings, direct-call admission, rollback, retry and external connection');
