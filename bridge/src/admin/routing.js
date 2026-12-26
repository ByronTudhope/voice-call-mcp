import { $, html, human, title, input, select, check, button, options, pill, empty, tabs, modal, values } from './view.js';

const days = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const yesNo = { true: 'On', false: 'Off', '': 'Use default' };
const lines = ['android','landline'];
const routes = { direct: 'Ring through', 'ring-first': 'Ring first', agent: 'Agent', voicemail: 'Voicemail', default: 'Default' };
export const routeName = id => routes[id] || human(id);

export function notices(settings) {
  if (!settings.restart) return '';
  return html`<div class="notice"><strong>Pending changes</strong>${settings.notices.map(text => html`<div>${text}</div>`)}</div>`;
}

function field(f) {
  const { key, value, secret } = f;
  const json = ['INBOUND_SCHEDULE','VOICE_GREETINGS'].includes(key);
  const label = key.replace(/^MCP_(ANDROID|LANDLINE)_/, '');
  const control = f.options ? html`<select name="${key}">${options(f.options.map(x => [x, yesNo[x] ?? human(x)]), value)}</select>` :
    json ? html`<textarea name="${key}" rows="6" spellcheck="false">${value ? JSON.stringify(JSON.parse(value), null, 2) : '[]'}</textarea>` :
    html`<input name="${key}" type="${secret ? 'password' : 'text'}" value="${secret ? '' : value}"
      placeholder="${secret ? (f.configured ? 'Saved · leave blank to keep' : 'Not set') : 'Default'}" autocomplete="${secret ? 'new-password' : 'off'}">`;
  return html`<div class="setting ${json ? 'wide' : ''}"><label><span>${title(label)} ${f.pending ? pill('pending') : ''}</span>${control}</label>
    <small>${key} · ${f.pbx ? 'PBX reload' : human(f.source)}</small>
    ${secret && f.configured && /^(DASHBOARD_PASSWORD|CALL_WEBHOOK_URL|XAI_API_KEY|CALL_WEBHOOK_SECRET|SIPERB_PASSWORD)$/.test(key) ?
      check('Clear saved value','clear_' + key,false) : ''}</div>`;
}

export function formChanges(form, settings) {
  const data = values(form);
  const changes = {};
  for (const f of settings.fields) {
    const key = f.key;
    if (!Object.hasOwn(data, key)) continue;
    if (data['clear_' + key]) { changes[key] = ''; continue; }
    const value = data[key];
    if (f.secret && !value) continue;
    if (['INBOUND_SCHEDULE','VOICE_GREETINGS'].includes(key)) {
      let normal;
      try { normal = JSON.stringify(JSON.parse(value || '[]')); }
      catch { throw new Error('Check the JSON in ' + key + '.'); }
      if (normal !== JSON.stringify(JSON.parse(f.value || '[]'))) changes[key] = normal;
    } else if (value !== f.value) changes[key] = value;
  }
  return changes;
}

export function settingsForm(settings) {
  const groups = [...new Set(settings.fields.map(f => f.group))];
  return html`${notices(settings)}<form id="settings" class="panel">
    <div class="panelhead"><input id="fieldSearch" type="search" placeholder="Find a setting" aria-label="Find a setting">
      <button class="primary">Save changes</button></div>
    ${groups.map(group => html`<details class="group" ${group === 'Identity' ? 'open' : ''}>
      <summary>${group}</summary><div class="fields">${settings.fields.filter(f => f.group === group).map(field)}</div>
      </details>`)}
    <p class="empty" id="noMatches" hidden>No matching settings.</p>
  </form>`;
}

export function filterSettings(search) {
  let matches = 0;
  for (const group of document.querySelectorAll('.group')) {
    let count = 0;
    for (const item of group.querySelectorAll('.setting')) {
      const text = group.querySelector('summary').textContent + ' ' + item.textContent;
      item.hidden = !text.toLowerCase().replaceAll('_',' ').includes(search.replaceAll('_',' '));
      if (!item.hidden) count++;
    }
    group.hidden = !count;
    group.open = !!search && !!count;
    matches += count;
  }
  $('#noMatches').hidden = !!matches;
}

export function routing(settings, tab, rules) {
  const top = tabs({ inbound: 'Incoming calls', outbound: 'Outgoing calls' }, tab, 'routingTab');
  if (tab === 'outbound') {
    const fields = settings.fields.filter(f => f.key.startsWith('MCP_'));
    return html`${top}${notices(settings)}<form id="rates" class="panel padded stack">
      <h2>Gateway selection</h2>
      <div class="fields">${fields.filter(f => f.group === 'Gateways').map(field)}</div>
      <p class="muted">Use calling codes such as 1,44 for country lists. Enter rates as prefix:price, separated by commas. The longest matching prefix wins.</p>
      ${lines.map(line => html`<details open><summary>${human(line)}</summary>
        <div class="fields">${fields.filter(f => f.group === human(line)).map(field)}</div></details>`)}
      <div class="row wrap bottom">${input('International number','destination','','tel')}
        ${button('Preview cost','previewRate')}<button class="primary push">Save routing</button></div>
      <output id="preview" aria-live="polite"></output></form>`;
  }
  const previewDate = new Date();
  const local = new Date(previewDate.getTime() - previewDate.getTimezoneOffset()*60000).toISOString().slice(0,16);
  return html`${top}${notices(settings)}<div class="panel">
    <div class="panelhead"><h2>Schedule</h2>${button('Add rule','rule','','','add')}</div>
    ${rules.length ? rules.map((rule, i) => html`<div class="line"><div><strong>${rule.name}</strong>
      <small>${human(rule.line)} · ${rule.days ? rule.days.map(d => days[d-1]).join(', ') : [rule.date,rule.through].filter(Boolean).join(' – ')}
      · ${rule.start || '00:00'}–${rule.end || '24:00'}</small>
      ${rule.callbackPriority ? html`<small>Expected callbacks go to the agent first</small>` : ''}</div>
      <div class="row wrap">${pill(routeName(rule.route))}${button('Edit','rule',i)}</div></div>`) :
      empty('No schedule. Incoming calls follow the default screening and voicemail settings.')}
    <div class="buttons bar">${button('Save schedule','saveRules','','primary')}</div></div>
    <form id="previewSchedule" class="panel padded stack"><h2>Preview a route</h2>
      <div class="row wrap bottom">${select('Line','line',lines,'android')}${input('Time on this device','at',local,'datetime-local',true)}
      <button>Preview route</button></div><output id="preview" aria-live="polite"></output></form>`;
}

export function ruleEditor(rule = {}, index = '') {
  const weekly = !rule.date;
  modal(index === '' ? 'Add schedule rule' : 'Edit schedule rule', html`<form id="rule" data-index="${index}" class="stack">
    ${input('Rule name','name',rule.name,'text',true)}
    <div class="fields">${select('Line','line',lines,rule.line)}
      ${select('When','when',[['week','Each week'],['date','Holiday or date range']],weekly?'week':'date')}</div>
    <div id="weekly" class="row wrap">${days.map((d,i)=>check(d,'days',(rule.days || [1,2,3,4,5]).includes(i+1),i+1))}</div>
    <div id="dated" class="fields">${input('First date','date',rule.date,'date')}${input('Last date (optional)','through',rule.through,'date')}</div>
    <div class="fields">${input('Starts (owner time)','start',rule.start || '00:00','time',true)}
      ${input('Ends (blank for midnight)','end',rule.end === '24:00' ? '' : rule.end,'time')}</div>
    ${select('Route','route',Object.entries(routes).slice(0,4),rule.route || 'agent')}
    <div id="ring" class="fields">${input('Phone extension','target',rule.target || '1005')}
      ${input('Ring for seconds','ringSeconds',rule.ringSeconds || 30,'number')}</div>
    <div id="fallback">${select('If unavailable','fallback',['agent','voicemail'],rule.fallback)}</div>
    ${check('Send expected callbacks to the agent first','priority',rule.callbackPriority)}
    <div class="buttons">${index !== '' ? button('Remove rule','removeRule',index,'danger') : ''}
      <button class="primary">Apply to draft</button></div></form>`);
  ruleVisibility();
}

export function ruleVisibility() {
  const { when, route } = values($('#rule'));
  $('#weekly').hidden = when !== 'week';
  $('#dated').hidden = when === 'week';
  $('#ring').hidden = !['direct','ring-first'].includes(route);
  $('#fallback').hidden = route !== 'ring-first';
}

export function readRule(form) {
  const f = values(form);
  const rule = { name:f.name, line:f.line, start:f.start, end:f.end || '24:00', route:f.route, callbackPriority:!!f.priority };
  if (f.when === 'week') rule.days = new FormData(form).getAll('days').map(Number);
  else { rule.date = f.date; if (f.through) rule.through = f.through; }
  if (['direct','ring-first'].includes(rule.route)) {
    rule.target = f.target;
    rule.ringSeconds = Number(f.ringSeconds);
  }
  if (rule.route === 'ring-first') rule.fallback = f.fallback;
  return rule;
}
