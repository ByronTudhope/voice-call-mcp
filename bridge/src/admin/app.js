import { $, html, values, human, icon, time, stamp, button, link, empty, pill, textArea, tabs, info } from './view.js';
import { callTable, callDetails, directory, contactForm, contactInput, contactKind, numberRow, suggestion, tasks, taskDetails } from './directory.js';
import { notices, settingsForm, filterSettings, routing, routeName, formChanges, ruleEditor, ruleVisibility, readRule } from './routing.js';

const pages = {
  overview: 'Overview', calls: 'Call history', tasks: 'Callbacks', contacts: 'Phone book',
  routing: 'Routing', prompts: 'Prompts', settings: 'Settings',
};
const prompts = { base:'Base prompt', rules:'Operator rules', default:'Default context', inbound:'Inbound context' };
const content = $('#content');
const actions = $('#actions');
const details = $('#details');
let page = 'overview', routeTab = 'inbound', promptTab = 'base';
let settings, rules, book, promptData, lastStatus, noticeTimer, sessionTimer;
let signed = false, offset = 0, search = '', revision = 0, dirty = false;
let requests = new AbortController();

for (const box of document.querySelectorAll('[data-brand]')) box.append($('#brand').content.cloneNode(true));
$('nav').innerHTML = html`${Object.entries(pages).map(([key,label]) => html`
  ${key === 'routing' ? html`<small>Configuration</small>` : ''}
  ${button(label,'page',key,'nav',key)}`)}`;
$('#menu').innerHTML = icon('menu');
$('#logout').innerHTML = icon('logout');

function signOut() {
  requests.abort();
  requests = new AbortController();
  clearTimeout(sessionTimer);
  clearTimeout(noticeTimer);
  signed = false;
  revision++;
  details.close();
  details.replaceChildren();
  settings = rules = book = promptData = lastStatus = undefined;
  offset = 0;
  search = '';
  dirty = false;
  page = 'overview';
  $('#shell').hidden = true;
  $('#signin').hidden = false;
  $('#notice').hidden = true;
  $('#notice').textContent = '';
  $('#login').reset();
  content.replaceChildren();
  actions.replaceChildren();
  $('#login input').focus();
}

async function api(action, data = {}) {
  const { signal } = requests;
  const response = await fetch('/api', {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify({ ...data, action }), signal,
  });
  const body = await response.json();
  signal.throwIfAborted();
  if (response.status === 401) signOut();
  if (!response.ok) throw new Error(body.error || 'Request failed.');
  if (response.headers.get('X-Dashboard-Auth') === 'tailscale') {
    $('#logout').hidden = true;
    $('.account small').textContent = 'Tailscale';
  }
  const remaining = response.headers.get('X-Session-Remaining');
  if (remaining && signed) {
    clearTimeout(sessionTimer);
    sessionTimer = setTimeout(signOut, Number(remaining));
  }
  return body;
}

function notify(text, error = false) {
  const notice = $('#notice');
  notice.textContent = text;
  notice.hidden = false;
  notice.classList.toggle('warning', error);
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice.hidden = true; }, error ? 8000 : 4000);
}

function report(error) {
  if (error.name === 'AbortError') return;
  if (!signed) $('#loginError').textContent = error.message;
  else if (details.open) $('#details .error').textContent = error.message;
  else notify(error.message, true);
}

function overview(status) {
  const online = status.devices.filter(d => d.state === 'online').length;
  const update = status.update;
  const metrics = [
    ['activity', 'Active calls', status.active, 'teal'],
    ['calls', 'Calls in 24 hours', status.counts.recent, 'blue'],
    ['tasks', 'Open callbacks', status.callbacks, 'orange'],
    ['device', 'SIP devices online', status.stale ? '—' : `${online} / ${status.devices.length}`, 'purple'],
  ];
  actions.innerHTML = html`<small>${status.stale ? 'Status unavailable' : 'Updated ' + time(status.refreshed)}</small>${button('Refresh','refresh','','','refresh')}`;
  content.innerHTML = html`${status.maintenance ? html`<p class="notice">Update in progress. Editing is paused.</p>` : ''}
    <div class="metrics panel">${metrics.map(([glyph, label, number, color]) =>
    html`<div><span class="tile ${color}">${icon(glyph)}</span><div><small>${label}</small><strong>${number}</strong></div></div>`)}</div>
    <div class="overview">
      <div class="panel recent"><div class="panelhead"><h2>Recent calls</h2>${link('View history','page','calls')}</div>
        ${callTable(status.recent)}</div>
      <div class="side">
        <section class="panel"><div class="panelhead"><h2>SIP devices</h2>${status.stale ? pill('stale') : icon('device')}</div>
          ${status.stale ? html`<p class="notice">${status.refreshed ? 'Last known state at ' + time(status.refreshed) : 'Waiting for Asterisk.'}</p>` : ''}
          ${status.devices.length ? status.devices.map(d => html`<div class="line">
            <div><strong>${d.id}</strong><small>${d.channels ? d.channels + ' active channels' : 'PJSIP'}</small></div>
            ${pill(status.stale ? 'stale' : d.state)}</div>`) : empty('No SIP endpoints reported.')}</section>
        <section class="panel"><div class="panelhead"><h2>Inbound routing</h2>${link('Manage','page','routing')}</div>
          ${status.routes.map(r => html`<div class="line"><div><strong>${human(r.line)}</strong>
            <small>${r.rule?.name || 'No matching rule'}</small></div>${icon('arrow')}<span>${routeName(r.ordinary)}</span></div>`)}
          <div class="foot">${icon('clock')} ${status.timezone} · ${status.routes[0].local.slice(11)}</div></section>
        ${update ? html`<section class="panel"><div class="panelhead"><h2>Last update check</h2>${pill(update.track)}</div>
          <div class="line"><div><strong>${update.current} · ${update.revision.slice(0,12)}</strong>
            <small>${update.revision === update.target_revision ? 'Up to date' : 'Target ' + update.target + ' · ' + update.target_revision.slice(0,12)}</small>
          </div></div><div class="foot">${icon('clock')} ${stamp(update.checked_at)}</div></section>` : ''}
      </div>
    </div>`;
}

async function refresh() {
  const current = revision;
  const status = await api('status');
  if (!signed || current !== revision) return;
  lastStatus = status;
  $('#connection').innerHTML = html`<span class="signal ${status.connected ? '' : 'lost'}"></span>
    Asterisk ${status.connected ? 'connected' : 'disconnected'}`;
  $('#mode').textContent = human(status.mode) + ' voice';
  if (page === 'overview') overview(status);
}

function promptEditor() {
  const p = promptData[promptTab];
  const context = promptTab === 'default' || promptTab === 'inbound';
  content.innerHTML = html`${tabs(prompts, promptTab, 'promptTab')}<form id="prompt" class="panel padded stack">
    ${context ? textArea('Instructions','instructions',p.instructions,5) : ''}
    ${textArea(prompts[promptTab],'text',context ? p.profile ?? p.context : p.text,context ? 9 : 21)}
    <div class="buttons"><small>Saved in SQLite for future calls.</small><button class="primary">Save changes</button></div>
    </form>`;
}

async function navigate(next, force = false) {
  if (!force && dirty && !confirm('Discard your unsaved edits?')) return;
  const current = ++revision;
  dirty = false;
  details.close();
  $('#shell').classList.remove('menu');
  if (next !== page) { offset = 0; search = ''; }
  page = next;
  document.title = pages[page] + ' · Voice Calls';
  $('#page h1').textContent = $('#current').textContent = pages[page];
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('current', b.dataset.id === page));
  content.innerHTML = html`<p class="muted">Loading…</p>`;
  actions.replaceChildren();
  if (page === 'overview') return refresh();
  const data = await api(({ calls:'history', routing:'settings' })[page] || page, { offset, search });
  if (current !== revision) return;
  if (page === 'calls') {
    content.innerHTML = html`<div class="panel">
      <form id="search" class="panelhead"><input type="search" placeholder="Name, number or call ID" aria-label="Search calls" name="query" value="${search}"><button>Search</button></form>
      ${callTable(data.rows)}<div class="buttons bar">${offset ? button('Previous','previous') : ''}
        ${data.more ? button('Next page','next') : ''}</div></div>`;
  } else if (page === 'tasks') {
    content.innerHTML = tasks(data);
  } else if (page === 'contacts') {
    book = data;
    actions.innerHTML = button('Add contact','newContact','','primary','add');
    content.innerHTML = directory(book);
  } else if (page === 'prompts') {
    promptData = data;
    promptEditor();
  } else {
    settings = data;
    rules = JSON.parse(settings.fields.find(f => f.key === 'INBOUND_SCHEDULE').value || '[]');
    content.innerHTML = page === 'settings' ? settingsForm(settings) : routing(settings, routeTab, rules);
  }
}

async function apply(changes) {
  if (!Object.keys(changes).length) return notify('No changes to save.');
  settings = await api('saveSettings',{ changes });
  dirty = false;
  content.innerHTML = page === 'routing' ? routing(settings,routeTab,rules) : settingsForm(settings);
  notify('Changes saved. Follow the pending steps to activate them.');
}

async function preview(line = 'android', at = new Date(), draft = rules) {
  const changes = { INBOUND_SCHEDULE:JSON.stringify(draft) };
  const p = await api('schedule',{ line, at:at.toISOString(), changes });
  return html`<strong>${p.rule?.name || 'Default routing'}</strong>
    <div>${p.local.replace('T',' ')} · ${p.timezone}</div>
    <div>Ordinary calls → ${routeName(p.ordinary)} · Expected callbacks → ${routeName(p.callback)}</div>`;
}

async function changeRules(next) {
  const example = await preview(next.at(-1)?.line, new Date(), next);
  rules = next;
  dirty = true;
  details.close();
  content.innerHTML = routing(settings,routeTab,rules);
  $('#preview').innerHTML = example;
  notify('Draft updated. Save the schedule when ready.');
}

async function changed(message) {
  details.close();
  await navigate(page,true);
  notify(message);
}

async function action(name,id,target) {
  switch (name) {
    case 'page': return navigate(id);
    case 'refresh': return refresh();
    case 'close': return details.close();
    case 'call': return callDetails(await api('call',{id}));
    case 'next': offset += 25; return navigate('calls');
    case 'previous': offset = Math.max(0,offset-25); return navigate('calls');
    case 'task': {
      const tasks = await api('tasks');
      const task = tasks.find(t => t.id === id);
      if (!task) throw new Error('Task no longer available.');
      return taskDetails(task,await api('task',{id}));
    }
    case 'cancelTask':
    case 'completeTask': {
      if (!confirm('Close the task and stop any active agent call using it?')) return;
      await api('closeTask',{ id, status: name === 'completeTask' ? 'completed' : 'cancelled' });
      return changed('Return-call task closed.');
    }
    case 'newContact': return contactForm();
    case 'contact':
    case 'copyContact': {
      book = await api('contacts');
      const c = book.contacts.find(c => c.id === id);
      if (!c) throw new Error('Contact no longer available.');
      return contactForm(name === 'copyContact' ? { ...c, id:undefined, imported:false } : c);
    }
    case 'addNumber': return $('#numbers').insertAdjacentHTML('beforeend',numberRow());
    case 'removeNumber':
      if (document.querySelectorAll('.phone').length < 2) throw new Error('Keep at least one number.');
      return target.closest('.phone').remove();
    case 'deleteContact':
      if (!confirm('Delete this phone book entry and its notes? Saved call history will remain.')) return;
      await api('deleteContact',{id});
      return changed('Contact deleted.');
    case 'suggestion': {
      const s = book.suggestions.find(s => s.id === id);
      return suggestion(s,book.contacts.find(c => c.id === s.contactId));
    }
    case 'dismiss':
      await api('suggestion',{id,decision:'dismiss'});
      return changed('Suggestion dismissed.');
    case 'promptTab':
    case 'routingTab':
      if (dirty && !confirm('Discard your unsaved edits?')) return;
      if (name === 'promptTab') promptTab = id;
      else routeTab = id;
      return navigate(page,true);
    case 'rule': return ruleEditor(id === '' ? {} : rules[Number(id)], id);
    case 'removeRule': return changeRules(rules.filter((_,i) => i !== Number(id)));
    case 'saveRules': return apply({ INBOUND_SCHEDULE:JSON.stringify(rules) });
    case 'previewRate': {
      const form = $('#rates');
      const data = await api('rates',{ destination:form.elements.destination.value, changes:formChanges(form,settings) });
      $('#preview').innerHTML = html`<strong>${data.selected ? human(data.selected) + ' · ' + human(data.reason) : data.reason}</strong>
        ${data.prices.map(p => html`<div>${human(p.id)} · ${p.rate ? `${data.currency} ${p.rate.perMinute} per minute (${p.rate.prefix})` : 'No matching price'}</div>`)}`;
      break;
    }
  }
}

async function submit(form) {
  const data = values(form);
  const id = form.dataset.id;
  switch (form.id) {
    case 'login':
      await api('login',data);
      $('#loginError').textContent = '';
      return openWorkspace();
    case 'search':
      search = data.query;
      offset = 0;
      return navigate('calls');
    case 'contact':
      await api('saveContact',{contact:contactInput(form)});
      return changed('Contact saved.');
    case 'suggestion':
      await api('suggestion',{id,decision:'approve',edits:data});
      return changed('Phone book updated.');
    case 'prompt':
      promptData = await api('savePrompt',{ key:promptTab, ...data });
      dirty = false;
      return notify('Saved for future calls.');
    case 'settings':
    case 'rates': return apply(formChanges(form,settings));
    case 'previewSchedule':
      $('#preview').innerHTML = await preview(data.line, new Date(data.at));
      return;
    case 'rule': {
      const next = rules.slice();
      const i = form.dataset.index;
      next[i === '' ? next.length : Number(i)] = readRule(form);
      return changeRules(next);
    }
  }
}

document.addEventListener('input', ({target}) => {
  const search = target.value.trim().toLowerCase();
  if (target.id === 'contactSearch') {
    const rows = document.querySelectorAll('.contact');
    let matches = 0;
    for (const row of rows) {
      row.hidden = !row.textContent.toLowerCase().includes(search);
      if (!row.hidden) matches++;
    }
    $('#noMatches').hidden = !!matches || !rows.length;
  } else if (target.id === 'fieldSearch') filterSettings(search);
  else if (target.closest('#rule')) ruleVisibility();
  else if (target.closest('#contact') && target.name === 'kind') contactKind();
  else if (target.closest('#settings,#rates,#prompt') && target.name !== 'destination') dirty = true;
});

async function run(control, work) {
  if (control?.disabled) return;
  if (control) control.disabled = true;
  try { await work(); } catch (error) { report(error); }
  finally { if (control) control.disabled = false; }
}

document.addEventListener('click', event => {
  const target = event.target.closest('[data-do]');
  if (target) void run(target, () => action(target.dataset.do,target.dataset.id,target));
});
document.addEventListener('submit', event => {
  event.preventDefault();
  void run(event.submitter, () => submit(event.target));
});
$('#menu').onclick = () => $('#shell').classList.toggle('menu');
$('#logout').onclick = () => run($('#logout'), async () => {
  try { await api('logout'); }
  finally { signOut(); }
});

async function openWorkspace() {
  signed = true;
  $('#signin').hidden = true;
  $('#login').reset();
  $('#shell').hidden = false;
  await navigate('overview',true);
}

setInterval(() => {
  if (signed && !document.hidden && !details.open) refresh().catch(error => {
    if (!signed) return;
    $('#connection').textContent = 'Bridge unavailable';
    if (page === 'overview' && lastStatus) overview({ ...lastStatus, stale:true });
    report(error);
  });
},15000);
openWorkspace().catch(error => {
  if (signed && !lastStatus) { signOut(); report(error); }
});
