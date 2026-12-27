import { html, $, button, link, input, select, check, values, human, tabs, icon, empty } from './view.js';
import { notices, settingsForm, linesList } from './settings.js';

const days = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const lines = ['android','landline'];
const routes = { direct:'Ring a phone only', 'ring-first':'Ring a phone, then try another option', agent:'Assistant', voicemail:'Voicemail' };

export function routeName(p, caller = 'trusted') {
  const action = caller === 'expected' ? p.callback : p.ordinary;
  const ring = (target,seconds) => 'Ring ' + (p.phones?.[target] || target) + ' for ' + seconds + 's';
  const blocked = p.screening && caller === 'unknown';
  if (action === 'direct') return ring(p.rule.target,p.rule.ringSeconds ?? 30);
  if (action === 'ring-first') return ring(p.rule.target,p.rule.ringSeconds ?? 30) + ' → ' +
    (blocked ? 'Busy signal' : p.rule.fallback === 'agent' ? p.agent : 'Voicemail');
  if (blocked) return p.screenedTarget ? ring(p.screenedTarget,30) : 'Busy signal';
  if (action === 'default' && p.voicemail === 'unavailable') return ring(p.target,p.seconds) + ' → Voicemail';
  if (action === 'voicemail' || (action === 'default' && p.voicemail === 'always')) return 'Voicemail';
  return p.agent + ' answers';
}

export function routeResult(p,caller) {
  return html`<div class="route-result">${icon('routing')}<div><strong>${routeName(p,caller)}</strong>
    <small>${p.rule?.name || 'No scheduled rule · regular answering settings'} · ${p.local.replace('T',' ')} (${p.timezone})</small>
    ${caller === 'unknown' && p.screening ? html`<small>Screening keeps unknown callers from reaching the assistant.</small>` : ''}</div></div>`;
}

export function routing(settings, tab, rules, section, phones) {
  const top = tabs({ inbound:'Who answers', outbound:'Which line to use' },tab,'routingTab');
  if (tab === 'outbound') return html`${top}${notices(settings)}
    <div class="split"><div class="stack">${section !== 'outgoing' ? link('← Outgoing calls','lineSection','outgoing') : ''}
      ${settingsForm(settings,section)}</div><div class="stack">
      ${linesList(settings,false)}
      <form class="panel padded stack compact" id="rates"><h2>Check a number</h2>
        <p class="muted">Compare prices and see which line would be used. No call is made.</p>
        ${input('Phone number with country code','destination','','tel',true)}
        <button>Check route & price</button><output id="preview" aria-live="polite"></output></form>
    </div></div>`;
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset()*60000).toISOString().slice(0,16);
  const zone = settings.fields.find(f => f.key === 'OWNER_TIMEZONE').value;
  return html`${top}${notices(settings)}<div class="split"><div class="stack">
    <section class="panel"><div class="panelhead"><h2>Answering schedule</h2>${button('Add rule','rule','','primary','add')}</div>
      <div class="foot">${icon('clock')} ${zone} · Specific dates take priority over weekly hours.</div>
      ${rules.length ? rules.map((rule,i) => html`<div class="line rule"><div><strong>${rule.name}</strong>
        <small>${human(rule.line)} · ${rule.days ? rule.days.map(d => days[d-1]).join(', ') : [rule.date,rule.through].filter(Boolean).join(' – ')}
        · ${rule.start || '00:00'}–${rule.end || '24:00'}</small>
        <div class="route-desc">${icon('arrow')} ${routeName({ rule, ordinary:rule.route, agent:'Assistant', phones })}</div>
        ${rule.callbackPriority ? html`<small>Expected calls go straight to the assistant.</small>` : ''}</div>
        ${button('Edit','rule',i)}</div>`) : empty('No scheduled changes. Your regular answering settings apply all day.')}</section>
    <section class="panel"><div class="panelhead"><h2>Outside scheduled hours</h2>${link('Edit','answering')}</div>
      <div id="ordinary"></div></section>
    </div>
    <form class="panel padded stack compact" id="previewSchedule"><h2>Who would answer?</h2>
      ${select('Line','line',lines,'android')}
      ${select('Caller','caller',[['trusted','Trusted number'],['unknown','Unknown number'],['expected','Expected call']],'trusted')}
      ${input('When · ' + Intl.DateTimeFormat().resolvedOptions().timeZone,'at',local,'datetime-local',true)}
      <output id="preview" aria-live="polite"></output></form></div>`;
}

export function ruleEditor(rule = {}, index = '', zone = 'UTC', phones = {}) {
  const weekly = !rule.date;
  modal(index === '' ? 'Add answering rule' : 'Edit answering rule', html`<form id="rule" data-index="${index}" class="stack">
    ${input('Name this rule','name',rule.name,'text',true)}
    <div class="fields">${select('Line','line',lines,rule.line)}
      ${select('When','when',[['week','Each week'],['date','Holiday or date range']],weekly?'week':'date')}</div>
    <div id="weekly" class="row wrap">${days.map((d,i)=>check(d,'days',(rule.days || [1,2,3,4,5]).includes(i+1),i+1))}</div>
    <div id="dated" class="fields">${input('First date','date',rule.date,'date')}${input('Last date (optional)','through',rule.through,'date')}</div>
    <div class="fields">${input('Start · ' + zone,'start',rule.start || '00:00','time',true)}
      ${input('Ends (blank for midnight)','end',rule.end === '24:00' ? '' : rule.end,'time')}</div>
    ${select('Who answers','route',Object.entries(routes),rule.route || 'agent')}
    <div id="ring" class="fields"><label>Ring this phone<input list="extensions" name="target" value="${rule.target || '1005'}" pattern="[0-9]{3,7}"></label>
      <datalist id="extensions">${Object.entries(phones).filter(([id]) => /^\d{3,7}$/.test(id)).map(([id,name]) => html`<option value="${id}">${name}</option>`)}</datalist>
      ${input('Ring for (seconds)','ringSeconds',rule.ringSeconds || 30,'number')}</div>
    <div id="fallback">${select('If unavailable','fallback',[['agent','Assistant'],['voicemail','Voicemail']],rule.fallback)}</div>
    ${check('Always send expected calls to the assistant','priority',rule.callbackPriority)}
    <div class="buttons">${index !== '' ? button('Remove rule','removeRule',index,'danger') : ''}
      <button class="primary">Save rule</button></div></form>`);
  ruleVisibility();
}

export function ruleVisibility() {
  const { when, route } = values($('#rule'));
  $('#weekly').hidden = when !== 'week';
  $('#dated').hidden = when === 'week';
  $('#ring').hidden = !['direct','ring-first'].includes(route);
  $('#fallback').hidden = route !== 'ring-first';
  for (const el of document.querySelectorAll('#rule input,#rule select')) el.disabled = !!el.closest('[hidden]');
  $('#dated input').required = when === 'date';
  for (const el of document.querySelectorAll('#ring input')) el.required = !$('#ring').hidden;
  const seconds = $('#rule [name=ringSeconds]');
  seconds.min = 1;
  seconds.max = 180;
}

export function readRule(form) {
  const f = values(form);
  const rule = { name:f.name, line:f.line, start:f.start, end:f.end || '24:00', route:f.route, callbackPriority:!!f.priority };
  if (f.when === 'week') {
    rule.days = new FormData(form).getAll('days').map(Number);
    if (!rule.days.length) throw new Error('Select at least one day.');
  }
  else { rule.date = f.date; if (f.through) rule.through = f.through; }
  if (['direct','ring-first'].includes(rule.route)) {
    rule.target = f.target;
    rule.ringSeconds = Number(f.ringSeconds);
  }
  if (rule.route === 'ring-first') rule.fallback = f.fallback;
  return rule;
}
