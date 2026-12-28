import { $, html, button, icon, input, select, link, modal, check, empty } from './view.js';
import { sections } from './labels.js';
import { agentAccess } from './clients.js';
import { extensionLabel, countryOptions, multi, durationMenu, switchRow, lengthText, gatewayLabel, unknownCallerAction } from './controls.js';

const titles = {gateways:'gateway',extensions:'extension',providers:'SIP provider',assistants:'agent connection'};
const kinds = {android:'Android',landline:'Landline',siperb:'Siperb',sip:'SIP over TLS'};
const lookup = (rows,id) => rows.find(r=>r.id===id);
const prefix = (settings,key) => settings.fields.find(f=>f.key === key)?.value;
const badges = gateway=>html`<div class="badges">
  ${gateway.incoming ? html`<span>${icon('inbound')}Incoming</span>` : ''}
  ${gateway.outgoing ? html`<span>${icon('outbound')}Outgoing</span>` : ''}
  ${!gateway.incoming && !gateway.outgoing ? html`<span>Off</span>`:''}</div>`;
const assistantChoices = (system,inherit = false)=>[
  ...(inherit ? [['','Use default recipient',lookup(system.assistants,system.policy.assistantId)?.name || 'No notifications']] : []),
  [inherit ? 'off':'','No notifications'],
  ...system.assistants.map(a=>[a.id,a.name,system.assistantTypes[a.kind]])];
const rowEdit = (kind,id) => button('Edit','equipment',kind+':'+id);
function equipmentRow(system,kind,item) {
  if (kind==='extensions' && item.external) return html`<div class="line equipment-row">
    <div class="row"><span class="phone-icon">${icon('device')}</span>
      <div><strong>${item.name}</strong>
        <small>${item.name==='Extension '+item.number?'':item.number+' · '}Managed in Asterisk</small></div>
    </div></div>`;
  const label = {
    gateways:gatewayLabel(item),extensions:[item.number,lookup(system.providers,item.providerId)?.name || 'Local phone'].join(' · '),
    providers:[kinds[item.kind],item.host].join(' · '),assistants:system.assistantTypes[item.kind],
  }[kind];
  const assigned = system.gateways.filter(g=>g.assistantId===item.id);
  return html`<div class="line equipment-row">
    <div class="row"><span class="phone-icon">${icon(kind === 'gateways' && item.kind === 'android' ? 'device':sections[kind][1])}</span>
      <div>${link(item.name,'equipment',kind+':'+item.id+(kind==='extensions'?':setup':''))}${label ? html`<small>${label}</small>` : ''}
        ${kind === 'extensions' && item.contactId && item.contactName ? html`<small>${link(item.contactName,'contact',item.contactId)}</small>` : ''}
        ${system.incomplete?.includes(item.id) ? html`<small class="error">Finish setup</small>` : ''}
        ${kind === 'assistants' ? html`<small>${[item.hasAddress?'Webhook on':'Webhook off',item.id===system.policy.assistantId?'Default recipient':'',...assigned.map(g=>g.name)].filter(Boolean).join(' · ')}</small>`:''}
      </div></div>
    <div class="row">${kind === 'gateways' ? html`${badges(item)}${item.kind === 'android' ?
      link('Android app','androidSetup',item.id) : button(item.setupConfirmed?'Setup confirmed':'Device setup','equipment',kind+':'+item.id+':setup','link')}` : ''}
      ${kind==='extensions' ? link('Connection details','equipment','extensions:'+item.id+':setup'):''}${rowEdit(kind,item.id)}</div></div>`;
}

export function equipmentPanel(settings,kind) {
  const system = settings.system;
  const list = system[kind];
  const help = {
    gateways:'Add the mobile phone or landline adapter that carries calls.',
    providers:'Add your SIP provider, then connect an extension to the account.',
    extensions:'Add a desk phone, a softphone or a provider account.',
    assistants:'No agent connections yet.',
  };
  const policy = system.policy;
  return html`<section class="panel">
    <div class="panelhead wrap"><h2>${sections[kind][0]}</h2><div class="row wrap">
      ${kind==='extensions' && settings.pbx?.mode==='external' ? button('Sync extensions','syncExtensions','','','refresh') : ''}
      ${button('Add '+titles[kind],'equipment',kind,'primary','add')}</div></div>
    ${list.length ? list.map(item=>html`${equipmentRow(system,kind,item)}${kind==='assistants'?agentAccess(settings,item):''}`) : empty(help[kind])}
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
    ${list.length ? html`<div class="line"><div><strong>Default notification recipient</strong><small>${lookup(list,policy.assistantId)?.name || 'No notifications'}</small></div>
      ${button('Edit','equipment','recipient')}</div>
      <div class="foot">${link('Choose recipients by gateway','section','gateways')}</div>` : ''}
    <div class="line"><div><strong>Shared MCP settings</strong><small>Default limits and listener</small></div>
      ${button('Edit','section','clients')}</div></section>` : ''}`;
}

function password(row,key='password',label='Password') {
  const saved = key === 'password' ? row.hasPassword : row.hasSecret;
  return html`<label>${label}<input type="password" name="${key}" autocomplete="new-password"
    data-saved="${saved?'yes':'no'}" ${!saved && key !== 'secret'?'required':''} placeholder="${saved?'Saved · type to replace':''}"></label>`;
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
  const initial = Number(prefix(settings,'DEFAULT_CALL_SECONDS') ?? 300);
  const limits = row.limits || { defaultSeconds:Math.min(initial || 300,3600),maxSeconds:3600,
    simultaneous:1,ringSeconds:prefix(settings,'RING_TIMEOUT_SECONDS') ?? 30 };
  const ceiling = Number(prefix(settings,'MAX_CALL_SECONDS') ?? 3600);
  return html`<div class="fields">
    ${durationMenu('Default call length','defaultSeconds',limits.defaultSeconds,true)}
    ${durationMenu('Maximum call length','maxSeconds',limits.maxSeconds,true,true)}
    ${durationMenu('Wait for an answer','ringSeconds',limits.ringSeconds)}
    <label>Simultaneous calls<input name="simultaneous" type="number" value="${limits.simultaneous}" required min="1" max="128"></label>
  </div><small>Outgoing calls use the default length when the agent specifies no duration. The maximum applies in both directions. ${ceiling ? 'The system maximum is '+lengthText(ceiling)+'.' : 'There is no system-wide maximum.'}</small>`;
}

function screeningOptions(settings,row) {
  const choices = [
    ['shared','Shared setting · '+unknownCallerAction(settings)],['busy','Busy signal'],['agent','Answer with the assistant'],
    ['voicemail','Send to voicemail'],
    ...settings.system.extensions.map(e=>[e.number,'Ring '+extensionLabel(e)]),
  ];
  return select('Unknown callers','screening',choices,row.screening || 'shared');
}

function gatewayFields(settings,row,focus) {
  const system = settings.system;
  const editing = !!row.id;
  const countries = countryOptions(settings,true);
  const systemCurrency = prefix(settings,'MCP_CARRIER_CURRENCY') || 'USD';
  const rates = row.rates?.split(',').filter(Boolean) || [];
  return html`<div class="fields">
    ${input('Gateway name','name',row.name,'text',true)}
    ${select('Type','kind',[['android','Android'],['landline','Landline']],row.kind)}
  </div>
  <div class="stack compact">
    ${switchRow('Allow incoming calls','incoming',row.incoming ?? true)}
    <div id="unknownCallers">${screeningOptions(settings,row)}</div>
    ${switchRow('Allow outgoing calls','outgoing',row.outgoing)}
  </div>
  ${input('Associated phone number (optional)','callback',row.callback,'tel')}
  <small>The number people can call back on this line, including its country code. Outgoing calls still use the number provided by the carrier.</small>
  ${select('Select agent','assistantId',assistantChoices(system,true),row.notifications===false ? 'off':row.assistantId)}
  <details ${!editing ? 'open':''}><summary>Gateway sign-in</summary>
    <div class="fields">${input('Username','username',row.username,'text',true)}${password(row)}</div>
    ${button('Generate password','generatePassword','','link')}
    <small id="generatedNote" hidden>Copy this password to the device before saving. You won’t see it again.</small>
  </details>
  <details ${!editing?'open':''}><summary>Device connection</summary>
    ${input('SIP server address for this device (optional)','deviceAddress',row.deviceAddress)}
    <small>Use a hostname or address the device can reach. Leave blank to use the phone server address.</small>
    ${select('SIP transport','transport',[['','Automatic for device type'],['tcp','TCP'],['udp','UDP']],row.transport || '')}
    <div id="ataAddress" ${row.kind==='landline'?'':'hidden'}>
      ${input('ATA IP address (optional)','ataIp',row.ataIp)}
      <small>Enter the adapter’s LAN address to locate its FXO settings page.</small>
    </div>
    <small id="androidTransport" ${row.kind==='landline'?'hidden':''}>TCP is recommended for Android to avoid SIP packet fragmentation.</small>
  </details>
  <details ${focus==='limits'?'open':''}><summary>Calling limits</summary>${callLimits(settings,row)}</details>
  <details ${focus==='rates'?'open':''}><summary>Outgoing numbers & prices</summary>
    <label>Allow calls to${multi('allow',countries,row.allow||[],'All countries','Allow calls to')}</label>
    <label>Block calls to${multi('block',countries,row.block||[],'None','Block calls to')}</label>
    <div class="stack compact" id="denied-rows">${(row.denied || []).map(n=>prefixItem(n))}</div>
    ${button('Block a number prefix','addPrefix','denied','link','add')}
    ${select('Rate currency','currency',[['','Use system currency · '+systemCurrency],...Intl.supportedValuesOf('currency').map(code=>[code,code])],row.currency || '')}
    <h3 id="gatewayRateHeading" data-currency="${systemCurrency}">Rates in ${row.currency || systemCurrency}</h3>
    <div class="stack compact" id="rates-rows">${rates.map(pair=>prefixItem(...pair.trim().split(':')))}</div>
    ${button('Add rate','addPrefix','rates','link','add')}
  </details>
  <details><summary>Advanced</summary>
    ${select('Send numbers as','dialFormat',[['e164','International (+ and country code)'],['pstn','National or international prefix']],row.dialFormat)}
    <div id="gatewayPrefixes" class="stack compact">
      ${select('Domestic prefix','nationalPrefixMode',[['inherit','Use system prefix · '+(prefix(settings,'PSTN_NATIONAL_PREFIX') || 'none')],['override','Enter a prefix for this gateway']],row.nationalPrefix===undefined ? 'inherit':'override')}
      <div id="gatewayNationalPrefix">${input('Domestic prefix override','nationalPrefix',row.nationalPrefix)}
        <small>Leave this empty to send domestic numbers without a prefix.</small></div>
      ${input('International prefix override (optional)','internationalPrefix',row.internationalPrefix)}
      <small>Leave the international prefix blank to use the system prefix (${prefix(settings,'PSTN_INTERNATIONAL_PREFIX') || '00'}).</small>
    </div>
  </details>`;
}

function deviceSetup(settings,row) {
  const host = row.setupAddress;
  const landline = row.kind==='landline';
  const fields = [
    ['SIP server',host || 'Enter a reachable address below'],
    ['Port','5070'],['Transport',(row.transport || (landline ? 'udp':'tcp')).toUpperCase()],
    ['User ID',row.username],['Authentication ID',row.username],
    ...(row.incoming ? [['Forward incoming calls to',settings.system.serviceNumber]] : []),['Audio codec','PCMU (G.711 μ-law) or PCMA'],
  ];
  const steps = landline ? [
    'Connect the FXO port to the landline socket and the WAN port to your network.',
    'Open the adapter’s web settings, choose FXO Port, and enable SIP registration.',
    'Enter the SIP server, transport and sign-in below. Set caller ID detection for your country.',
    ...(row.incoming ? ['Enter the forwarding extension under Unconditional Call Forward to VoIP.'] : []),
  ] : [
    'On the Android phone, start Shizuku and grant access in Voice SIP Agent under Health.',
    'Allow the requested phone and microphone permissions. Give Shizuku and Voice SIP Agent unrestricted battery access.',
    'Enter the SIP address, port, transport and sign-in in Settings, then tap Save & apply.',
    ...(row.incoming ? ['Set the cellular inbound target to the extension below, then turn on Take over calls.'] : []),
    'Restart Shizuku after each phone reboot.',
  ];
  return html`
    ${landline && row.ataIp ? html`<p>ATA IP address <strong>${row.ataIp}</strong></p>` : ''}
    <ol>${steps.map(step=>html`<li>${step}</li>`)}</ol>
    ${fields.map(([key,val])=>html`<div class="line"><span>${key}</span><strong>${val}</strong></div>`)}
    ${!host ? input('SIP server address for this device','deviceAddress',row.deviceAddress,'text',true) : ''}
    <small>Use the password you set in Gateway sign-in. Change it there if you need a new one.</small>
    ${switchRow('I entered these settings on the device','setupConfirmed',row.setupConfirmed)}`;
}

export function extensionSetup(settings,row) {
  const {system,pbx} = settings;
  const provider = lookup(system.providers,row.providerId);
  const address = prefix(settings,'HOST_LAN_IP') || pbx?.address;
  const pending = system.changes?.some(c=>c.collection==='extensions' && c.id===row.id) ||
    settings.fields.some(f=>f.key==='HOST_LAN_IP' && f.deployment);
  const needsServer = pbx?.available && ['none','detached'].includes(pbx.mode);
  const fields = provider ? [
    ['Provider',provider.name],['Account username',row.username],['SIP server',provider.host],
    ['Port',provider.port],['Transport','TLS'],
  ] : [
    ['Username',row.number],['Authentication ID',row.number],
    ['Password',row.hasPassword?'Your extension password':'Set a password in Edit extension'],
    ['Domain / SIP server',address || 'Set the phone server address'],
    ['Port','5060'],['Transport','UDP'],['Display name',row.name],
  ];
  return html`<div class="stack">
    <div class="row"><span class="phone-icon">${icon('device')}</span>
      <div><strong>${row.name}</strong><small>Extension ${row.number}</small></div></div>
    ${needsServer ? html`<p class="notice">Set up the phone server before connecting.</p>` :
      pending ? html`<p class="notice">Apply the saved changes before connecting.</p>` : ''}
    <dl class="connection-details">${fields.map(([label,value])=>html`<div><dt>${label}</dt><dd>${value}</dd></div>`)}</dl>
    <small>${provider ? 'Asterisk connects to '+provider.name+'. Sign in to the provider’s app on your phone.' :
      'Leave the registrar and outbound proxy blank.'}</small>
    <div class="buttons">${button('Edit extension','equipment','extensions:'+row.id,'','edit')}
      ${needsServer || !provider && !address ? button('Phone server/PBX','goSettings','phones','primary') :
        pending ? button('Review and apply','reviewPhones','','primary') : button('Done','close','','primary')}</div>
  </div>`;
}

function extensionFields(system,row) {
  const contacts = [...(system.extensionContacts ?? [])].sort((a,b)=>a.name.localeCompare(b.name));
  return html`<div class="fields">${input('Phone name','name',row.name,'text',true)}
    ${input('Extension','number',row.number ?? system.nextExtensionNumber,'tel',!!row.id)}</div>
    <small>Use 3–6 digits. Leave the number blank when adding a phone to assign the next available extension.</small>
    ${select('SIP provider','providerId',[['','Local phone server'],...system.providers.map(p=>[p.id,p.name])],row.providerId)}
    <div id="providerUser">${input('Account username','username',row.username,'text',true)}</div>
    ${password(row)}
    ${select('Contact','extensionContactChoice',[
      ['',row.contactId ? 'Keep saved contact':'No contact'],['new','Create a contact'],
      ...contacts.map(c=>[c.id,c.name,c.kind==='business'?'Business':'Person']),
    ],row.contactId || '')}
    <div id="newExtensionContact" class="fields" hidden>
      ${input('Contact name','extensionContactName','','text',true)}
      ${select('Contact type','extensionContactKind',[['person','Person'],['business','Business']],'person')}
    </div>
    <small>Link the extension to a contact to recognise calls from this number. Caller access is managed separately in Contacts.</small>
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
    ${switchRow('Webhook notifications','webhook',row.hasAddress)}
    <div id="webhookFields" class="stack">
    <label>Notification URL<input type="url" name="url" data-saved="${row.hasAddress?'yes':'no'}"
      placeholder="${row.hasAddress?'Saved · type to replace':'https://…'}"></label>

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
    ${switchRow('Make this the default recipient','primary',!!row.id && row.id===system.policy.assistantId,
      'Gateways can send notifications to a different agent.')}
    </div>
  `;
}

function policyFields(system) {
  const gateways = system.gateways.filter(g=>g.outgoing).map(g=>[g.id,g.name,gatewayLabel(g)]);
  const p = system.policy;
  return html`${select('Choose a gateway','mode',[['fixed','Always use one gateway'],['any','Any free gateway'],['auto','Lowest available price']],p.mode)}
    ${select('Preferred gateway','fixed',[['','No preferred gateway'],...gateways],p.fixed)}
    <div id="autoFields" class="stack compact">
      ${select('When no price matches','fallback',[['','Do not call'],...gateways],p.fallback)}
      <small>The preferred gateway wins a tie and is used when prices are in different currencies.</small>
    </div>
    <small>Extensions that dial outside the system directly use the preferred gateway.</small>`;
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
  if (kind === 'extensions' && focus === 'setup' && row.id) {
    return modal('Connection details',extensionSetup(settings,row));
  }
  if (kind === 'gateways' && focus === 'setup' && row.id) {
    return modal('Set up '+row.name,html`<form id="equipment" data-setup="true" data-kind="gateways" data-id="${row.id}" class="stack">
      ${deviceSetup(settings,row)}
      <div class="buttons">${button('Close','close')}<button class="primary">Save setup</button></div>
    </form>`);
  }
  const titlesByType = {policy:'Outgoing routing',serviceNumber:'Assistant extension',recipient:'Call notifications'};
  const title = titlesByType[kind] || (row.id ? 'Edit ' : 'Add ')+titles[kind];
  const fields = {
    policy:()=>policyFields(system),
    recipient:()=>select('Default notification recipient','assistantId',assistantChoices(system),system.policy.assistantId),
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
  if (!form) return;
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
    const newContact = f.extensionContactChoice.value === 'new';
    $('#newExtensionContact').hidden = !newContact;
    f.extensionContactName.disabled = f.extensionContactKind.disabled = !newContact;
  }
  if (f.mode) {
    $('#autoFields').hidden = f.mode.value !== 'auto';
  }
  if (f.auth) {
    const enabled = f.webhook.checked;
    const webhook = $('#webhookFields');
    webhook.hidden = !enabled;
    for (const field of webhook.querySelectorAll('input,select')) field.disabled = !enabled;
    f.url.required = enabled && f.url.dataset.saved !== 'yes';
    const original = Array.from(f.auth.options).find(o=>o.defaultSelected)?.value;
    const hidden = f.secret.disabled = $('#credential').hidden = !enabled || f.auth.value === 'none';
    const edited = !!f.url.value || f.auth.value!==original;
    f.secret.required = !hidden && (f.secret.dataset.saved==='no' || edited);
    f.secret.placeholder = f.secret.required ? 'Enter new credentials' : 'Saved · type to replace';
  }
  if (f.dialFormat && changed === f.kind && !form.dataset.id) {
    f.dialFormat.value = f.kind.value === 'landline' ? 'pstn':'e164';
  }
  if (f.ataIp) {
    f.ataIp.disabled = $('#ataAddress').hidden = f.kind.value !== 'landline';
    $('#androidTransport').hidden = f.kind.value === 'landline';
    $('#gatewayPrefixes').hidden = f.dialFormat.value !== 'pstn';
    f.nationalPrefix.disabled = $('#gatewayNationalPrefix').hidden = f.nationalPrefixMode.value !== 'override';
    const heading = $('#gatewayRateHeading');
    heading.textContent = 'Rates in ' + (f.currency.value || heading.dataset.currency);
  }
}

const rowsFor = id=>[...document.querySelectorAll('#'+id+'-rows .entry')].map(entry=>{
  const p = entry.querySelector('[name=prefix]').value.trim().replace(/^\+?/,'+');
  if (!/^\+[1-9]\d{0,14}$/.test(p)) throw new Error('Use a calling code or number prefix, such as +44.');
  return id === 'rates' ? p+':'+entry.querySelector('[name=price]').value : p;
});
export function equipmentData(form,system,formData = new FormData(form)) {
  const data = Object.fromEntries(formData);
  const {id,kind} = form.dataset;
  const patch = { id:id||undefined,collection:kind,revision:system.revision };
  if (kind==='screening') return {...patch,collection:'gateways',values:{screening:data.screening}};
  if (form.dataset.setup === 'true') return {...patch,values:{
    setupConfirmed:!!data.setupConfirmed,...(data.deviceAddress ? {deviceAddress:data.deviceAddress.trim()} : {}),
  }};
  let fields;
  if (kind === 'gateways') {
    fields = { name:data.name,kind:data.kind,username:data.username,
      incoming:!!data.incoming,screening:data.screening,outgoing:!!data.outgoing,notifications:data.assistantId!=='off',
      ...(form.elements.setupConfirmed && form.elements.setupConfirmed.checked !== lookup(system.gateways,id)?.setupConfirmed ? {setupConfirmed:!!data.setupConfirmed}:{}),
      assistantId:data.assistantId==='off'?'':data.assistantId || '',
      dialFormat:data.dialFormat,callback:data.callback.replace(/[ ().-]/g,''),
      currency:data.currency || null, deviceAddress:data.deviceAddress.trim() || null, ataIp:data.ataIp?.trim() || null,
      transport:data.transport || null, nationalPrefix:data.nationalPrefixMode==='override' ? data.nationalPrefix.trim() : null,
      internationalPrefix:data.internationalPrefix.trim() || null,
      allow:formData.getAll('allow'),block:formData.getAll('block'),denied:rowsFor('denied'),rates:rowsFor('rates').join(','),
      limits:{defaultSeconds:+data.defaultSeconds,maxSeconds:+data.maxSeconds,ringSeconds:+data.ringSeconds,simultaneous:+data.simultaneous} };
  } else if (kind === 'extensions') {
    fields = {name:data.name,providerId:data.providerId,number:data.number,username:data.username || '',
      owner:!!data.dialExternal,dialAssistant:!!data.dialAssistant,dialExternal:!!data.dialExternal,callable:!!data.callable,localOnly:!data.providerId && !!data.localOnly};
    if (data.extensionContactChoice === 'new') {
      patch.extensionContact = {action:'create',name:data.extensionContactName,kind:data.extensionContactKind};
    } else if (data.extensionContactChoice) {
      patch.extensionContact = {action:'link',contactId:data.extensionContactChoice};
    }
  } else if (kind === 'providers') fields = {...data,port:+data.port};
  else if (kind === 'assistants') {
    fields = {name:data.name,kind:data.kind,auth:data.auth || 'none',transcript:!!data.transcript,events:formData.getAll('events')};
    patch.primary = !!data.webhook && !!data.primary;
    if (data.webhook) {
      fields.timeoutSeconds = +data.timeoutSeconds;
      if (data.url) fields.url = data.url;
      if (data.secret || !id) fields.secret = data.secret || '';
    } else {
      fields.url = '';
      fields.secret = '';
    }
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
