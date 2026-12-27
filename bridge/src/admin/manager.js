import { html, stamp, human, button, link, input, select, check, modal } from './view.js';

const components = m => [
  ['Voice Call MCP', m.app], ['Host manager', m.manager],
  ...(m.pbx.state === 'absent' ? [] : [['Asterisk', m.pbx]]),
];
const progress = {
  check:'Checking releases…',update:'Installing updates…',scheduled:'Checking scheduled updates…',
  storage:'Measuring storage…',clean:'Cleaning up…',preferences:'Saving preferences…',
};
function availability(m) {
  if (!m?.connected) return 'Open Voice Call MCP to reconnect the manager.';
  if (m.busy) return progress[m.busy] || 'Phone server changes in progress…';
  return '';
}

export function softwarePanel(m, compact = false) {
  const waiting = availability(m);
  const updates = components(m).filter(([,part]) => part.target);
  const summary = waiting || (updates.length ? updates.length === 1 ? '1 update available' : updates.length+' updates available' :
    m.checkedAt ? 'Up to date' : 'Installed version '+m.app.version);
  const checkNow = waiting ? '' : button('Check for updates','host','check','','refresh');
  if (compact) return html`<section class="panel update"><div class="panelhead">
    <h2>Software updates</h2>${link(human(m.policy.channel),'updates')}</div>
    <div class="padded stack compact"><strong>${summary}</strong>
    ${m.checkedAt ? html`<small>Checked ${stamp(m.checkedAt)}</small>` : ''}
    ${updates.length ? button('Review updates','updates') : checkNow}</div></section>`;
  return html`<section class="panel">
    <div class="panelhead wrap"><div><h2>Software updates</h2>
      ${m.checkedAt ? html`<small>Checked ${stamp(m.checkedAt)}</small>` : ''}</div>${checkNow}</div>
    ${components(m).map(([name,p]) => html`<div class="line wrap">
      <strong>${name}</strong><span class="row">${p.version}${p.target ? html`<span class="badge green">→ ${p.target}</span>` : ''}</span>
    </div>`)}
    <div class="line wrap" role="status"><div><strong>${summary}</strong>
    ${m.result && !waiting && !['An update is available.','Up to date.','Installation complete.','Voice Call MCP is running.'].includes(m.result) ? html`<small>${m.result}</small>` : ''}</div>
    ${!waiting && updates.length ? button('Update all','host','update','primary') : ''}</div>
  </section>`;
}

export function updateSettings(m, timezone) {
  if (!m) return disconnected();
  const [start,end] = m.policy.window.split('-');
  const auto = m.policy.automatic;
  return html`<div id="softwareStatus">${softwarePanel(m)}</div>
    <form id="updatePreferences" class="panel">
      <div class="panelhead"><h2>Update preferences</h2></div>
      <div class="stack padded">
        ${select('Release channel','channel',[['stable','Stable'],['beta','Beta'],['development','Development']],m.policy.channel)}
        ${check('Install updates automatically between calls','automatic',auto)}
        <div id="updateHours" ${auto?'':'hidden'}>
          <div class="fields">${input('From','start',start,'time',true)}${input('Until','end',end,'time',true)}</div>
          <small>${timezone}</small>
        </div>
      </div>
      <div class="savebar"><span class="error" role="alert"></span><button class="primary" disabled>Save changes</button></div>
    </form>`;
}

const bytes = n => {
  if (n == null) return 'Unavailable';
  const units=['B','KB','MB','GB','TB'];
  const index=Math.min(units.length-1,Math.floor(Math.log10(Math.max(n,1))/3));
  return (n/1000**index).toLocaleString(undefined,{maximumFractionDigits:1})+' '+units[index];
};
const disconnected = () => html`<section class="panel"><p class="padded">Open Voice Call MCP to reconnect the manager.</p></section>`;

const measured = (s,key) => s.unmeasured ? !s.unmeasured.includes(key) : s.measured;

export function storagePanel(m) {
  if (!m) return disconnected();
  const s = m.storage;
  const waiting = availability(m);
  const rows = s ? [
    ['Application image',measured(s,'images')?s.images:null],
    ...(m.pbx.state!=='absent' ? [['Asterisk image',measured(s,'phone')?s.phone:null]] : []),
    ['Previous versions',measured(s,'previous')?s.previous:null],
    ['Settings and data',s.data],
    ['Call history',s.history,'Included in settings and data'],
    ['Container logs',s.logs,'Before compression'],
    ['Unused images',measured(s,'obsolete')?s.obsolete:null],
    ['Temporary downloads',s.temporary],
  ] : [];
  return html`<section class="panel">
    <div class="panelhead wrap"><div><h2>Storage</h2>${s ? html`<small>Measured ${stamp(s.checkedAt)}</small>` : ''}</div>
    ${!waiting ? button(s?'Measure again':'Measure storage','host','storage','','refresh') : ''}</div>
    ${waiting ? html`<p class="padded" role="status">${waiting}</p>` : ''}
    ${rows.map(([name,n,detail])=>html`<div class="line"><div>${name}${detail ? html`<small>${detail}</small>` : ''}</div><strong>${bytes(n)}</strong></div>`)}
    ${s?.shared ? html`<small class="padded">Image sizes exclude shared layers.</small>` : ''}
    ${s ? html`<div class="line wrap">${link('Data retention','section','retention')}
      ${!waiting && (s.rollback || s.temporary || s.obsolete || !measured(s,'obsolete')) ? button('Review cleanup','reviewCleanup') : ''}</div>` : ''}
    </section>
    <section class="panel"><div class="line wrap">
    <div><strong>Uninstall Voice Call MCP</strong><small>Choose what to keep in the host app.</small></div>
    ${!waiting ? button('Uninstall…','host','uninstall','danger') : ''}</div></section>`;
}

export function reviewCleanup(s) {
  const amount=s.temporary+s.obsolete;
  modal('Review cleanup',html`<form id="storageCleanup" class="stack">
    <div>Unused images and temporary downloads<strong> · ${measured(s,'obsolete')?bytes(amount):'Size unavailable'}</strong></div>
    ${s.rollback ? html`<div>${check('Also remove previous versions','rollback',false)}
      <small>${measured(s,'previous')?bytes(s.rollbackBytes ?? s.previous)+' · ':''}Removes the saved rollback images.</small></div>` : ''}
    <div class="buttons">${button('Cancel','close')}<button class="primary">Clean up</button></div>
  </form>`);
}
