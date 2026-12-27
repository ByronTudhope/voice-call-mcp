import { $, html, values, human, icon, stamp, time, button, link, empty, pill, textArea, tabs, input, modal, finder, options } from './view.js';
import { callTable, callDetails, directory, contactForm, contactInput, contactKind, numberRow, suggestion, tasks, taskDetails, expectForm } from './directory.js';
import { routing, routeName, routeResult, ruleEditor, ruleVisibility, readRule } from './routing.js';
import { settingsPage, sectionMenu, formChanges, prepareFields, dependencies, entry } from './settings.js';
import { friendlyError, lineSections } from './labels.js';

const pages = {
  overview: 'Overview', calls: 'Call history', tasks: 'Expected calls', contacts: 'Contacts',
  routing: 'Call routing', prompts: 'Instructions', settings: 'Settings',
};
const subtitles = {
  tasks:'Let a specific number through screening for a limited time.',
  prompts:'Tell your assistant how to handle conversations.',
};
const prompts = { inbound:'Answering calls', default:'Standing instructions', rules:'Operator replies', base:'Advanced' };
const content = $('#content'), actions = $('#actions'), details = $('#details');
let page = 'overview', routeTab = 'inbound', promptTab = 'inbound', section = 'identity', lineSection = 'outgoing';
let settings, rules, book, promptData, lastStatus, noticeTimer, sessionTimer, socket, retry, filterTimer;
let signed = false, revision = 0, dirty = false, fieldSearch = '', filterSeq = 0, previewSeq = 0;
let requests = new AbortController();
let streaming = false;
const initialQuery = () => ({ offset:0, recent:false, search:'', direction:'', status:'', sort:'createdAt', ascending:false });
let query = initialQuery();

for (const box of document.querySelectorAll('[data-brand]')) box.append($('#brand').content.cloneNode(true));
$('nav').innerHTML = html`${Object.entries(pages).map(([key,label]) => html`
  ${key === 'routing' ? html`<small class="caption">Manage</small>` : ''}
  ${button(label,'page',key,'nav',key)}`)}`;
$('#menu').innerHTML = icon('menu');
$('#logout').innerHTML = html`${icon('logout')} Sign out`;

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
  clearTimeout(retry);
  clearTimeout(filterTimer);
  socket?.close();
  socket = undefined;
  streaming = false;
  query = initialQuery();
  setMenu(false);
  section = 'identity';
  fieldSearch = '';
  liveMarkup = new WeakMap();
  $('#connection').replaceChildren();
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
  if (response.ok && action === 'watch') return response.body;
  const body = await response.json();
  signal.throwIfAborted();
  if (response.status === 401) signOut();
  if (!response.ok) throw new Error(friendlyError(body.error || 'Request failed.'));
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
  else if ($('#settings .error')) $('#settings .error').textContent = error.message;
  else notify(error.message, true);
}

function chart(hourly) {
  const peak = Math.max(...hourly, 1);
  return html`<svg viewBox="0 0 120 32" class="spark" role="img" aria-label="Calls per hour over the last 24 hours">
    ${hourly.map((n,i) => {
      const h = n ? 28*n/peak : 2;
      return html`<rect x="${i*5}" y="${31-h}" width="3.4" height="${h}" rx="1.7" fill="currentColor" opacity="${n ? 1 : .24}">
        <title>${23-i ? 23-i + ' hours ago' : 'Last hour'} · ${n} calls</title></rect>`;
    })}</svg>`;
}

function updatePanel(status) {
  const u = status.update;
  const comparable = u && u.track === status.track && u.revision?.length === 40;
  const summary = !u || u.track !== status.track ? 'No check on this channel yet' : comparable ?
    u.revision === u.target_revision ? 'Up to date' : 'A different version is available' :
    'Latest · ' + (u.target === 'development' ? u.target_revision.slice(0,8) : u.target);
  return html`<section class="panel update"><div class="panelhead"><h2>Software updates</h2>${link(human(status.track),'updates')}</div>
    <div class="padded stack compact"><div><strong>${summary}</strong>
    ${u && u.track === status.track ? html`<small>Checked ${stamp(u.checked_at)}${comparable ? '' : ' · Installed version unknown'}</small>` : ''}</div>
    ${button('Check for updates','checkUpdates','','','refresh')}</div></section>`;
}

// Keep open panels, scroll positions and keyboard focus across live updates.
let liveMarkup = new WeakMap();
function renderLive(container, body) {
  const markup = String(body);
  if (liveMarkup.get(container) === markup) return;
  const focus = container.contains(document.activeElement) ? document.activeElement : null;
  const expanded = container.querySelector('details[open]');
  const left = container.querySelector('.scroll')?.scrollLeft;
  container.innerHTML = markup;
  liveMarkup.set(container, markup);
  if (expanded) container.querySelector('details')?.setAttribute('open','');
  if (left && container.querySelector('.scroll')) container.querySelector('.scroll').scrollLeft = left;
  if (focus) [...container.querySelectorAll('button, summary')].find(el => el.tagName === focus.tagName &&
    el.dataset.do === focus.dataset.do && el.dataset.id === focus.dataset.id)?.focus({ preventScroll:true });
}

function phoneLabel(id,name) {
  const extension = /^\d+$/.test(id);
  const secondary = extension ? 'Ext. ' + id : id === 'siperb' ? 'Siperb' : id;
  return html`<span><span class="device-name">${name}${icon('edit')}</span>
    ${name === id || name === 'Extension ' + id ? html`<small>Set a name</small>` : html`<small>${secondary}</small>`}</span>`;
}

function overview(s) {
  const online = s.devices.filter(d => d.state === 'online').length;
  const metrics = [
    ['Calls in 24 hours',s.counts.recent,'calls'],
    ['In progress',s.active,'activity'],
    ['Expected calls',s.callbacks,'tasks'],
  ];
  const body = html`${s.maintenance ? html`<p class="notice">Update in progress. Editing is paused.</p>` : ''}
    <div class="metrics panel">${metrics.map(([label,count,glyph],i) =>
      html`<button data-do="metric" data-id="${i}" class="metric"><span>${icon(glyph)}${label}</span>
        <strong>${count}</strong>${!i ? chart(s.hourly) : ''}</button>`)}</div>
    <div class="split overview"><div class="stack">
      <section class="panel"><div class="panelhead"><h2>Recent calls</h2>${link('View all','page','calls')}</div>${callTable(s.recent)}</section>
      <section class="panel"><div class="panelhead"><h2>Answering now</h2>${link('Edit routing','page','routing')}</div>
        ${s.routes.map(route => ({ ...route, phones:s.deviceNames })).map(r => html`<div class="line"><div><strong>${human(r.line)}</strong><small>${r.rule?.name || 'Regular hours'}</small></div>
          <div class="answer">${routeName(r)}${r.screening && routeName(r,'unknown') !== routeName(r) ? html`<small>Unknown callers · ${routeName(r,'unknown')}</small>` : ''}</div></div>`)}
      </section></div>
      <div class="stack"><section class="panel"><div class="panelhead"><h2>Phones</h2>
        <small>${s.stale ? 'Unavailable' : online + ' of ' + s.devices.length + ' online'}</small></div>
        ${s.stale ? html`<p class="notice">${s.refreshed ? 'Last seen at ' + time(s.refreshed) : 'Waiting for the phone system.'}</p>` : ''}
        ${s.devices.length ? s.devices.map(d => html`<button class="line device" data-do="rename" data-id="${d.id}" title="Rename phone">
          <span class="row"><span class="phone-icon">${icon('device')}</span>${phoneLabel(d.id,s.deviceNames[d.id])}</span>
          <span class="state"><i class="signal ${s.stale || d.state !== 'online' ? 'lost' : ''}"></i>${s.stale ? 'Unknown' : d.channels ? 'In use' : human(d.state)}</span></button>`) : empty('No phones connected yet.')}
        <div class="foot">${link('Manage phone lines','lines')}</div></section>
        ${updatePanel(s)}</div></div>`;
  renderLive(content, body);
}
let refreshing = false, again = false;

function connection() {
  if (!lastStatus) return;
  $('#connection').innerHTML = html`<div class="row"><i class="signal ${lastStatus.connected ? '' : 'lost'}"></i>
    ${lastStatus.connected ? 'Connected' : 'Phone system offline'}</div>
    <small>${lastStatus.mode === 'mock' ? 'Test voice' : 'Live voice'} · ${streaming || socket?.readyState === 1 ? 'Live updates' : 'Reconnecting…'}</small>`;
}

async function refresh() {
  if (!signed || document.hidden) return;
  if (refreshing) { again = true; return; }
  refreshing = true;
  try {
    lastStatus = await api('status');
    connection();
    if (page === 'overview') overview(lastStatus);
    else if (page === 'calls' && $('#results')) await loadCalls();
    else if (page === 'tasks' && !details.open) {
      const current = revision;
      const list = await api('tasks');
      if (current === revision && !details.open) renderLive(content, tasks(list));
    }
  } catch (e) {
    if (!signed || e.name === 'AbortError') return;
    $('#connection').textContent = 'Connection interrupted. Retrying…';
    if (page === 'overview' && lastStatus) overview({ ...lastStatus, stale:true });
    if (!lastStatus) throw e;
  } finally {
    refreshing = false;
    if (again) { again = false; void refresh().catch(report); }
  }
}

async function streamChanges() {
  const {signal} = requests;
  try {
    const stream = await api('watch');
    signal.throwIfAborted();
    const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
    streaming = true;
    connection();
    void refresh().catch(report);
    let buffer = '';
    while (!signal.aborted) {
      const {value,done} = await reader.read();
      if (done || signal.aborted) break;
      const events = (buffer + value).split('\n\n');
      buffer = events.pop();
      if (events.some(event => event.startsWith('event: expired'))) return signOut();
      if (events.includes('data: change')) void refresh().catch(report);
    }
  } catch { /* Reconnect after a network interruption. */ }
  finally {
    if (!signal.aborted) {
      streaming = false;
      connection();
      retry = setTimeout(connect,4000);
    }
  }
}

function connect() {
  if (!signed) return;
  if (location.protocol !== 'https:') return void streamChanges();
  const channel = new WebSocket('wss://' + location.host + '/api/live');
  socket = channel;
  channel.onopen = () => { connection(); void refresh().catch(report); };
  channel.onmessage = () => void refresh().catch(report);
  channel.onclose = event => {
    if (!signed || socket !== channel) return;
    if (event.code === 4001) return signOut();
    connection();
    retry = setTimeout(connect, 4000);
  };
}

function promptEditor() {
  const p = promptData[promptTab];
  const editors = {
    inbound:['How to answer','These instructions apply when the assistant picks up an incoming call.'],
    default:['Standing instructions','These apply across calls. Only include information appropriate for every conversation.'],
    rules:['Replies to the assistant','How the operator should respond when the assistant asks for help.'],
    base:['Conversation template','Controls the underlying conversation. Keep the placeholders and privacy instructions intact.'],
  };
  const [title,description] = editors[promptTab];
  const context = promptTab === 'default' || promptTab === 'inbound';
  content.innerHTML = html`${tabs(prompts, promptTab, 'promptTab')}<form id="prompt" class="panel">
    <div class="stack padded"><div><h2>${title}</h2><p class="muted">${description}</p></div>
    ${/E2E-(?:STANDING-INSTRUCTION|PROFILE-MARKER)/.test([p.instructions,p.profile].join(' ')) ?
      html`<div class="notice">This contains sample instructions from a test run. Review them before using this service.
        ${link('Remove test text','clearTest')}</div>` : ''}
    ${context ? textArea('Instructions','instructions',p.instructions,6) : ''}
    ${textArea(context ? promptTab === 'default' ? 'Private profile for outgoing calls to you' : 'Background for incoming calls' : title,'text',context ? p.profile ?? p.context : p.text,context ? 5 : 18)}
    </div><div class="savebar"><button class="primary" disabled>Save changes</button></div></form>`;
}

function searchCalls() {
  content.innerHTML = html`<section class="panel"><div class="panelhead wrap" id="search">
    ${finder('callSearch','Search names, numbers or call IDs',query.search)}
    <div class="row wrap"><select name="period" aria-label="Call date">${options([['','All dates'],['recent','Last 24 hours']],query.recent ? 'recent':'')}</select>
    <select name="direction" aria-label="Call direction">${options([['','All directions'],'inbound','outbound'],query.direction)}</select>
    <select name="status" aria-label="Call status">${options([['','All statuses'],['active','All active'],'completed','no_answer','busy','failed','rejected','answered','ringing','queued'],query.status)}</select>
    </div></div><div id="results"></div></section>`;
  return loadCalls();
}

async function loadCalls() {
  const seq = ++filterSeq;
  const data = await api('history',query);
  if (seq !== filterSeq || page !== 'calls') return;
  const body = html`${callTable(data.rows,query)}
    <div class="bar"><small role="status">${data.rows.length ? 'Showing ' + (query.offset+1) + '–' + (query.offset+data.rows.length) : '0 calls'}</small>
    ${query.recent || query.search || query.direction || query.status ? link('Clear filters','clear') : ''}
    <div class="row">${query.offset ? button('Previous','previous') : ''}${data.more ? button('Next','next') : ''}</div></div>`;
  renderLive($('#results'),body);
}

function discard() {
  return !dirty || confirm('Discard your unsaved edits?');
}

async function navigate(next, force = false, filters = {}) {
  if (!force && !discard()) return;
  const current = ++revision;
  dirty = false;
  details.close();
  setMenu(false);
  if (next !== page) { query = { ...initialQuery(), ...filters }; fieldSearch = ''; }
  page = next;
  document.title = pages[page] + ' · Voice Calls';
  $('#page h1').textContent = pages[page];
  $('#subtitle').textContent = subtitles[page] || '';
  document.querySelectorAll('nav button').forEach(b => {
    b.classList.toggle('current', b.dataset.id === page);
    if (b.dataset.id === page) b.setAttribute('aria-current','page');
    else b.removeAttribute('aria-current');
  });
  liveMarkup.delete(content);
  content.innerHTML = html`<p class="muted">Loading…</p>`;
  actions.replaceChildren();
  window.scrollTo(0,0);
  if (page === 'overview' || page === 'tasks') actions.innerHTML = button('Expect a call','expect','','primary','add');
  if (page === 'overview') {
    $('#subtitle').textContent = new Date().toLocaleDateString([], { weekday:'long',month:'long',day:'numeric' });
    if (lastStatus) overview(lastStatus);
    return refresh();
  }
  if (page === 'calls') return searchCalls();
  const data = await api(page === 'routing' ? 'settings' : page);
  if (current !== revision) return;
  if (page === 'tasks') renderLive(content, tasks(data));
  else if (page === 'contacts') {
    book = data;
    actions.innerHTML = button('Add contact','newContact','','primary','add');
    content.innerHTML = directory(book);
  } else if (page === 'prompts') {
    promptData = data;
    promptEditor();
  } else {
    settings = data;
    return showSettings();
  }
}

async function showSettings() {
  dirty = false;
  rules = JSON.parse(settings.fields.find(f => f.key === 'INBOUND_SCHEDULE').value || '[]');
  content.innerHTML = page === 'settings' ? settingsPage(settings,section,fieldSearch) : routing(settings,routeTab,rules,lineSection,lastStatus?.deviceNames);
  prepareFields(page === 'settings' ? fieldSearch : '', lastStatus?.deviceNames);
  if ($('#previewSchedule')) await preview();
}

async function apply(changes) {
  for (const {key,value,secret} of settings.fields) {
    if (!secret && changes[key] === value) delete changes[key];
  }
  if (!Object.keys(changes).length) {
    details.close();
    await showSettings();
    return notify('No changes to save.');
  }
  const current = revision;
  const result = await api('saveSettings',{ changes });
  if (current !== revision) return;
  settings = result;
  details.close();
  await showSettings();
  notify(settings.restart ? 'Saved. Review the activation steps above.' : 'Saved.');
}

async function preview() {
  const form = $('#previewSchedule');
  if (!form || !form.checkValidity()) return;
  const seq = ++previewSeq;
  const {line,at,caller} = values(form);
  const p = await api('schedule',{ line, at:new Date(at).toISOString(), changes:{} });
  if (seq !== previewSeq || !form.isConnected) return;
  p.phones = lastStatus?.deviceNames;
  $('#preview').innerHTML = routeResult(p,caller);
  const ordinary = { ...p, ordinary:'default', callback:'default', rule:null };
  $('#ordinary').innerHTML = html`<div class="line"><span>${p.screening ? 'Trusted & expected callers' : 'All callers'}</span><strong>${routeName(ordinary)}</strong></div>
    ${p.screening ? html`<div class="line"><span>Unknown callers</span><strong>${routeName(ordinary,'unknown')}</strong></div>` : ''}`;
}

async function changed(message) {
  details.close();
  await navigate(page,true);
  notify(message);
}

function edited(row) {
  if (row) row.dataset.edited = '';
  dirty = true;
  const save = $('.savebar .primary');
  if (save) save.disabled = false;
  if ($('.savebar .error')) $('.savebar .error').textContent = '';
}

async function action(name,id,target) {
  switch (name) {
    case 'page': return navigate(id);
    case 'metric':
      if (id === '2') return navigate('tasks');
      return navigate('calls',false,id === '1' ? { status:'active' } : { recent:true });
    case 'close': return details.close();
    case 'rename':
      return modal('Name this phone',html`<form class="stack" id="rename" data-id="${id}">
        <p class="muted">${lastStatus.deviceNames[id]} · ${id}</p>
        ${input('Display name','name',lastStatus.aliases[id] || '')}
        <small>Leave blank to use the original name.</small>
        <div class="buttons">${button('Cancel','close')}<button class="primary">Save name</button></div></form>`);
    case 'checkUpdates': {
      target.textContent = 'Checking…';
      try {
        const result = await api('checkUpdates');
        if (result.message) return notify(result.message);
        await refresh();
        const u = result.update;
        notify(u.revision === u.target_revision ? 'You’re up to date.' :
          'Latest on ' + human(u.track) + ' · ' + (u.target === 'development' ? u.target_revision.slice(0,8) : u.target));
      } finally { target.innerHTML = html`${icon('refresh')} Check for updates`; }
      return;
    }
    case 'updates':
    case 'lines':
    case 'answering':
      if (!discard()) return;
      section = name;
      return navigate('settings',true);
    case 'section':
    case 'lineSection':
      if (!discard()) return;
      if (page === 'routing' && lineSections[id]) lineSection = id;
      else if (page === 'settings') section = id;
      else return;
      await showSettings();
      if (matchMedia('(max-width: 760px)').matches) $('.settings-layout > .stack, .split')?.scrollIntoView({block:'start'});
      else window.scrollTo(0,0);
      return;
    case 'discardDeployment':
    case 'activate': {
      if (!discard()) return;
      const removing = name === 'discardDeployment';
      if (removing && !confirm('Discard all pending installation changes, including any replacement passwords? Saved preferences will stay.')) return;
      const current = revision;
      const result = await api(removing ? 'discardDeployment' : 'activatePreferences');
      if (revision !== current) return;
      settings = result;
      await showSettings();
      if (removing) return notify('Installation changes discarded.');
      return notify(result.preferences ? 'The phone system is busy or offline. Try again when it is idle.' : 'Preferences applied.');
    }
    case 'resetField': {
      const control = $('#settings').elements.namedItem(id);
      const value = settings.fields.find(f => f.key === id).fallback;
      if (control.type === 'checkbox') control.checked = value === 'true';
      else control.value = value;
      control.dispatchEvent(new Event('input',{bubbles:true}));
      return;
    }
    case 'addEntry': {
      const row = target.closest('.setting');
      row.querySelector('.entries').insertAdjacentHTML('beforeend',entry(id));
      row.querySelector('.entry:last-child :is(input,select)')?.focus();
      return edited(row);
    }
    case 'removeEntry':
      edited(target.closest('.setting'));
      return target.closest('.entry').remove();
    case 'call': return callDetails(await api('call',{id}));
    case 'next': query.offset += 25; return loadCalls();
    case 'previous': query.offset = Math.max(0,query.offset-25); return loadCalls();
    case 'clear': query = initialQuery(); return searchCalls();
    case 'sort':
      query.ascending = query.sort === id ? !query.ascending : id !== 'createdAt';
      query.sort = id;
      query.offset = 0;
      return loadCalls();
    case 'expect': {
      const current = revision;
      const contacts = id ? [] : (await api('contacts')).contacts;
      if (current === revision) expectForm(id,contacts);
      return;
    }
    case 'task': {
      const task = (await api('tasks')).find(t => t.id === id);
      if (!task) throw new Error('This request is no longer available.');
      return taskDetails(task,await api('task',{id}));
    }
    case 'cancelTask':
    case 'completeTask':
      if (!confirm('Close this request and stop any active assistant call using it?')) return;
      await api('closeTask',{ id, status: name === 'completeTask' ? 'completed' : 'cancelled' });
      return changed('Request closed.');
    case 'newContact': return contactForm(id ? { numbers:[{ number:id }] } : {});
    case 'contact': {
      book = await api('contacts');
      const c = book.contacts.find(c => c.id === id);
      if (!c) throw new Error('Contact no longer available.');
      return contactForm(c);
    }
    case 'addNumber':
      $('#numbers').insertAdjacentHTML('beforeend',numberRow());
      contactKind();
      return $('#numbers .phone:last-child input').focus();
    case 'removeNumber':
      if (document.querySelectorAll('.phone').length < 2) throw new Error('Keep at least one number.');
      return target.closest('.phone').remove();
    case 'deleteContact':
      if (!confirm('Delete this contact, its notes and its caller access? Call history will remain.')) return;
      await api('deleteContact',{id});
      return changed('Contact deleted.');
    case 'suggestion': {
      const s = book.suggestions.find(s => s.id === id);
      return suggestion(s,book.contacts.find(c => c.id === s.contactId));
    }
    case 'dismiss':
      await api('suggestion',{id,decision:'dismiss'});
      return changed('Suggestion dismissed.');
    case 'clearTest':
      for (const el of document.querySelectorAll('#prompt textarea')) {
        el.value = el.value.replace('E2E-STANDING-INSTRUCTION','').replace('E2E-PROFILE-MARKER: Alex prefers afternoons.','');
      }
      target.closest('.notice').remove();
      return edited();
    case 'promptTab':
    case 'routingTab':
      if (!discard()) return;
      if (name === 'promptTab') promptTab = id;
      else routeTab = id;
      return navigate(page,true);
    case 'rule': return ruleEditor(id === '' ? {} : rules[Number(id)], id, settings.fields.find(f => f.key === 'OWNER_TIMEZONE').value,lastStatus?.deviceNames);
    case 'removeRule':
      if (confirm('Remove this answering rule?')) return apply({ INBOUND_SCHEDULE: JSON.stringify(rules.filter((_,i) => i !== Number(id))) });
      return;
  }
}

async function submit(form) {
  const data = values(form);
  const id = form.dataset.id;
  switch (form.getAttribute('id')) {
    case 'login':
      await api('login',data);
      $('#loginError').textContent = '';
      return openWorkspace();
    case 'rename':
      await api('renameDevice',{id,name:data.name});
      return changed('Phone name saved.');
    case 'contact': {
      const contact = contactInput(form);
      const roles = new FormData(form).getAll('role');
      const elevate = [...form.querySelectorAll('.phone')].some((row,i) => roles[i] !== 'contact' &&
        (roles[i] !== row.dataset.role || contact.numbers[i].number !== row.dataset.original));
      if (elevate && !confirm(roles.includes('owner') ?
        'Owner access can disclose private information based on caller ID. Only grant this to your own number. Continue?' :
        'Allow this caller to bypass screening? Caller ID can be spoofed.')) return;
      await api('editContact',{contact,roles,confirmed:elevate});
      return changed('Contact saved.');
    }
    case 'expect':
      await api('expectCall',{number:data.number, objective:data.objective, request:{
        purpose:data.purpose, permitted_actions:[data.allowed], constraints:data.constraints, context:data.context, expires_in_hours:Number(data.hours),
      }});
      return changed('Expected call added.');
    case 'suggestion':
      await api('suggestion',{id,decision:'approve',edits:data});
      return changed('Contact updated.');
    case 'prompt':
      promptData = await api('savePrompt',{ key:promptTab, ...data });
      dirty = false;
      return notify('Instructions saved.');
    case 'settings': return apply(formChanges(form));
    case 'rates': {
      const changes = formChanges($('#settings'));
      for (const f of settings.fields) if (f.secret) delete changes[f.key];
      const result = await api('rates',{ destination:data.destination.replace(/[ ().-]/g,''), changes });
      const reason = { fixed:'Preferred line',lowest_rate:'Lowest price',primary_tie:'Same price · preferred line',unpriced_fallback:'No price · backup line' };
      if (form.isConnected) $('#preview').innerHTML = html`<strong>${result.selected ? human(result.selected) + ' · ' + reason[result.reason] : result.reason}</strong>
        ${result.prices.map(p => html`<div>${human(p.id)} · ${p.rate ? result.currency + ' ' + p.rate.perMinute + ' per minute' : 'No matching price'}</div>`)}`;
      return;
    }
    case 'previewSchedule': return preview();
    case 'rule': {
      const next = rules.slice();
      const i = form.dataset.index;
      next[i === '' ? next.length : Number(i)] = readRule(form);
      return apply({ INBOUND_SCHEDULE:JSON.stringify(next) });
    }
  }
}

document.addEventListener('input', ({target}) => {
  if (target.closest('#search')) {
    query.search = $('#callSearch').value;
    query.recent = !!$('#search [name=period]').value;
    query.status = $('#search [name=status]').value;
    query.direction = $('#search [name=direction]').value;
    query.offset = 0;
    filterSeq++;
    clearTimeout(filterTimer);
    filterTimer = setTimeout(() => { if (page === 'calls') loadCalls().catch(report); },130);
  } else if (target.id === 'contactSearch' || target.name === 'accessFilter') {
    const rows = document.querySelectorAll('.contact');
    const term = $('#contactSearch').value.trim().toLowerCase();
    const phone = /^[+\d ().-]+$/.test(term) ? term.replace(/[ ().-]/g,'') : '';
    let matches = 0;
    for (const row of rows) {
      const found = row.textContent.toLowerCase().includes(term) || (phone && row.textContent.replace(/[ ().-]/g,'').includes(phone));
      row.hidden = !found || !row.dataset.tags.includes($('[name=accessFilter]').value);
      if (!row.hidden) matches++;
    }
    $('#noMatches').hidden = !!matches || !rows.length;
  } else if (target.id === 'sectionPicker') {
    const next = target.value;
    target.value = lineSections[section] ? 'lines' : section;
    void action('section', next).catch(report);
  } else if (target.id === 'fieldSearch') {
    fieldSearch = target.value;
    $('#sections').innerHTML = sectionMenu(section,fieldSearch);
  } else if (target.closest('#rule')) ruleVisibility();
  else if (target.closest('#contact') && target.name === 'kind') contactKind();
  else if (target.closest('#previewSchedule')) preview().catch(report);
  else if (target.closest('#settings,#prompt')) {
    const row = target.closest('.setting');
    edited(row);
    const fallback = row?.querySelector('.default');
    if (fallback) {
      const value = target.type === 'checkbox' ? String(target.checked) : target.value;
      fallback.hidden = settings.fields.find(f => f.key === row.dataset.key).fallback === value;
    }
    dependencies();
    if ($('#rates')) $('#preview').replaceChildren();
  } else if (target.closest('#rates')) $('#preview').replaceChildren();
});

async function run(control, work) {
  if (control?.disabled) return;
  if (control) control.disabled = true;
  try { await work(); } catch (error) { report(error); }
  finally { if (control) control.disabled = !!control.closest('.savebar') && !dirty; }
}
document.addEventListener('click', event => {
  const target = event.target.closest('[data-do]');
  if (target) void run(target, () => action(target.dataset.do,target.dataset.id,target));
  else if (event.target.closest('tbody tr')) event.target.closest('tr').querySelector('[data-do=call]').click();
});
document.addEventListener('submit', event => {
  event.preventDefault();
  void run(event.submitter, () => submit(event.target));
});
function setMenu(open) {
  $('#shell').classList.toggle('menu',open);
  $('#menu').setAttribute('aria-expanded',String(open));
}
$('#menu').onclick = () => setMenu(!$('#shell').classList.contains('menu'));
document.addEventListener('click',event => {
  if ($('#shell').classList.contains('menu') && !event.target.closest('aside,#menu')) setMenu(false);
});
document.addEventListener('keydown',event => {
  if (event.key === 'Escape' && $('#shell').classList.contains('menu')) {
    setMenu(false);
    $('#menu').focus();
  }
});
$('#logout').onclick = () => run($('#logout'), async () => {
  if (!discard()) return;
  try { await api('logout'); }
  finally { signOut(); }
});
window.addEventListener('beforeunload', e => { if (dirty) e.preventDefault(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh().catch(report); });
async function openWorkspace() {
  signed = true;
  $('#signin').hidden = true;
  $('#login').reset();
  $('#shell').hidden = false;
  await navigate('overview',true);
  if (signed) connect();
}
// Reconcile time-based changes, registrations without ARI notifications and
// modifications made by other processes. Events drive ordinary call updates.
setInterval(() => refresh().catch(report),30000);
openWorkspace().catch(error => {
  if (signed && !lastStatus) { signOut(); report(error); }
});
