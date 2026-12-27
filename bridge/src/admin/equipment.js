import { $, html, button, icon, input, select, link, modal, check, empty, values } from './view.js';
import { sections } from './labels.js';
import { countryOptions, multi, durationMenu, switchRow, lengthText, gatewayLabel, unknownCallerAction } from './controls.js';

const titles = {gateways:'gateway',extensions:'extension',providers:'SIP provider',assistants:'agent connection'};
const kinds = {android:'Android',landline:'Landline',siperb:'Siperb',sip:'SIP over TLS'};
const lookup = (rows,id) => rows.find(r=>r.id===id);
const prefix = (settings,key) => settings.fields.find(f=>f.key === key).value;
const badges = gateway=>html`<div class="badges">
  ${gateway.incoming ? html`<span>${icon('inbound')}Incoming</span>` : ''}
  ${gateway.outgoing ? html`<span>${icon('outbound')}Outgoing</span>` : ''}
  ${!gateway.incoming && !gateway.outgoing ? html`<span>Off</span>`:''}</div>`;
const assistantChoices = (system,inherit = false)=>[
  ...(inherit ? [['','Follow shared setting',lookup(system.assistants,system.policy.assistantId)?.name || 'No notifications']] : []),
  [inherit ? 'off':'','No notifications'],
  ...system.assistants.map(a=>[a.id,a.name,system.assistantTypes[a.kind]])];
const rowEdit = (kind,id) => button('Edit','equipment',kind+':'+id);
function equipmentRow(system,kind,item) {
  const label = {
    gateways:gatewayLabel(item),extensions:[item.number,lookup(system.providers,item.providerId)?.name || 'Local phone'].join(' · '),
    providers:[kinds[item.kind],item.host].join(' · '),assistants:system.assistantTypes[item.kind],
  }[kind];
  const assigned = system.gateways.filter(g=>g.assistantId===item.id);
  return html`<div class="line equipment-row">
    <div class="row"><span class="phone-icon">${icon(kind === 'gateways' && item.kind === 'android' ? 'device':sections[kind][1])}</span>
      <div>${link(item.name,'equipment',kind+':'+item.id)}${label ? html`<small>${label}</small>` : ''}
        ${system.incomplete?.includes(item.id) ? html`<small class="error">Finish setup</small>` : ''}
        ${kind === 'assistants' ? html`<small>${[item.id===system.policy.assistantId?'All unassigned calls':'',...assigned.map(g=>g.name)].filter(Boolean).join(' · ') || 'Not assigned'}</small>`:''}
      </div></div>
    <div class="row">${kind === 'gateways' ? html`${badges(item)}${button(item.setupConfirmed?'Setup confirmed':'Device setup','equipment',kind+':'+item.id+':setup','link')}` : ''}${rowEdit(kind,item.id)}</div></div>`;
}

export function equipmentPanel(settings,kind) {
  const system = settings.system;
  const list = system[kind];
  const help = {
    gateways:'Add the mobile phone or landline adapter that carries calls.',
    providers:'Add your SIP provider, then connect an extension to the account.',
    extensions:'Add a desk phone, a softphone or a provider account.',
    assistants:'Connect an agent to receive selected events by webhook.',
  };
  const policy = system.policy;
  return html`<section class="panel">
    <div class="panelhead"><h2>${sections[kind][0]}</h2>${button('Add '+titles[kind],'equipment',kind,'primary','add')}</div>
    ${list.length ? list.map(item=>equipmentRow(system,kind,item)) : empty(help[kind])}
    ${kind === 'gateways' ? html`<div class="foot">${link('Set up call routing','page','routing')}</div>` : ''}
    ${kind === 'providers' ? html`<div class="foot">${link('Manage extensions','section','extensions')}</div>` : ''}
    ${kind === 'extensions' ? html`<div class="foot">${link('Manage SIP providers','section','providers')}</div>` : ''}
  </section>
  ${kind === 'gateways' ? html`<section class="panel">
    <div class="line"><div><strong>External calls</strong><small>${prefix(settings,'ENABLE_REAL_WORLD_DIALLING') === 'true' ? 'Allowed on enabled gateways':'Blocked on all gateways'}</small></div>${button('Edit','section','outgoing')}</div>
    <details class="advanced"><summary>Advanced</summary>
      <div class="line"><div><strong>System-wide limits</strong><small>Applies to every gateway and internal call.</small></div>${button('Edit','section','safeguards')}</div>
    </details></section>` : ''}
  ${kind === 'extensions' ? html`<div class="panel"><div class="line"><div><strong>Call the assistant</strong><small>Dial ${system.serviceNumber} from an internal phone</small></div>
    ${button('Edit','equipment','serviceNumber')}</div></div>` : ''}
  ${kind === 'assistants' ? html`<section class="panel">
    ${list.length ? html`<div class="line"><div><strong>Calls without an assignment</strong><small>${lookup(list,policy.assistantId)?.name || 'No notifications'}</small></div>
      ${button('Edit','equipment','recipient')}</div>
      <div class="foot">${link('Choose recipients by gateway','section','gateways')}</div>` : ''}
    <div class="line"><div><strong>Service limits</strong><small>Reply time, request limits and private listener</small></div>
      ${button('Edit','section','clients')}</div></section>` : ''}`;
}

function password(row,key='password',label='Password') {
  const saved = key === 'password' ? row.hasPassword : key === 'url' ? row.hasAddress : row.hasSecret;
  return html`<label>${label}<input type="password" name="${key}" autocomplete="new-password"
    data-saved="${saved?'yes':'no'}" ${!saved && key !== 'secret'?'required':''} placeholder="${saved?'Saved · type to replace':key==='url'?'https://…':''}"></label>`;
}

function prefixItem(number = '',price) {
  return html`<div class="entry"><div class="${price===undefined?'':'fields'}">
      <label>Number starts with<input type="tel" name="prefix" value="${number}" maxlength="16" placeholder="+44" required></label>
      ${price===undefined?'':html`<label>Price per minute<input name="price" type="number" min="0" step="any" value="${price}" required></label>`}
    </div><button type="button" class="icon" data-do="removePrefix" aria-label="Remove prefix">${icon('close')}</button></div>`;
}
export function insertPrefix(kind) {
  const container = $('#'+kind+'-rows');
  container.insertAdjacentHTML('beforeend',prefixItem('',kind==='rates'?'':undefined));
  container.lastElementChild.querySelector('input').focus();
}

function callLimits(settings,row) {
  const limits = row.limits || {defaultSeconds:prefix(settings,'DEFAULT_CALL_SECONDS'),maxSeconds:prefix(settings,'MAX_CALL_SECONDS'),
    simultaneous:1,ringSeconds:prefix(settings,'RING_TIMEOUT_SECONDS')};
  const ceiling = +prefix(settings,'MAX_CALL_SECONDS');
  return html`<div class="fields">
    ${durationMenu('Starting time limit','defaultSeconds',limits.defaultSeconds,true)}
    ${durationMenu('Maximum call length','maxSeconds',limits.maxSeconds,true)}
    ${durationMenu('Wait for an answer','ringSeconds',limits.ringSeconds)}
    <label>Simultaneous calls<input name="simultaneous" type="number" value="${limits.simultaneous}" required min="1" max="128"></label>
  </div><small>Calls use the starting limit unless the assistant requests a different length. The system maximum is ${lengthText(ceiling)}.</small>`;
}

function screeningOptions(settings,row) {
  const choices = [
    ['shared','Shared setting · '+unknownCallerAction(settings)],['busy','Busy signal'],
    ...settings.system.extensions.map(e=>[e.number,'Ring '+e.name+' ('+e.number+')']),
  ];
  return select('Unknown callers','screening',choices,row.screening || 'shared');
}

function gatewayFields(settings,row,focus) {
  const system = settings.system;
  const editing = !!row.id;
  const countries = countryOptions(settings,true);
  const rates = row.rates?.split(',').filter(Boolean) || [];
  return html`<div class="fields">
    ${input('Gateway name','name',row.name,'text',true)}
    ${select('Type','kind',[['android','Android'],['landline','Landline']],row.kind)}
  </div>
  <div class="stack compact">
    ${switchRow('Incoming calls','incoming',row.incoming ?? true)}
    <div id="unknownCallers">${screeningOptions(settings,row)}</div>
    ${switchRow('Outgoing calls','outgoing',row.outgoing)}
  </div>
  ${system.assistants.length || row.notifications===false ? select('Send notifications to','assistantId',assistantChoices(system,true),row.notifications===false ? 'off':row.assistantId):''}
  ${settings.library?.profiles.length ? select('Assistant on this line','profileId', [['','Use shared assistant'],...settings.library.profiles.filter(a=>a.enabled).map(a=>[a.id,a.name])],row.profileId):''}
  <details ${!editing ? 'open':''}><summary>Gateway sign-in</summary>
    <div class="fields">${input('Username','username',row.username,'text',true)}${password(row)}</div>
    ${button('Generate password','generatePassword','','link')}
    <small id="generatedNote" hidden>Copy this password to the device before saving. You won’t see it again.</small>
  </details>
  ${editing ? deviceSetup(settings,row,focus) : ''}
  <details ${focus==='limits'?'open':''}><summary>Calling limits</summary>${callLimits(settings,row)}</details>
  <details ${focus==='rates'?'open':''}><summary>Outgoing numbers & prices</summary>
    ${input('Return phone number (optional)','callback',row.callback,'tel')}
    <label>Allow calls to${multi('allow',countries,row.allow||[],'All countries','Allow calls to')}</label>
    <label>Block calls to${multi('block',countries,row.block||[],'None','Block calls to')}</label>
    <div class="stack compact" id="denied-rows">${(row.denied || []).map(n=>prefixItem(n))}</div>
    ${button('Block a number prefix','addPrefix','denied','link','add')}
    <h3>Rates in ${prefix(settings,'MCP_CARRIER_CURRENCY')}</h3>
    <div class="stack compact" id="rates-rows">${rates.map(pair=>prefixItem(...pair.trim().split(':')))}</div>
    ${button('Add rate','addPrefix','rates','link','add')}
  </details>
  <details><summary>Advanced</summary>
    ${select('Send numbers as','dialFormat',[['e164','International (+ and country code)'],['pstn','National or international prefix']],row.dialFormat)}
  </details>`;
}

function deviceSetup(settings,row,focus) {
  const host = prefix(settings,'HOST_LAN_IP');
  const landline = row.kind==='landline';
  const fields = [
    ['SIP server',host || 'Set the phone server address first'],
    ['Port','5070'],['Transport',landline ? 'UDP' : 'TCP or UDP'],
    ['User ID',row.username],['Authentication ID',row.username],
    ['Forward incoming calls to',settings.system.serviceNumber],['Audio codec','PCMU (G.711 μ-law) or PCMA'],
  ];
  return html`<details ${focus==='setup'?'open':''}><summary>Device setup</summary>
    <p>${landline?'On the HT813, open FXO Port and enable registration. Enter the forwarding extension under Unconditional Call Forward to VoIP.':'On the Android gateway, add a SIP account. Turn on registration and forward incoming mobile calls to the extension below.'}</p>
    ${fields.map(([key,val])=>html`<div class="line"><span>${key}</span><strong>${val}</strong></div>`)}
    <small>Use the password you set in Gateway sign-in. Change it there if you need a new one.</small>
    ${host?switchRow('I entered these settings on the device','setupConfirmed',row.setupConfirmed):link('Set phone server address','goSettings','phones')}
  </details>`;
}

function extensionFields(system,row) {
  return html`<div class="fields">${input('Phone name','name',row.name,'text',true)}
    ${input('Extension','number',row.number,'tel',true)}</div>
    ${select('SIP provider','providerId',[['','Local phone server'],...system.providers.map(p=>[p.id,p.name])],row.providerId)}
    <div id="providerUser">${input('Account username','username',row.username,'text',true)}</div>
    ${password(row)}
    <div class="stack compact">
      ${switchRow('Assistant can call this extension','callable',row.callable)}
      ${switchRow('Allow calls to the assistant','dialAssistant',row.dialAssistant ?? !!row.id)}
      ${switchRow('Allow calls to external numbers','dialExternal',row.dialExternal ?? row.owner)}
    </div>
    <details id="localPhone"><summary>Advanced</summary>
      ${check('Use loopback audio for a test phone','localOnly',row.localOnly)}
    </details>`;
}

function providerFields(row) {
  return html`<div class="fields">${input('Provider name','name',row.name,'text',true)}
    ${select('Type','kind',[['siperb','Siperb'],['sip','SIP over TLS']],row.kind)}</div>
    ${input('Server address','host',row.host,'text',true)}
    ${input('Provider IP address','ip',row.ip,'text',true)}
    <small>Outgoing registration · TLS</small>
    ${row.id ? html`<small>Changing the server address or port clears the passwords of the extensions using it.</small>` : ''}
    <details><summary>Advanced</summary>
      <label>Server port<input name="port" type="number" min="1" max="65535" required value="${row.port||5061}"></label>
    </details>`;
}
function assistantFields(system,row) {
  return html`<div class="fields">${input('Connection name','name',row.name,'text',true)}
      ${select('Type','kind',Object.entries(system.assistantTypes),row.kind || 'webhook')}</div>
    ${password(row,'url','Notification URL')}

    <div class="fields">
      ${select('Authentication','auth',[['hmac','Sign each request'],['bearer','Access token'],['none','No authentication']],row.auth)}
      <div id="credential">${password(row,'secret','Secret or token')}</div>
    </div>
    <label>Events${multi('events',[
      ['call_started','Call started'],['call_ended','Call ended'],['missed_call_screened','Missed call'],
      ['handoff_unanswered','Unanswered transfer'],['voicemail','Voicemail']],
      row.events ?? (row.id ? ['call_started','missed_call_screened','handoff_unanswered','voicemail',...(row.transcript?['call_ended']:[])] : []),
      'No notifications','Events')}</label>
    <label>Delivery timeout in seconds<input type="number" min="1" max="25" name="timeoutSeconds" value="${row.timeoutSeconds ?? 3}" required></label>
    ${switchRow('Send transcripts after calls','transcript',row.transcript)}
    ${switchRow('Use for unassigned calls','primary',!!row.id && row.id===system.policy.assistantId)}
  `;
}

function policyFields(system) {
  const gateways = system.gateways.filter(g=>g.outgoing).map(g=>[g.id,g.name,gatewayLabel(g)]);
  const p = system.policy;
  return html`${select('Choose a gateway','mode',[['fixed','Always use one gateway'],['auto','Lowest available price']],p.mode)}
    ${select('Preferred gateway','fixed',[['','No preferred gateway'],...gateways],p.fixed)}
    <div id="autoFields" class="stack compact">
      ${select('When no price matches','fallback',[['','Do not call'],...gateways],p.fallback)}
      <small>The preferred gateway wins a price tie. Phones that can dial out use that gateway directly.</small>
    </div>`;
}

export function equipmentEditor(settings,token) {
  const {system} = settings;
  const [kind,id,focus] = token.split(':');
  if (kind === 'screening') {
    const line = lookup(system.gateways,id);
    return modal('Screening on '+line.name,html`<form id="equipment" data-kind="screening" data-id="${id}" class="stack">
      ${screeningOptions(settings,line)}
      <small>Applies before the assistant or voicemail answers. A rule that rings a phone still rings it first.</small>
      <div class="buttons">${link('Edit shared setting','goSettings','answering')}<button class="primary">Save changes</button></div>
    </form>`);
  }
  const row = id ? lookup(system[kind],id) : {};
  if (!row) throw new Error('This entry is no longer available.');
  const titlesByType = {policy:'Outgoing routing',serviceNumber:'Assistant extension',recipient:'Call notifications'};
  const title = titlesByType[kind] || (row.id ? 'Edit ' : 'Add ')+titles[kind];
  const fields = {
    policy:()=>policyFields(system),
    recipient:()=>select('Calls without an assignment','assistantId',assistantChoices(system),system.policy.assistantId),
    serviceNumber:()=>input('Extension to call the assistant','number',system.serviceNumber,'tel',true),
    gateways:()=>gatewayFields(settings,row,focus),extensions:()=>extensionFields(system,row),
    providers:()=>providerFields(row),assistants:()=>assistantFields(system,row),
  };
  modal(title,html`<form id="equipment" data-kind="${kind}" data-id="${row.id}" class="stack">
    ${fields[kind]()}
    <div class="buttons">${row.id ? button('Delete '+titles[kind],'deleteEquipment',kind+':'+id,'danger') : button('Cancel','close')}
      <button class="primary">${!row.id && titles[kind] ? 'Add '+titles[kind] : 'Save changes'}</button></div>
  </form>`);
  equipmentFields();
  if (focus) $('#equipment details[open]')?.scrollIntoView({block:'center'});
}

export function equipmentFields(changed) {
  const form = $('#equipment');
  const f = form.elements;
  if (f.incoming) $('#unknownCallers').hidden = !f.incoming.checked;
  if (f.providerId) {
    f.username.disabled = $('#providerUser').hidden = !f.providerId.value;
    if (f.password.dataset.saved === 'yes') {
      const original = Array.from(f.providerId.options).find(o=>o.defaultSelected)?.value || '';
      f.password.required = f.providerId.value !== original;
      f.password.placeholder = f.password.required ? 'Enter the account password' : 'Saved · type to replace';
    }
    $('#localPhone').hidden = !!f.providerId.value;
  }
  if (f.mode) $('#autoFields').hidden = f.mode.value !== 'auto';
  if (f.auth) {
    const original = Array.from(f.auth.options).find(o=>o.defaultSelected)?.value;
    const hidden = f.secret.disabled = $('#credential').hidden = f.auth.value === 'none';
    const edited = !!f.url.value || f.auth.value!==original;
    f.secret.required = !hidden && (f.secret.dataset.saved==='no' || edited);
    f.secret.placeholder = f.secret.required ? 'Enter new credentials' : 'Saved · type to replace';
  }
  if (f.dialFormat && changed === f.kind && !form.dataset.id) {
    f.dialFormat.value = f.kind.value === 'landline' ? 'pstn':'e164';
  }
}

const rowsFor = id=>[...document.querySelectorAll('#'+id+'-rows .entry')].map(entry=>{
  const p = entry.querySelector('[name=prefix]').value.trim().replace(/^\+?/,'+');
  if (!/^\+[1-9]\d{0,14}$/.test(p)) throw new Error('Use a calling code or number prefix, such as +44.');
  return id === 'rates' ? p+':'+entry.querySelector('[name=price]').value : p;
});
export function equipmentData(form,system) {
  const data = values(form);
  const {id,kind} = form.dataset;
  const patch = { id:id||undefined,collection:kind,revision:system.revision };
  if (kind==='screening') return {...patch,collection:'gateways',values:{screening:data.screening}};
  let fields;
  if (kind === 'gateways') {
    const all = new FormData(form);
    fields = { name:data.name,kind:data.kind,username:data.username,
      incoming:!!data.incoming,screening:data.screening,outgoing:!!data.outgoing,notifications:data.assistantId!=='off',
      profileId:data.profileId || '',
      ...(form.elements.setupConfirmed && form.elements.setupConfirmed.checked !== lookup(system.gateways,id)?.setupConfirmed ? {setupConfirmed:!!data.setupConfirmed}:{}),
      assistantId:data.assistantId==='off'?'':data.assistantId || '',
      dialFormat:data.dialFormat,callback:data.callback.replace(/[ ().-]/g,''),
      allow:all.getAll('allow'),block:all.getAll('block'),denied:rowsFor('denied'),rates:rowsFor('rates').join(','),
      limits:{defaultSeconds:+data.defaultSeconds,maxSeconds:+data.maxSeconds,ringSeconds:+data.ringSeconds,simultaneous:+data.simultaneous} };
  } else if (kind === 'extensions') {
    fields = {name:data.name,providerId:data.providerId,number:data.number,username:data.username || '',
      owner:!!data.dialExternal,dialAssistant:!!data.dialAssistant,dialExternal:!!data.dialExternal,callable:!!data.callable,localOnly:!data.providerId && !!data.localOnly};
  } else if (kind === 'providers') fields = {...data,port:+data.port};
  else if (kind === 'assistants') {
    fields = {name:data.name,kind:data.kind,auth:data.auth,transcript:!!data.transcript,events:new FormData(form).getAll('events'),timeoutSeconds:+data.timeoutSeconds};
    patch.primary = !!data.primary;
    if (data.url) fields.url = data.url;
    if (data.secret || !id) fields.secret = data.secret || '';
  } else if (kind === 'serviceNumber') fields = {number:data.number};
  else {
    patch.collection = 'policy';
    if (kind === 'policy' && data.mode === 'fixed' && !data.fixed) throw new Error('Choose an outgoing gateway.');
    fields = kind === 'recipient' ? {assistantId:data.assistantId} :
      {mode:data.mode,fixed:data.fixed,fallback:data.mode === 'auto' ? data.fallback:''};
  }
  if (data.password) fields.password = data.password;
  return {...patch,values:fields};
}
