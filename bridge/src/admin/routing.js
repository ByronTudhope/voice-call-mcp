import { html, $, button, link, input, select, check, values, tabs, icon, empty, modal, displayDate, time } from './view.js';
import { assistantName } from './profiles.js';
import { notices } from './settings.js';
import { scheduleText } from './calendar.js';
import { durationMenu, extensionChoices, lengthText, gatewayLabel, unknownCallerAction } from './controls.js';

const get = (settings,key) => settings.fields.find(f=>f.key===key).value;
const routes = { direct:'Ring a phone', 'ring-first':'Ring a phone, then use a backup', agent:'Assistant', voicemail:'Voicemail' };
const gatewayName = (system,id)=>system.gateways.find(g=>g.id===id)?.name;
const hours = (plan,id) => plan.schedules.find(s=>s.id===id);
const condition = rule => rule.scheduleMatch === 'outside' ? 'Outside' : 'During';
const voicemailEnabled = settings => !settings.fields.some(field=>field.key==='VOICEMAIL_ENABLED' && field.value==='false');
export const phoneNames = settings => Object.fromEntries(settings.system.extensions.map(e=>[e.number,e.name + ' ('+e.number+')']));
export function routeName(p, caller = 'trusted') {
  const action = caller === 'expected' ? p.callback : p.ordinary;
  const ring = (target,seconds) => 'Ring ' + (p.phones?.[target] || target) + ' for ' + lengthText(seconds);
  const blocked = p.screening && caller === 'unknown';
  const unknownAction = caller === 'unknown' ? p.unknownAction : undefined;
  const voicemail = p.voicemailEnabled === false ? 'Busy signal' : 'Voicemail';
  const alternative = unknownAction === 'agent' ? p.agent : unknownAction === 'voicemail' ? voicemail : undefined;
  if (action === 'direct') return ring(p.rule.target,p.rule.ringSeconds ?? 30);
  if (action === 'ring-first') return ring(p.rule.target,p.rule.ringSeconds ?? 30) + ' → ' +
    (blocked ? 'Busy signal' : alternative || (p.rule.fallback === 'agent' ? p.agent : voicemail));
  if (blocked) return p.screenedTarget ? ring(p.screenedTarget,30) : 'Busy signal';
  if (alternative) return unknownAction === 'agent' ? p.agent + ' answers' : alternative;
  if (action === 'voicemail') return voicemail;
  if (p.voicemailEnabled !== false && action === 'default' && p.voicemail === 'unavailable') return ring(p.target,p.seconds) + ' → ' + voicemail;
  if (p.voicemailEnabled !== false && action === 'default' && p.voicemail === 'always') return voicemail;
  return p.agent + ' answers';
}

export function routeResult(p,caller) {
  const label = p.rule?.scheduleMatch === 'outside' ? 'Outside ' + p.rule.name : p.rule?.name || 'Regular answering settings';
  return html`<div class="route-result">${icon('routing')}<div><strong>${routeName(p,caller)}</strong>
    <small>${label}${p.local ? ' · '+displayDate(p.local,{month:'short',day:'numeric'})+' '+time(p.local) : ''}</small></div></div>`;
}

function localNow(zone) {
  const parts = new Intl.DateTimeFormat('en-GB',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',
    hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
  const p = Object.fromEntries(parts.map(e=>[e.type,e.value]));
  return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute;
}

function incoming(settings,selected) {
  const {plan,system} = settings;
  const {gateways} = system;
  const zone = get(settings,'OWNER_TIMEZONE');
  const line = gateways.find(g=>g.id===selected) || gateways.find(g=>g.incoming) || gateways[0];
  const rules = plan.rules.map((r,i)=>({...r,i})).filter(r=>r.line===line.id);
  const scheduled = rules.filter(r=>r.scheduleId);
  const regular = rules.find(r=>!r.scheduleId);
  const phones = phoneNames(settings);
  const agent = assistantName(settings,line.id);
  const summarize = rule=>routeName({rule,ordinary:rule?.route||'default',agent:assistantName(settings,line.id,rule),phones,
    target:get(settings,'HANDOFF_TARGET'),seconds:get(settings,'VOICEMAIL_RING_SECONDS'),voicemail:get(settings,'VOICEMAIL_MODE'),
    voicemailEnabled:voicemailEnabled(settings)});
  const card = html`<div class="gateway-picks">${gateways.map(g=>html`<button type="button" data-do="incomingLine" data-id="${g.id}" aria-pressed="${g.id===line.id}">
      <span class="phone-icon">${icon(g.kind==='android'?'device':'calls')}</span>
      <span>${g.name}${!g.incoming || gatewayLabel(g) ? html`<small>${[gatewayLabel(g),g.incoming ? '' : 'Incoming off'].filter(Boolean).join(' · ')}</small>`:''}</span>
      ${g.id===line.id?icon('check'):''}</button>`)}</div>`;
  return html`${card}<div class="split"><div class="stack">
    <section class="panel">
      <div class="panelhead"><h2>Answering rules</h2>${link('Gateway settings','equipment','gateways:'+line.id)}</div>
      ${!line.incoming ? html`<div class="line"><strong>Incoming calls are off</strong>${button('Edit gateway','equipment','gateways:'+line.id)}</div>`:''}
      <div class="line rule"><div><small>${scheduled.length?'When no scheduled rule matches':'All calls'}</small>
        <strong>${summarize(regular)}</strong>
        ${regular?.callbackPriority ? html`<small>Expected calls go to ${assistantName(settings,line.id,regular)}.</small>`:''}</div>
        ${button('Edit','rule',regular ? String(regular.i) : 'regular:'+line.id)}</div>
      <div class="line rule"><div><small>Unknown callers${!line.screening || line.screening==='shared'?' · Shared setting':''}</small>
        <strong>${unknownCallerAction(settings,line.screening)}</strong></div>
        ${button('Edit screening','equipment','screening:'+line.id)}</div>
    </section>
    <section class="panel">
      <div class="panelhead"><h2>Scheduled changes</h2>${button('Add rule','rule','new:'+line.id,'primary','add')}</div>
      ${scheduled.length ? scheduled.map(rule=>{
        const schedule = hours(plan,rule.scheduleId);
        return html`<div class="line rule"><div>${link(condition(rule) + ' ' + schedule.name,'schedule',schedule.id)}
          <small>${scheduleText(schedule)} · Priority ${rule.priority ?? 0}</small>
          <div class="route-desc">${summarize(rule)}</div>
          ${rule.callbackPriority?html`<small>Expected calls go to ${assistantName(settings,line.id,rule)}.</small>`:''}</div>
          ${button('Edit','rule',rule.i)}</div>`;
      }) : empty('No scheduled rules.')}
      ${scheduled.length ? html`<p class="muted padded">Higher priority wins. At equal priority, single dates come before date ranges, weekly hours and rules outside a schedule. Remaining ties follow the order shown.</p>` : ''}
      <div class="foot">${icon('calendar')}${link('Manage schedules','page','schedules')}</div>
    </section>
    </div>
    ${line.incoming ? html`<form class="panel padded stack" id="previewSchedule" data-line="${line.id}">
      <h2>Test an incoming call</h2>
      ${select('Caller','caller',[['trusted','Trusted number'],['unknown','Unknown number'],['expected','Expected call']],'trusted')}
      ${scheduled.length ? select('Test using','ruleIndex',[['','A date and time'],...scheduled.map(r=>[String(r.i),condition(r)+' '+hours(plan,r.scheduleId).name])],''):''}
      ${input('When · ' + zone,'at',localNow(zone),'datetime-local',true)}
      <output id="preview" aria-live="polite"></output></form>`:''}
    </div>`;
}

function outgoing(settings) {
  const {system} = settings;
  const {gateways,policy} = system;
  const on = get(settings,'ENABLE_REAL_WORLD_DIALLING')==='true';
  return html`<div class="split">
    <div class="stack">
      <section class="panel"><div class="panelhead"><h2>Outgoing calls</h2>${link('Permissions','goSettings','outgoing')}</div>
        ${!on ? html`<div class="foot">${icon('lock')}External calls are off.</div>` : ''}
        <div class="line"><div><strong>${policy.mode==='auto' ? 'Lowest available price' : 'Use one gateway'}</strong>
          <small>${policy.mode==='auto' ? 'For equal prices · ' : ''}${gatewayName(system,policy.fixed) || 'No preferred gateway'}</small>
          ${policy.mode==='auto'?html`<small>If no price matches · ${gatewayName(system,policy.fallback) || 'Do not call'}</small>`:''}
        </div>${button('Edit','equipment','policy')}</div>
      </section>
      <section class="panel"><div class="panelhead"><h2>Gateways</h2>${link('Add gateway','equipment','gateways')}</div>
        ${gateways.map(g=>html`<div class="line">
          <div><strong>${g.name}</strong><small>${[gatewayLabel(g),g.outgoing?'Outgoing on':'Outgoing off'].filter(Boolean).join(' · ')}</small>
          ${g.outgoing ? html`<div class="row wrap gateway-links">
            ${link('Limit · '+lengthText(g.limits.maxSeconds),'equipment','gateways:'+g.id+':limits')}
            ${link('Rates & restrictions','equipment','gateways:'+g.id+':rates')}
          </div>`:''}</div>${button('Edit','equipment','gateways:'+g.id)}
        </div>`)}
      </section>
    </div>
    <form class="panel padded stack" id="rates"><h2>Test an outgoing call</h2>
      ${input('Number with country code','destination','','tel',true)}
      <button>Check gateway & price</button><output id="preview" aria-live="polite"></output></form>
  </div>`;
}

export function routing(settings,tab,selected) {
  const top = tabs({inbound:'Incoming',outbound:'Outgoing'},tab,'routingTab');
  if (!settings.system.gateways.length) return html`${top}${notices(settings)}
    <section class="panel padded stack"><h2>Add a gateway to start routing calls</h2>
    <div>${button('Add gateway','equipment','gateways','primary','add')}</div></section>`;
  return html`${top}${notices(settings)}${tab==='outbound'?outgoing(settings):incoming(settings,selected)}`;
}

export function ruleEditor(settings,index = '',draft = {}) {
  const {plan,system} = settings;
  const existing = index !== '' ? plan.rules[Number(index)] : undefined;
  const rule = {...existing,...draft};
  const regular = rule.scheduleId === '';
  const agent = assistantName(settings,rule.line);
  const labels = Object.entries(routes).map(([id,label])=>[id,id==='agent'?'Assistant':label]);
  if (regular) labels.unshift(['inherit','Use screening & voicemail settings']);
  const gateways = system.gateways.filter(g=>g.incoming || g.id===rule.line);
  const choices = plan.schedules.map(s=>[s.id,s.name,scheduleText(s)]);
  const target = rule.target || '';
  const outside = plan.rules.some(r=>r.line===rule.line && r.scheduleId);
  modal(regular?(outside?'When no scheduled rule matches':'Regular answering rule'):existing?'Edit answering rule':'Add answering rule',html`
    <form id="rule" data-index="${index}" class="stack">
      ${regular ? html`<input type="hidden" name="line" value="${rule.line}"><strong>${gatewayName(system,rule.line)}</strong>` :
        select('Gateway','line',gateways.map(g=>[g.id,g.name]),rule.line)}
      ${regular?html`<input type="hidden" name="scheduleId" value="">`:
        html`<div class="stack compact">${choices.length ? select('Schedule','scheduleId',choices,rule.scheduleId):''}
          <small id="scheduleHours"></small>${button('New schedule','scheduleForRule','','link','add')}</div>
          <div class="fields">
            ${select('Apply rule','scheduleMatch',[['inside','During the schedule'],['outside','Outside the schedule']],rule.scheduleMatch || 'inside')}
            <label>Priority<input type="number" name="rulePriority" min="0" max="100" step="1" value="${rule.priority ?? 0}" required></label>
          </div>`}
      ${select('Who answers','route',labels,rule.route || (regular?'inherit':'agent'))}
      ${regular ? html`<small id="inherited">${routeName({ordinary:'default',phones:phoneNames(settings),
        agent,voicemail:get(settings,'VOICEMAIL_MODE'),target:get(settings,'HANDOFF_TARGET'),seconds:get(settings,'VOICEMAIL_RING_SECONDS'),
        voicemailEnabled:voicemailEnabled(settings)})}</small>`:''}
      <div id="ring" class="fields">
        ${select('Ring this phone','target',[['','Choose an extension'],...extensionChoices(settings,target)],target)}
        ${durationMenu('Ring for','ringSeconds',rule.ringSeconds || 30)}
      </div>
      ${!system.extensions.length ? html`<small id="noExtension">Add a phone in Settings → Extensions to make it ring here.</small>`:''}
      <div id="fallback">${select('If no one answers','fallback',[['agent','Assistant'],['voicemail','Voicemail']],rule.fallback)}</div>
      ${settings.library?.profiles.some(p=>p.enabled) ? html`<div id="ruleProfile">
        ${select('Assistant','profileId',[['','Use line setting · '+agent],...settings.library.profiles.filter(p=>p.enabled).map(p=>[p.id,p.name])],rule.profileId)}</div>`:''}
      <div id="priority">${check('Send expected calls straight to the assistant','callbackPriority',rule.callbackPriority)}
        <small>Applies to numbers with an open request in Expected calls.</small></div>
      <div class="buttons">${existing && !regular ? button('Remove rule','removeRule',index,'danger'):button('Cancel','close')}
        <button class="primary">Save rule</button></div>
    </form>`);
  ruleVisibility(settings);
}

export function ruleVisibility(settings) {
  const form = $('#rule');
  const {route,line} = values(form);
  const schedule = form.elements.scheduleId;
  if (schedule?.tagName === 'SELECT') {
    const linked = settings.plan.rules.filter((rule,i)=>rule.line===line && String(i)!==form.dataset.index);
    const taken = (id,condition) => linked.some(rule=>rule.scheduleId===id && (rule.scheduleMatch || 'inside')===condition);
    for (const option of schedule.options) option.disabled = taken(option.value,'inside') && taken(option.value,'outside');
    if (!schedule.selectedOptions.length || schedule.selectedOptions[0].disabled) {
      schedule.selectedIndex = Array.from(schedule.options).findIndex(o=>!o.disabled);
    }
    schedule.closest('label').hidden = schedule.selectedIndex === -1;
    const match = form.elements.scheduleMatch;
    for (const option of match.options) option.disabled = taken(schedule.value,option.value);
    if (match.selectedOptions[0]?.disabled) match.selectedIndex = Array.from(match.options).findIndex(o=>!o.disabled);
  }
  if ($('#inherited')) $('#inherited').hidden = route !== 'inherit';
  $('#ring').hidden = !['direct','ring-first'].includes(route);
  $('#fallback').hidden = route!=='ring-first';
  $('#priority').hidden = route==='agent' || route==='inherit';
  if ($('#ruleProfile')) {
    $('#ruleProfile').hidden = route==='inherit' || !(route==='agent' || form.elements.callbackPriority.checked ||
      (route==='ring-first' && form.elements.fallback.value==='agent'));
    form.elements.profileId.options[0].textContent = 'Use line setting · '+assistantName(settings,line);
  }
  if ($('#noExtension')) $('#noExtension').hidden = $('#ring').hidden;
  for (const el of form.querySelectorAll('input,select')) el.disabled = !!el.closest('[hidden]');
  const needsSchedule = !schedule || schedule.disabled;
  if ($('#scheduleHours')) $('#scheduleHours').textContent = needsSchedule ?
    (schedule ? 'This gateway uses all your schedules. Edit a rule or create another schedule.' : 'Create a schedule to set the hours.') :
    scheduleText(hours(settings.plan,schedule.value));
  form.querySelector('.primary').disabled = !line || needsSchedule || (route === 'inherit' && form.dataset.index === '') ||
    (!$('#ring').hidden && !settings.system.extensions.length);
}
export function readRule(form,partial = false) {
  const f = values(form);
  if (!partial && f.scheduleId===undefined) throw new Error('Create a schedule first.');
  const rule = {line:f.line,scheduleId:f.scheduleId,route:f.route,callbackPriority:!!f.callbackPriority};
  if (f.scheduleMatch) rule.scheduleMatch = f.scheduleMatch;
  if (f.rulePriority !== undefined) rule.priority = Number(f.rulePriority);
  if (f.profileId) rule.profileId=f.profileId;
  if (['direct','ring-first'].includes(rule.route)) {
    if (!partial && !f.target) throw new Error('Choose the extension that should ring.');
    rule.target = f.target;
    rule.ringSeconds = Number(f.ringSeconds);
  }
  if (rule.route==='ring-first') rule.fallback = f.fallback;
  return rule;
}
