import { html, icon, button, link, input, textArea, select, check, modal, info, pill, empty, stamp, values, human } from './view.js';

export function callTable(rows) {
  if (!rows.length) return empty('No calls to show.');
  return html`<div class="scroll"><table>
    <thead><tr><th>Caller or destination</th><th>Direction</th><th>Time</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows.map(row => html`<tr>
      <td><div class="row"><span class="mark ${row.direction}">${icon(row.direction)}</span>
        <div>${link(row.name || row.number || 'Withheld', 'call', row.id)}${row.name ? html`<small>${row.number}</small>` : ''}</div></div></td>
      <td>${human(row.direction)}</td><td>${stamp(row.createdAt)}</td><td>${pill(row.status)}</td>
      <td><button class="icon" aria-label="Call details" data-do="call" data-id="${row.id}">${icon('next')}</button></td>
    </tr>`)}</tbody></table></div>`;
}

export function callDetails({ call, carrier, questions }) {
  modal(call.remoteParty || 'Call details', html`
    <div class="row">${pill(call.status)} ${human(call.direction)} · ${stamp(call.createdAt)}</div>
    ${info('Objective', call.objective)}${info('Summary', call.summary)}
    ${info('Outcome', call.outcome || call.endReason)}
    ${info('Gateway', [call.gateway, call.gatewayReason && human(call.gatewayReason)].filter(Boolean).join(' · '))}
    ${info('Outbound voicemail', call.outboundVoicemail && [call.outboundVoicemail.state, call.outboundVoicemail.reason].filter(Boolean).map(human).join(' · '))}
    ${info('Ring on human answer', call.humanHandoffMode)}
    ${info('Handoff', call.handoff && [call.handoff.mode, call.handoff.state, call.handoff.failedReason].filter(Boolean).join(' · '))}
    ${info('Voice cost', Number.isFinite(call.estimatedCostUsd) ? 'USD ' + call.estimatedCostUsd.toFixed(4) : '')}
    ${carrier ? info('Carrier', `${carrier.connected_seconds} s · ${carrier.prefix || 'No rate'} · ${carrier.currency} ${carrier.estimated_cost ?? 'unknown'}`) : ''}
    <div class="row wrap">${call.contactId ? link('Open contact','contact',call.contactId) : ''}
      ${call.callbackTaskId ? link('Return-call task','task',call.callbackTaskId) : ''}</div>
    <details><summary>Call context</summary>
      ${info('Instructions',call.instructions)}${info('Context pack',call.contextPack)}${info('Conversation',call.conversationContext)}
      ${info('Contact notes',call.contact)}${info('Language',call.language)}
      ${info('Updates',call.liveUpdates?.join('\n'))}${info('Call ID',call.id)}
    </details>
    ${questions.length ? html`<details><summary>Operator questions · ${questions.length}</summary>
      ${questions.map(q => info(q.question, q.answer || human(q.status)))}</details>` : ''}
    <details open><summary>Transcript · ${call.transcript.length}</summary>
      ${call.transcript.map(entry => html`<div class="utterance"><small>${human(entry.role)} · ${stamp(entry.t)}</small>${entry.text}</div>`)}
    </details>`);
}

export function tasks(list) {
  return html`<div class="panel"><div class="panelhead"><h2>Return-call tasks</h2><small>${list.length} total</small></div>
    ${list.length ? list.map(t => html`<div class="line"><div class="row"><span class="mark">${icon('tasks')}</span>
      <div>${link(t.number,'task',t.id)}<small>${t.expires_at ? 'Deadline ' + stamp(t.expires_at) : 'Awaiting call completion'}</small></div></div>
      <div class="row">${pill(t.claimed_by && t.status === 'open' ? 'in use' : t.status)}${button('View','task',t.id)}</div></div>`) :
      empty('Calls with an approved callback plan will appear here.')}</div>`;
}

export function taskDetails(task, { pack, purpose, links }) {
  modal('Return-call task', html`<div class="row">${pill(task.status)} ${task.number}</div>
    ${info('Deadline', task.expires_at ? new Date(task.expires_at).toLocaleString() : 'After the outgoing call')}
    ${info('Purpose', purpose)}${info('Objective', pack?.objective)}
    ${info('Permitted actions', pack?.permitted_actions.join('\n'))}${info('Limits',pack?.constraints)}
    ${info('Context',pack?.context)}${info('Progress',pack?.progress)}
    <h3>Related calls</h3>${links.map(({id}) => html`<div>${link(id,'call',id)}</div>`)}
    ${pack ? html`<div class="buttons">${button('Cancel task','cancelTask',task.id,'danger')}
      ${button('Mark complete','completeTask',task.id,'primary')}</div>` : ''}`);
}

export function directory({ contacts, suggestions }) {
  return html`${suggestions.length ? html`<div class="panel"><div class="panelhead"><h2>Needs approval</h2>${pill('pending')}</div>
    ${suggestions.map(s => html`<div class="line"><div><strong>${s.name || s.number}</strong><small>${s.note || s.numberNote}</small></div>
    ${button('Review','suggestion',s.id)}</div>`)}</div>` : ''}
    <div class="panel"><div class="panelhead"><h2>Contacts</h2><input id="contactSearch" type="search" placeholder="Find a name or number" aria-label="Find a name or number"></div>
    ${contacts.length ? contacts.map(c => html`<div class="line contact"><div class="row"><span class="avatar">${(c.name || '?')[0].toUpperCase()}</span>
      <div>${link(c.name || c.numbers[0].number,'contact',c.id)}
      <small>${c.numbers.map(n => [n.label,n.number].filter(Boolean).join(' ')).join(' · ')}</small></div></div>
      <div class="row">${pill(c.kind)}${c.imported ? pill('file') : ''}${button('View','contact',c.id)}</div></div>`) :
      empty('Add a person or business to recognise their next call.')}<p class="empty" id="noMatches" hidden>No matching contacts.</p></div>`;
}

export const numberRow = (n = {}) => html`<fieldset class="phone"><div class="fields">
  ${input('Number','number',n.number,'tel',true)}${input('Label','label',n.label)}</div>${input('Notes for this number','numberNote',n.note)}
  <div class="row">${pill(n.isOwner ? 'owner' : n.trusted ? 'trusted' : 'untrusted')}${button('Remove number','removeNumber','','link')}</div></fieldset>`;

export function contactForm(c = {}) {
  if (c.imported) {
    modal(c.name || 'Trusted caller', html`<p>Managed in the trusted callers file. Editing the phone book does not change access.</p>
      ${c.numbers.map(n => info(n.number, n.note || (n.isOwner ? 'Owner' : 'Trusted'))) }
      ${button('Add phone book details','copyContact',c.id,'primary')}`);
    return;
  }
  modal(c.id ? 'Edit contact' : 'Add contact', html`<form id="contact" data-id="${c.id}">
    <div class="fields">${input('Name','name',c.name,'text',true)}${select('Type','kind',['person','business'],c.kind)}</div>
    ${check('Greet by name','greet',c.greetByName)}${textArea('Contact notes','note',c.note)}
    <div id="numbers">${(c.numbers ?? [{}]).map(numberRow)}</div>
    ${button('Add number','addNumber','','link','add')}
    <p class="muted">Saving a number does not grant trust or owner access.</p>
    <div class="buttons">${c.id ? button('Delete contact','deleteContact',c.id,'danger') : ''}
      <button class="primary">Save contact</button></div></form>`);
  contactKind();
}

export function contactKind() {
  const { kind, greet } = document.querySelector('#contact').elements;
  greet.disabled = kind.value === 'business';
  if (greet.disabled) greet.checked = false;
}

export function contactInput(form) {
  const { kind, name, greet, note } = values(form);
  const numbers = Array.from(form.querySelectorAll('.phone'), row => ({
    number: row.querySelector('[name=number]').value,
    label: row.querySelector('[name=label]').value,
    note: row.querySelector('[name=numberNote]').value,
  }));
  return { id: form.dataset.id || undefined, kind, name, note, greetByName: !!greet, numbers };
}

export function suggestion(s, match) {
  modal('Review suggestion', html`<form id="suggestion" data-id="${s.id}">
    <p>${s.number} · ${stamp(s.createdAt)}</p>
    ${input('Name','name',s.name ?? match?.name,'text',true)}
    ${select('Type','kind',['person','business'],s.kind ?? match?.kind)}
    ${textArea('Contact note','note',s.note)}${textArea('Number note','numberNote',s.numberNote)}
    <div class="buttons">${button('Dismiss','dismiss',s.id)}<button class="primary">Approve edits</button></div>
  </form>`);
}
