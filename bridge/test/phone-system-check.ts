// All accounts, endpoints and messages are synthetic. Optional PBX check
// starts a disposable instance without host ports or an external network.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { testDataDir } from './test-data.ts';
import { readEnv } from '../../scripts/env-file.ts';
import type { Ari } from '../src/ari.ts';
import type { equipmentEdit } from '../src/admin/equipment.ts';
import type { z } from 'zod';

const root = testDataDir(), data = path.join(root,'data'), out = path.join(root,'etc');
const script = (name:string) => path.resolve(import.meta.dirname,'../../scripts/',name);
const file = path.join(root,'.env');
const env = {
  HOST_LAN_IP:'127.0.0.2', GROK_MODE:'mock', ARI_PASSWORD:'synthetic-ari', MEDIA_WS_PASSWORD:'synthetic-media',
  ENABLE_REAL_WORLD_DIALLING:'true', ANDROID_GW_ENABLED:'false', INBOUND_ANSWER_DELAY_MS:'0',
  INBOUND_SCREENING:'true', MAX_CONCURRENT_CALLS:'5', MAX_CALL_SECONDS:'0', HOME_COUNTRY_CODE:'44', VOICEMAIL_RING_SECONDS:'0',
};
const initialEnv = Object.entries(env).map(([key,value])=>key+'='+value).join('\n')+'\n';
fs.writeFileSync(file,initialEnv,{mode:0o600});
process.env = {PATH:process.env.PATH,HOME:process.env.HOME,DOCKER_HOST:process.env.DOCKER_HOST,
  DATA_DIR:data, TRUSTED_CALLERS_FILE:path.join(data,'trusted.json'), ...env};
const { saveEquipment, activatePreferences, settingsView, previewConfig, discardDeployment, saveSettings } = await import('../src/admin/settings.ts');
const { config, realWorldEnabled } = await import('../src/config.ts');
const { closeStore,database,saveDocument } = await import('../src/store.ts');
const { readSystem,systemFile } = await import('../src/system-store.ts');
const { CallManager } = await import('../src/calls.ts');
const { adminApi } = await import('../src/admin/api.ts');
const { eligibleGateways } = await import('../src/gateways.ts');
const { webhookFor } = await import('../src/operator.ts');
const { voiceProvider } = await import('../src/voice-provider.ts');
const { readSchedule, previewLocal } = await import('../src/schedules.ts');

const apply = () => execFileSync(process.execPath,[script('apply-dashboard.ts')],{cwd:root,encoding:'utf8'});
const render = () => execFileSync(script('render-config.sh'),[],{env:{...process.env,ENV_FILE:file,OUT_DIR:out},encoding:'utf8'});
let view = settingsView();
type Edit = z.infer<typeof equipmentEdit>;
const update = (collection:Edit['collection'], values:Edit['values'], id?:string, remove = false) => {
  view = saveEquipment({action:'saveEquipment',revision:view.system.revision,collection,values,id,remove});
  assert.doesNotMatch(JSON.stringify(view),/synthetic-|example\.invalid/);
};
// An incomplete old account must not prevent editing a different phone.
// The host must still refuse to install a half-configured profile.
process.env.ANDROID_GW_ENABLED = 'true';
process.env.ANDROID_GW_PASSWORD = 'MISSING_ANDROID_GW_PASSWORD';
process.env.HANDOFF_TARGET = '1006';
update('extensions',{number:'3100',name:'Office',password:'synthetic-phone',owner:false,
  callable:true,providerId:'',username:'',localOnly:false});
assert.deepEqual(view.system.incomplete,['android']);
assert(!view.system.gateways[0].hasPassword);
assert.deepEqual(view.system.unlinked,['HANDOFF_TARGET']);
assert.equal(saveSettings({OWNER_NAME:'Alex'}).system.pending,true);
assert.throws(()=>execFileSync(process.execPath,[script('apply-dashboard.ts')],{cwd:root,stdio:'pipe'}),/incomplete/);
assert(!readEnv(file).PHONE_SYSTEM_REVISION);
update('gateways',{password:'synthetic-fixed'},'android');
assert.deepEqual(view.system.incomplete,[]);
fs.appendFileSync(file,'HANDOFF_TARGET=1006\n');
const attempt = () => execFileSync(process.execPath,[script('apply-dashboard.ts')],{cwd:root,stdio:'pipe'});
assert.throws(attempt,/assigning phones/);
assert.deepEqual(saveSettings({HANDOFF_TARGET:'3100'}).system.unlinked,[]);
fs.writeFileSync(file,initialEnv+'HANDOFF_TARGET=3201\n');
assert.throws(attempt,/Routing changed/);
assert(!readEnv(file).PHONE_SYSTEM_REVISION);
fs.writeFileSync(file,initialEnv);
delete process.env.HANDOFF_TARGET;
process.env.ANDROID_GW_ENABLED = 'false';
delete process.env.ANDROID_GW_PASSWORD;
view = discardDeployment();
activatePreferences();
const account = { password:'synthetic-password', owner:false, callable:true, providerId:'',username:'',localOnly:false };
update('extensions',{...account,number:'3100',name:'Office'});
assert(view.apply && view.pbx && view.system.pending);
assert.throws(()=>update('extensions',{...account,number:'3100',name:'Other'}),/in use/);
assert.throws(()=>update('extensions',{...account,number:'3101',name:'Other',password:'unsafe\n[invalid]'}),/password/);
assert.throws(()=>saveEquipment({action:'saveEquipment',revision:'',collection:'serviceNumber',values:{number:'3111'}}),/changed/);
assert.equal(fs.statSync(path.join(data,systemFile)).mode & 0o777,0o600);
assert.equal(readSystem(data,''),undefined);
view = discardDeployment();
assert(!view.apply && !view.system.extensions.length);
const { findContact, listContacts, saveContact } = await import('../src/phone-book.ts');
view = saveEquipment({action:'saveEquipment',collection:'extensions',revision:view.system.revision,
  values:{...account,number:'3100',name:'Office',owner:true},
  extensionContact:{action:'create',name:'Sample business',kind:'business'}});
assert.equal(view.system.extensions[0].contactName,'Sample business');
assert.equal(findContact('3100')?.kind,'business');
assert.equal(findContact('3100')?.trusted,false);
assert.equal(findContact('3100')?.isOwner,false);
update('providers',{name:'Siperb',kind:'siperb',host:'sbc.test',ip:'192.0.2.1',port:5061});
const providerId = view.system.providers[0].id;
const resident = saveContact({name:'Sample resident',kind:'person',note:'Keep existing contact details.',
  numbers:[{number:'+12025550101',label:'Mobile',note:'Existing note'}]});
view = saveEquipment({action:'saveEquipment',collection:'extensions',revision:view.system.revision,
  values:{...account,number:'3101',name:'Mobile',providerId,username:'test-user'},
  extensionContact:{action:'link',contactId:resident.id}});
assert.equal(view.system.extensions[1].contactId,resident.id);
assert.equal(findContact('3101')?.trusted,false);
const linked = listContacts().find(c=>c.id===resident.id)!;
assert.equal(linked.note,'Keep existing contact details.');
assert.deepEqual(linked.numbers.map(({number,label,note})=>({number,label,note})),[
  {number:'+12025550101',label:'Mobile',note:'Existing note'},{number:'3101',label:'Extension',note:undefined},
]);
assert.throws(()=>saveEquipment({action:'saveEquipment',collection:'extensions',revision:view.system.revision,
  id:view.system.extensions[0].id,extensionContact:{action:'link',contactId:resident.id}}),/already belongs/);
const mobile = view.system.extensions[1].id;
assert.throws(()=>update('providers',{},providerId,true),/still uses/);
assert.throws(()=>update('extensions',{providerId:''},mobile),/password/);
update('providers',{host:'other.test'},providerId);
assert.deepEqual(view.system.incomplete,[mobile]);
assert(!view.system.extensions[1].hasPassword);
update('extensions',{password:'synthetic-new'},mobile);
update('serviceNumber',{number:'3200'});
const sink = {kind:'openclaw',auth:'hmac',url:'https://example.invalid/one',secret:'synthetic-hook',transcript:false};
update('assistants',{...sink,name:'Home'});
update('assistants',{...sink,kind:'hermes',name:'Work',url:'https://example.invalid/two',transcript:true});
const [home,work] = view.system.assistants;
assert.throws(()=>update('assistants',{url:'https://example.invalid/changed'},work.id),/signing secret/);
assert.throws(()=>update('assistants',{auth:'bearer'},work.id),/access token/);
const limits = {defaultSeconds:120,maxSeconds:180,ringSeconds:12,simultaneous:1};
const common = {kind:'landline',password:'synthetic-phone',incoming:true,outgoing:true,callback:'+14155550101',allow:['+1','+44'],
  block:['+33'],denied:['+1444'],dialFormat:'pstn',rates:'1:0.02,44:0.03',assistantId:work.id,limits};
update('gateways',{...common,name:'Desk',username:'desk-gw',currency:'GBP',nationalPrefix:'',internationalPrefix:'011',
  deviceAddress:'192.0.2.22',ataIp:'192.0.2.23',transport:'udp'});
update('gateways',{...common,name:'Studio',username:'studio-gw',outgoing:false,limits:{...limits,maxSeconds:0}});
update('gateways',{...common,name:'Business',kind:'android',username:'business-gw',incoming:false});
update('gateways',{...common,name:'Personal',kind:'android',username:'personal-gw',outgoing:false,assistantId:'',notifications:false});
const [desk,studio,business,personal] = view.system.gateways;
update('gateways',{screening:'3100'},personal.id);
assert.throws(()=>update('gateways',{screening:'3999'},studio.id),/unknown callers/);
assert.throws(()=>update('extensions',{},view.system.extensions[0].id,true),/screening/);
assert.throws(()=>update('gateways',{username:'desk-gw'},business.id),/different/);
update('policy',{mode:'fixed',fixed:desk.id,fallback:'',assistantId:home.id});
assert(!config.system && !realWorldEnabled());
assert.equal(previewConfig().gateways.lines.length,4);
assert.equal(view.system.extensions[1].number,'3101');
const plan = {schedules:[{ id:'shared', name:'Office hours', periods:[
  {days:[1,2,3,4,5],start:'09:00',end:'12:00'}, {days:[1,2,3,4,5],start:'14:00',end:'17:00'},
]}],rules:[{line:desk.id,scheduleId:'shared',route:'agent'},{line:studio.id,scheduleId:'shared',route:'voicemail'},
  {line:desk.id,scheduleId:'',route:'ring-first',target:'3101',fallback:'agent',ringSeconds:15}]};
const route = (id:string,at:string)=>previewLocal(readSchedule(JSON.stringify(plan)),id,'2027-03-01T'+at,'UTC').ordinary;
assert.equal(route(desk.id,'09:00'),'agent');
assert.equal(route(studio.id,'09:00'),'voicemail');
assert.equal(route(desk.id,'13:00'),'ring-first');
plan.schedules[0].periods[0].start = '10:00';
assert.equal(route(desk.id,'09:00'),'ring-first');
assert.equal(route(studio.id,'09:00'),'default');
assert.throws(()=>readSchedule(JSON.stringify({...plan,schedules:[]})),/still uses/);
assert.throws(()=>readSchedule(JSON.stringify({...plan,rules:[...plan.rules,plan.rules[0]]})),/already/);
assert.throws(()=>saveSettings({HANDOFF_TARGET:'3200'}),/phone/);
assert.throws(()=>saveSettings({SCREENED_RING_EXTENSION:'3200'}),/phone/);
assert.throws(()=>saveSettings({INBOUND_SCHEDULE:JSON.stringify({...plan,rules:[{...plan.rules[2],target:'3999'}]})}),/phone/);
assert.throws(()=>saveSettings({MCP_ANDROID_ENABLED:'true'}),/Gateways/);
const savedPlan = JSON.stringify(plan);
view = saveSettings({INBOUND_SCHEDULE:savedPlan});
assert.equal(view.plan.rules.length,3);
assert.equal(database().prepare("SELECT count(*) AS n FROM incoming_rules WHERE state='draft' AND schedule_id='shared'").get()?.n,2);
assert.equal(database().prepare("SELECT count(*) AS n FROM schedule_periods WHERE state='draft' AND schedule_id='shared'").get()?.n,2);
assert.throws(()=>saveSettings({INBOUND_SCHEDULE:'[]'},'[]'),/Another edit/);
assert.equal(activatePreferences().preferences,false);
assert.equal(config.inboundSchedule.length,0);
assert.equal(previewConfig().inboundSchedule.length,5);
assert.throws(()=>update('extensions',{},mobile,true),/used/);
assert.throws(()=>update('gateways',{},studio.id,true),/rules/);
assert.match(apply(),/PBX/);
assert.doesNotMatch(fs.readFileSync(file,'utf8'),/synthetic-hook|synthetic-phone|INBOUND_SCHEDULE/);
assert.doesNotMatch(JSON.stringify(database().prepare('SELECT * FROM documents').all()),/synthetic-/);
closeStore();
Object.assign(process.env,readEnv(file));
database();
view = settingsView();
assert(!view.system.pending && !view.restart && realWorldEnabled());
assert.equal(view.system.gateways[0].setupAddress,'192.0.2.22');
assert.equal(view.system.gateways[0].ataIp,'192.0.2.23');
assert.equal(view.system.gateways[0].nationalPrefix,'');
assert.equal(config.handoffTarget,'');
assert.equal(config.callerIdNum,'3200');
assert.equal(config.inboundSchedule.length,5);
assert.equal(database().prepare("SELECT count(*) AS n FROM incoming_rules WHERE state='active' AND schedule_id='shared'").get()?.n,2);
assert.throws(()=>saveSettings({HANDOFF_TARGET:'3999'}),/phone/);
update('extensions',{...account,number:'1002',name:'New phone'});
view = saveSettings({HANDOFF_TARGET:'1002',INBOUND_SCHEDULE:JSON.stringify({...plan,rules:[{...plan.rules[2],target:'1002'}]})},savedPlan);
assert.equal(previewConfig().handoffTarget,'1002');
assert.equal(activatePreferences().preferences,false);
assert.equal(config.handoffTarget,'');
assert.equal(config.inboundSchedule.length,5);
view = discardDeployment();
assert.equal(view.plan.rules.length,3);
assert.equal(previewConfig().handoffTarget,'');
assert.equal(webhookFor(desk.id)?.url,sink.url.replace('one','two'));
assert.equal(webhookFor()?.url,sink.url);
assert.equal(webhookFor(view.system.gateways[3].id),undefined);
assert.equal(voiceProvider().label,'xAI · Grok Voice');
assert.deepEqual(eligibleGateways('+14155550108',config).map(g=>g.id),[desk.id,business.id]);
assert.equal(eligibleGateways('+14445550108',config).length,0);
assert.equal(eligibleGateways('+33123456789',config).length,0);
assert.throws(()=>eligibleGateways('+19005550108',config),/premium/);
assert.throws(()=>eligibleGateways('+14155550108',{...config,realWorldDialling:false}),/disabled/);
render();
const sip = fs.readFileSync(path.join(out,'pjsip.conf'),'utf8');
const dial = fs.readFileSync(path.join(out,'extensions.conf'),'utf8');
assert(sip.includes('[3100]') && sip.includes('['+mobile+']') && !sip.includes('[1001]'));
assert(sip.includes('context=from-line-'+desk.id) && sip.includes('context=from-line-'+studio.id));
assert(dial.includes('exten => 3101,1,') && dial.includes('exten => 3200,1,') && !dial.includes('exten => 1006,'));
assert(dial.includes('@desk-gw,12,S(180)') && dial.includes('^(33|1444)'));
assert.match(dial,/Set\(NUM=011\$\{EXTEN\}\)/);
assert.match(dial.split('[from-line-'+studio.id+']')[1].split('\n[')[0],/TIMEOUT\(absolute\)=0/);
assert(!dial.includes('to-line-'+studio.id));
assert(dial.includes('to-line-'+business.id));
assert(dial.includes('Goto(to-line-'+desk.id+','));
assert(dial.includes('Set(SCREENED_TARGET=3100)'));
assert(dial.includes('Dial(Local/${SCREENED_TARGET}@from-internal,30)'));
assert(!dial.includes('@managed') && !dial.includes('@@') && !dial.includes('ANDROID_GW_ENABLED'));

// No call can leave the process. The mock only records local arguments.
const events:{endpoint:string;timeout:number}[] = [];
const actions:string[] = [];
const ari = Object.assign(new EventEmitter(),{
  connected:true, originate:async (p:{endpoint:string;timeout:number})=>{events.push(p);},
  endpoint:async()=>({state:'online',channel_ids:[]}),
  req:async()=>[{resource:mobile,state:'online',channel_ids:[]}],
  answer:async()=>{actions.push('answer');throw new Error('stop before audio');},
  hangup:async()=>{actions.push('hangup');},
  continueInDialplan:async (_id:string,ctx:string,value:string)=>{actions.push(ctx+' '+value);},
}) as unknown as Ari;
const deliveries:string[] = [];
const original = globalThis.fetch;
globalThis.fetch = async url=>{deliveries.push(String(url));return new Response('ok');};
const manager = new CallManager(ari);
try {
  const api = adminApi(manager,ari);
  const status = await api({action:'status'}) as {devices:{number:string;provider:string}[]};
  assert.equal(status.devices[0].number,'3101');
  assert.equal(status.devices[0].provider,'Siperb');
  const preview = await api({action:'schedule',line:personal.id,changes:{}}) as {screening:boolean; screenedTarget:string};
  assert(preview.screening && preview.screenedTarget === '3100');
  const destination = '+14155550111';
  const prices = await api({action:'rates',destination,changes:{ENABLE_REAL_WORLD_DIALLING:'false'}}) as {
    preview:boolean; selected:string; prices:Array<{id:string;allowed:boolean}>;
  };
  assert(prices.preview && prices.selected===desk.id);
  assert.equal(prices.prices.length,2);
  const blocked = await api({action:'rates',destination:'+14445550101',changes:{}}) as {selected?:string;reason:string};
  assert(!blocked.selected && blocked.reason.includes('blocks'));
  assert.equal(events.length,0);
  await assert.rejects(manager.makeCall({destination,objective:'Test'}),/confirm/);
  const first = await manager.makeCall({destination,confirm:true,objective:'Test',maxDurationSec:900});
  assert.equal(first.maxDurationSec,180);
  assert.equal(first.gateway,desk.id);
  assert.equal(first.carrierRate?.currency,'GBP');
  assert.equal(first.decision?.gatewayName,'Desk');
  assert.equal(first.decision?.recipientId,work.id);
  assert.equal(database().prepare("SELECT rate_micros FROM call_costs WHERE call_id=? AND kind='carrier'").get(first.id)?.rate_micros,20000);
  assert.equal(events[0].timeout,12);
  assert.equal(events[0].endpoint,'Local/'+destination.slice(1)+'@to-line-'+desk.id+'/n');
  await assert.rejects(manager.makeCall({destination,confirm:true,objective:'Test'}),/idle/);
  await manager.makeCall({destination:'3101',confirm:true,objective:'Test'});
  assert.equal(events[1].endpoint,'Local/3101@from-internal/n');
  assert.deepEqual(deliveries,[sink.url.replace('one','two'),sink.url]);
  const inbound = async (context:string,arg:string,caller = '3100')=>{
    ari.emit('event',{type:'StasisStart',channel:{id:'test',dialplan:{context},caller:{number:caller}},args:['inbound','unknown',arg,'agent']});
    await setImmediate();
    return actions.splice(0);
  };
  assert.deepEqual(await inbound('from-line-'+business.id,'internal'),['hangup']);
  assert.deepEqual(await inbound('from-line-g-00000000000000','internal'),['hangup']);
  assert.deepEqual(await inbound('from-line-'+studio.id,'internal'),['hangup']);
  assert.deepEqual(await inbound('from-line-'+personal.id,'internal'),['screened-ring s']);
  saveDocument('trusted',JSON.stringify([{number:destination,name:'Test'}]));
  config.inboundSchedule = readSchedule(JSON.stringify({schedules:[],rules:[
    {line:studio.id,scheduleId:'',route:'ring-first',target:'3101',fallback:'agent',ringSeconds:15},
  ]}));
  assert.deepEqual(await inbound('from-line-'+studio.id,'internal',destination),['scheduled-ring 3101*15*line-'+studio.id+'*agent']);
  const ring = database().prepare("SELECT call_id,target_name,target_number FROM call_legs WHERE kind='ring'").get();
  assert.equal(ring?.target_number,'3101');
  assert.equal(ring?.target_name,'Mobile');
  assert.equal((await inbound('scheduled-ring','line-'+studio.id,destination))[0],'answer');
  assert.equal([...manager.calls.values()].at(-1)?.rec.gateway,studio.id);
  assert.equal([...manager.calls.values()].at(-1)?.rec.id,ring?.call_id);
  assert.equal(database().prepare("SELECT state FROM call_legs WHERE call_id=? AND id='initial-ring'").get(ring?.call_id ?? '')?.state,'no_answer');
} finally {
  await manager.shutdown();
  globalThis.fetch = original;
  closeStore();
}
if (process.argv.includes('--load-pbx')) {
  execFileSync(script('test-managed-pbx.sh'),[out,mobile,desk.id,business.id,personal.id],{stdio:'inherit'});
}
console.log('PASS managed accounts, shared schedules, safe activation, gateway limits, caller screening and assistant selection');

const legacyRoot = testDataDir();
const legacyFile = path.join(legacyRoot,systemFile);
fs.closeSync(fs.openSync(legacyFile,'wx',0o600));
const { DatabaseSync } = await import('node:sqlite');
const { installSystem, readSystemApplyResult, stageSystem } = await import('../src/system-store.ts');
const { validateSystem } = await import('../src/phone-system.ts');
const firstVersion = validateSystem({
  serviceNumber:'4200', policy:{mode:'fixed',fixed:'',fallback:'',assistantId:'notify'},
  providers:[{id:'provider',name:'Provider',kind:'sip',host:'example.invalid',ip:'192.0.2.12',port:5061},
    {id:'old-provider',name:'Old provider',kind:'sip',host:'example.invalid',ip:'192.0.2.13',port:5061}],
  extensions:[{id:'desk',name:'Desk',number:'4201',providerId:'provider',username:'desk-test',
    password:'synthetic-first',owner:false,callable:false,localOnly:false}],
  assistants:[{id:'notify',name:'Notifications',kind:'webhook',url:'https://example.invalid/private-path',
    auth:'bearer',secret:'synthetic-token',transcript:false,events:['call_ended'],timeoutSeconds:5}],
  gateways:[{...common,kind:'landline',id:'phone-line',name:'Desk line',endpoint:'desk-line',username:'desk-line',
    assistantId:'notify',screening:'4201'}],
});
const pendingVersion = structuredClone(firstVersion);
pendingVersion.extensions[0].name = 'Side desk';
pendingVersion.providers.pop();
const legacy = new DatabaseSync(legacyFile);
legacy.exec("CREATE TABLE profiles (slot TEXT PRIMARY KEY, revision TEXT, base TEXT, data TEXT) STRICT");
const insert = legacy.prepare('INSERT INTO profiles VALUES (?,?,?,?)');
insert.run('installed','first','older',JSON.stringify(firstVersion));
insert.run('draft','second','first',JSON.stringify(pendingVersion));
legacy.close();
const before = fs.readFileSync(legacyFile);
assert.equal(readSystem(legacyRoot,'first')?.base,'older');
assert.equal(readSystem(legacyRoot,'first',true)?.revision,'second');
assert.deepEqual(fs.readFileSync(legacyFile),before);
assert.throws(() => stageSystem(legacyRoot,'first','bad-revision',pendingVersion),/changed/);
assert.deepEqual(fs.readFileSync(legacyFile),before);
assert.equal(installSystem(legacyRoot,'first',next => next?.revision),'second');
const installed = validateSystem(readSystem(legacyRoot,'second')?.data);
assert.equal(installed.extensions[0].name,'Side desk');
assert.equal(installed.assistants[0].url,firstVersion.assistants[0].url);
const normalized = new DatabaseSync(legacyFile);
assert.equal(normalized.prepare('SELECT name FROM sqlite_schema WHERE name = ?').get('profiles'),undefined);
assert.deepEqual(normalized.prepare('PRAGMA foreign_key_check').all(),[]);
assert.doesNotMatch(JSON.stringify(normalized.prepare('SELECT * FROM agent_connections').all()),/synthetic-token|private-path/);
const replacement = structuredClone(installed);
replacement.extensions[0].number = '4202';
replacement.extensions[0].password = 'synthetic-replacement';
replacement.gateways[0].screening = '4202';
stageSystem(legacyRoot,'second','second',replacement);
const draft = readSystem(legacyRoot,'second',true)!;
assert.equal(validateSystem(draft.data).extensions[0].id,'desk');
assert.equal(normalized.prepare('SELECT extension_id FROM screening_overrides WHERE version_id = ?').get(draft.revision)?.extension_id,'desk');
assert(normalized.prepare("SELECT 1 FROM sip_providers WHERE version_id='first' AND id='old-provider'").get());
assert.throws(() => normalized.prepare('UPDATE extensions SET provider_id = ? WHERE version_id = ?').run('old-provider',draft.revision),/FOREIGN KEY/);
const eventSecret = normalized.prepare("SELECT id FROM credentials WHERE purpose='event-secret' AND retired_at IS NULL").get();
assert.throws(() => normalized.prepare('UPDATE extensions SET credential_ref = ? WHERE version_id = ?')
  .run(eventSecret?.id ?? '',draft.revision),/FOREIGN KEY/);
const missing = structuredClone(replacement);
missing.extensions[0].providerId = 'missing';
assert.throws(() => stageSystem(legacyRoot,'second',draft.revision,missing),/FOREIGN KEY/);
assert.equal(readSystem(legacyRoot,'second',true)?.revision,draft.revision);
assert.throws(() => installSystem(legacyRoot,'second',() => { throw new Error('Synthetic private failure detail'); }));
assert.equal(readSystem(legacyRoot,'second',true)?.revision,draft.revision);
const failedApply = readSystemApplyResult(legacyRoot,draft.revision);
assert.equal(failedApply?.state,'failed');
assert.equal(failedApply?.attempt,1);
assert.doesNotMatch(JSON.stringify(failedApply),/Synthetic private/);
installSystem(legacyRoot,'second',() => {});
assert.equal(readSystemApplyResult(legacyRoot)?.state,'succeeded');
assert.equal(readSystemApplyResult(legacyRoot)?.attempt,2);
assert.equal(normalized.prepare("SELECT protected_value FROM credentials WHERE owner_id = 'desk' AND retired_at IS NOT NULL").get()?.protected_value,'');
normalized.exec('PRAGMA user_version = 999');
assert.throws(() => stageSystem(legacyRoot,draft.revision,draft.revision,replacement),/matching bridge version/);
assert.equal(normalized.prepare('PRAGMA user_version').get()?.user_version,999);
normalized.close();
console.log('PASS normalized phone settings, legacy upgrade, stable references and credential replacement');
