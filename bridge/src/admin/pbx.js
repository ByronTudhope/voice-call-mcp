import { html, button, modal, input, icon, stamp } from './view.js';

const statusLabels = {
  running:'Running', stopped:'Stopped', absent:'Not installed', unhealthy:'Needs attention',
};

export function reachable(device) {
  return !!device?.channels || device?.state==='online';
}

export function deviceStatus(device, override = '', next = false) {
  const active = !override && reachable(device);
  const label = override || (device?.channels ? 'In use' : active ? 'Reachable' :
    device?.state==='offline' ? 'Unreachable' : 'Unknown');
  return html`<span class="state"><i class="signal ${active?'':'lost'}"></i>${label}${next?icon('next'):''}</span>`;
}

function deviceList(settings,status,kind) {
  const extensions = kind==='extensions';
  const items = settings.system[kind];
  const live = (extensions ? status?.devices : status?.gateways) ?? [];
  return html`<section class="pbx-devices">
    <div class="bar"><h3>${extensions?'Extensions':'Gateways'}</h3>
      ${button(extensions?'Add extension':'Add gateway','equipment',kind,'link','add')}</div>
    ${items.map(item=>{
      const device = live.find(d=>extensions ? d.extensionId===item.id || d.number===item.number : d.id===item.id);
      const pending = settings.system.changes?.some(c=>c.collection===kind && c.id===item.id);
      const stale = !settings.pbx.connected || status?.stale || !status;
      const label = extensions ? 'Ext. '+item.number :
        item.kind==='android' ? 'Android' : 'Landline';
      const state = pending ? 'Pending changes' : !extensions && !item.incoming && !item.outgoing ? 'Off' :
        stale ? 'Unknown' : '';
      if (extensions && item.external) return html`<div class="line device">
        <span class="row"><span class="phone-icon">${icon('device')}</span>
          <span><span class="device-name">${item.name}</span><small>${item.name==='Extension '+item.number?'':label+' · '}Managed in Asterisk</small></span></span>
        ${deviceStatus(device,stale?'Unknown':'')}</div>`;
      return html`<button type="button" class="line device" data-do="equipment" data-id="${kind}:${item.id}:setup">
        <span class="row"><span class="phone-icon">${icon(extensions || item.kind==='android'?'device':'calls')}</span>
          <span><span class="device-name">${item.name}</span><small>${label}${device?.provider?' · '+device.provider:''}</small></span></span>
        ${deviceStatus(device,state,true)}
      </button>`;
    })}
  </section>`;
}

export function phoneServerPanel(settings, status) {
  const p = settings.pbx;
  if (!p?.available) return '';
  const managed = p.mode === 'managed';
  const existing = p.mode === 'external';
  const progress = p.operation?.state === 'running';
  const state = p.connected ? 'Connected' : !managed ? 'Offline' : !p.managerConnected ? 'Phone network offline' :
    p.managerState==='running' ? 'Offline' : statusLabels[p.managerState];
  const server = managed ? ['Managed Asterisk',p.version].filter(Boolean).join(' ') : existing ? 'Existing Asterisk' : 'No phone server configured';
  const canManage = (managed || p.recoveryPending) && p.managerConnected;
  const present = managed && p.managerState!=='absent';
  const showDevices = managed || existing || settings.system.extensions.length || settings.system.gateways.length;
  return html`
    <div class="panelhead wrap"><h2>Phone server/PBX</h2>
      <span class="state"><i class="signal ${p.connected?'':'lost'}"></i>${state}</span>
    </div>
    <div class="pbx-summary padded stack">
      <div class="row wrap"><div><strong>${server}</strong>
        ${p.address ? html`<small>${p.address}</small>`:''}
        ${existing && p.mediaPort ? html`<small>Audio tunnel · 127.0.0.1:${p.mediaPort}</small>`:''}
      </div>
      ${existing && !progress ? button('Sync extensions','syncExtensions','','','refresh') : ''}
      ${managed && p.connected && !progress ? button('Test internal audio','testManagedPbx','','','activity') : ''}
      </div>
      ${managed && p.audioCheckedAt ? html`<small>Audio verified ${stamp(p.audioCheckedAt,true)}</small>` : ''}
      ${p.revisionMismatch ? html`<p class="notice">Calls paused. The phone server and dashboard have different settings.</p>` : ''}
      ${p.recoveryPending ? html`<p class="notice">Setup was interrupted. Use Repair to restore the last working settings.</p>` : ''}
      ${progress ? html`<p id="pbxProgress" role="status">${p.operation.step}</p>` : p.operation?.state==='failed' && !(p.operation.action==='Apply phone configuration' && settings.apply)
        ? html`<p id="pbxProgress" class="error" role="alert">${p.operation.error}</p>` : ''}
      ${!progress && p.managerConnected && (!present || existing) && !p.recoveryPending ? html`<div class="row wrap">
        ${button('Create phone server','openManagedPbx','','primary','add')}
        ${!existing && p.managerState==='absent' ? button('Connect existing phone server','openExternalPbx') :
          existing ? button('Change connection','openExternalPbx') : ''}
      </div>` : ''}
    </div>
    ${showDevices ? html`${deviceList(settings,status,'extensions')}${deviceList(settings,status,'gateways')}` : ''}
    ${!progress && canManage ? html`<details class="advanced pbx-controls" ${p.recoveryPending?'open':''}>
      <summary>Server controls</summary><div class="row wrap padded">
        ${present ? button('Restart','restartManagedPbx','','','refresh') : ''}
        ${button(p.recoveryPending?'Retry recovery':'Repair','repairManagedPbx')}
        ${present ? button('Remove phone server','removeManagedPbx','','danger') : ''}
      </div></details>` : ''}`;
}

export function phoneServerEditor(settings, managed) {
  const p = settings.pbx || {};
  const switching = p.mode==='external' || (!managed && p.mode==='managed');
  return modal(managed?'Create phone server':'Connect existing phone server',html`
    <form id="phoneServerSetup" data-managed="${managed}" class="stack">
      ${managed ? html`
        ${input('Device network address','address',p.address || p.suggestedAddress,'text',true)}
        <small>Choose the private IPv4 address that extensions and gateways can reach.</small>
        <p>Asterisk runs separately. The dashboard checks private control and internal audio before making it available.</p>` :
        html`
        ${input('Asterisk control URL','url','','url',true)}
        ${input('Device network address (optional)','address',p.address)}
        ${input('Control username','user','','text',true)}
        <label>Control password<input name="controlPassword" type="password" autocomplete="new-password" required></label>
        <label>Media password<input name="mediaPassword" type="password" autocomplete="new-password" required></label>
        ${p.mediaPort ? html`<small>Forward Asterisk audio through a private tunnel to 127.0.0.1:${p.mediaPort} on this computer. Use the /media path and username asterisk.</small>` : ''}`}
      ${switching ? html`<label class="check"><input name="confirm" type="checkbox" required>Switch from the current phone server after calls finish</label>` : ''}
      <p id="pbxSetupProgress" role="status" hidden></p>
      <div class="buttons">${button('Cancel','close')}<button class="primary">${managed?'Create phone server':'Connect phone server'}</button></div>
    </form>`);
}
