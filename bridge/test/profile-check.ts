import assert from 'node:assert/strict';
import { testDataDir } from './test-data.ts';

process.env = { DATA_DIR:testDataDir(), HOST_LAN_IP:'192.0.2.8' };
const { editProfile, saveEquipment, saveSettings, settingsView, previewConfig } = await import('../src/admin/settings.ts');
const { closeStore } = await import('../src/store.ts');
const { resolveSpeech, selectedProfile } = await import('../src/profiles.ts');
const { previewLocal } = await import('../src/schedules.ts');
let view = settingsView();
assert.equal(view.system.extensions.length+view.system.gateways.length+view.library.accounts.length,0);
const account = {name:'Test account',adapter:'xai',mode:'live',key:'synthetic-voice-key',minute:0.08,item:0.004};
view = editProfile({action:'saveProfile',collection:'accounts',values:account});
assert(!JSON.stringify(view).includes(account.key));
const providerId = view.library.accounts[0].id;
for (const voice of ['eve','ara']) {
  view = editProfile({action:'saveProfile',collection:'presets',values:{
    name:voice,providerId,model:'grok-voice-latest',voice,hint:'en',interrupt:true,delay:2.5,
    languageSettings:voice==='ara'?{inbound:'fr',outbound:'en',languages:['fr','en']}:null,
  }});
}
const presetId = view.library.presets[0].id;
for (const name of ['Desk','Studio']) {
  view = editProfile({action:'saveProfile',collection:'profiles',values:{
    name,presetId,agentId:'',recipientId:'',inbound:'en',outbound:'fr',languages:['en','fr'],
    shared:name==='Desk',enabled:true,disclosure:false,incomingText:'',outgoingText:'',
    greetings:[{id:'opening',direction:'inbound',language:'en',text:'Welcome to '+name}],
    standing:name+' guidance',operator:'',background:'',owner:'',answering:'',
  }});
}
const [desk,studio] = view.library.profiles;
assert.equal(resolveSpeech()?.profile.name,'Desk');
const speech = resolveSpeech(undefined,studio.id)!;
assert.equal(speech.xaiKey,account.key);
assert.equal(speech.profile.standing,'Studio guidance');
assert.equal(speech.voice,'ara');
assert.equal(speech.languages.defaults.inbound,'fr');
assert.equal(speech.greetings[0].text,'Welcome to Studio');
assert.throws(()=>editProfile({action:'saveProfile',collection:'presets',id:presetId,revision:1,remove:true}),/another voice/);
const add = (collection:'gateways'|'extensions',values:Record<string,unknown>,id?:string)=>{
  view = saveEquipment({action:'saveEquipment',collection,revision:view.system.revision,id,values});
};
add('extensions',{name:'Reception',number:'3301',providerId:'',username:'',password:'synthetic-phone',owner:false,
  callable:false,localOnly:false,dialAssistant:false,dialExternal:false});
for (const name of ['desk','studio']) add('gateways',{name,kind:'android',username:name+'-gateway',
  password:'synthetic-gateway',incoming:true,outgoing:false,callback:'',allow:[],block:[],denied:[],dialFormat:'e164',
  rates:'',assistantId:'',profileId:studio.id,limits:{defaultSeconds:120,maxSeconds:300,simultaneous:1,ringSeconds:25}});
const [a,b] = view.system.gateways;
add('gateways',{setupConfirmed:true},a.id);
assert(view.system.gateways[0].setupConfirmed);
const plan = {schedules:[{id:'hours',name:'Office hours',periods:[{days:[1],start:'09:00',end:'17:00'}]}],
  rules:[{line:a.id,route:'agent',scheduleId:'hours',profileId:desk.id},
    {line:b.id,route:'direct',target:'3301',scheduleId:'hours'}]};
view = saveSettings({INBOUND_SCHEDULE:JSON.stringify(plan),HANDOFF_TARGET:'3301'});
add('extensions',{number:'3302'},view.system.extensions[0].id);
assert.equal(previewConfig().handoffTarget,'3302');
assert.equal(view.plan.rules[1].target,'3302');
assert(view.system.gateways[0].setupConfirmed);
add('gateways',{password:'synthetic-new-password'},a.id);
assert(!view.system.gateways[0].setupConfirmed);
closeStore();
const draft = previewConfig();
assert.equal(draft.system?.gateways[0].id,a.id);
assert.equal(selectedProfile(draft.system,a.id)?.name,'Studio');
const during = previewLocal(draft.inboundSchedule,a.id,'2027-03-01T12:00','UTC');
assert.equal(selectedProfile(draft.system,a.id,during.rule?.profileId)?.name,'Desk');
assert.equal(resolveSpeech()?.profile.standing,'Desk guidance');
assert.equal(resolveSpeech(undefined,studio.id)?.profile.standing,'Studio guidance');
assert.throws(()=>saveSettings({OWNER_NAME:'Test'},undefined,{OWNER_NAME:'Stale'}),/changed/);
assert(!JSON.stringify(settingsView()).includes('synthetic-'));
closeStore();
console.log('PASS persisted voice accounts, profile isolation, route selection, renumbering and device confirmation');
