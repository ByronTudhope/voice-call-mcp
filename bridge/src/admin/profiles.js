import { $, html, button, link, input, select, modal, empty, values, textArea, human, icon } from './view.js';
import { multi, switchRow } from './controls.js';

const titles = {accounts:'Voice providers',presets:'Voice presets',profiles:'Assistant settings'};
const singular = {accounts:'account',presets:'preset',profiles:'assistant'};
const glyphs = {accounts:'link',presets:'activity',profiles:'contacts'};
const get = (settings,key) => settings.fields.find(f=>f.key===key)?.value;
const byId = (rows,id) => rows.find(r=>r.id===id);
const choices = rows => rows.map(r=>[r.id,r.name]);
const lang = new Intl.DisplayNames('en',{type:'language'});
const first = (items,emptyLabel) => [['',emptyLabel],...choices(items)];

export function assistantName(settings,lineId,rule) {
  const available = settings.library?.profiles || [];
  const line = byId(settings.system.gateways,lineId);
  return byId(available,rule?.profileId || line?.profileId)?.name || available.find(r=>r.shared)?.name || get(settings,'AGENT_NAME');
}

function dependencies(settings,collection,id) {
  const {profiles,presets} = settings.library;
  if (collection==='accounts') return presets.filter(p=>p.providerId===id).map(p=>p.name);
  if (collection==='presets') return profiles.filter(p=>p.presetId===id).map(p=>p.name);
  return [...settings.system.gateways.filter(g=>g.profileId===id).map(g=>g.name),
    ...settings.plan.rules.filter(r=>r.profileId===id).map(r=>byId(settings.plan.schedules,r.scheduleId)?.name || 'All calls')];
}

function summary(settings,collection,r) {
  const {presets,accounts} = settings.library;
  if (collection==='accounts') return [settings.voiceProviders.find(v=>v.id===r.adapter)?.name,r.mode==='live'?'Live':'Test'].join(' · ');
  if (collection==='presets') return [human(r.voice),byId(accounts,r.providerId)?.name].join(' · ');
  return [byId(presets,r.presetId)?.name || human(get(settings,'GROK_VOICE')),lang.of(r.inbound),r.enabled ? r.shared?'Shared assistant':'':'Off'].filter(Boolean).join(' · ');
}

export function libraryPanel(settings,collection) {
  if (!settings.library) return empty('The server is updating. Reopen Settings in a moment.');
  const rows = settings.library[collection];
  const blocked = collection==='presets' && !settings.library.accounts.length;
  const guide = {
    accounts:'Connect a voice service, then create a preset for each voice you want to use.',
    presets:'Save a voice and speaking style once, then use it across assistants.',
    profiles:'Choose who answers each line. Each assistant has its own voice, instructions and greetings.',
  };
  const active = settings.library.profiles.find(r=>r.shared);
  const shared = get(settings,'AGENT_NAME');
  const service = settings.voiceProviders.find(v=>v.id===get(settings,'VOICE_PROVIDER'))?.name;
  const voice = r=>html`<div class="line preset-row"><span>${link(r.name,'library','presets:'+r.id)}
    <small>${human(r.voice)} · ${r.languageSettings ? [r.languageSettings.inbound,r.languageSettings.outbound].map(v=>lang.of(v)).join(' / '):'Assistant languages'}</small></span>
    ${button('Edit voice','library','presets:'+r.id)}</div>`;
  return html`<section class="panel"><div class="panelhead"><h2>${titles[collection]}</h2>
    ${blocked?button('Add account','library','accounts','primary','add'):button('Add '+singular[collection],'library',collection,'primary','add')}</div>
    ${collection==='accounts' ? html`<div class="line"><div><strong>${service}</strong>
        <small>Shared voice · ${get(settings,'GROK_MODE')==='live'?'Live':'Test'}</small></div>
        ${button('Edit account','section','provider')}</div>
        <div class="line preset-row"><div>${link('Voice & languages','section','voice')}
          <small>${human(get(settings,'GROK_VOICE'))}</small></div>${button('Edit voice','section','voice')}</div>`:''}
    ${collection==='profiles' ? html`<div class="line"><div><strong>${shared}</strong>
      <small>${active?'Shared instructions':'Answers unassigned calls'}</small></div>
      <div class="row wrap">${link('Instructions','profileInstructions','')}${button('Edit name','section','assistant')}</div></div>
      <div class="foot row wrap">${link('Greetings','section','greetings')}${link('AI disclosure','section','disclosure')}${link('Voice providers','section','accounts')}</div>` : ''}
    ${!rows.length && collection==='presets' ? empty(guide[collection]) : rows.map(r=>{
      const used = dependencies(settings,collection,r.id);
      return html`<div class="line equipment-row"><div class="row"><span class="phone-icon">${icon(glyphs[collection])}</span>
        <div>${link(r.name,'library',collection+':'+r.id)}<small>${summary(settings,collection,r)}</small>
        ${used.length && collection!=='accounts'?html`<small>Used by ${used.join(', ')}</small>`:''}</div></div>
        <div class="row wrap">${collection==='profiles'?link('Instructions','profileInstructions',r.id):''}
          ${collection==='accounts'?link('Add voice','library','presets::'+r.id):''}
          ${button('Edit','library',collection+':'+r.id)}</div></div>
        ${collection==='accounts'?settings.library.presets.filter(p=>p.providerId===r.id).map(voice):''}`;
    })}
    ${collection==='profiles'?html`<div class="foot">${link('Assign to a line','page','routing')}</div>`:''}
  </section>`;
}

function accountFields(settings,r) {
  return html`${input('Account name','name',r.name,'text',true)}
    ${select('Service','adapter',choices(settings.voiceProviders),r.adapter)}
    ${select('Connection','mode',[['mock','Test'],['live','Live']],r.mode)}
    <label>API key<input type="password" name="key" autocomplete="new-password" placeholder="${r.hasKey?'Saved · type to replace':'Required for live calls'}"></label>
    <details><summary>Cost estimates</summary><div class="fields">
      <label>USD per minute<input type="number" step="0.000001" min="0" name="minute" value="${r.minute??0.08}" required></label>
      <label>USD per text item<input type="number" step="0.000001" min="0" name="item" value="${r.item??0.004}" required></label>
    </div></details>`;
}

function presetFields(settings,r,languages) {
  const voices = settings.voiceProviders.flatMap(a=>a.voices.map(v=>[v,human(v)]));
  return html`${input('Preset name','name',r.name,'text',true)}
    ${select('Voice account','providerId',choices(settings.library.accounts),r.providerId)}
    ${select('Voice','voice',voices,r.voice||'eve')}
    ${switchRow('Set languages for this voice','setLanguages',r.languageSettings!=null || !r.id,
      'When off, each assistant uses its own language settings.')}
    <div class="stack compact" id="presetLanguages" ${!r.languageSettings && r.id?'hidden':''}>
      <div class="fields">${select('Incoming calls','inbound',languages,r.languageSettings?.inbound || get(settings,'INBOUND_VOICE_LANGUAGE'))}
        ${select('Outgoing calls','outbound',languages,r.languageSettings?.outbound || get(settings,'OUTBOUND_VOICE_LANGUAGE'))}</div>
      <label>Conversation languages${multi('languages',languages,r.languageSettings?.languages||[],'Any language','Conversation languages')}</label>
    </div>
    <details><summary>Advanced</summary><div class="stack compact">
    ${input('Model','model',r.model||'grok-voice-latest','text',true)}
    ${select('Speech recognition language','hint',languages,r.hint||'en')}
    ${switchRow('Stop speaking when interrupted','interrupt',r.interrupt)}
    <label>Outgoing greeting delay (seconds)<input type="number" name="delay" min="0" max="120" step="0.01" value="${r.delay??2.5}" required></label>
    <small>On outgoing calls the assistant waits for the person to say hello, then speaks. If they stay silent, it speaks after this delay.</small>
    </div></details>`;
}
export function openingRow(languages,g={}) {
  return html`<div class="entry opening"><div class="stack compact">
    <div class="fields">${input('Greeting name','id',g.id,'text',true)}
    ${select('For','direction',[['inbound','Incoming calls'],['outbound','Outgoing calls']],g.direction)}</div>
    ${select('Language','language',languages,g.language||'en')}
    ${input('When to use it (optional)','when',g.when)}
    ${textArea('Opening line','text',g.text,2)}</div>
    ${button('','removeOpening','','icon','close')}</div>`;
}
function profileFields(settings,r,languages) {
  const agents = settings.system.assistants;
  const presetNames = settings.library.presets.map(p=>[p.id,p.name,byId(settings.library.accounts,p.providerId)?.name]);
  return html`${input('Name callers hear','name',r.name,'text',true)}
    ${select('Voice preset','presetId',[['','Shared voice · '+human(get(settings,'GROK_VOICE'))],...presetNames],r.presetId)}
    <small id="languageSource" hidden>Languages are set in Voice providers for this voice.</small>
    ${switchRow('Available for calls','enabled',r.enabled??true)}
    ${switchRow('Use when no assistant is selected','shared',r.shared)}
    <details id="assistantLanguages"><summary>Languages</summary><div class="stack compact"><div class="fields">
      ${select('When answering','inbound',languages,r.inbound||get(settings,'INBOUND_VOICE_LANGUAGE'))}
      ${select('When calling','outbound',languages,r.outbound||get(settings,'OUTBOUND_VOICE_LANGUAGE'))}</div>
      <label>Conversation languages${multi('languages',languages,r.languages||[],'Any language','Conversation languages')}</label></div>
    </details>
    <details><summary>Agent & notifications</summary><div class="stack compact">
      ${select('Who can place calls as this assistant','agentId',first(agents,'Any client with calling permission'),r.agentId)}
      ${select('Send call events to','recipientId',first(agents,'Use the shared recipient'),r.recipientId)}
      <small>A line’s own notification setting takes priority.</small>
    </div></details>
    <details><summary>Greetings</summary><div id="openings">${(r.greetings||[]).map(g=>openingRow(languages,g))}</div>
      ${button('Add greeting','addOpening','','link','add')}</details>
    <details><summary>AI disclosure</summary><div class="stack compact">
      ${switchRow('Announce AI and transcription','disclosure',r.disclosure??(get(settings,'DISCLOSURE_GREETING')==='true'))}
      ${textArea('When answering','incomingText',r.incomingText??get(settings,'INBOUND_DISCLOSURE_TEXT'))}
      ${textArea('When calling','outgoingText',r.outgoingText??get(settings,'DISCLOSURE_TEXT'))}
    </div></details>
    <details><summary>Instructions</summary><div class="stack compact">${instructionFields(r)}</div></details>`;
}
const purposes = [
  ['standing','Standing instructions'],['answering','When answering'],['background','Incoming call background'],
  ['operator','Operator replies'],['owner','Private background for calls to you'],
];
export function instructionFields(r) {
  return purposes.map(([key,label])=>textArea(label,key,r[key],3));
}
export function profileEditor(settings,token,languages) {
  const [collection,id,providerId] = token.split(':');
  const r = id ? byId(settings.library[collection],id) : {providerId};
  const used = id ? dependencies(settings,collection,id) : [];
  modal((id?'Edit ':'Add ')+singular[collection],html`<form class="stack" id="library" data-kind="${collection}" data-id="${id}">
    ${used.length?html`<p class="notice">Changes also affect ${used.join(', ')}.</p>`:''}
    ${{accounts:accountFields,presets:presetFields,profiles:profileFields}[collection](settings,r,languages)}
    <div class="buttons">${id?button('Delete','deleteProfile',token,'danger'):button('Cancel','close')}
    <button class="primary">${id?'Save changes':'Add '+singular[collection]}</button></div>
  </form>`);
  const form = $('#library');
  if (collection==='presets') form.elements.setLanguages.onchange = () => {
    $('#presetLanguages').hidden = !form.elements.setLanguages.checked;
  };
  if (collection==='profiles') {
    const updateLanguages = () => {
      const custom = !!byId(settings.library.presets,form.elements.presetId.value)?.languageSettings;
      $('#assistantLanguages').hidden = custom;
      $('#languageSource').hidden = !custom;
    };
    form.elements.presetId.onchange = updateLanguages;
    updateLanguages();
  }
}
export function libraryData(form,library) {
  const {kind:collection,id} = form.dataset;
  const row = byId(library[collection],id);
  const data = values(form);
  const all = new FormData(form);
  let result;
  if (collection==='accounts') result = {...data,minute:Number(data.minute),item:Number(data.item)};
  if (collection==='presets') {
    const {inbound,outbound,languages,setLanguages,...preset} = data;
    result = {...preset,interrupt:!!data.interrupt,delay:Number(data.delay),
      languageSettings:setLanguages ? {inbound,outbound,languages:all.getAll('languages')}:null};
  }
  if (collection==='profiles') {
    const {id:ignore,revision,...previous} = row || {};
    if (form.id==='profilePrompt') result = {...previous,...data};
    else result = {
      name:data.name,presetId:data.presetId,agentId:data.agentId,recipientId:data.recipientId,inbound:data.inbound,outbound:data.outbound,
      languages:all.getAll('languages'),shared:!!data.shared,enabled:!!data.enabled,disclosure:!!data.disclosure,
      incomingText:data.incomingText,outgoingText:data.outgoingText,...Object.fromEntries(purposes.map(([key])=>[key,data[key]])),
      greetings:[...form.querySelectorAll('.opening')].map(entry=>Object.fromEntries([...entry.querySelectorAll('[name]')].map(el=>[el.name,el.value.trim()]))),
    };
  }
  return {collection,id:id||undefined,revision:row?.revision,values:result};
}

export function retentionPanel(policy) {
  if (!policy) return '';
  const durations = days=>[...new Set([0,7,14,30,60,90,180,365,days||0])].map(n=>[String(n),n?n+' days':'Keep until I delete it']);
  return html`<form id="retention" class="panel"><div class="panelhead"><h2>Call history</h2></div>
    <div class="padded stack">${select('Transcripts, messages and private details','contentDays',durations(policy.contentDays),String(policy.contentDays||0))}
      ${select('Call records','historyDays',durations(policy.historyDays),String(policy.historyDays||0))}
      <small>Deleting a call record also removes its content.</small></div>
    <div class="savebar"><button class="primary" disabled>Save changes</button></div></form>`;
}
