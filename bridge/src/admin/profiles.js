import { $, html, button, link, input, select, modal, empty, values, textArea, human, icon } from './view.js';
import { multi, switchRow } from './controls.js';

const titles = {accounts:'Voice providers',presets:'Voice presets'};
const singular = {accounts:'account',presets:'preset'};
const glyphs = {accounts:'link',presets:'activity'};
const get = (settings,key) => settings.fields.find(f=>f.key===key)?.value;
const byId = (rows,id) => rows.find(r=>r.id===id);
const choices = rows => rows.map(r=>[r.id,r.name]);
const lang = new Intl.DisplayNames('en',{type:'language'});
const first = (items,emptyLabel) => [['',emptyLabel],...choices(items)];

export function assistantName(settings,lineId,rule) {
  const available = settings.library?.profiles || [];
  const line = byId(settings.system.gateways,lineId);
  return byId(available,rule?.profileId || line?.profileId)?.name || available.find(r=>r.shared && r.enabled)?.name || get(settings,'AGENT_NAME');
}

function dependencies(settings,collection,id) {
  const {profiles,presets} = settings.library;
  if (collection==='accounts') return presets.filter(p=>p.providerId===id).map(p=>p.name);
  return profiles.filter(p=>p.shared && p.enabled && p.presetId===id).map(p=>p.name);
}

function summary(settings,collection,r) {
  const {accounts} = settings.library;
  if (collection==='accounts') return [settings.voiceProviders.find(v=>v.id===r.adapter)?.name,r.mode==='live'?'Live':'Test'].join(' · ');
  return [human(r.voice),byId(accounts,r.providerId)?.name].join(' · ');
}

export function libraryPanel(settings,collection) {
  if (!settings.library) return empty('The server is updating. Reopen Settings in a moment.');
  const rows = settings.library[collection];
  const blocked = collection==='presets' && !settings.library.accounts.length;
  const service = settings.voiceProviders.find(v=>v.id===get(settings,'VOICE_PROVIDER'))?.name;
  const voice = r=>html`<div class="line preset-row"><span>${link(r.name,'library','presets:'+r.id)}
    <small>${human(r.voice)} · ${r.languageSettings ? [r.languageSettings.inbound,r.languageSettings.outbound].map(v=>lang.of(v)).join(' / '):'Assistant languages'}</small></span>
    ${button('Edit voice','library','presets:'+r.id)}</div>`;
  return html`<section class="panel"><div class="panelhead"><h2>${titles[collection]}</h2>
    ${blocked?button('Add account','library','accounts','primary','add'):button('Add '+singular[collection],'library',collection,'primary','add')}</div>
    ${collection==='accounts' ? html`<div class="line"><div><strong>${service}</strong>
        <small>${get(settings,'GROK_MODE')==='live'?'Live':'Test'}</small></div>
        ${button('Edit account','section','provider')}</div>
        <div class="line preset-row"><div>${link('Voice & languages','section','profiles')}
          <small>${human(get(settings,'GROK_VOICE'))}</small></div>${button('Edit voice','section','profiles')}</div>`:''}
    ${!rows.length && collection==='presets' ? empty('No voice presets yet.') : rows.map(r=>{
      const used = dependencies(settings,collection,r.id);
      return html`<div class="line equipment-row"><div class="row"><span class="phone-icon">${icon(glyphs[collection])}</span>
        <div>${link(r.name,'library',collection+':'+r.id)}<small>${summary(settings,collection,r)}</small>
        ${used.length && collection!=='accounts'?html`<small>Used by ${used.join(', ')}</small>`:''}</div></div>
        <div class="row wrap">
          ${collection==='accounts'?link('Add voice','library','presets::'+r.id):''}
          ${button('Edit','library',collection+':'+r.id)}</div></div>
        ${collection==='accounts'?settings.library.presets.filter(p=>p.providerId===r.id).map(voice):''}`;
    })}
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
      'When off, the assistant uses its language settings.')}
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
export function savedAssistant(settings,r,languages) {
  const agents = settings.system.assistants;
  const presetNames = settings.library.presets.map(p=>[p.id,p.name,byId(settings.library.accounts,p.providerId)?.name]);
  return html`<form id="library" class="stack assistant-form" data-kind="profiles" data-id="${r.id}">
    <section class="panel"><div class="panelhead"><div class="row"><span class="phone-icon">${icon('activity')}</span>
      <h2 id="assistantTitle">${r.name}</h2></div></div>
      <div class="padded">${input('Assistant name','name',r.name,'text',true)}</div>
    </section>
    <section class="panel"><div class="panelhead"><h2>Voice &amp; languages</h2>${link('Voice providers','section','accounts')}</div>
      <div class="stack padded">
        ${select('Voice preset','presetId',[['',human(get(settings,'GROK_VOICE'))],...presetNames],r.presetId)}
        <small id="languageSource" hidden></small>
        <div class="stack compact" id="assistantLanguages"><div class="fields">
          ${select('Language when answering','inbound',languages,r.inbound)}
          ${select('Language when calling','outbound',languages,r.outbound)}</div>
          <label>Conversation languages${multi('languages',languages,r.languages,'Any language','Conversation languages')}</label>
        </div>
      </div>
    </section>
    <section class="panel"><div class="panelhead"><h2>Greetings</h2></div><div class="stack padded">
      <div id="openings" class="entries">${r.greetings.map(g=>openingRow(languages,g))}</div>
      ${button('Add greeting','addOpening','','link','add')}</div>
    </section>
    <section class="panel"><div class="panelhead"><h2>AI disclosure</h2></div><div class="stack padded">
      ${switchRow('Announce AI and transcription','disclosure',r.disclosure)}
      ${textArea('Announcement when answering','incomingText',r.incomingText)}
      ${textArea('Announcement when calling','outgoingText',r.outgoingText)}
    </div></section>
    <section class="panel"><div class="panelhead"><h2>Instructions</h2></div><div class="stack padded">
      ${purposes.map(([key,label])=>textArea(label,key,r[key],3))}</div>
      <details class="advanced"><summary>Agent access &amp; notifications</summary><div class="stack padded">
        ${select('Who can place calls','agentId',first(agents,'Any client with calling permission'),r.agentId)}
        ${select('Send call events to','recipientId',first(agents,'Default recipient'),r.recipientId)}
      </div></details>
    </section>
    <div class="savebar"><span class="error" role="alert"></span><button class="primary" disabled>Save changes</button></div>
  </form>`;
}
const purposes = [
  ['standing','On every call'],['answering','When answering an incoming call'],['background','Background for incoming calls'],
  ['owner','Private background for calls to you'],['operator','Operator replies'],
];
export function profileEditor(settings,token,languages) {
  const [collection,id,providerId] = token.split(':');
  const r = id ? byId(settings.library[collection],id) : {providerId};
  const used = id ? dependencies(settings,collection,id) : [];
  modal((id?'Edit ':'Add ')+singular[collection],html`<form class="stack" id="library" data-kind="${collection}" data-id="${id}">
    ${used.length?html`<p class="notice">Changes also affect ${used.join(', ')}.</p>`:''}
    ${{accounts:accountFields,presets:presetFields}[collection](settings,r,languages)}
    <div class="buttons">${id?button('Delete','deleteProfile',token,'danger'):button('Cancel','close')}
    <button class="primary">${id?'Save changes':'Add '+singular[collection]}</button></div>
  </form>`);
  const form = $('#library');
  if (collection==='presets') form.elements.setLanguages.onchange = () => {
    $('#presetLanguages').hidden = !form.elements.setLanguages.checked;
  };
}
export function prepareAssistant(settings) {
  const form = $('#library[data-kind=profiles]');
  if (!form) return;
  const updateLanguages = () => {
    const custom = byId(settings.library.presets,form.elements.presetId.value)?.languageSettings;
    $('#assistantLanguages').hidden = !!custom;
    $('#languageSource').hidden = !custom;
    if (custom) $('#languageSource').textContent = 'Incoming · '+lang.of(custom.inbound)+'   Outgoing · '+lang.of(custom.outbound);
  };
  form.elements.presetId.onchange = updateLanguages;
  form.elements.name.oninput = ()=>{ $('#assistantTitle').textContent = form.elements.name.value.trim() || 'Assistant'; };
  updateLanguages();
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
    result = {
      name:data.name,presetId:data.presetId,agentId:data.agentId,recipientId:data.recipientId,inbound:data.inbound,outbound:data.outbound,
      languages:all.getAll('languages'),shared:true,enabled:true,disclosure:!!data.disclosure,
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
