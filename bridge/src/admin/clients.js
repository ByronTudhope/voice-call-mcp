import { lengthText } from './controls.js';
import { button, check, html, input, modal, select, stamp } from './view.js';

export function clientsSection(settings) {
  const clients = (settings.clients || []).filter(client => !settings.system.assistants.some(agent=>agent.id===client.agentId));
  if (!clients.length) return '';
  return html`<section class="panel">
    <div class="panelhead"><h2>Existing MCP clients</h2></div>
    <div class="padded stack compact">${clients.map(client=>clientRow(settings,client))}</div>
  </section>`;
}

function clientRow(settings,client) {
  const scopes = client.scopes.map(scope=>settings.scopeOptions?.[scope]).filter(Boolean);
  return html`<div class="line token-row">
    <strong>${client.name}</strong>
    ${client.revokedAt ? html`<small>Revoked ${stamp(client.revokedAt)}</small>` : html`
      ${button('Revoke','revokeMcpClient',client.id)}
      ${scopes.length ? html`<ul class="token-permissions">${scopes.map(label=>html`<li>${label}</li>`)}</ul>` :
        html`<small>No permissions</small>`}`}
  </div>`;
}

export function agentAccess(settings,agent) {
  const clients = (settings.clients || []).filter(client=>client.agentId===agent.id);
  const active = clients.filter(client=>!client.revokedAt).length;
  const timeout = settings.agentLimits?.[agent.id]?.questionSeconds ?? settings.serviceLimits?.questionSeconds;
  return html`<details class="padded">
    <summary>MCP access · ${active ? active + (active===1?' active token':' active tokens') : 'Off'}</summary>
    ${clients.map(client=>clientRow(settings,client))}
    <div class="row wrap">${button('Issue token','newMcpClient',agent.id,'','add')}</div>
  </details>
  <div class="line agent-limits">
    <span>Time to answer a question${timeout ? html`<strong>${lengthText(timeout)}</strong>` : ''}</span>
    ${button('Service limits','agentLimits',agent.id)}
  </div>`;
}

export function clientEditor(settings,agentId) {
  const selected = settings.system.assistants.find(agent=>agent.id===agentId);
  const agents = [['','No connection'], ...settings.system.assistants.map(agent => [agent.id,agent.name])];
  modal(selected ? 'Issue token for ' + selected.name : 'Add MCP client', html`<form id="addMcpClient" class="stack">
    ${input('Client name','name','','text',true)}
    ${selected ? html`<input type="hidden" name="agentId" value="${selected.id}">` : select('Agent connection','agentId',agents,'')}
    <fieldset class="stack compact">
      <legend>Allowed actions</legend>
      ${Object.entries(settings.scopeOptions ?? {}).map(([scope, label]) => check(label,'scope',false,scope))}
    </fieldset>
    <div class="buttons">${button('Cancel','close')}<button class="primary">Issue token</button></div>
  </form>`);
}

export function showClientToken(token,url) {
  modal('Save the client token', html`<div class="stack">
    <p>Copy this token into the client now. It’s displayed only once.</p>
    <p>In your MCP client, choose Streamable HTTP. Use this endpoint and enter the token as a bearer token.</p>
    <small>Connecting from another device? Use your private proxy address ending in /mcp.</small>
    <label>MCP endpoint<input type="text" readonly value="${url}" spellcheck="false"></label>
    <label>Bearer token<input type="text" readonly value="${token}" autocomplete="off" spellcheck="false"></label>
    <div class="buttons">${button('Done','close','','primary')}</div>
  </div>`);
}

export function questionTimeout(seconds, fallback) {
  const durations = new Set([5,10,15,20,30,45,60,90,120,180,300,600]);
  if (seconds) durations.add(seconds);
  const options = [...durations].sort((a,b)=>a-b).map(n=>[String(n),lengthText(n)]);
  return select('Time to answer a question','questionSeconds',
    [['',lengthText(fallback)+' (default)'],...options],String(seconds ?? ''));
}

export function agentLimitsEditor(settings,agentId) {
  const agent = settings.system.assistants.find(item=>item.id===agentId);
  if (!agent) return;
  const limits = settings.agentLimits?.[agentId] || {};
  const fields = {waitSeconds:'Maximum event wait (seconds)',contextChars:'Information limit per call (characters)'};
  modal(agent.name + ' service limits',html`<form id="agentLimits" data-id="${agentId}" class="stack">
    ${questionTimeout(limits.questionSeconds,settings.serviceLimits.questionSeconds)}
    ${Object.entries(fields).map(([key,label])=>html`<label>${label}<input type="number" min="1"
      max="${settings.serviceLimits[key]}" name="${key}" value="${limits[key]}"
      placeholder="${settings.serviceLimits[key]} · System limit"></label>`)}
    <div class="buttons">${button('Cancel','close')}<button class="primary">Save limits</button></div>
  </form>`);
}

export function passwordSection() {
  return html`<section class="panel">
    <div class="panelhead"><h2>Administrator password</h2>${button('Change password','adminPassword','','','lock')}</div>
  </section>`;
}

export function passwordEditor(settings) {
  const minimum = settings.fields.some(f => f.key === 'DASHBOARD_ORIGIN' && f.value) ? 16 : 12;
  modal('Change administrator password', html`<form id="adminPassword" class="stack">
    <label>Current password<input type="password" name="current" autocomplete="current-password" required></label>
    <label>New password<input type="password" name="password" autocomplete="new-password" minlength="${minimum}" required></label>
    <label>Confirm new password<input type="password" name="confirmation" autocomplete="new-password" required></label>
    <p class="muted">You’ll sign in again after changing your password.</p>
    <div class="buttons">${button('Cancel','close')}<button class="primary">Change password</button></div>
  </form>`);
}
