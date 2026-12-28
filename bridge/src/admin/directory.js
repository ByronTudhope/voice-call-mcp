import { $, finder, html, icon, button, link, input, textArea, select, check, modal, info, pill, empty, stamp, time, localDateTime, values, human } from './view.js';

const dialable = number => /^[+0-9 ().-]+$/.test(number || '') && /\d{2}/.test(number);
const duration = seconds => seconds == null ? '—' : Math.floor(seconds/60) + ':' + String(seconds % 60).padStart(2,'0');
export const avatar = (name, direction) => html`<span class="avatar tone${(name?.codePointAt(0) || 0) % 6}">${name ?
  name.trim().split(/\s+/).slice(0,2).map(word => word[0]).join('').toUpperCase() : icon('calls')}
  ${direction ? html`<span class="direction ${direction}">${icon(direction)}</span>` : ''}</span>`;

const lineName = (id, name) => name || (id === 'android' ? 'Android' : id === 'landline' ? 'Landline' : id ? 'Former gateway' : '');
const voicemailLabels = { received:'Message saved', empty:'No transcript', removed:'Transcript removed' };
const unreadDot = html`<span class="unread-dot" role="img" aria-label="Unread"></span>`;
export function voicemailList(rows, query) {
  if (!rows.length) return empty(query.search ? 'No matching voicemails.' : query.mailbox === 'unread' ?
    'No unread voicemails.' : query.mailbox === 'read' ? 'No read voicemails.' : 'No voicemails yet.');
  return rows.map(row => {
    const unread = !row.voicemailReadAt;
    const action = unread ? 'Mark as read' : 'Mark as unread';
    const name = row.name || row.number || 'Withheld';
    return html`<div class="voicemail-row ${unread ? 'unread' : ''}">
      <button type="button" class="voicemail-open" data-do="call" data-id="${row.id}">
        ${avatar(row.name)}
        <span class="voicemail-copy">
          <span class="voicemail-from">${unread ? unreadDot : ''}<span>${name}</span></span>
          <small>${[row.name && row.number,row.gatewayName].filter(Boolean).join(' · ')}</small>
          <span class="voicemail-preview">${row.preview}</span>
        </span>
        <time datetime="${row.createdAt}">${stamp(row.createdAt)}</time>
      </button>
      <button type="button" class="icon" data-do="${unread ? 'markRead' : 'markUnread'}" data-id="${row.id}"
        aria-label="${action} · ${name}" title="${action}">${icon(unread ? 'envelopeOpen' : 'envelope')}</button>
    </div>`;
  });
}
export function callTable(rows, query, gateways = []) {
  if (!rows.length) return empty(query?.search || query?.status || query?.direction || query?.gateway || query?.recent ? 'No calls match these filters.' : 'No calls yet.');
  const headings = [['name','Contact'],['direction','Direction'],['gateway','Gateway'],['createdAt','Time'],['duration','Length'],['status','Status']];
  return html`<div class="scroll"><table class="${query ? 'history' : 'recent'}">
    ${query ? html`<thead><tr>${headings.map(([key,label]) => html`<th class="${key}" aria-sort="${query.sort !== key ? 'none' : query.ascending ? 'ascending' : 'descending'}">
      <button data-do="sort" data-id="${key}">${label}${query.sort === key ? icon(query.ascending ? 'up' : 'down') : ''}</button></th>`)}<th aria-label="Actions"></th></tr></thead>` : ''}
    <tbody>${rows.map(row => html`<tr>
      <td class="name"><div class="row">${avatar(row.name,row.direction)}<div>${row.voicemailState === 'received' && !row.voicemailReadAt ? unreadDot : ''}${link(row.name || row.number || 'Withheld','call',row.id)}
        <small>${[row.voicemailState ? 'Voicemail' : !query ? human(row.direction) : '',row.name && row.number].filter(Boolean).join(' · ')}</small></div></div></td>
      ${query ? html`<td class="direction">${human(row.direction)}</td>
        <td class="gateway">${lineName(row.gateway,row.gatewayName || gateways.find(g=>g.id===row.gateway)?.name) || '—'}</td>` : ''}
      <td class="createdAt">${!query && new Date(row.createdAt).toDateString() === new Date().toDateString() ?
        time(row.createdAt) : stamp(row.createdAt)}</td>
      ${query ? html`<td class="duration">${duration(row.duration)}</td>` : ''}
      <td class="status">${pill(voicemailLabels[row.voicemailState] || row.status)}</td>
      <td class="links">${!row.contactId && dialable(row.number) ? html`<button class="icon" title="Add contact" aria-label="Add contact" data-do="newContact" data-id="${row.number}">${icon('personAdd')}</button>` :
      html`<button class="icon" aria-label="Call details" data-do="call" data-id="${row.id}">${icon('next')}</button>`}</td>
    </tr>`)}</tbody></table></div>`;
}

export function callDetails({ call, gatewayName, carrier, questions, party, legs = [], deliveries = [], timeline = [] }) {
  const number = call.remoteParty || (call.direction === 'outbound' ? call.destination : '');
  const decision = call.decision;
  const message = call.voicemail && call.transcript.filter(e => e.role === 'caller').map(e => e.text).join('\n');
  const originalName = decision?.contactName || call.callerInfo?.name;
  modal(party.name || number || 'Call details', html`
    ${party.name ? html`<p class="muted">${number}</p>` : ''}
    <div class="row wrap">${party.contactId ? link('Edit contact','contact',party.contactId) :
      dialable(number) ? button('Add contact','newContact',number,'link','personAdd') : ''}
      ${dialable(number) ? link('Expect a call','expect',number) : ''}
      ${message && call.outcome === 'voicemail' ? link('Mark as unread','markUnread',call.id) : ''}</div>
    <div class="row">${pill(call.status)} ${human(call.direction)} · ${stamp(call.createdAt)}</div>
    ${originalName && originalName !== party.name ? info('Contact at time of call',originalName) : ''}
    ${call.voicemail ? info('Voicemail', message || (call.outcome === 'voicemail_empty' ? 'No message was transcribed.' :
      call.outcome === 'voicemail' ? 'The transcript is no longer available.' : human(call.endReason || call.status))) :
      html`${info('Objective', call.objective)}${info('Summary', call.summary)}
        ${info('Outcome', human(call.outcome || call.endReason))}`}
    ${info(call.direction === 'inbound' ? 'Incoming gateway' : 'Outgoing gateway', [lineName(call.gateway,gatewayName),
      ({fixed:'Preferred gateway',lowest_rate:'Lowest price',primary_tie:'Preferred at this price',unpriced_fallback:'No price available',
        any_available:'Free gateway',preferred_currency:'Preferred gateway for mixed currencies'})[call.gatewayReason]].filter(Boolean).join(' · '))}
    ${info('Outbound voicemail', call.outboundVoicemail && [call.outboundVoicemail.state, call.outboundVoicemail.reason].filter(Boolean).map(human).join(' · '))}
    ${info('Transfer when someone answers', human(call.humanHandoffMode))}
    ${info('Transfer', call.handoff && [human(call.handoff.mode), human(call.handoff.state), call.handoff.failedReason].filter(Boolean).join(' · '))}
    ${info('Voice cost', Number.isFinite(call.estimatedCostUsd) ? 'USD ' + call.estimatedCostUsd.toFixed(4) : '')}
    ${carrier ? info('Carrier', `${carrier.connected_seconds} s · ${carrier.prefix || 'No rate'} · ${carrier.currency} ${carrier.estimated_cost ?? 'unknown'}`) : ''}
    <div class="row wrap">
      ${call.callbackTaskId ? link('Expected call','task',call.callbackTaskId) : ''}</div>
    ${decision ? html`<details><summary>Call decision</summary>
      ${info('Route',[decision.ruleName,human(decision.route),human(decision.fallback)].filter(Boolean).join(' · '))}
      ${info('Phone',[decision.extensionName,decision.extensionNumber].filter(Boolean).join(' · '))}
      ${info('Assistant',decision.assistantName)}
      ${info('Voice',[decision.provider,decision.model,decision.voice,decision.language].filter(Boolean).join(' · '))}
      ${info('Notification recipient',decision.recipientName || decision.recipientId)}
      ${info('Configuration version',decision.versionId)}
    </details>` : ''}
    ${legs.length ? html`<details><summary>Phone attempts · ${legs.length}</summary>
      ${legs.map(leg => info([leg.target_name,leg.target_number].filter(Boolean).join(' · '),
        [human(leg.kind),human(leg.mode),human(leg.state),stamp(leg.started_at)].filter(Boolean).join(' · ')))}</details>` : ''}
    ${deliveries.length ? html`<details><summary>Notifications · ${deliveries.length}</summary>
      ${deliveries.map(delivery => info(human(delivery.event_type),[human(delivery.status),stamp(delivery.attempted_at)].join(' · ')))}</details>` : ''}
    ${timeline.length ? html`<details><summary>Call events · ${timeline.length}</summary>
      ${timeline.map(event => info(human(event.event_type),[human(event.status),stamp(event.occurred_at)].filter(Boolean).join(' · ')))}</details>` : ''}
    <details><summary>Call context</summary>
      ${info('Instructions',call.instructions)}${info('Information for this call',call.contextPack)}${info('Conversation',call.conversationContext)}
      ${info('Contact notes',call.contact)}${info('Language',call.language)}
      ${info('Updates',call.liveUpdates?.join('\n'))}${info('Call ID',call.id)}
    </details>
    ${questions.length ? html`<details><summary>Operator questions · ${questions.length}</summary>
      ${questions.map(q => info(q.question, q.answer || human(q.status)))}</details>` : ''}
    <details ${call.voicemail ? '' : 'open'}><summary>Transcript</summary>
      ${call.transcript.length ? '' : empty('No conversation recorded.')}
      ${call.transcript.map(entry => html`<div class="utterance"><small>${human(entry.role)} · ${stamp(entry.t)}</small>${entry.text}</div>`)}
    </details>`);
}

export function expectForm(number = '', contacts = [], task, detail = {}) {
  const {pack = {},purpose} = detail;
  const automatic = task && !task.manual;
  const directory = contacts.slice().sort((a,b) => a.name.localeCompare(b.name));
  const initial = task?.contact_id || (!task && !number && directory.length ? 'choose' : '');
  const deadline = task?.expires_at;
  modal(task ? 'Edit expected call' : 'Expect a call',html`<form id="expect" class="stack" data-id="${task?.id}" data-revision="${task?.revision}">
    <div class="stack compact">
      ${automatic ? '' : select('Caller','contactId',[
        ...(initial === 'choose' ? [['choose','Choose a contact or enter a number']] : []),
        ['','Enter a number or extension'],
        ...directory.map(c => [c.id, c.name || c.numbers[0].number,c.numbers.map(n=>n.number).join(' · ')]),
      ],initial)}
      <div id="callerNumbers">${directory.map(c => html`<small data-contact="${c.id}">${c.numbers.map(n => n.number).join(' · ')}</small>`)}</div>
      <label id="expectNumber">Number or extension<input type="tel" name="number" value="${number}"
        placeholder="Include the country code" maxlength="40" ${automatic ? 'readonly' : ''} autocomplete="off"></label>
      <div class="fields">
        ${select('Accept calls for','hours',[
          ...(deadline ? [['keep','Until ' + stamp(deadline,true)]] : []),
          ['1','1 hour'],['4','4 hours'],['24','1 day'],['72','3 days'],['168','1 week'],['custom','Choose an end time'],
        ],deadline ? 'keep' : '72')}
        <label>Matching phrase${automatic ? '' : ' (optional)'}<input name="purpose" value="${purpose}" ${automatic ? 'required' : ''} maxlength="200" placeholder="e.g. delivery time"></label>
      </div>
      <label id="expectDeadline">Accept calls until<input name="deadline" type="datetime-local" value="${localDateTime(deadline || Date.now()+72*3600000)}"></label>
      <small id="expectNote"></small>
    </div>
    <div class="stack compact">
      <label>What should the assistant do?<textarea name="objective" required maxlength="500" rows="2" placeholder="Confirm a time for delivery">${pack.objective}</textarea></label>
      <label>What can it agree to?<textarea name="allowed" required rows="2" placeholder="Accept a weekday afternoon slot">${pack.permitted_actions?.join('\n')}</textarea></label>
      <label>When should it ask you first?<textarea name="constraints" required rows="2">${pack.constraints || 'Ask before agreeing to anything else.'}</textarea></label>
      <details ${pack.context ? 'open' : ''}><summary>Additional information</summary>${textArea('Facts the assistant may share','context',pack.context)}</details>
    </div>
    <div class="buttons">${button('Cancel',task ? 'task' : 'close',task?.id)}<button class="primary">${task ? 'Save changes' : 'Add expected call'}</button></div>
  </form>`);
  $('#expect').progress = pack.progress;
  expectationFields();
  const form = $('#expect');
  form.elements.contactId?.querySelector('[value=choose]')?.setAttribute('disabled','');
  (form.elements.contactId || form.elements.objective).focus();
}

export function expectationFields() {
  const { contactId, number, hours, deadline, purpose } = $('#expect').elements;
  const contact = contactId?.value;
  number.disabled = $('#expectNumber').hidden = !!contact;
  number.required = !contact;
  $('#callerNumbers').hidden = !contact || contact === 'choose';
  for (const row of document.querySelectorAll('[data-contact]')) row.hidden = row.dataset.contact !== contact;
  deadline.disabled = $('#expectDeadline').hidden = hours.value !== 'custom';
  deadline.required = !deadline.disabled;
  $('#expectNote').textContent = purpose.value.trim() || purpose.required ?
    'The caller must say the phrase before the assistant can use these instructions.' :
    'Without a phrase, the assistant uses these instructions after anyone calling from ' +
    (contact && contact !== 'choose' ? 'a listed number' : 'this number') + ' speaks.';
}

export function expectationData(form) {
  const data = values(form);
  if (data.contactId === 'choose') throw new Error('Choose a contact or enter a number.');
  const expiresAt = data.hours === 'custom' ? new Date(data.deadline).getTime() : undefined;
  if (data.hours === 'custom' && !(expiresAt > Date.now())) throw new Error('Choose a future end time.');
  return {
    id:form.dataset.id || undefined, revision:Number(form.dataset.revision), expiresAt,
    contactId:data.contactId || undefined, number:data.number, objective:data.objective, request:{
      purpose:data.purpose.trim(), permitted_actions:data.allowed.split('\n').map(s=>s.trim()).filter(Boolean),
      constraints:data.constraints, context:data.context, progress:form.progress,
      expires_in_hours:Number(data.hours) || undefined,
    },
  };
}

export function tasks(list) {
  const active = list.filter(t => ['pending','open'].includes(t.status));
  const past = list.filter(t => !active.includes(t));
  const item = t => {
    const waiting = active.includes(t);
    const number = t.numbers?.length>1 ? t.numbers.length+' numbers' : t.name && t.number;
    const when = waiting ? (t.expires_at ? 'Until '+stamp(t.expires_at) : 'Waiting for the outgoing call to finish') :
      t.last_inbound ? 'Called '+stamp(t.last_inbound) : t.status==='expired' ? 'Expired '+stamp(t.expires_at) :
      t.opened_at ? 'Requested '+stamp(t.opened_at) : '';
    return html`<div class="line request-row"><div class="row">${avatar(t.name)}
      <div>${link(t.name || t.number || 'Contact removed','task',t.id)}
        ${t.objective ? html`<div class="request-objective">${t.objective}</div>` : ''}
        <small>${[when,number].filter(Boolean).join(' · ')}</small></div></div>
      <div class="row">${t.status !== 'open' ? pill(t.status) : t.claimed_by ? pill('in use') : ''}${button('View','task',t.id)}</div></div>`;
  };
  return html`<div class="panel"><div class="panelhead"><h2>Waiting for a call</h2><strong>${active.length}</strong></div>
    ${active.length ? active.map(item) : empty('No expected calls. Add a number to let it through screening for a limited time.')}</div>
    ${past.length ? html`<details class="panel advanced"><summary>Past requests (${past.length})</summary>${past.map(item)}</details>` : ''}`;
}

export function taskDetails(task, { pack, purpose, links }) {
  modal(task.name || 'Expected call', html`<div class="row">${pill(task.claimed_by && task.status === 'open' ? 'in use' : task.status)} ${task.numbers.join(' · ') || 'No current numbers'}</div>
    ${info('Deadline', task.expires_at ? stamp(task.expires_at,true) : 'After the outgoing call')}
    ${info('Matching phrase', purpose)}${info('Objective', pack?.objective || task.objective)}
    ${info('Permitted actions', pack?.permitted_actions.join('\n'))}${info('Limits',pack?.constraints)}
    ${info('Context',pack?.context)}${info('Progress',pack?.progress)}
    ${task.contactId ? link('Edit contact','contact',task.contactId) : task.number ? link('Add contact','newContact',task.number) : ''}
    ${links.length ? html`<h3>Related calls</h3>${links.map(call => html`<div>
      ${link(human(call.direction)+' · '+stamp(call.created_at),'call',call.id)}
      <small>${human(call.status)}</small>${call.summary ? html`<p>${call.summary}</p>` : ''}</div>`)}` : ''}
    ${pack ? html`<div class="buttons">${button('Close request','endTask',task.id)}
      ${task.status === 'open' && !task.claimed_by ? button('Edit expected call','editTask',task.id,'primary','edit') : ''}</div>` : ''}`);
}

export function endTask(task) {
  modal('Close request',html`<p>${task.claimed_by ? 'This also ends the call in progress.' : 'This caller will return to your regular screening rules.'}</p>
    <div class="stack compact">${button('Handled · The task is complete','completeTask',task.id,'primary')}
    ${button('Cancelled · The call is no longer needed','cancelTask',task.id)}
    ${button('Keep expecting the call','task',task.id,'link')}</div>`);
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
