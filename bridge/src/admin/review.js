import { html, human, button } from './view.js';
import { choices, names } from './labels.js';
import { lengthText, unknownCallerAction } from './controls.js';
import { assistantName } from './profiles.js';
import { phoneNames, routeName, outgoingModes } from './routing.js';
import { scheduleText } from './calendar.js';

const lookup = (rows,id) => rows.find(row=>row.id===id)?.name;
const join = parts => parts.filter(Boolean).join(' · ');
const onOff = value => value ? 'On' : 'Off';

function scheduleValues(settings) {
  const {plan,system} = settings;
  const phones = phoneNames(settings);
  const routes = plan.rules.map(rule=>{
    const schedule = lookup(plan.schedules,rule.scheduleId);
    const when = schedule ? (rule.scheduleMatch==='outside'?'Outside ':'During ')+schedule : 'Regular hours';
    const agent = assistantName(settings,rule.line,rule);
    const result = routeName({ordinary:rule.route,rule,agent,phones,
      voicemailEnabled:settings.fields.find(f=>f.key==='VOICEMAIL_ENABLED')?.value!=='false'});
    return join([lookup(system.gateways,rule.line) || 'Missing gateway',when,result,
      rule.callbackPriority && 'Expected calls go to '+agent,rule.priority && 'Priority '+rule.priority]);
  });
  return [...plan.schedules.map(s=>join([s.name,scheduleText(s)])),...routes].join('\n') || 'No schedules or rules';
}

function nextValue(field,settings,choicesFor) {
  const {key,value,secret,configured} = field;
  if (secret) return configured ? 'Updated' : 'Cleared';
  if (key==='INBOUND_SCHEDULE') return scheduleValues(settings);
  if (key==='VOICE_GREETINGS') return JSON.parse(value || '[]').map(g=>join([human(g.direction),g.text])).join('\n') || 'No custom greetings';
  if (key==='HANDOFF_ALLOWED_MODES') return value.split(',').map(v=>choices[v.trim()]).join(', ') || 'Off';
  if (key==='VOICE_LANGUAGES') {
    const language = new Intl.DisplayNames('en',{type:'language'});
    return value ? value.split(',').map(code=>language.of(code.trim())).join(', ') : 'Any language';
  }
  if (key==='MAX_CALL_SECONDS' && value==='0') return 'No limit';
  if (key.endsWith('_SECONDS') && value) return lengthText(+value);
  if (key.endsWith('_MS') && value) return lengthText(+value/1000);
  if (key==='SCREENED_RING_EXTENSION') return unknownCallerAction(settings,value || 'busy');
  if (key==='AI_CALLER_ID_NAME' && !value) return assistantName(settings);
  if (key==='GROK_VOICE' && value) return human(value);
  const option = choicesFor(field,settings)?.find(([id])=>id===value);
  return option?.[1] || value || 'Not set';
}

// Show only allowlisted, already-sanitised values. A credential edit can
// change the connection without changing any of its other visible fields.
function equipmentValues(settings,change) {
  const {system} = settings;
  const {collection,id,keys,added,removed} = change;
  const {policy,gateways,assistants} = system;
  const type = {gateways:'Gateway',extensions:'Extension',providers:'SIP provider',assistants:'Agent'}[collection];
  if (change.external) return [removed?'Removed from destinations':added?'Added to destinations':'Destination updated',
    removed || lookup(system.extensions,id)];
  if (removed) return [type+' removed',removed];
  if (collection==='serviceNumber') return ['Assistant extension',system.serviceNumber];
  if (collection==='policy') {
    const routing = keys.some(k=>k!=='assistantId');
    return [routing?'Outgoing calls':'Call notifications',join([
      routing && outgoingModes[policy.mode],routing && lookup(gateways,policy.fixed),
      routing && policy.mode==='auto' && 'If unpriced, '+(lookup(gateways,policy.fallback) || 'do not call'),
      keys.includes('assistantId') && (lookup(assistants,policy.assistantId) || 'Notifications off'),
    ])];
  }
  const row = system[collection].find(item=>item.id===id);
  const values = [row.name];
  if (collection==='gateways') {
    values.push(human(row.kind),'Incoming '+onOff(row.incoming),'Outgoing '+onOff(row.outgoing));
    if (keys.includes('limits')) values.push('Maximum '+(row.limits.maxSeconds ? lengthText(row.limits.maxSeconds) : 'unlimited'),
      'Ring for '+lengthText(row.limits.ringSeconds),'Simultaneous calls '+row.limits.simultaneous,'Initial limit '+lengthText(row.limits.defaultSeconds));
    if (keys.includes('screening')) values.push('Unknown callers · '+unknownCallerAction(settings,row.screening));
    if (keys.includes('assistantId') || keys.includes('notifications')) values.push(row.notifications ?
      'Notify '+(lookup(assistants,row.assistantId || policy.assistantId) || 'no one') : 'Notifications off');
    if (keys.includes('setupFingerprint')) values.push(row.setupConfirmed?'Device setup confirmed':'Device setup required');
  }
  if (collection==='extensions') values.push('Ext. '+row.number,lookup(system.providers,row.providerId) || 'Local phone');
  if (collection==='providers') values.push(row.kind==='sip'?'SIP': 'Siperb',row.host && row.host+':'+row.port,row.ip);
  if (collection==='assistants') values.push(system.assistantTypes[row.kind],row.hasAddress ? 'Webhook on':'Webhook off');
  const labels = {username:'Sign-in name',endpoint:'Connection',callback:'Phone number',deviceAddress:'Server',ataIp:'Adapter',
    nationalPrefix:'Domestic prefix',internationalPrefix:'International prefix',currency:'Currency',transport:'Transport',
    allow:'Allowed countries',block:'Blocked countries',denied:'Blocked prefixes',rates:'Rates',dialFormat:'Dialling format',
    dialExternal:'External calls',dialAssistant:'Call assistant',callable:'Receive calls',localOnly:'Local only',
    transcript:'Include transcript',events:'Events',timeoutSeconds:'Timeout',auth:'Authentication'};
  for (const key of keys) {
    if (!labels[key]) continue;
    const v = row[key];
    if (added && (v==null || v.length===0)) continue;
    const display = typeof v==='boolean' ? onOff(v) : Array.isArray(v) ? v.map(item=>human(item)).join(', ') :
      key==='timeoutSeconds' ? lengthText(v) : choices[v] || v;
    values.push(labels[key]+' '+(display || 'cleared'));
  }
  for (const [key,label,flag] of [['password','Password','hasPassword'],['secret','Webhook secret','hasSecret'],['url','Webhook address','hasAddress']]) {
    if (!added && keys.includes(key)) values.push(label+(row[flag]?' updated':' cleared'));
  }
  return [type+(added?' added':' updated'),join(values)];
}

export function changeReview(settings,choicesFor) {
  const {system,fields} = settings;
  const groups = fields.filter(f=>f.pending && (!f.undoFields || f.undoFields[0]===f.key));
  const equipment = system.changes || [];
  const unchanged = system.pending && !equipment.length;
  const row = ([label,value])=>html`<div class="review-value"><span>${label}</span><strong>${value}</strong></div>`;
  return html`<details open class="pending-review"><summary>Review changes (${groups.length+equipment.length})</summary>
    ${groups.map(field=>{
      const keys = field.undoFields || [field.key];
      return html`<div class="line"><div>${keys.map(key=>row([names[key],nextValue(fields.find(f=>f.key===key),settings,choicesFor)]))}${field.hostOnly?html`<small>Separate from phone setup</small>`:''}</div>
        ${field.undo ? html`<button type="button" class="link" data-do="discardPendingSetting" data-id="${field.key}"
          aria-label="Undo ${keys.map(key=>names[key]).join(' and ')}">Undo</button>`:''}</div>`;
    })}
    ${unchanged ? html`<div class="line">Phone settings match the current configuration.</div>`:''}
    ${equipment.map(change=>html`<div class="line">${row(equipmentValues(settings,change))}</div>`)}
    ${settings.apply ? html`<div class="foot">${button('Discard server changes','discardDeployment','','link danger')}</div>` : ''}
  </details>`;
}
