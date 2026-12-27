import { $, finder, html, icon, button, link, input, textArea, select, check, modal, info, pill, empty, stamp, values, human } from './view.js';

const dialable = number => /^[+0-9 ().-]+$/.test(number || '') && /\d{2}/.test(number);
const duration = seconds => seconds == null ? '—' : Math.floor(seconds/60) + ':' + String(seconds % 60).padStart(2,'0');
export const avatar = (name, direction) => html`<span class="avatar tone${(name?.codePointAt(0) || 0) % 6}">${name ?
  name.trim().split(/\s+/).slice(0,2).map(word => word[0]).join('').toUpperCase() : icon('calls')}
  ${direction ? html`<span class="direction ${direction}">${icon(direction)}</span>` : ''}</span>`;

export function callTable(rows, query) {
  if (!rows.length) return empty(query?.search || query?.status || query?.direction || query?.recent ? 'No calls match these filters.' : 'No calls yet.');
  const headings = [['name','Contact'],['direction','Direction'],['createdAt','Time'],['duration','Length'],['status','Status']];
  return html`<div class="scroll"><table class="${query ? 'history' : 'recent'}">
    ${query ? html`<thead><tr>${headings.map(([key,label]) => html`<th class="${key}" aria-sort="${query.sort !== key ? 'none' : query.ascending ? 'ascending' : 'descending'}">
      <button data-do="sort" data-id="${key}">${label}${query.sort === key ? icon(query.ascending ? 'up' : 'down') : ''}</button></th>`)}<th aria-label="Actions"></th></tr></thead>` : ''}
    <tbody>${rows.map(row => html`<tr>
      <td class="name"><div class="row">${avatar(row.name,row.direction)}<div>${link(row.name || row.number || 'Withheld','call',row.id)}
        <small>${!query ? human(row.direction) : ''}${row.name && row.number ? (query ? '' : ' · ') + row.number : ''}</small></div></div></td>
      ${query ? html`<td class="direction">${human(row.direction)}</td>` : ''}
      <td class="createdAt">${!query && new Date(row.createdAt).toDateString() === new Date().toDateString() ?
        new Date(row.createdAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}) : stamp(row.createdAt)}</td>
      ${query ? html`<td class="duration">${duration(row.duration)}</td>` : ''}
      <td class="status">${pill(row.status)}</td>
      <td class="links">${!row.contactId && dialable(row.number) ? html`<button class="icon" title="Add contact" aria-label="Add contact" data-do="newContact" data-id="${row.number}">${icon('personAdd')}</button>` :
      html`<button class="icon" aria-label="Call details" data-do="call" data-id="${row.id}">${icon('next')}</button>`}</td>
    </tr>`)}</tbody></table></div>`;
}

export function callDetails({ call, carrier, questions, party }) {
  const number = call.remoteParty || (call.direction === 'outbound' ? call.destination : '');
  modal(party.name || number || 'Call details', html`
    ${party.name ? html`<p class="muted">${number}</p>` : ''}
    <div class="row wrap">${party.contactId ? link('Edit contact','contact',party.contactId) :
      dialable(number) ? button('Add contact','newContact',number,'link','personAdd') : ''}
      ${dialable(number) ? link('Expect a call','expect',number) : ''}</div>
    <div class="row">${pill(call.status)} ${human(call.direction)} · ${stamp(call.createdAt)}</div>
    ${info('Objective', call.objective)}${info('Summary', call.summary)}
    ${info('Outcome', call.outcome || call.endReason)}
    ${info('Outgoing line', [call.gateway, call.gatewayReason && human(call.gatewayReason)].filter(Boolean).join(' · '))}
    ${info('Outbound voicemail', call.outboundVoicemail && [call.outboundVoicemail.state, call.outboundVoicemail.reason].filter(Boolean).map(human).join(' · '))}
    ${info('Transfer when someone answers', human(call.humanHandoffMode))}
    ${info('Transfer', call.handoff && [human(call.handoff.mode), human(call.handoff.state), call.handoff.failedReason].filter(Boolean).join(' · '))}
    ${info('Voice cost', Number.isFinite(call.estimatedCostUsd) ? 'USD ' + call.estimatedCostUsd.toFixed(4) : '')}
    ${carrier ? info('Carrier', `${carrier.connected_seconds} s · ${carrier.prefix || 'No rate'} · ${carrier.currency} ${carrier.estimated_cost ?? 'unknown'}`) : ''}
    <div class="row wrap">
      ${call.callbackTaskId ? link('Expected call','task',call.callbackTaskId) : ''}</div>
    <details><summary>Call context</summary>
      ${info('Instructions',call.instructions)}${info('Information for this call',call.contextPack)}${info('Conversation',call.conversationContext)}
      ${info('Contact notes',call.contact)}${info('Language',call.language)}
      ${info('Updates',call.liveUpdates?.join('\n'))}${info('Call ID',call.id)}
    </details>
    ${questions.length ? html`<details><summary>Operator questions · ${questions.length}</summary>
      ${questions.map(q => info(q.question, q.answer || human(q.status)))}</details>` : ''}
    <details open><summary>Transcript</summary>
      ${call.transcript.length ? '' : empty('No conversation recorded.')}
      ${call.transcript.map(entry => html`<div class="utterance"><small>${human(entry.role)} · ${stamp(entry.t)}</small>${entry.text}</div>`)}
    </details>`);
}

export function expectForm(number = '', contacts = []) {
  modal('Expect a call',html`<form id="expect" class="stack compact">
    <p class="muted">This number can pass screening until the time runs out. The caller must say the matching phrase before the assistant can use these details.</p>
    <div class="fields"><label>Number or extension<input name="number" value="${number}" list="known-numbers"
      placeholder="Find a contact or enter a number" maxlength="40" required autocomplete="off"></label>
      <datalist id="known-numbers">${contacts.flatMap(c => c.numbers.map(n =>
        html`<option value="${n.number}">${[c.name,n.label].filter(Boolean).join(' · ')}</option>`))}</datalist>
      <label>Expires in (hours)<input name="hours" type="number" value="72" required min="1" max="8760"></label></div>
    <label>Phrase the caller will say<input name="purpose" required maxlength="200" placeholder="e.g. delivery time"></label>
    <small>Use a few distinctive words without private information.</small>
    <label>What should the assistant do?<textarea name="objective" required maxlength="500" rows="2" placeholder="Confirm a time for delivery"></textarea></label>
    <label>What can it agree to?<textarea name="allowed" required rows="2" placeholder="Accept a weekday afternoon slot"></textarea></label>
    <label>When should it ask you first?<textarea name="constraints" required rows="2">Ask before agreeing to anything else.</textarea></label>
    <details><summary>Additional information</summary>${textArea('Facts the assistant may share','context','')}</details>
    <div class="buttons">${button('Cancel','close')}<button class="primary">Add expected call</button></div>
  </form>`);
}

export function tasks(list) {
  const active = list.filter(t => ['pending','open'].includes(t.status));
  const past = list.filter(t => !active.includes(t));
  const item = t => html`<div class="line"><div class="row">${avatar(t.name)}
      <div>${link(t.name || t.number,'task',t.id)}
      <small>${t.name ? t.number + ' · ' : ''}${t.expires_at ? (t.status === 'open' ? 'Until ' : 'Deadline ') + stamp(t.expires_at) : 'Waiting for the outgoing call to finish'}</small></div></div>
      <div class="row">${t.status !== 'open' ? pill(t.status) : t.claimed_by ? pill('in use') : ''}${button('View','task',t.id)}</div></div>`;
  return html`<div class="panel"><div class="panelhead"><h2>Waiting for a call</h2><strong>${active.length}</strong></div>
    ${active.length ? active.map(item) : empty('No expected calls. Add a number to let it through screening for a limited time.')}</div>
    ${past.length ? html`<details class="panel advanced"><summary>Past requests (${past.length})</summary>${past.map(item)}</details>` : ''}`;
}

export function taskDetails(task, { pack, purpose, links }) {
  modal(task.name || 'Expected call', html`<div class="row">${pill(task.status)} ${task.number}</div>
    ${info('Deadline', task.expires_at ? new Date(task.expires_at).toLocaleString() : 'After the outgoing call')}
    ${info('Matching phrase', purpose)}${info('Objective', pack?.objective)}
    ${info('Permitted actions', pack?.permitted_actions.join('\n'))}${info('Limits',pack?.constraints)}
    ${info('Context',pack?.context)}${info('Progress',pack?.progress)}
    ${!task.contactId ? link('Add contact','newContact',task.number) : link('Edit contact','contact',task.contactId)}
    ${links.length ? html`<h3>Related calls</h3>${links.map(({id},i) => html`<div>${link('Call ' + (i+1),'call',id)}</div>`)}` : ''}
    ${pack ? html`<div class="buttons">${button('Stop expecting call','cancelTask',task.id,'danger')}
      ${button('Mark complete','completeTask',task.id,'primary')}</div>` : ''}`);
}

export function directory({ contacts, suggestions }) {
  return html`${suggestions.length ? html`<div class="panel"><div class="panelhead"><h2>Needs approval</h2>${pill('pending')}</div>
    ${suggestions.map(s => html`<div class="line"><div><strong>${s.name || s.number}</strong><small>${s.note || s.numberNote}</small></div>
    ${button('Review','suggestion',s.id)}</div>`)}</div>` : ''}
    <div class="panel"><div class="panelhead">${finder('contactSearch','Find a name or number')}<select name="accessFilter" aria-label="Filter contacts"><option value="">All contacts</option><option value="trusted">Trusted</option><option value="owner">Owners</option><option value="business">Businesses</option></select></div>
    ${contacts.length ? [...contacts].sort((a,b) => a.name.localeCompare(b.name)).map(c => html`<div class="line contact" data-tags="${c.kind} ${c.numbers.some(n=>n.isOwner)?'owner':''} ${c.numbers.some(n=>n.trusted)?'trusted':''}"><div class="row">${avatar(c.name)}
      <div>${link(c.name || c.numbers[0].number,'contact',c.id)}
      <small>${c.numbers.map(n => [n.label,n.number].filter(Boolean).join(' ')).join(' · ')}</small></div></div>
      <div class="row">${c.kind === 'business' ? pill('business') : ''}${c.numbers.some(n=>n.isOwner) ? pill('owner') : c.numbers.some(n=>n.trusted) ? pill('trusted') : ''}${button('Edit','contact',c.id)}</div></div>`) :
      empty('Add a person or business to recognise their next call.')}<p class="empty" id="noMatches" hidden>No matching contacts.</p></div>`;
}

export function numberRow(n = {}) {
  const role = n.isOwner ? 'owner' : n.trusted ? 'trusted' : 'contact';
  return html`<fieldset class="phone stack compact" data-original="${n.number}" data-role="${role}">
    <div class="fields">${input('Number','number',n.number,'tel',true)}${input('Label','label',n.label)}</div>
    ${select('Caller access','role',[['contact','Contact only'],['trusted','Trusted · bypass screening'],['owner','Owner · access private information']],role)}
    <details ${n.note ? 'open' : ''}><summary>Notes for this number</summary>${textArea('Note','numberNote',n.note,2)}</details>
    ${button('Remove number','removeNumber','','link')}</fieldset>`;
}

export function contactForm(c = {}) {
  modal(c.id ? 'Edit contact' : 'Add contact', html`<form id="contact" class="stack compact" data-id="${c.id}">
    <div class="fields">${input('Name','name',c.name,'text',true)}${select('Type','kind',[['person','Personal'],['business','Shared business line']],c.kind)}</div>
    ${check('Greet by name','greet',c.greetByName)}
    <div id="numbers" class="stack compact">${(c.numbers ?? [{}]).map(numberRow)}</div>
    ${button('Add number','addNumber','','link','add')}
    ${textArea('Contact notes','note',c.note,2)}
    <div class="buttons">${c.id ? button('Delete contact','deleteContact',c.id,'danger') : button('Cancel','close')}
      <button class="primary">Save contact</button></div></form>`);
  contactKind();
}

export function contactKind() {
  const { kind, greet } = $('#contact').elements;
  greet.disabled = kind.value === 'business';
  if (greet.disabled) greet.checked = false;
  for (const el of document.querySelectorAll('#contact select[name=role]')) {
    el.querySelector('[value=owner]').disabled = greet.disabled;
    if (greet.disabled && el.value === 'owner') el.value = 'contact';
  }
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
