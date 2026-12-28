// Exercise the same browser templates and labels served by the dashboard without a DOM dependency.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { testDataDir } from './test-data.ts';
import { names, sections, lineSections, friendlyError } from '../src/admin/labels.js';
import { settingsPage, entry } from '../src/admin/settings.js';
import { calendarPage, scheduleText } from '../src/admin/calendar.js';
import { durationOptions, lengthText } from '../src/admin/controls.js';
import { routing, routeName } from '../src/admin/routing.js';
import { questionTimeout } from '../src/admin/clients.js';
import { equipmentData, extensionSetup } from '../src/admin/equipment.js';
import { storagePanel } from '../src/admin/manager.js';
import { deviceStatus, reachable } from '../src/admin/pbx.js';
import { androidOverview, updateAndroidGateway } from '../src/admin/android-gateway.js';
import { callTable, tasks, voicemailList } from '../src/admin/directory.js';

const dir = testDataDir();
process.env = {
  DATA_DIR: dir, PROMPT_FILE: join(dir,'base.md'), TRUSTED_CALLERS_FILE: join(dir,'trusted.json'),
  OPERATOR_RULES_FILE: join(dir,'rules.md'), AGENT_NAME: 'Test & "Voice"', OWNER_TIMEZONE: 'Asia/Dubai',
  DASHBOARD_PASSWORD: 'synthetic-admin-password', MCP_ANDROID_RATES: '1:0.05',
  ANDROID_GW_ENABLED:'true', ANDROID_GW_PASSWORD:'synthetic-gateway', SIP_1005_PASSWORD:'synthetic-phone',
  INBOUND_SCHEDULE:JSON.stringify([{line:'android',name:'Desk & lobby',days:[1,2,3,4,5],route:'direct',target:'1005'}]),
};
const { settingsView, saveEquipment } = await import('../src/admin/settings.ts');
const { closeStore } = await import('../src/store.ts');
const settings = settingsView();
const pages = Object.fromEntries(Object.keys({...sections,...lineSections})
  .map(id => [id,String(settingsPage(settings,id))]));
const all = Object.values(pages).join('');
const controls = [...all.matchAll(/data-key="([^"]+)"/g)].map(match => match[1]);
// The remaining environment fields belong to the host, the schedule library,
// a composite language control or an independent equipment editor.
const separate = /^(?:DASHBOARD_PASSWORD|MCP_TOKEN|OPERATOR_QUESTION_TIMEOUT_SECONDS|COMPOSE_PROJECT_NAME|VOICE_LANGUAGE_POLICY|INBOUND_SCHEDULE|E2E_ISOLATED|AI_CALLER_ID_NUM|ALLOWED_EXTENSIONS|CALL_WEBHOOK_(?:URL|SECRET|AUTH)|CALL_ENDED_WEBHOOK|GW_DIAL_FORMAT|SIP_.*|SIPERB_.*|ANDROID_GW_.*|HT813_GW_.*|MCP_(?:ANDROID|LANDLINE)_.*|MCP_GATEWAY(?:_.*)?)$/;
assert.deepEqual(controls.sort(),settings.fields.map(f=>f.key).filter(k=>!separate.test(k)).sort());
for (const { key } of settings.fields) {
  assert.ok(names[key] && !names[key].includes('_'), key);
  assert.ok(!friendlyError('Invalid ' + key).includes(key), key);
}
assert.doesNotMatch(all,/synthetic-|Grok AI|>undefined<|>\[\]<|Installation name in Docker|Default ·| \(ms\)|the owner/);
assert.match(pages.profiles,/Test &amp; &quot;Voice&quot;/);
assert.match(pages.phones,/Phone server\/PBX/);
assert.match(pages.phones,/value="asterisk"[^>]*>Asterisk/);
assert.match(pages.voicemail,/Enable voicemail/);
assert.match(pages.voicemail,/Voicemail extension.*name="VOICEMAIL_EXTENSION".*placeholder="Not assigned"/s);
assert.match(pages.transfer,/Only you hear the tone/);
assert.match(pages.safeguards,/No limit/);
assert.match(pages.identity,/<select name="OWNER_TIMEZONE">/);
assert.match(pages.identity,/Reset to UTC/);
assert.match(pages.identity,/United Arab Emirates \(\+971\)/);
assert.match(pages.dashboard,/role="switch" name="DASHBOARD_LAN_ENABLED"/);
assert.match(pages.dashboard,/name="DASHBOARD_DATE_FORMAT"/);
assert.match(pages.transfer,/<select multiple name="HANDOFF_ALLOWED_MODES"/);
assert.match(pages.transfer,/Brief me first/);
assert.match(pages.profiles,/Custom voice ID/);
assert.match(pages.profiles,/value="eve"\s+selected>Eve/);
assert.equal((pages.profiles.match(/>Akan<\/option>/g) || []).length,4);
assert.match(pages.profiles,/<select multiple name="VOICE_LANGUAGES"/);
assert.match(pages.safeguards,/5 minutes/);
assert.match(pages.gateways,/Add gateway/);
assert.match(pages.gateways,/data-do="androidSetup" data-id="android">Android app/);
assert.match(pages.extensions,/Owner phone[\s\S]+1005/);
assert.match(pages.providers,/Add SIP provider/);
assert.match(pages.assistants,/Add agent connection/);
const agentForm = {dataset:{kind:'assistants'}};
const fields = new FormData();
fields.set('name','Test agent');
fields.set('kind','openclaw');
assert.deepEqual(equipmentData(agentForm,settings.system,fields).values.events,[]);
fields.set('webhook','on');
fields.set('primary','on');
fields.set('auth','hmac');
fields.set('url','https://example.invalid/events');
fields.set('secret','synthetic-hook');
fields.set('timeoutSeconds','3');
fields.set('transcript','on');
fields.append('events','call_started');
fields.append('events','call_ended');
const saved = saveEquipment({action:'saveEquipment',...equipmentData(agentForm,settings.system,fields)}).system;
const agent = saved.assistants.find(a=>a.name==='Test agent');
assert.deepEqual(agent.events,['call_started','call_ended']);
assert.equal(saved.policy.assistantId,agent.id);
assert.equal(agent.transcript,true);
assert.equal(agent.timeoutSeconds,3);
assert.doesNotMatch(pages.profiles,/Add assistant|Answers unassigned calls|Edit name|Shared instructions/);
assert.match(pages.profiles,/Assistant name.*Voice &amp; languages.*Greetings.*AI disclosure.*Instructions.*Save changes/s);
assert.equal((pages.profiles.match(/Save changes/g)||[]).length,1);
const old = {...settings,library:{...settings.library,profiles:[{id:'old',name:'Archived test',enabled:true,shared:false}]}};
assert.doesNotMatch(String(settingsPage(old,'profiles')),/Archived test|Add assistant/);
const active = {...old,library:{...old.library,profiles:[...old.library.profiles,
  {name:'Reception',id:'current',shared:true,enabled:true,languages:[],greetings:[],inbound:'en',outbound:'en'}]}};
const primary = String(settingsPage(active,'profiles'));
assert.match(primary,/Reception.*Voice &amp; languages.*Greetings.*AI disclosure.*Instructions.*Save changes/s);
assert.doesNotMatch(primary,/Archived test|Add assistant|Use when no assistant/);
const draft = {...settings,restart:true,apply:true,fields:settings.fields.map(f=>({
  ...f,pending:['AGENT_NAME','HANDOFF_TARGET','INBOUND_SCHEDULE','XAI_API_KEY','HOME_COUNTRY_CODE','GROK_MODE'].includes(f.key),
  value:({HANDOFF_TARGET:'1005',HOME_COUNTRY_CODE:'971',GROK_MODE:'live',XAI_API_KEY:'synthetic-key'})[f.key] ?? f.value,
  configured:true,
})),system:{...settings.system,pending:true,changes:[{collection:'extensions',id:settings.system.extensions[0].id,keys:['password']}]}};
const desktop = {...draft, pbx:{available:true,mode:'managed',managerConnected:true,connected:true,
  managerState:'running',address:'192.0.2.19'},mcpUrl:'http://127.0.0.1:17990/mcp'};
const phone = desktop.system.extensions[0];
const setup = String(extensionSetup(desktop,phone));
assert.match(setup,/Username.*1005.*Authentication ID.*1005.*192\.0\.2\.19.*5060.*UDP.*Review and apply/s);
assert.doesNotMatch(setup,/synthetic-phone|TLS/);
assert.match(pages.extensions,/Connection details/);
const pbxPage = String(settingsPage({...desktop,system:settings.system},'phones','',
  {devices:[{extensionId:phone.id,state:'online'}]}));
assert.ok(pbxPage.includes('data-id="extensions:'+phone.id+':setup"'));
assert.match(pbxPage,/Reachable/);
assert.doesNotMatch(pbxPage+String(settingsPage(desktop,'extensions')),/Sync extensions/);
const outside = {...settings,pbx:{...desktop.pbx,mode:'external'},system:{...settings.system,
  extensions:[{id:'pbx-3210',number:'3210',name:'Extension 3210',external:true}]}};
for (const section of ['extensions','phones']) {
  const panel = String(settingsPage(outside,section));
  assert.match(panel,/Sync extensions/);
  assert.match(panel,/Managed in Asterisk/);
  assert.doesNotMatch(panel,/extensions:pbx-3210|Connection details/);
}
assert.match(String(settingsPage(outside,'transfer')),/value="3210".*Extension 3210/);
assert.match(String(deviceStatus({state:'offline'})),/signal lost.*Unreachable/);
const calling = {state:'offline',channels:1};
assert.ok(reachable(calling));
assert.match(String(deviceStatus(calling)),/signal ".*In use/);
assert.match(String(deviceStatus(calling,'Unknown')),/signal lost.*Unknown/);
const clientsPage = String(settingsPage(desktop,'clients'));
assert.ok(clientsPage.includes(desktop.mcpUrl));
assert.doesNotMatch(clientsPage,/MCP_LISTEN_(HOST|PORT)/);
const gatewayNodes = new Map();
const gatewayPanel = {dataset:{id:'android'},querySelector(key) {
  if (!gatewayNodes.has(key)) gatewayNodes.set(key,{dataset:{},removeAttribute(){ delete this.dataset.requestId; },
    querySelector(){ return null; },replaceChildren() { this.innerHTML = ''; }});
  return gatewayNodes.get(key);
}};
const gatewayPairing = gatewayPanel.querySelector('[data-android-pairing]');
updateAndroidGateway(gatewayPanel,{ready:true,pairing:{
  endpoint:'https://192.168.10.9:8791',key:'fixture-manual-key',expiresAt:Date.now()+300_000,size:41,path:'M4 4h1v1h-1z',
}});
assert.match(gatewayPairing.innerHTML,/<svg[\s\S]+Enter the code manually[\s\S]+fixture-manual-key/);
updateAndroidGateway(gatewayPanel,{ready:true,paired:true,online:true,localSetup:{
  requestId:'fixture',expiresAt:Date.now()+90000,portFound:true,submitted:false,
}});
assert.match(gatewayPanel.querySelector('[data-android-access]').innerHTML,/Android pairing code[\s\S]+Pair on phone/);
updateAndroidGateway(gatewayPanel,{ready:true,paired:true,online:true,model:'Fixture <Phone>',incoming:true,outgoing:false,
  health:{version:'1.0',battery:80,charging:true,registered:true,privileged:true,cellular:true,callState:'idle'}});
assert.equal(gatewayPairing.innerHTML,'');
assert.equal(gatewayPanel.querySelector('[name=incoming]').checked,true);
assert.equal(gatewayPanel.querySelector('[name=outgoing]').checked,false);
assert.match(gatewayPanel.querySelector('[data-android-health]').innerHTML,/Fixture &lt;Phone&gt;[\s\S]+Call access/);
const line = {id:'android',name:'Desk',incoming:true,outgoing:true};
const paired = {online:true,paired:true,incoming:true,outgoing:false};
const missing = {...paired,health:{cellular:false,mobile:{state:'absent'}}};
const noSim = String(androidOverview(line,missing,false));
assert.match(noSim,/Android app online.*No SIM detected.*Incoming only/s);
assert.doesNotMatch(noSim,/Unreachable|Ready for calls/i);
const connected = {...paired,health:{cellular:true,privileged:true,registered:true,
  mobile:{state:'ready',carrier:'Test & Co',network:'4G LTE',level:3,dbm:-94,roaming:true}}};
assert.match(String(androidOverview(line,connected,true)),/Signal strength 3 of 4.*Test &amp; Co · 4G LTE · -94 dBm · Roaming.*Ready for calls/s);
assert.doesNotMatch(String(androidOverview(line,{...connected,online:false},true)),/4G LTE|dBm|Ready for calls/);
updateAndroidGateway(gatewayPanel,connected);
assert.match(gatewayPanel.querySelector('[data-android-health]').innerHTML,/Test &amp; Co.*4G LTE.*-94 dBm.*Roaming.*Yes/s);
const storage = String(storagePanel({connected:true,pbx:{state:'running'},storage:{measured:false,
  unmeasured:['previous'],images:123000000,phone:400000000,previous:0,data:0,history:0,logs:2000,obsolete:0,temporary:0,checkedAt:new Date().toISOString()}}));
assert.match(storage,/123 MB.*400 MB.*Previous versions.*Unavailable.*Container logs.*2 KB/s);
assert.equal(storage.match(/Unavailable/g)?.length,1);
const review = String(settingsPage(draft,'phones')).split('Review changes')[1];
assert.match(review,/Assistant name.*Test &amp; &quot;Voice&quot;.*Ring this phone.*Owner phone · 1005/s);
assert.match(review,/Desk &amp; lobby.*Ring Owner phone/s);
assert.match(review,/United Arab Emirates .*971/);
assert.match(review,/Live voice/);
assert.match(review,/Extension updated.*Password updated/s);
assert.doesNotMatch(review,/synthetic|profileId|scheduleId|Phones &amp; connections/);
assert.match(pages.accounts,/Add account/);
assert.match(pages.dashboard,/Change password/);
assert.doesNotMatch(pages.assistants,/Add client/);
const agentSettings = {...settings,serviceLimits:{questionSeconds:60},agentLimits:{'test-agent':{questionSeconds:15}},
  clients:[{id:'client',agentId:'test-agent',name:'Desk',scopes:['read','control']}],
  scopeOptions:{read:'Read call history',control:'Control active calls'},system:{...settings.system,assistants:[
  {id:'test-agent',name:'Test agent',kind:'openclaw',hasAddress:false},
]}};
const agents = String(settingsPage(agentSettings,'assistants'));
assert.match(agents,/Test agent.+Webhook off.+MCP access.+Issue token.+Service limits/s);
assert.match(agents,/<ul class="token-permissions"><li>Read call history<\/li><li>Control active calls<\/li><\/ul>/);
assert.match(agents,/Time to answer a question<strong>15 seconds/);
assert.doesNotMatch(pages.clients,/Time to answer a question|OPERATOR_QUESTION_TIMEOUT/);
assert.match(String(questionTimeout(17,60)),/1 minute \(default\).*5 seconds.*15 seconds.*selected>17 seconds.*45 seconds/s);
assert.match(String(entry('VOICE_GREETINGS')),/Opening line/);
assert.match(String(settingsPage(settings,'phones','container')),/<details class="advanced" open>/);
assert.equal(lengthText(90),'1 minute 30 seconds');
assert.equal(durationOptions(135,true).find(([v])=>v==='135')[1],'2 minutes 15 seconds');
assert.equal(scheduleText(settings.plan.schedules[0]),'Mon–Fri · All day');
assert.match(String(calendarPage(settings)),/Desk &amp; lobby[\s\S]+Used by Android/);
assert.match(String(routing(settings,'inbound')),/Ring Owner phone \(1005\)/);
assert.match(String(routing(settings,'outbound')),/Rates &amp; restrictions/);
assert.doesNotMatch(String(routing(settings,'inbound')),/Higher priority wins/);
for (const [mode,label] of [['fixed','Always use one gateway'],['any','Any free gateway'],['auto','Lowest available price']]) {
  const outgoing = { ...settings,system:{...settings.system,policy:{...settings.system.policy,mode}} };
  assert.ok(String(routing(outgoing,'outbound')).includes(`<strong>${label}</strong>`));
}
const route = { ordinary:'ring-first', callback:'agent', agent:'Mira', screening:true,
  rule:{ target:'1005', ringSeconds:15, fallback:'voicemail' }, phones:{1005:'My desk'} };
assert.equal(routeName(route),'Ring My desk for 15 seconds → Voicemail');
assert.equal(routeName(route,'unknown'),'Ring My desk for 15 seconds → Busy signal');
assert.equal(routeName(route,'expected'),'Mira answers');
assert.equal(routeName({...route,screening:false,unknownAction:'voicemail'},'unknown'),'Ring My desk for 15 seconds → Voicemail');
assert.equal(routeName({...route,screening:false,unknownAction:'voicemail',voicemailEnabled:false},'unknown'),'Ring My desk for 15 seconds → Busy signal');
assert.equal(routeName({...route,ordinary:'default',screening:false,unknownAction:'agent'},'unknown'),'Mira answers');
assert.equal(routeName({...route,ordinary:'voicemail',voicemailEnabled:false}),'Busy signal');
const table = String(callTable([{ id:'synthetic', status:'completed', direction:'outbound',
  name:'<em>Example</em>', number:'1001', createdAt:new Date().toISOString() }]));
assert.match(table,/&lt;em&gt;Example&lt;\/em&gt;/);
assert.match(table,/Outgoing/);
assert.match(table,/Add contact/);
const mailbox = String(callTable(['received','empty'].map(voicemailState => ({
  id:voicemailState, status:'completed', direction:'inbound', voicemailState, number:'1003', createdAt:new Date().toISOString()
}))));
assert.match(mailbox,/Voicemail.*Message saved.*Voicemail.*No transcript/s);
const voicemailRow = {id:'vm', createdAt:new Date().toISOString(), name:'Caller', preview:'<private> & message'};
const unread = voicemailList([voicemailRow],{mailbox:'all'}).join('');
assert.match(unread,/unread-dot.*&lt;private&gt; &amp; message.*data-do="markRead"/s);
const seen = voicemailList([{...voicemailRow, voicemailReadAt:'today'}],{mailbox:'all'}).join('');
assert.doesNotMatch(seen,/unread-dot/);
assert.match(seen,/data-do="markUnread"/);
const past = String(tasks([{id:'past',status:'completed',name:'Sample',objective:'Delivery & <pickup>',last_inbound:Date.now()}]));
assert.match(past,/Delivery &amp; &lt;pickup&gt;.*Called /s);
assert.doesNotMatch(past,/Deadline/);
assert.match(String(tasks([{id:'1', number:'1005', status:'open', expires_at:Date.now()+60000}])),/Until /);
closeStore();
console.log('PASS dashboard controls, field coverage, escaped caller names, routing labels and defaults');
