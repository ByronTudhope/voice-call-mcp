import { $, button, html, human, icon, link, modal, pill, stamp } from './view.js';
import { switchRow } from './controls.js';

function cellularStatus(health) {
  if (health.cellular) return 'In service';
  return ({absent:'No SIM detected', locked:'SIM locked', no_service:'No mobile service',
    permission:'Phone permissions needed', unknown:'SIM unavailable'})[health.mobile?.state] || 'Cellular unavailable';
}

function signalBars(level) {
  if (level == null) return '';
  return html`<svg class="mobile-signal" role="img" aria-label="Signal strength ${level} of 4" viewBox="0 0 18 14">
    ${[0,1,2,3].map(i=>html`<rect x="${i*5}" y="${10-i*3}" width="3" height="${4+i*3}" rx="1" fill="currentColor" opacity="${i<level?1:0.2}"/>`)}
  </svg>`;
}

export function androidOverview(g,state,reachable) {
  const { online,health } = state;
  const mobile = online && health?.cellular ? health.mobile : undefined;
  const network = [mobile?.carrier, mobile?.network, mobile?.dbm != null && mobile.dbm+' dBm',
    mobile?.roaming && 'Roaming'].filter(Boolean).join(' · ');
  const incoming = g.incoming && state.incoming, outgoing = g.outgoing && state.outgoing;
  const direction = incoming && outgoing ? 'Incoming & outgoing' : incoming ? 'Incoming only' : outgoing ? 'Outgoing only' : 'Paused';
  const calls = !online || !health?.cellular || (!incoming && !outgoing) ? '' :
    !health.privileged ? 'Call access needed' : g.channels ? 'In use' : !health.registered ? 'SIP unregistered' :
    reachable == null ? 'SIP status unknown' : reachable ? 'Ready for calls' : 'SIP unreachable';
  return html`<div class="line device android-device">
    <div class="row wrap">${link(g.name,'gatewayRouting',g.id)}
      <button type="button" class="link state" data-do="androidSetup" data-id="${g.id}">
        <i class="signal ${online?'':'lost'}"></i>Android app ${online?'online':'offline'}${icon('next')}
      </button>
    </div>
    ${online && health ? html`<small class="${health.cellular?'':'mobile-warning'}">${signalBars(mobile?.level)}${network || cellularStatus(health)}</small>` :
      state.lastSeen ? html`<small>Last check-in ${stamp(state.lastSeen)}</small>` : ''}
    <small>${[direction,calls].filter(Boolean).join(' · ')}</small>
  </div>`;
}

function healthDetails(state) {
  const health = state.online && state.health;
  const mobile = health?.cellular && health.mobile;
  return html`<div class="line">
    <div><strong>${state.model || 'Android phone'}</strong>
      ${state.lastSeen ? html`<small>Last check-in ${stamp(state.lastSeen)}</small>` : ''}</div>
    ${pill(state.paired ? state.online ? 'online' : 'offline' : 'Not paired')}
  </div>
  ${health ? html`<dl class="connection-details">
    <div><dt>App version</dt><dd>${health.version || 'Unknown'}</dd></div>
    <div><dt>Battery</dt><dd>${health.battery == null ? 'Unknown' : health.battery + '%'}${health.charging ? ' · Charging' : ''}</dd></div>
    <div><dt>SIP</dt><dd>${health.registered ? 'Registered' : 'Unregistered'}</dd></div>
    <div><dt>Call access</dt><dd>${health.privileged ? 'Available' : 'Unavailable'}</dd></div>
    <div><dt>Cellular</dt><dd>${cellularStatus(health)}</dd></div>
    ${mobile?.carrier ? html`<div><dt>Carrier</dt><dd>${mobile.carrier}</dd></div>` : ''}
    ${mobile?.network ? html`<div><dt>Voice network</dt><dd>${mobile.network}</dd></div>` : ''}
    ${mobile?.level != null || mobile?.dbm != null ? html`<div><dt>Signal strength</dt><dd>${signalBars(mobile.level)}${[
      mobile.level != null && mobile.level+' of 4', mobile.dbm != null && mobile.dbm+' dBm'].filter(Boolean).join(' · ')}</dd></div>` : ''}
    ${mobile?.roaming != null ? html`<div><dt>Roaming</dt><dd>${mobile.roaming?'Yes':'No'}</dd></div>` : ''}
    <div><dt>Call state</dt><dd>${human(health.callState)}</dd></div>
  </dl>` : ''}`;
}

function pairingCard(pairing) {
  return html`<div class="stack compact">
    <p>Scan in Voice Calls MCP Gateway on the same LAN. This code can pair one phone and expires at ${stamp(pairing.expiresAt)}.</p>
    <svg class="gateway-qr" role="img" aria-label="Android gateway pairing QR code" width="240" height="240" viewBox="0 0 ${pairing.size} ${pairing.size}" shape-rendering="crispEdges">
      <rect width="100%" height="100%" fill="white"/><path d="${pairing.path}" fill="black"/>
    </svg>
    <details><summary>Enter the code manually</summary>
      <label>Endpoint<input readonly value="${pairing.endpoint}"></label>
      <label>Pairing key<input readonly value="${pairing.key}"></label>
    </details>
  </div>`;
}

function showCallAccess(panel,state) {
  const box = panel.querySelector('[data-android-access]');
  const request = state.localSetup;
  if (!request || request.expiresAt <= Date.now()) {
    box.removeAttribute('data-request-id');
    box.replaceChildren();
    if (state.online && state.health && !state.health.privileged) {
      box.innerHTML = String(html`<small>On the phone, tap Open Wireless debugging. Leave Android’s pairing code visible and enter the six digits here when prompted.</small>`);
    }
    return;
  }
  if (request.submitted) {
    box.removeAttribute('data-request-id');
    box.textContent = 'Sent to this phone. Keep the Android pairing window open while it connects.';
    return;
  }
  if (box.dataset.requestId !== request.requestId) {
    box.dataset.requestId = request.requestId;
    box.innerHTML = String(html`<form id="androidCode" method="post" autocomplete="off" data-id="${panel.dataset.id}" class="stack compact">
      <strong>Finish call access</strong>
      <small>On the phone, tap Wireless debugging → Pair device with pairing code. Leave that window open.</small>
      <label>Android pairing code<input name="code" type="text" inputmode="numeric" autocomplete="off" required maxlength="6" pattern="[0-9]{6}" placeholder="Six digits"></label>
      <details><summary>Pairing port (optional)</summary>
        <label>Port after the colon in Android’s pairing window<input name="port" inputmode="numeric" maxlength="5" pattern="[0-9]{4,5}" autocomplete="off"></label>
      </details>
      <small data-android-port></small>
      <button type="submit" class="primary">Pair on phone</button>
    </form>`);
  }
  const found = box.querySelector('[data-android-port]');
  if (found) found.textContent = request.portFound ? 'Phone detected its pairing port.' :
    'The phone will look for the port. If discovery fails, enter the port shown next to the code.';
}

export function updateAndroidGateway(panel,state) {
  showCallAccess(panel,state);
  const status = panel.querySelector('[data-android-health]');
  const markup = String(healthDetails(state));
  if (status.innerHTML !== markup) status.innerHTML = markup;
  const notice = panel.querySelector('[data-android-unavailable]');
  notice.hidden = state.ready || state.paired;
  notice.textContent = state.unavailable || 'The Android gateway listener is unavailable. Check its LAN address and port.';
  panel.querySelector('[data-do=startAndroidPairing]').hidden = !state.ready || state.paired;
  panel.querySelector('[data-do=revokeAndroidGateway]').hidden = !state.paired;
  panel.querySelector('[data-android-switches]').hidden = !state.paired;
  for (const direction of ['incoming','outgoing']) {
    const input = panel.querySelector('[name='+direction+']');
    if (!input.disabled) input.checked = !!state[direction];
  }
  const permissions = [['incoming',state.allowIncoming],['outgoing',state.allowOutgoing]]
    .filter(([,allowed])=>allowed).map(([direction])=>direction);
  panel.querySelector('[data-android-permissions]').textContent = permissions.length ?
    'The installed phone server allows ' + permissions.join(' and ') + ' calls.' : 'The installed phone server blocks both directions.';
  const pairing = panel.querySelector('[data-android-pairing]');
  if (state.pairing) {
    pairing.dataset.expires = state.pairing.expiresAt;
    pairing.innerHTML = String(pairingCard(state.pairing));
  } else if (state.paired || !state.ready || Number(pairing.dataset.expires) <= Date.now()) {
    pairing.replaceChildren();
  }
}

export function androidGatewaySetup(id,name,state) {
  modal('Voice Calls MCP Gateway',html`<div id="androidGatewaySetup" data-id="${id}" class="stack">
    <strong>${name}</strong>
    <div data-android-access class="stack compact" aria-live="polite"></div>
    <div data-android-health class="stack compact" role="status"></div>
    <p data-android-unavailable class="notice" hidden></p>
    <div data-android-switches class="stack compact" hidden>
      ${switchRow('Intercept incoming calls','incoming',false)}
      ${switchRow('Intercept outgoing calls','outgoing',false)}
      <small data-android-permissions></small>
    </div>
    <div data-android-pairing></div>
    <div class="buttons">
      ${button('Manual SIP setup','deviceSetup',id,'link')}
      ${button('Generate pairing code','startAndroidPairing',id,'primary')}
      ${button('Revoke paired phone','revokeAndroidGateway',id)}
    </div>
  </div>`);
  updateAndroidGateway($('#androidGatewaySetup'),state);
}
