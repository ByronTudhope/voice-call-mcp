import { $, html, icon, human, button, options, select, input, check, finder, link } from './view.js';
import { countryOptions, multi, extensionChoices, durationControl, lengthText } from './controls.js';
import { clientsSection, passwordSection } from './clients.js';
import { libraryPanel, retentionPanel, savedAssistant } from './profiles.js';
import { changeReview } from './review.js';
import { equipmentPanel } from './equipment.js';
import { updateSettings, storagePanel } from './manager.js';
import { phoneServerPanel } from './pbx.js';
import { sections, lineSections, names, hints, choices, groups } from './labels.js';

const languageNames = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' });
export const languages = [];
for (const first of 'abcdefghijklmnopqrstuvwxyz') {
  for (const last of 'abcdefghijklmnopqrstuvwxyz') {
    const code = first + last;
    const name = languageNames.of(code);
    if (name && new Intl.Locale(code).language === code && !languages.some(l=>l[1]===name)) languages.push([code,name]);
  }
}
languages.sort((a,b) => a[1].localeCompare(b[1]));
const defaultLanguage = code => {
  try { return languageNames.of(code) || code; } catch { return code; }
};
function include(list, value, label = value) {
  return value && !list.some(item => item[0] === value) ? [[value,label], ...list] : list;
}
const languageOptions = code => include(languages, code, defaultLanguage(code));
const split = text => text ? text.split(',').map(t => t.trim()).filter(Boolean) : [];
const meta = (settings, key) => settings.fields.find(f => f.key === key);
const get = (settings, key) => meta(settings,key).value;
const fieldsFor = section => sections[section] || lineSections[section];

function notices(settings) {
  if (!settings.restart) return '';
  const {system,plan} = settings;
  const missing = system.unlinked ?? [];
  const fixes = [
    ...['providers','extensions','gateways','assistants'].flatMap(key=>system[key]
      .filter(item=>system.incomplete.includes(item.id))
      .map(item=>link('Set up '+item.name,'equipment',key+':'+item.id))),
    missing.includes('HANDOFF_TARGET') && link('Choose a transfer phone','goSettings','transfer'),
    missing.includes('SCREENED_RING_EXTENSION') && link('Choose a screening destination','goSettings','answering'),
    ...system.unassigned.map(i=>link('Review '+(plan.schedules.find(s=>s.id===plan.rules[i].scheduleId)?.name || 'answering rule'),'rule',i)),
  ].filter(Boolean);
  return html`<section class="panel deployment">
    <div class="panelhead wrap"><h2>Saved changes</h2>
      ${settings.apply ? settings.pbx?.available && (['none','detached'].includes(settings.pbx.mode) || (settings.pbx.mode==='managed' && settings.pbx.managerState==='absent'))
        ? '' : button('Apply configuration','applyPhones','','primary','check') : settings.preferences ? button('Apply preferences','activate','','primary') : ''}</div>
    <div class="apply-error" role="alert" hidden></div>
    ${fixes.length ? html`<div class="line wrap">${fixes}</div>` : ''}
    ${changeReview(settings,choicesFor)}</section>`;
}

export function entry(key, value = '') {
  let controls;
  if (key === 'VOICE_GREETINGS') {
    const item = value || {};
    controls = html`<div class="stack compact"><div class="fields">${input('Short name','id',item.id,'text',true)}
      ${select('For','direction',[['inbound','Incoming calls'],['outbound','Outgoing calls']],item.direction)}</div>
      ${select('Language','language',languageOptions(item.language || 'en'),item.language || 'en')}
      ${input('When to use it (optional)','when',item.when)}
      <label>Opening line<textarea name="text" rows="3" required maxlength="1000">${item.text}</textarea></label></div>`;
  } else {
    controls = html`<input name="item" aria-label="Blocked number prefix" value="${value}" required placeholder="+1900">`;
  }
  return html`<div class="entry">${controls}<button type="button" class="icon" aria-label="Remove entry" data-do="removeEntry">${icon('close')}</button></div>`;
}

function collection(key, value) {
  const items = key === 'VOICE_GREETINGS' ? JSON.parse(value || '[]') : split(value);
  const label = key === 'VOICE_GREETINGS' ? 'Add greeting' : 'Add prefix';
  return html`<div class="collection"><div class="entries">${items.map(item => entry(key,item))}</div>
    ${button(label,'addEntry',key,'link','add')}</div>`;
}

function choicesFor(f,settings) {
  const {key,value} = f;
  if (key === 'DASHBOARD_DATE_FORMAT') {
    const date = new Date(2026,11,28,16,30);
    return f.options.map(v=>[v,({browser:'Browser', 'en-GB':'UK','en-AU':'Australia','en-US':'US','en-CA':'Canada'})[v] +
      ' · ' + date.toLocaleString(v === 'browser' ? globalThis.navigator?.languages : v,{dateStyle:'short',timeStyle:'short'})]);
  }
  if (key === 'HOME_COUNTRY_CODE') return [['','International numbers only'],...include(countryOptions(settings),value,'+'+value)];
  if (key === 'OWNER_TIMEZONE') return include(include(Intl.supportedValuesOf('timeZone')
    .map(t=>[t,t.replaceAll('_',' ')]),'UTC'),value);
  if (key === 'GROK_VOICE') {
    const presets = settings.voiceProviders.find(p=>p.id===get(settings,'VOICE_PROVIDER'))?.voices ?? ['eve'];
    return [...presets.map(id=>[id,human(id)]),['', 'Custom voice…']];
  }
  if (key === 'VOICE_PROVIDER') return settings.voiceProviders.map(p=>[p.id,p.name]);
  if (key === 'MCP_CARRIER_CURRENCY') return Intl.supportedValuesOf('currency').map(t=>[t,t]);
  if (key.endsWith('_VOICE_LANGUAGE') || key === 'GROK_LANGUAGE_HINT') return languageOptions(value);
  if (key === 'VOICEMAIL_MODE') return [['off','Only when a rule selects voicemail'],['always','Answer with voicemail'],['unavailable','Ring my phone first']];
  if (['HANDOFF_TARGET','SCREENED_RING_EXTENSION'].includes(key)) {
    if (key === 'HANDOFF_TARGET') return [['','No transfer phone'],...extensionChoices(settings,value)];
    return [['','Busy signal'],['agent','Assistant'],['voicemail','Voicemail'],...extensionChoices(settings,/^\d+$/.test(value)?value:'')];
  }
  return f.options?.map(id=>[id,choices[id] || human(id)]);
}

const minutes = ['HANDOFF_MONITOR_MAX_SECONDS','DEFAULT_CALL_SECONDS','MAX_CALL_SECONDS'];
function field(f,settings) {
  const {key,value,secret} = f;
  const toggle = f.options?.length === 2 && f.options.includes('true');
  const label = names[key];
  const list = choicesFor(f,settings);
  let hint = hints[key];
  let control;
  if (key === 'DASHBOARD_LAN_ENABLED' && (settings.desktop || get(settings,'DASHBOARD_ORIGIN'))) return '';
  if (toggle) {
    control = html`<input type="checkbox" role="switch" name="${key}" ${value === 'true' ? 'checked' : ''}>`;
  } else if (key === 'GROK_VOICE') {
    const custom = !list.some(([id])=>id === value.toLowerCase());
    control = html`<select name="GROK_VOICE">${options(list,custom?'':value.toLowerCase())}</select>
      <label id="customVoice">Custom voice ID<input name="customVoiceId" maxlength="150" value="${custom?value:''}" required></label>`;
  } else if (key === 'VOICE_LANGUAGES') {
    const policy = get(settings,'VOICE_LANGUAGE_POLICY');
    const picked = policy === 'all' ? [] : split(value);
    const entries = picked.reduce((l,code)=>include(l,code,defaultLanguage(code)),languages);
    control = html`${multi(key,entries,picked,'Any language',label)}
      <details class="small-option" ${policy === 'blocklist' ? 'open':''}><summary>Language restrictions</summary>
        ${check('Block the selected languages','exclude',policy === 'blocklist')}</details>`;

  } else if (key === 'HANDOFF_ALLOWED_MODES') {
    control = multi(key,['warm','cold','monitored'].map(mode=>[mode,choices[mode]]),split(value),'Transfers off',label);
  } else if (key === 'UPDATE_MAINTENANCE_WINDOW') {
    const [start,end] = value.split('-');
    control = html`<div class="fields">${input('From','start',start,'time')}${input('Until','end',end,'time')}</div>`;
  } else if (['VOICE_GREETINGS','DENIED_PREFIXES'].includes(key)) {
    control = collection(key, value);
  } else if (key.endsWith('_MS')) {
    const scale = key === 'SCREENED_CALL_DEBOUNCE_MS' ? 60000 : 1000;
    control = html`<div class="with-unit"><input name="${key}" data-scale="${scale}" type="number" value="${Number(value)/scale}"
      min="${key === 'CALL_WEBHOOK_TIMEOUT_MS' ? 0.001 : 0}" step="any" required><span>${scale===60000?'min':'seconds'}</span></div>`;
  } else if (key.endsWith('_SECONDS')) {
    control = durationControl(key,value,minutes.includes(key),key==='MAX_CALL_SECONDS');
  } else if (key === 'VOICE_PROVIDER' && list.length === 1) {
    control = html`<strong class="provider-name">${icon('activity')}${list[0][1]}</strong>`;
  } else if (list) {
    control = html`<select name="${key}">${options(list,value)}</select>`;
    if (['HANDOFF_TARGET','SCREENED_RING_EXTENSION'].includes(key) && !settings.system.extensions.length) {
      control = html`${control}${link('Set up an extension','section','extensions')}`;
    }
  } else if (key === 'VOICEMAIL_EXTENSION') {
    control = html`<input name="${key}" type="tel" inputmode="numeric" autocomplete="off" pattern="[1-9][0-9]{2,5}"
      title="3–6 digits, starting with 1–9" value="${value}" placeholder="Not assigned">`;
  } else if (['VOICEMAIL_GREETING','DISCLOSURE_TEXT','INBOUND_DISCLOSURE_TEXT'].includes(key)) {
    control = html`<textarea name="${key}" rows="3" maxlength="1000">${value}</textarea>`;
  } else if (secret) {
    const placeholder = f.configured ? 'Saved · type to replace' : key === 'DASHBOARD_PASSWORD' ?
      'Set a password' : key.endsWith('_URL') ? 'Built-in address' : 'Not set';
    if (key === 'DASHBOARD_PASSWORD' && get(settings,'DASHBOARD_ORIGIN')) hint = 'Use 16 or more characters with an HTTPS proxy.';
    control = html`<input name="${key}" type="${key.endsWith('_URL')?'url':'password'}" placeholder="${placeholder}" autocomplete="new-password">
      ${f.configured && key === 'XAI_API_KEY' ? check('Remove saved key','clear_' + key,false) : ''}`;
  } else {
    const numeric = /(_PORT|_CHARS|^MAX_CONCURRENT_CALLS)$|^COST_/.test(key);
    const placeholder = key === 'AI_CALLER_ID_NAME' ? get(settings,'AGENT_NAME') : key === 'OWNER_NAME' ? 'Your name' : '';
    const text = key === 'OWNER_NAME' && value === 'the owner' ? '' : value;
    control = html`<input name="${key}" type="${numeric?'number':'text'}" value="${text}" autocomplete="off"
      ${key==='AGENT_NAME'?'required':''}
      step="${key.startsWith('COST_')?'any':'1'}" placeholder="${placeholder}">`;
  }
  const fallback = key.endsWith('_SECONDS') ? lengthText(+f.fallback) : key.endsWith('_MS') ? lengthText(+f.fallback/1000) :
    list?.find(([id])=>id===f.fallback)?.[1] ?? choices[f.fallback] ?? f.fallback;
  const reset = !secret && !toggle && fallback && fallback.length < 65 && !['OWNER_NAME','AGENT_NAME','VOICE_GREETINGS',
    'HANDOFF_TARGET','HANDOFF_ALLOWED_MODES','DENIED_PREFIXES','VOICE_LANGUAGES','VOICE_PROVIDER','AI_CALLER_ID_NAME'].includes(key);
  return html`<div class="setting ${toggle?'toggle':''}" data-key="${key}">
    <div><label id="label-${key}" for="field-${key}">${label} ${f.pending && !settings.firstSetup ? html`<span class="pending">${f.deployment?'Saved for setup':'On next call'}</span>`:''}</label>
      ${hint ? html`<small id="hint-${key}">${hint}</small>`:''}
      ${reset ? html`<small class="default" ${value===f.fallback?'hidden':''}>${button('Reset to '+fallback,'resetField',key,'link')}</small>`:''}
    </div><div class="control">${control}</div></div>`;
}

export function formChanges(form) {
  const changes = {};
  const data = new FormData(form);
  for (const row of form.querySelectorAll('[data-key][data-edited]')) {
    const key = row.dataset.key;
    const control = form.elements.namedItem(key);
    let value = data.get(key);
    if (key === 'GROK_VOICE') {
      value ||= data.get('customVoiceId').trim();
      if (!value) throw new Error('Enter a custom voice ID or choose a voice from the list.');
    } else if (row.querySelector('.collection')) {
      const items = [...row.querySelectorAll('.entry')].map(item => {
        const fields = Object.fromEntries([...item.querySelectorAll('[name]')].map(el => [el.name,el.value.trim()]));
        if (key === 'VOICE_GREETINGS') {
          fields.id = fields.id.replace(/\s+/g,'-');
          if (!/^[a-zA-Z0-9_-]{1,48}$/.test(fields.id)) throw new Error('Use up to 48 letters, numbers, dashes or underscores for the greeting name.');
          if (!fields.when) delete fields.when;
          return fields;
        }
        return fields.item;
      });
      value = key === 'VOICE_GREETINGS' ? JSON.stringify(items) : items.join(',');
    } else if (key === 'VOICE_LANGUAGES') {
      value = data.getAll(key).join(',');
      changes.VOICE_LANGUAGE_POLICY = !value ? 'all' : data.get('exclude') ? 'blocklist' : 'allowlist';
    } else if (key === 'HANDOFF_ALLOWED_MODES') value = data.getAll(key).join(',') || 'off';
    else if (key === 'UPDATE_MAINTENANCE_WINDOW') value = data.get('start') || data.get('end') ? data.get('start') + '-' + data.get('end') : '';
    else if (control?.dataset.scale) value = String(Math.round(Number(value)*Number(control.dataset.scale)));
    else if (control.type === 'checkbox') value = String(control.checked);
    else if (control.type === 'password' || control.type === 'url') {
      if (data.get('clear_' + key)) value = '';
      else if (!value) continue;
    }
    if (key.endsWith('_TEXT') || key === 'VOICEMAIL_GREETING') {
      value = value.replace(/[\r\n]+/g,' ');
    }
    changes[key] = value;
  }
  return changes;
}

export function prepareFields(search = '') {
  for (const row of document.querySelectorAll('.setting')) {
    const key = row.dataset.key;
    const el = row.querySelector('[name="' + key + '"]');
    if (el) el.id = 'field-' + key;
    else {
      row.setAttribute('role','group');
      row.setAttribute('aria-labelledby','label-' + key);
      row.querySelector('label').removeAttribute('for');
    }
    if (row.querySelector('#hint-' + key)) (el || row).setAttribute('aria-describedby','hint-' + key);
    if (search && match(key,search)) row.classList.add('matched');
  }
  dependencies();
}

export function dependencies() {
  const field = key => document.querySelector('[data-key="' + key + '"]');
  const value = key => field(key)?.querySelector('select')?.value;
  const show = (key, visible) => {
    const row = field(key);
    if (row) row.hidden = !visible && !row.hasAttribute('data-edited') && !row.classList.contains('matched');
  };
  const customVoice = $('#customVoice');
  if (customVoice) customVoice.querySelector('input').disabled = customVoice.hidden = !!value('GROK_VOICE');
  const transfer = value('HANDOFF_TARGET');
  const allowed = field('HANDOFF_ALLOWED_MODES')?.querySelector('select');
  if (allowed) {
    const active = !!transfer && !!allowed.selectedOptions.length;
    show('HANDOFF_ALLOWED_MODES',!!transfer);
    show('HANDOFF_INBOUND_MODE',active);
    show('HANDOFF_DEFAULT_MODE',active);
    const listen = field('LIVE_LISTEN_ENABLED').querySelector('input').checked;
    show('LIVE_LISTEN_ENABLED',!!transfer || listen);
    show('LIVE_LISTEN_TAKEOVER_KEY',listen && active);
    for (const name of ['HANDOFF_CONNECT_TONE','HANDOFF_WAIT_AUDIO','HANDOFF_RING_SECONDS','HANDOFF_BRIEF_MAX_SECONDS','HANDOFF_MONITOR_MAX_SECONDS']) {
      show(name,active || (listen && name==='HANDOFF_RING_SECONDS'));
    }
    const advanced = document.querySelector('#settings details.advanced');
    if (advanced) advanced.hidden = !advanced.querySelector('.setting:not([hidden])');
  }
  show('INBOUND_DISCLOSURE_TEXT',field('DISCLOSURE_GREETING')?.querySelector('input').checked);
  show('DISCLOSURE_TEXT',field('DISCLOSURE_GREETING')?.querySelector('input').checked);
  const voicemail = field('VOICEMAIL_ENABLED')?.querySelector('input')?.checked;
  show('VOICEMAIL_MODE',voicemail);
  show('VOICEMAIL_GREETING',voicemail);
  show('VOICEMAIL_RING_SECONDS',voicemail && value('VOICEMAIL_MODE') === 'unavailable');
  show('VOICEMAIL_MAX_SECONDS',voicemail);
  show('SCREENED_RING_EXTENSION',field('INBOUND_SCREENING')?.querySelector('input').checked);
  show('UPDATE_MAINTENANCE_WINDOW',field('UPDATE_AUTO_INSTALL')?.querySelector('input').checked);
}

function assistantForm(settings, search) {
  const profile = settings.library.profiles.find(row=>row.shared && row.enabled);
  if (profile) return savedAssistant(settings,profile,languages);
  const render = key=>field(meta(settings,key),settings);
  const advanced = sections.profiles[3].split(' ');
  return html`<form id="settings" class="stack assistant-form">
    <section class="panel"><div class="panelhead"><div class="row"><span class="phone-icon">${icon('activity')}</span>
      <h2 id="assistantTitle">${get(settings,'AGENT_NAME')}</h2></div></div>
      ${render('AGENT_NAME')}${render('AI_CALLER_ID_NAME')}
    </section>
    <section class="panel"><div class="panelhead"><h2>Voice &amp; languages</h2>${link('Voice providers','section','accounts')}</div>
      ${['GROK_VOICE','INBOUND_VOICE_LANGUAGE','OUTBOUND_VOICE_LANGUAGE','VOICE_LANGUAGES'].map(render)}
      <details class="advanced" ${search && advanced.some(key=>match(key,search))?'open':''}><summary>Advanced</summary>${advanced.map(render)}</details>
    </section>
    <section class="panel"><div class="panelhead"><h2>Greetings</h2></div>${render('VOICE_GREETINGS')}</section>
    <section class="panel"><div class="panelhead"><h2>AI disclosure</h2></div>
      ${['DISCLOSURE_GREETING','INBOUND_DISCLOSURE_TEXT','DISCLOSURE_TEXT'].map(render)}
    </section>
    <section class="panel"><div class="panelhead"><h2>Instructions</h2></div><div id="instructions" aria-live="polite"></div></section>
    <div class="savebar"><span class="error" role="alert"></span><button class="primary" disabled>Save changes</button></div>
  </form>`;
}

export function settingsForm(settings, section, search = '') {
  const [heading,,defaultMain,defaultAdvanced] = fieldsFor(section);
  const phoneManaged = section==='phones' && settings.pbx?.available;
  const main = phoneManaged ? 'HOST_LAN_IP' : defaultMain;
  const managed = settings.pbx?.available;
  const advanced = phoneManaged || (managed && section==='dashboard') ? '' :
    managed && section==='clients' ? defaultAdvanced.split(' ').filter(key=>!key.startsWith('MCP_LISTEN_')).join(' ') : defaultAdvanced;
  const render = keys => keys.split(' ').filter(Boolean).map(key => field(meta(settings,key),settings));
  const advancedOpen = search && advanced.split(' ').some(k => match(k, search));
  return html`<form id="settings" class="panel">
    <div class="panelhead"><h2>${phoneManaged?'Device network':heading}</h2>
      ${section === 'voicemail' ? link('View voicemails','voicemails') : ''}
      ${section === 'updates' ? button('Check for updates','checkUpdates','','','refresh') : ''}</div>
    ${section==='provider' && settings.fields.some(f=>f.deployment && ['GROK_MODE','XAI_API_KEY'].includes(f.key)) ?
      html`<div class="line"><span>Saved voice changes</span>${button('Use for new calls','saveVoice')}</div>`:''}
    ${managed && section==='clients' ? html`<div class="line wrap"><strong>MCP endpoint</strong><span class="endpoint">${settings.mcpUrl}</span></div>` : ''}
    ${render(main)}
    ${advanced ? html`<details class="advanced" ${advancedOpen ? 'open' : ''}><summary>Advanced</summary>${render(advanced)}</details>` : ''}
    <div class="savebar"><span class="error" role="alert"></span><button class="primary" disabled>Save changes</button></div>
  </form>`;
}

function match(key,query) {
  return [names[key],key,hints[key]].join(' ').toLowerCase().includes(query.trim().toLowerCase());
}
const parents = {presets:'accounts',provider:'accounts',outgoing:'gateways',safeguards:'gateways',clients:'assistants'};
export function sectionMenu(current,query = '',managed = false) {
  const available = id => id!=='storage' || managed;
  const selected = parents[current] || current;
  const item = id=>{
    if (!available(id)) return [];
    const [label,glyph,main,advanced] = fieldsFor(id);
    const synonyms = {storage:'cleanup uninstall disk space remove rollback',gateways:'android landline gateway rates costs calling limits',extensions:'phones siperb extension',
      assistants:'notifications webhook openclaw dots hermes service limits time to answer a question reply timeout operator',profiles:'instructions assistant name guidance operator replies greetings AI disclosure voice languages conversation template',accounts:'voice presets',providers:'siperb'};
    const matches = (main + ' ' + advanced).split(' ').filter(k=>k && match(k,query));
    if (query && !matches.length && ![label,synonyms[id]].join(' ').toLowerCase().includes(query.toLowerCase())) return [];
    return html`<button type="button" data-do="section" data-id="${id}" class="nav ${id === selected?'current':''}" aria-pressed="${id === selected}">
      ${icon(glyph)}<span>${label}${query && matches.length?html`<small>${names[matches[0]]}</small>`:''}</span></button>`;
  };
  if (query) {
    const results = Object.keys({...sections,...lineSections}).flatMap(item);
    return html`${results.length ? results : html`<p class="empty">No matching settings</p>`}`;
  }
  return html`<select id="sectionPicker" aria-label="Settings section">${options(groups.flatMap(([,ids])=>ids).filter(available).map(id=>[id,sections[id][0]]),selected)}</select>
    <div class="section-links">${groups.map(([title,ids])=>html`<small>${title}</small>${ids.map(item)}`)}

    </div>`;
}

export function settingsPage(settings,current,search = '',phoneStatus) {
  const parent = parents[current];
  const panel = current==='schedules' ? html`<div class="panel"><div class="panelhead"><h2>Schedules</h2>${button('New schedule','schedule','','primary','add')}</div></div><div id="scheduleList" class="stack"></div>` :
    current==='profiles' ? assistantForm(settings,search) :
    ['presets','accounts'].includes(current) ? libraryPanel(settings,current) :
    current==='updates' && settings.pbx?.available ? updateSettings(settings.manager,phoneStatus?.timezone) :
    current==='storage' ? html`<div id="storageStatus" class="stack">${storagePanel(settings.manager)}</div>` :
    current==='retention' ? retentionPanel(settings.retention) :
    current==='phones' && settings.pbx?.available ? html`<section class="panel" id="phoneServerStatus">${phoneServerPanel(settings,phoneStatus)}</section>
      ${settings.pbx.mode!=='none'?settingsForm(settings,current,search):''}` :
    ['gateways','extensions','providers','assistants'].includes(current) ? equipmentPanel(settings,current) : settingsForm(settings,current,search);
  return html`<div class="settings-layout">
    <div class="settings-menu">${finder('fieldSearch','Find a setting',search)}<div id="sections">${sectionMenu(current,search,settings.pbx?.available)}</div></div>
    <div class="stack">${parent ? link('← '+sections[parent][0],'section',parent):''}${panel}
      ${current==='provider'?html`<section class="panel"><div class="line">${link('Voice & languages','section','profiles')}</div></section>`:''}
      ${current==='phones'?notices(settings):''}
      ${current==='dashboard'?passwordSection():current==='assistants'?clientsSection(settings):''}
    </div></div>`;
}
