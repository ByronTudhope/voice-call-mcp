import { $, html, icon, human, button, options, select, input, check, finder, link } from './view.js';
import { sections, lineSections, names, hints, choices } from './labels.js';

const languageNames = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' });
const languages = [];
for (const first of 'abcdefghijklmnopqrstuvwxyz') {
  for (const last of 'abcdefghijklmnopqrstuvwxyz') {
    const code = first + last;
    const name = languageNames.of(code);
    if (name) languages.push([code, name]);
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

export function notices(settings) {
  if (!settings.restart) return '';
  const pending = settings.fields.filter(f => f.pending);
  const list = deployment => pending.filter(f => !!f.deployment === deployment).map(f => names[f.key]).join(' · ');
  return html`<details class="notice"><summary>${settings.apply ? 'Saved · Installation needed' : 'Saved · Waiting for the phone system to be idle'} (${pending.length})</summary>
    ${settings.apply ? html`<p><strong>Installation</strong> · ${list(true)}</p>` : ''}
    ${settings.preferences ? html`<p><strong>Preferences</strong> · ${list(false)}</p>` : ''}
    <ol>${settings.notices.map(text => html`<li>${text}</li>`)}</ol>
    <div class="row wrap">${settings.preferences ? button('Apply preferences now','activate') : ''}
    ${settings.apply ? button('Discard installation changes','discardDeployment','','danger') : ''}</div></details>`;
}

export function entry(key, value = '') {
  let controls;
  if (key === 'VOICE_GREETINGS') {
    const item = value || {};
    controls = html`<div class="stack compact"><div class="fields">${input('Short name','id',item.id,'text',true)}
      ${select('For','direction',['inbound','outbound'],item.direction)}</div>
      ${select('Language','language',languageOptions(item.language || 'en'),item.language || 'en')}
      ${input('When to use it (optional)','when',item.when)}
      <label>Opening line<textarea name="text" rows="3" required maxlength="1000">${item.text}</textarea></label></div>`;
  } else if (key.endsWith('_RATES')) {
    const [prefix, price] = value.split(':');
    controls = html`<div class="fields">${input('Number prefix','prefix',prefix,'tel',true)}
      <label>Price per minute<input name="price" type="number" value="${price}" required min="0" step="any"></label></div>`;
  } else if (key === 'VOICE_LANGUAGES') {
    controls = html`<select name="item" aria-label="Language">${options(languageOptions(value), value || 'en')}</select>`;
  } else {
    controls = html`<input name="item" aria-label="${names[key]}" value="${value}" required placeholder="${key.includes('COUNTRIES') ? 'Calling code, e.g. 44' : key === 'DENIED_PREFIXES' ? '+1900' : 'Extension'}">`;
  }
  return html`<div class="entry">${controls}<button type="button" class="icon" aria-label="Remove entry" data-do="removeEntry">${icon('close')}</button></div>`;
}

function collection(key, value) {
  const items = key === 'VOICE_GREETINGS' ? JSON.parse(value || '[]') : split(value);
  const label = key === 'VOICE_GREETINGS' ? 'Add greeting' : key.endsWith('_RATES') ? 'Add rate' :
    key === 'VOICE_LANGUAGES' ? 'Add language' : key === 'ALLOWED_EXTENSIONS' ? 'Add extension' :
    key === 'DENIED_PREFIXES' ? 'Add prefix' : 'Add calling code';
  return html`<div class="collection"><div class="entries">${items.map(item => entry(key,item))}</div>
    ${button(label,'addEntry',key,'link','add')}</div>`;
}

function choicesFor(f, settings) {
  const { key, value } = f;
  if (key === 'OWNER_TIMEZONE') return include(Intl.supportedValuesOf('timeZone').map(t => [t,t.replaceAll('_',' ')]), 'UTC').concat(
    value !== 'UTC' && !Intl.supportedValuesOf('timeZone').includes(value) ? [[value,value]] : []);
  if (key === 'MCP_CARRIER_CURRENCY') return Intl.supportedValuesOf('currency').map(t => [t,t]);
  if (key.endsWith('_VOICE_LANGUAGE') || key === 'GROK_LANGUAGE_HINT') return languageOptions(value);
  if (key === 'VOICEMAIL_MODE') return [['off','Assistant'],['always','Voicemail'],['unavailable','Ring me, then voicemail']];
  if (!f.options) return;
  const primary = get(settings, 'MCP_GATEWAY') || (get(settings,'ANDROID_GW_ENDPOINT') === 'ht813-gw' ? 'landline' : 'android');
  const legacy = get(settings,'ANDROID_GW_ENDPOINT') === 'ht813-gw' ? 'landline' : 'android';
  const line = key.includes('ANDROID') ? 'android' : 'landline';
  const inherited = key === 'MCP_GATEWAY' ? 'Follow phone system (' + human(legacy) + ')' :
    key === 'MCP_GATEWAY_FALLBACK' ? 'Do not call' :
    key.endsWith('_ENABLED') ? 'Only when preferred (' + (primary === line ? 'on' : 'off') + ')' :
    'Use ' + choices[legacy === line ? get(settings,'GW_DIAL_FORMAT') : line === 'android' ? 'e164' : 'pstn'];
  return include(f.options.map(id => [id, id ? choices[id] || human(id) : inherited]), value);
}

function field(f, settings) {
  const { key, value, secret } = f;
  const toggle = f.options?.length === 2 && f.options.includes('true');
  const label = names[key];
  const list = choicesFor(f,settings);
  let hint = hints[key];
  let control;
  if (toggle) {
    control = html`<input type="checkbox" role="switch" name="${key}" ${value === 'true' ? 'checked' : ''}>`;
  } else if (key === 'HANDOFF_ALLOWED_MODES') {
    control = html`<div class="multi">${['warm','cold','monitored'].map(mode => check(choices[mode], key, split(value).includes(mode), mode))}</div>`;
  } else if (key === 'UPDATE_MAINTENANCE_WINDOW') {
    const [start,end] = value.split('-');
    control = html`<div class="fields">${input('From','start',start,'time')}${input('Until','end',end,'time')}</div>`;
  } else if (/(?:_RATES|_COUNTRIES)$|^(?:VOICE_GREETINGS|VOICE_LANGUAGES|DENIED_PREFIXES|ALLOWED_EXTENSIONS)$/.test(key)) {
    if (key.endsWith('_RATES')) hint = 'In ' + get(settings,'MCP_CARRIER_CURRENCY') + '. The longest matching prefix wins.';
    if (key.endsWith('_COUNTRIES')) hint = 'Leave empty for no added restriction.';
    control = collection(key, value);
  } else if (list) {
    control = html`<select name="${key}">${options(list, value)}</select>`;
  } else if (['VOICEMAIL_GREETING','DISCLOSURE_TEXT','INBOUND_DISCLOSURE_TEXT'].includes(key)) {
    control = html`<textarea name="${key}" rows="3" maxlength="1000">${value}</textarea>`;
  } else if (secret) {
    const placeholder = f.configured ? 'Saved · type to replace' : key === 'DASHBOARD_PASSWORD' ?
      'Using the development password' : key.endsWith('_URL') && key !== 'CALL_WEBHOOK_URL' ? 'Built-in address' : 'Not set';
    control = html`<input name="${key}" type="password" placeholder="${placeholder}" autocomplete="new-password">
      ${f.configured && /^(CALL_WEBHOOK_URL|XAI_API_KEY|CALL_WEBHOOK_SECRET|SIPERB_PASSWORD)$/.test(key) ?
        check('Remove saved value','clear_' + key,false) : ''}`;
  } else {
    const numeric = /(_SECONDS|_MS|_PORT|_CHARS|^MAX_CONCURRENT_CALLS)$|^COST_/.test(key);
    const placeholder = key === 'AI_CALLER_ID_NAME' ? get(settings,'AGENT_NAME') :
      key === 'SCREENED_RING_EXTENSION' ? 'Busy signal' : key.endsWith('_CALLBACK_NUMBER') ? '+ and country code' :
      key.endsWith('_ENDPOINT') ? (key.includes('LANDLINE') ? 'ht813-gw' : 'android-gw') : '';
    const extension = key === 'HANDOFF_TARGET' || key === 'SCREENED_RING_EXTENSION';
    control = html`<input name="${key}" type="${numeric ? 'number' : 'text'}" value="${value}" autocomplete="off"
      ${extension ? html`list="phones" pattern="[0-9]{3,7}"` : ''}
      step="${key.startsWith('COST_') ? 'any' : '1'}" placeholder="${placeholder}">
      ${extension ? html`<small class="phone-name"></small>` : ''}`;
  }
  const fallback = list?.find(([id]) => id === f.fallback)?.[1] ?? choices[f.fallback] ?? f.fallback;
  const showDefault = !secret && (fallback || key === 'AI_CALLER_ID_NAME') && fallback.length < 56 && !['VOICE_GREETINGS','HANDOFF_ALLOWED_MODES','DENIED_PREFIXES','ALLOWED_EXTENSIONS'].includes(key);
  return html`<div class="setting ${toggle ? 'toggle' : ''}" data-key="${key}">
    <div><label id="label-${key}" for="field-${key}">${label}${f.pending ? html`<span class="pending">Pending</span>` : ''}</label>
    ${hint ? html`<small id="hint-${key}">${hint}</small>` : ''}${showDefault ? html`<small class="default" ${value === f.fallback ? 'hidden' : ''}>Default · ${fallback || 'Assistant name'} ${button('Reset','resetField',key,'link')}</small>` : ''}</div>
    <div class="control">${control}</div></div>`;
}

export function formChanges(form) {
  const changes = {};
  const data = new FormData(form);
  for (const row of form.querySelectorAll('[data-key][data-edited]')) {
    const key = row.dataset.key;
    const control = form.elements.namedItem(key);
    let value = data.get(key);
    if (row.querySelector('.collection')) {
      const items = [...row.querySelectorAll('.entry')].map(item => {
        const fields = Object.fromEntries([...item.querySelectorAll('[name]')].map(el => [el.name,el.value.trim()]));
        if (key === 'VOICE_GREETINGS') {
          if (!/^[a-zA-Z0-9_-]{1,48}$/.test(fields.id)) throw new Error('Use up to 48 letters, numbers, dashes or underscores for the greeting name.');
          if (!fields.when) delete fields.when;
          return fields;
        }
        if (key.endsWith('_RATES')) return fields.prefix + ':' + fields.price;
        return fields.item;
      });
      value = key === 'VOICE_GREETINGS' ? JSON.stringify(items) : items.join(',');
    } else if (key === 'HANDOFF_ALLOWED_MODES') value = data.getAll(key).join(',') || 'off';
    else if (key === 'UPDATE_MAINTENANCE_WINDOW') value = data.get('start') || data.get('end') ? data.get('start') + '-' + data.get('end') : '';
    else if (control.type === 'checkbox') value = String(control.checked);
    else if (control.type === 'password') {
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

export function prepareFields(search = '', phones = {}) {
  if ($('.phone-name')) {
    $('#settings').insertAdjacentHTML('beforeend',html`<datalist id="phones">
      ${Object.entries(phones).filter(([id]) => /^\d{3,7}$/.test(id)).map(([id,name]) => html`<option value="${id}">${name}</option>`)}
    </datalist>`);
    for (const label of document.querySelectorAll('.phone-name')) {
      const input = label.previousElementSibling;
      const update = () => { label.textContent = Object.hasOwn(phones,input.value) ? phones[input.value] : ''; };
      input.addEventListener('input',update);
      update();
    }
  }
  for (const row of document.querySelectorAll('.setting')) {
    const key = row.dataset.key;
    const el = key !== 'HANDOFF_ALLOWED_MODES' && row.querySelector('[name="' + key + '"]');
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
  show('VOICE_LANGUAGES',value('VOICE_LANGUAGE_POLICY') !== 'all');
  show('VOICEMAIL_GREETING',value('VOICEMAIL_MODE') !== 'off');
  show('VOICEMAIL_RING_SECONDS',value('VOICEMAIL_MODE') === 'unavailable');
  show('VOICEMAIL_MAX_SECONDS',value('VOICEMAIL_MODE') !== 'off');
  show('SCREENED_RING_EXTENSION',field('INBOUND_SCREENING')?.querySelector('input').checked);
  show('MCP_GATEWAY_FALLBACK',value('MCP_GATEWAY_MODE') === 'auto');
  show('UPDATE_MAINTENANCE_WINDOW',field('UPDATE_AUTO_INSTALL')?.querySelector('input').checked);
}

export function settingsForm(settings, section, search = '') {
  const [heading,,main,advanced] = fieldsFor(section);
  const render = keys => keys.split(' ').filter(Boolean).map(key => field(meta(settings,key),settings));
  const advancedOpen = search && advanced.split(' ').some(k => match(k, search));
  return html`<form id="settings" class="panel">
    <div class="panelhead"><h2>${heading}</h2>${section === 'updates' ? button('Check for updates','checkUpdates','','','refresh') : ''}</div>
    ${render(main)}
    ${advanced ? html`<details class="advanced" ${advancedOpen ? 'open' : ''}><summary>Advanced</summary>${render(advanced)}</details>` : ''}
    <div class="savebar"><span class="error" role="alert"></span><button class="primary" disabled>Save changes</button></div>
  </form>`;
}

export function linesList(settings, showOutgoing = true) {
  const lines = [['android','ANDROID_GW_ENABLED'],['landline','HT813_GW_ENABLED'],['siperb','SIPERB_ENABLED']];
  const connected = lines.filter(([,key]) => get(settings,key) === 'true');
  const available = lines.filter(([,key]) => get(settings,key) !== 'true');
  const item = ([id,key]) => html`<div class="line"><div class="row">${icon(lineSections[id][1])}
    <div><strong>${lineSections[id][0]}</strong><small>${id === 'android' ? 'Mobile gateway' : id === 'landline' ? 'HT813 adapter' : 'Phone app for transfers'}</small></div></div>
    ${button(get(settings,key) === 'true' ? 'Edit' : 'Set up','section',id)}</div>`;
  return html`<section class="panel"><div class="panelhead"><h2>Phone lines</h2>${showOutgoing ? link('Outgoing calls','section','outgoing') : ''}</div>
    ${connected.map(item)}
    ${available.length ? html`<details class="advanced" ${connected.length ? '' : 'open'}><summary>Add a line</summary>${available.map(item)}</details>` : ''}
    </section>`;
}

function match(key, query) {
  return [names[key],key,hints[key]].join(' ').toLowerCase().includes(query.trim().toLowerCase());
}

export function sectionMenu(current, query = '') {
  const more = ['provider','notifications','clients','phones'];
  const item = ([id,[label,glyph,main,advanced]]) => {
    const matches = (main + ' ' + advanced).split(' ').filter(k => k && match(k,query));
    if (!query && lineSections[id]) return [];
    if (query && !matches.length && !label.toLowerCase().includes(query.toLowerCase())) return [];
    return html`<button type="button" data-do="section" data-id="${id}" class="nav ${id === current ? 'current' : ''}" aria-pressed="${id === current}">
      ${icon(glyph)}<span>${label}${query && matches.length ? html`<small>${names[matches[0]]}</small>` : ''}</span></button>`;
  };
  if (query) {
    const results = Object.entries({...sections,...lineSections}).flatMap(item);
    return html`${results.length ? results : html`<p class="empty">No matching settings</p>`}`;
  }
  const common = Object.entries(sections).filter(([id]) => !more.includes(id));
  const advanced = Object.entries(sections).filter(([id]) => more.includes(id));
  const mobile = entries => options(entries.map(([id,[label]]) => [id,label]),lineSections[current] ? 'lines' : current);
  return html`<select id="sectionPicker" aria-label="Settings section">${mobile(common)}
    <optgroup label="Advanced">${mobile(advanced)}</optgroup></select>
    <div class="section-links">${common.map(item)}
      <details ${more.includes(current) ? 'open' : ''}><summary>Advanced settings</summary>${advanced.map(item)}</details>
    </div>`;
}

export function settingsPage(settings, current, search = '') {
  return html`${notices(settings)}<div class="settings-layout">
    <div class="settings-menu">${finder('fieldSearch','Find a setting',search)}<div id="sections">${sectionMenu(current,search)}</div></div>
    <div class="stack">${lineSections[current] ? link('← All phone lines','section','lines') : ''}
    ${current === 'lines' ? linesList(settings) : settingsForm(settings,current,search)}</div></div>`;
}
