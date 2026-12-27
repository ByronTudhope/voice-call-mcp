import { html, button, modal, input, info, stamp } from './view.js';

const statusLabels = {
  running:'Running', stopped:'Stopped', absent:'Not installed', unhealthy:'Needs attention',
};

function registered(devices, stale) {
  return devices.map(device=>html`<div class="line">
    <strong>${[device.name,device.number].filter(Boolean).join(' · ') || device.id}</strong>
    <span>${stale ? 'Unknown' : device.channels ? 'In use' : device.state === 'online' ? 'Registered' : 'Not registered'}</span>
  </div>`);
}

export function phoneServerPanel(settings, status) {
  const p = settings.pbx;
  if (!p?.available) return '';
  const managed = p.mode === 'managed';
  const existing = p.mode === 'external';
  const progress = p.operation?.state === 'running';
  const running = !p.managerConnected ? 'Unknown' : statusLabels[p.managerState];
  return html`
    <div class="panelhead wrap"><h2>Phone server/PBX</h2>
      <span class="state"><i class="signal ${p.connected?'':'lost'}"></i>${p.connected?'Connected':'Offline'}</span>
    </div>
    <div class="stack padded">
      ${info('Server',managed?'Managed Asterisk':existing?'Existing Asterisk':p.mode==='detached'?'Phone server removed':'No phone server configured')}
      ${managed ? info('Service',running) : ''}
      ${info('Device address',p.address)}
      ${existing && p.mediaPort ? info('Audio tunnel on this computer','127.0.0.1:'+p.mediaPort) : ''}
      ${managed && p.version ? info('Asterisk version',p.version) : ''}
      ${p.revision && p.connected && !p.revisionMismatch ? info('Installed configuration',p.revision) : ''}
      ${p.revisionMismatch ? html`<p class="notice">Calls are paused while the phone server and bridge have different configuration versions.</p>` : ''}
      ${managed && p.audioCheckedAt ? info('Last internal audio check',stamp(p.audioCheckedAt,true)) : ''}
      ${p.recoveryPending ? html`<p class="notice">A phone server operation was interrupted. Use Repair to recover the last verified settings.</p>` : ''}
      ${progress ? html`<p id="pbxProgress" role="status">${p.operation.step}</p>` : p.operation?.state==='failed'
        ? html`<p id="pbxProgress" class="error" role="alert">${p.operation.error}</p>` : html`<p id="pbxProgress" role="status" hidden></p>`}
      ${!p.managerConnected ? html`<p class="muted">Open Voice Call MCP on this computer to manage Asterisk.</p>` : ''}
      <div class="buttons wrap">
        ${!progress && (!managed || p.managerState==='absent') && p.managerConnected && !p.recoveryPending ?
          button('Create phone server','openManagedPbx','','primary','add') : ''}
        ${!progress && !existing && p.managerState==='absent' && !p.recoveryPending ?
          button('Connect existing phone server','openExternalPbx') : !progress && existing ?
          button('Change connection','openExternalPbx') : ''}
        ${!progress && (managed || p.recoveryPending) && p.managerConnected ?
          html`${managed && p.managerState!=='absent' ? button('Restart','restartManagedPbx','','','refresh') : ''}
          ${button(p.recoveryPending?'Retry recovery':'Repair','repairManagedPbx')}
          ${managed && p.managerState!=='absent' ? button('Remove phone server','removeManagedPbx','','danger') : ''}` : ''}
        ${managed && p.connected && !progress ? button('Test internal audio','testManagedPbx') : ''}
      </div>
      ${p.connected ? html`<div class="row wrap">${button('Add extension','equipment','extensions','link','add')}
        ${button('Add gateway','equipment','gateways','link','add')}</div>` : ''}
    </div>
    ${status?.devices?.length ? html`<details><summary>Extensions · ${status.devices.length}</summary>
      ${registered(status.devices.map(d=>({...d,name:status.deviceNames?.[d.id]})),status.stale || !p.connected)}</details>` : ''}
    ${status?.gateways?.length ? html`<details><summary>Gateways · ${status.gateways.length}</summary>
      ${registered(status.gateways,status.stale || !p.connected)}</details>` : ''}`;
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
