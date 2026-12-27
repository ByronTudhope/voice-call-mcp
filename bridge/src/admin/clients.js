import { button, check, empty, html, input, modal, select, stamp } from './view.js';

export function clientsSection(settings) {
  const { clients = [], scopeOptions = {} } = settings;
  return html`<section class="panel">
    <div class="panelhead"><h2>MCP client access</h2>${button('Add client','newMcpClient','','','add')}</div>
    <div class="padded stack compact">
      ${clients.length ? clients.map(client => html`<div class="split">
        <div><strong>${client.name}</strong>
          <small>${client.revokedAt ? 'Revoked ' + stamp(client.revokedAt) :
            client.scopes.map(scope => scopeOptions[scope]).filter(Boolean).join(' · ') || 'No permissions'}</small>
          ${client.agentId ? html`<small>${settings.system.assistants.find(agent => agent.id === client.agentId)?.name ?? 'Former agent connection'}</small>` : ''}
        </div>
        ${client.revokedAt ? '' : button('Revoke','revokeMcpClient',client.id)}
      </div>`) : empty('No MCP clients yet.')}
    </div>
  </section>`;
}

export function clientEditor(settings) {
  const agents = [['','No connection'], ...settings.system.assistants.map(agent => [agent.id,agent.name])];
  modal('Add MCP client', html`<form id="addMcpClient" class="stack">
    ${input('Client name','name','','text',true)}
    ${select('Agent connection','agentId',agents,'')}
    <fieldset class="stack compact">
      <legend>Allowed actions</legend>
      ${Object.entries(settings.scopeOptions ?? {}).map(([scope, label]) => check(label,'scope',false,scope))}
    </fieldset>
    <div class="buttons">${button('Cancel','close')}<button class="primary">Issue token</button></div>
  </form>`);
}

export function showClientToken(token) {
  modal('Save the client token', html`<div class="stack">
    <p>Copy this token into the client now. It’s displayed only once.</p>
    <label>Bearer token<input type="text" readonly value="${token}" autocomplete="off" spellcheck="false"></label>
    <div class="buttons">${button('Done','close','','primary')}</div>
  </div>`);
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
