import { installPickers } from './picker.js';
import { $, dateStyle, displayDate, html, values, human, icon, stamp, time, button, link, empty, pill, textArea, tabs, input, modal, finder, options } from './view.js';
import { callTable, callDetails, directory, contactForm, contactInput, contactKind, numberRow, suggestion, tasks, taskDetails, expectForm, expectationData, expectationFields, endTask } from './directory.js';
import { calendarPage, calendarEditor, periodFields, periodRow, readCalendar } from './calendar.js';
import { equipmentEditor, equipmentFields, equipmentData, insertPrefix } from './equipment.js';
import { routing, phoneNames, routeName, routeResult, ruleEditor, ruleVisibility, readRule } from './routing.js';
import { languages, settingsPage, sectionMenu, formChanges, prepareFields, dependencies, entry } from './settings.js';
import { libraryData, profileEditor, openingRow, instructionFields, assistantName } from './profiles.js';
import { friendlyError, lineSections } from './labels.js';
import { agentLimitsEditor, clientEditor, passwordEditor, showClientToken } from './clients.js';

installPickers();
const pages = {
  overview: 'Overview', calls: 'Call history', tasks: 'Expected calls', contacts: 'Contacts',
  routing: 'Call routing', settings: 'Settings',
};
const subtitles = {
  tasks:'Let a contact or number through screening for a limited time.',
};
const prompts = { inbound:'Answering calls', default:'Standing instructions', rules:'Operator replies', base:'Advanced' };
const content = $('#content'), actions = $('#actions'), details = $('#details');
let page = 'overview', routeTab = 'inbound', promptTab = 'inbound', section = 'identity', selectedLine = '', continueRule;
let instructionProfile = '';
let settings, book, promptData, lastStatus, noticeTimer, sessionTimer, socket, retry, filterTimer;
let signed = false, revision = 0, dirty = false, fieldSearch = '', filterSeq = 0, previewSeq = 0, firstSignIn = false;
let requests = new AbortController();
let streaming = false;
let lastActivity = 0;
function activity(event) {
  if (!signed || document.hidden || !event.isTrusted || Date.now() - lastActivity < 30_000) return;
  lastActivity = Date.now();
  void api('activity').catch(() => { lastActivity = 0; });
}
for (const name of ['keydown','input','pointerdown','wheel','touchmove']) {
  document.addEventListener(name,activity,{capture:true,passive:true});
}
const initialQuery = () => ({ offset:0, recent:false, search:'', direction:'', gateway:'', status:'', sort:'createdAt', ascending:false });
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
  settings = continueRule = book = promptData = lastStatus = undefined;
  clearTimeout(retry);
  clearTimeout(filterTimer);
  socket?.close();
  socket = undefined;
  streaming = false;
  query = initialQuery();
  setMenu(false);
  section = 'identity';
  instructionProfile = '';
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
  void refreshSignIn().catch(report);
}

async function refreshSignIn() {
  const { required } = await api('dashboardSetup');
  if (signed) return;
  firstSignIn = required;
  const form = $('#login');
  $('#loginTitle').textContent = required ? 'Set up dashboard access' : 'Sign in';
  $('#loginHelp').textContent = required ? 'Choose an administrator password with at least 12 characters.' : 'Enter your dashboard password.';
  form.elements.password.autocomplete = required ? 'new-password' : 'current-password';
  form.elements.password.minLength = required ? 12 : 0;
  $('#loginConfirmation').hidden = !required;
  form.elements.confirmation.disabled = !required;
  form.elements.confirmation.required = required;
  form.querySelector('button').textContent = required ? 'Set password and sign in' : 'Sign in';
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
    // Recheck the cookie on expiry. Another tab may have extended it.
    sessionTimer = setTimeout(() => api('status').catch(e => {
      if (signed && e.name !== 'AbortError') signOut();
    }), Number(remaining)+50);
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
  else if (details.open || $('#settings .error')) {
    const box = details.open ? $('#details .form-error') : $('#settings .error');
    if (!box) return notify(error.message,true);
    box.textContent = error.message;
    const field = details.open && /sign-in name|username/i.test(error.message) ? $('#details [name=username]') : null;
    if (field) {
      field.closest('label').after(box);
      field.setAttribute('aria-invalid','true');
      field.focus({preventScroll:true});
    }
    box.scrollIntoView({block:'center',behavior:'instant'});
  }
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

function phoneLabel(device,name) {
  const {id,number,provider} = device;
  const secondary = [number && 'Ext. ' + number, provider].filter(Boolean).join(' · ') || id;
  return html`<span><span class="device-name">${name}${icon('edit')}</span>
    <small>${secondary}</small></span>`;
}

function overview(s) {
  const online = s.devices.filter(d => d.state === 'online').length;
  const metrics = [
    ['Calls in 24 hours',s.counts.recent,'calls'],
    ['In progress',s.active,'activity'],
    ['Expected calls',s.callbacks,'tasks'],
  ];
  const body = html`${s.maintenance ? html`<p class="notice">Update in progress. Editing is paused.</p>` : ''}
    ${s.revisionMismatch ? html`<p class="notice">Calls paused. Reload the phone server with the installed configuration.</p>` : ''}
    <div class="metrics panel">${metrics.map(([label,count,glyph],i) =>
      html`<button data-do="metric" data-id="${i}" class="metric"><span>${icon(glyph)}${label}</span>
        <strong>${count}</strong>${!i ? chart(s.hourly) : ''}</button>`)}</div>
    <div class="split overview"><div class="stack">
      <section class="panel"><div class="panelhead"><h2>Recent calls</h2>${link('View all','page','calls')}</div>${callTable(s.recent)}</section>
      <section class="panel"><div class="panelhead"><h2>${s.draftRoutes?'Draft routes':'Answering now'}</h2>${link('Edit routing','page','routing')}</div>
        ${!s.routes.length ? empty('No incoming gateways enabled.') : s.routes.map(route => ({ ...route, phones:{...s.deviceNames,...s.phoneNames} })).map(r => html`<div class="line"><div>${link(r.name || human(r.line),'gatewayRouting',r.line)}<small>${r.rule?.name || 'Regular hours'}</small></div>
          <div class="answer">${routeName(r)}${(r.screening || r.unknownAction) && routeName(r,'unknown') !== routeName(r) ? html`<small>Unknown callers · ${routeName(r,'unknown')}</small>` : ''}
            ${routeName(r,'expected') !== routeName(r) ? html`<small>Expected calls · ${routeName(r,'expected')}</small>` : ''}</div></div>`)}
      </section></div>
      <div class="stack"><section class="panel"><div class="panelhead"><h2>Phones</h2>
        <small>${s.stale ? (s.refreshed ? 'Last seen ' + time(s.refreshed) : link('Set up phone server','goSettings','phones')) : online + ' of ' + s.devices.length + ' online'}</small></div>
        ${s.devices.length ? s.devices.map(d => html`<button class="line device" data-do="${d.extensionId?'phoneEdit':'rename'}" data-id="${d.extensionId||d.id}" title="Edit phone">
          <span class="row"><span class="phone-icon">${icon('device')}</span>${phoneLabel(d,s.deviceNames[d.id])}</span>
          ${s.stale ? '' : html`<span class="state"><i class="signal ${d.state !== 'online' ? 'lost' : ''}"></i>${d.channels ? 'In use' : human(d.state)}</span>`}</button>`) : empty('No phones connected yet.')}
        <div class="foot">${link('Manage extensions','goSettings','extensions')}</div></section>
        ${s.gateways?.length ? html`<section class="panel"><div class="panelhead"><h2>Gateways</h2>${link('Manage','goSettings','gateways')}</div>
          ${s.gateways.map(g=>html`<div class="line device">
            <div>${link(g.name,'gatewayRouting',g.id)}${s.stale || g.state!=='online' ? html`<small>${link('Device setup','deviceSetup',g.id)}</small>`:''}<small>${g.incoming && g.outgoing ? 'Incoming & outgoing' :
              g.incoming ? 'Incoming only' : g.outgoing ? 'Outgoing only' : 'Off'}</small></div>
            ${g.incoming || g.outgoing ? html`<span class="state"><i class="signal ${s.stale || g.state!=='online' ? 'lost' : ''}"></i>
              ${s.stale ? 'Unknown' : g.channels ? 'In use' : g.state ? human(g.state) : 'Not registered'}</span>`:''}</div>`)}
        </section>`:''}
        ${updatePanel(s)}</div></div>`;
  renderLive(content, body);
}
let refreshing = false, again = false;

function connection() {
  if (!lastStatus) return;
  $('#connection').innerHTML = html`<div class="row"><i class="signal ${lastStatus.connected ? '' : 'lost'}"></i>
    ${lastStatus.connected ? 'Connected' : 'Offline'}</div>
    <small>${streaming || socket?.readyState === 1 ? 'Live updates' : 'Reconnecting…'}</small>`;
}

async function refresh() {
  if (!signed || document.hidden) return;
  if (refreshing) { again = true; return; }
  refreshing = true;
  try {
    lastStatus = await api('status');
    dateStyle(lastStatus.dateFormat);
    if (page === 'overview') $('#subtitle').textContent = displayDate(new Date(),{weekday:'long',month:'long',day:'numeric'});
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
  const mount = $('#instructions');
  if (!mount) return;
  mount.innerHTML = html`<div class="panel"><div class="panelhead"><h2>Instructions</h2><div id="instructionSelect"></div></div></div><div class="stack" id="instructionBody"></div>`;
  const actions = $('#instructionSelect'), content = $('#instructionBody');
  const rows = promptData.library?.profiles || [];
  const current = rows.find(r=>r.id===instructionProfile);
  if (!current) instructionProfile = '';
  actions.innerHTML = rows.length ? html`<select aria-label="Assistant" id="instructionProfile">
    ${options([['','Shared instructions'],...rows.map(r=>[r.id,r.name])],instructionProfile)}</select>` : '';
  if (current) {
    content.innerHTML = html`<form id="profilePrompt" data-kind="profiles" data-id="${current.id}" class="panel">
      <div class="panelhead"><h2>${current.name}</h2></div>
      <div class="padded stack">${instructionFields(current)}</div>
      <div class="savebar"><button class="primary" disabled>Save changes</button></div></form>`;
    return;
  }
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
      html`<div class="notice">Sample instructions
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
    ${lastStatus?.gateways?.length ? html`<select name="gateway" aria-label="Gateway">${options([['','All gateways'],
      ...lastStatus.gateways.map(g=>[g.id,g.name])],query.gateway)}</select>` : ''}
    </div></div><div id="results"></div></section>`;
  return loadCalls();
}

async function loadCalls() {
  const seq = ++filterSeq;
  const data = await api('history',query);
  if (seq !== filterSeq || page !== 'calls') return;
  const body = html`${callTable(data.rows,query,lastStatus?.gateways)}
    <div class="bar"><small role="status">${data.rows.length ? 'Showing ' + (query.offset+1) + '–' + (query.offset+data.rows.length) : '0 calls'}</small>
    ${query.recent || query.search || query.direction || query.gateway || query.status ? link('Clear filters','clear') : ''}
    <div class="row">${query.offset ? button('Previous','previous') : ''}${data.more ? button('Next','next') : ''}</div></div>`;
  renderLive($('#results'),body);
}

function discard() {
  return !dirty || confirm('Discard your unsaved edits?');
}

async function navigate(next, force = false, filters = {}) {
  if (!force && !discard()) return;
  if (next==='schedules' || next==='prompts') { section=next; next='settings'; }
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
    $('#subtitle').textContent = displayDate(new Date(), { weekday:'long',month:'long',day:'numeric' });
    if (lastStatus) overview(lastStatus);
    return refresh();
  }
  if (page === 'calls') return searchCalls();
  const data = await api(page==='routing' ? 'settings' : page);
  if (current !== revision) return;
  if (page === 'tasks') renderLive(content, tasks(data));
  else if (page === 'contacts') {
    book = data;
    actions.innerHTML = button('Add contact','newContact','','primary','add');
    content.innerHTML = directory(book);
  } else {
    settings = data;
    return showSettings();
  }
}

async function showSettings() {
  dirty = false;
  dateStyle(settings.fields.find(f=>f.key==='DASHBOARD_DATE_FORMAT').value);
  content.innerHTML = page === 'settings' ? settingsPage(settings,section,fieldSearch) :
    routing(settings,routeTab,selectedLine);
  if ($('#scheduleList')) $('#scheduleList').innerHTML = calendarPage({...settings,restart:false});
  if ($('#instructions')) {
    const target = $('#instructions');
    const result = await api('prompts');
    if (!target.isConnected) return;
    promptData = result;
    promptEditor();
  }
  prepareFields(page === 'settings' ? fieldSearch : '');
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
  const previousSchedule = 'INBOUND_SCHEDULE' in changes ? settings.fields.find(f=>f.key==='INBOUND_SCHEDULE').value : undefined;
  const previous = Object.fromEntries(settings.fields.filter(f=>!f.secret && Object.hasOwn(changes,f.key)).map(f=>[f.key,f.value]));
  const result = await api('saveSettings',{ changes, previousSchedule, previous });
  if (current !== revision) return;
  settings = result;
  details.close();
  await showSettings();
  notify('Saved.');
}

async function preview() {
  const form = $('#previewSchedule');
  if (!form) return;
  const line = form.dataset.line;
  const {caller,ruleIndex} = values(form);
  const at = form.elements.at.value;
  form.elements.at.disabled = form.elements.at.closest('label').hidden = !!ruleIndex;
  const seq = ++previewSeq;
  if (!form.checkValidity()) { $('#preview').replaceChildren(); return; }
  const p = await api('schedule',{line,local:ruleIndex?undefined:at,changes:{}});
  if (seq !== previewSeq || !form.isConnected) return;
  if (ruleIndex) {
    const rule = settings.plan.rules[Number(ruleIndex)];
    if (!rule || rule.line !== line) return;
    const {scheduleId} = rule;
    p.agent = assistantName(settings,line,rule);
    p.rule = {...rule,name:(settings.plan.schedules.find(s=>s.id===scheduleId)?.name || 'Regular hours')};
    p.ordinary = rule.route;
    p.callback = rule.callbackPriority ? 'agent' : rule.route;
    p.local = '';
  }
  p.phones = {...lastStatus?.deviceNames,...phoneNames(settings)};
  $('#preview').innerHTML = routeResult(p,caller);
}

async function saveEquipment(change) {
  const current = revision;
  const setup = $('#equipment')?.dataset.kind==='gateways' && !change.remove && !$('#equipment')?.dataset.setup;
  const existing = settings.system.gateways.map(g=>g.id);
  const result = await api('saveEquipment',change);
  if (current !== revision) return;
  settings = result;
  details.close();
  if (page === 'overview') {
    section = change.collection === 'gateways' ? 'gateways' : 'extensions';
    await navigate('settings',true);
  } else await showSettings();
  if (setup) {
    const id = change.id || result.system.gateways.find(g=>!existing.includes(g.id))?.id;
    if (id) return equipmentEditor(settings,'gateways:'+id+':setup');
  }
  notify('Saved.');
}

const savePlan = change=>apply({INBOUND_SCHEDULE:JSON.stringify({...settings.plan,...change})});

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
    case 'gatewayRouting':
      selectedLine = id;
      routeTab = lastStatus?.gateways?.find(g=>g.id===id)?.incoming ? 'inbound' : 'outbound';
      return navigate('routing');
    case 'metric':
      if (id === '2') return navigate('tasks');
      return navigate('calls',false,id === '1' ? { status:'active' } : { recent:true });
    case 'close': return details.close();
    case 'newMcpClient':
      if (discard()) clientEditor(settings,id);
      return;
    case 'agentLimits':
      if (discard()) agentLimitsEditor(settings,id);
      return;
    case 'revokeMcpClient': {
      if (!discard() || !confirm('Revoke this client’s MCP access immediately?')) return;
      const current = revision;
      const clients = await api('revokeMcpClient',{id});
      if (current !== revision) return;
      settings = {...settings,...clients};
      await showSettings();
      return notify('Client access revoked.');
    }
    case 'adminPassword':
      if (discard()) passwordEditor(settings);
      return;
    case 'deviceSetup':
      settings = await api('settings');
      return equipmentEditor(settings,'gateways:'+id+':setup');
    case 'phoneEdit':
      settings = await api('settings');
      return equipmentEditor(settings,'extensions:'+id);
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
    case 'goSettings':
    case 'updates':
    case 'answering':
      if (!discard()) return;
      section = name === 'goSettings' ? id : name;
      return navigate('settings',true);
    case 'section':
      if (!discard()) return;
      section = id;
      await showSettings();
      if (matchMedia('(max-width: 760px)').matches) $('.settings-layout > .stack, .split')?.scrollIntoView({block:'start'});
      else window.scrollTo(0,0);
      return;
    case 'saveVoice': {
      if (!discard()) return;
      const mode = settings.fields.find(f=>f.key==='GROK_MODE').value;
      settings = await api('saveSettings',{changes:{GROK_MODE:mode},previous:{GROK_MODE:mode}});
      await showSettings();
      return notify('Voice settings saved.');
    }
    case 'applyPhones': {
      const box = $('.apply-error');
      if (dirty) {
        box.hidden = false;
        box.textContent = 'Save your edits before applying these changes.';
        return;
      }
      const current = revision;
      box.hidden = true;
      target.textContent = 'Applying…';
      try {
        const result = await api('applyPhones',{version:settings.deploymentVersion});
        if (current !== revision) return;
        settings = result;
        await showSettings();
        notify('Phone settings applied.');
        await refresh();
      } catch (error) {
        if (!box.isConnected) return;
        target.textContent = 'Retry';
        box.hidden = false;
        box.textContent = error.message;
        if (/under Advanced/.test(error.message)) $('#settings .advanced').open = true;
        box.scrollIntoView({block:'nearest'});
      }
      return;
    }
    case 'discardPendingSetting': {
      if (!discard()) return;
      const current = revision;
      const version = settings.fields.find(field => field.key === id)?.undo;
      if (!version) return;
      const result = await api('discardPendingSetting',{key:id,version});
      if (current !== revision) return;
      settings = result;
      await showSettings();
      if ($('.pending-review')) $('.pending-review').open = true;
      return notify('Pending change discarded.');
    }
    case 'discardDeployment':
    case 'activate': {
      if (!discard()) return;
      const removing = name === 'discardDeployment';
      if (removing && !confirm('Discard the saved server changes? This also removes new passwords and routing changes saved with them.')) return;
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
      else control.value = control.dataset.scale ? Number(value)/Number(control.dataset.scale) : value;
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
      const contacts = (await api('contacts')).contacts;
      if (current === revision) expectForm(id,contacts);
      return;
    }
    case 'editTask':
    case 'endTask':
    case 'task': {
      const task = (await api('tasks')).find(t => t.id === id);
      if (!task) throw new Error('This request is no longer available.');
      if (name === 'endTask') return endTask(task);
      const detail = await api('task',{id});
      if (name === 'editTask') {
        if (!detail.pack || task.claimed_by) throw new Error('Only open requests can be edited.');
        return expectForm(task.number,(await api('contacts')).contacts,task,detail);
      }
      return taskDetails(task,detail);
    }
    case 'cancelTask':
    case 'completeTask':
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
      if (name === 'promptTab') { promptTab = id; dirty=false; return promptEditor(); }
      else routeTab = id;
      return navigate(page,true);
    case 'profileInstructions':
      if (!discard()) return;
      instructionProfile = id;
      return navigate('prompts',true);
    case 'library': return profileEditor(settings,id,languages);
    case 'addOpening': {
      const container = $('#openings');
      container.insertAdjacentHTML('beforeend',openingRow(languages));
      container.lastElementChild.querySelector('input').focus();
      return;
    }
    case 'removeOpening': return target.closest('.opening').remove();
    case 'deleteProfile': {
      const [collection,key] = id.split(':');
      const row = settings.library[collection].find(r=>r.id===key);
      if (!confirm('Delete '+row.name+'?')) return;
      settings = await api('saveProfile',{collection,id:key,remove:true,revision:row.revision});
      details.close();
      return showSettings();
    }
    case 'generatePassword': {
      const input = $('#equipment [name=password]');
      input.type='text';
      input.value=Array.from(crypto.getRandomValues(new Uint8Array(16)),byte=>byte.toString(16).padStart(2,'0')).join('');
      input.select();
      $('#generatedNote').hidden=false;
      return;
    }
    case 'equipment': return equipmentEditor(settings,id);
    case 'addPrefix': return insertPrefix(id);
    case 'removePrefix': return target.closest('.entry').remove();
    case 'deleteEquipment': {
      const [collection,key] = id.split(':');
      const name = settings.system[collection].find(r=>r.id===key)?.name;
      if (confirm('Delete '+name+'? This removes the saved connection.')) {
        return saveEquipment({revision:settings.system.revision,collection,id:key,remove:true});
      }
      return;
    }
    case 'incomingLine':
      selectedLine = id;
      return showSettings();
    case 'schedule':
      continueRule = undefined;
      return calendarEditor(settings,id);
    case 'scheduleForRule':
      continueRule = {index:$('#rule').dataset.index, draft:readRule($('#rule'),true)};
      return calendarEditor(settings,'',true);
    case 'resumeRule': return ruleEditor(settings,continueRule.index,continueRule.draft);
    case 'assignSchedule': {
      const gateway = settings.system.gateways.find(g=>g.incoming && settings.plan.rules.filter(r=>r.line===g.id && r.scheduleId===id).length<2);
      if (!gateway) return navigate('routing');
      const opposite = settings.plan.rules.some(r=>r.line===gateway.id && r.scheduleId===id && r.scheduleMatch!=='outside');
      return ruleEditor(settings,'',{line:gateway.id,scheduleId:id,scheduleMatch:opposite?'outside':'inside'});
    }
    case 'addHours':
      $('#periods').insertAdjacentHTML('beforeend',periodRow());
      periodFields();
      return $('#periods fieldset:last-child').scrollIntoView({block:'center'});
    case 'removeHours':
      if (document.querySelectorAll('.hours').length>1) target.closest('.hours').remove();
      return;
    case 'removeSchedule':
      if (confirm('Delete this schedule?')) return savePlan({schedules:settings.plan.schedules.filter(s=>s.id!==id)});
      return;
    case 'rule': {
      if (!id.includes(':')) return ruleEditor(settings,id);
      const [mode,line] = id.split(':');
      return ruleEditor(settings,'',{line,scheduleId:mode==='regular'?'':undefined});
    }
    case 'removeRule':
      if (confirm('Remove this rule from the gateway?')) return savePlan({rules:settings.plan.rules.filter((_,i)=>i!==Number(id))});
      return;
  }
}

async function submit(form) {
  const data = values(form);
  const id = form.dataset.id;
  switch (form.getAttribute('id')) {
    case 'login':
      await api(firstSignIn ? 'setupPassword' : 'login',data);
      firstSignIn = false;
      $('#loginError').textContent = '';
      return openWorkspace();
    case 'addMcpClient': {
      const current = revision;
      const scopes = new FormData(form).getAll('scope');
      const { token, client } = await api('createMcpClient',{name:data.name,agentId:data.agentId,scopes});
      if (current !== revision) return;
      settings = {...settings,clients:[...(settings.clients ?? []),client]};
      await showSettings();
      return showClientToken(token,settings.mcpUrl);
    }
    case 'agentLimits': {
      const current = revision;
      const limits = Object.fromEntries(Object.entries(data).filter(([,value])=>value!=='').map(([key,value])=>[key,Number(value)]));
      const result = await api('saveAgentLimits',{agentId:id,...limits});
      if (current !== revision) return;
      details.close();
      settings = {...settings,...result};
      await showSettings();
      return notify('Service limits saved.');
    }
    case 'adminPassword':
      await api('changeAdminPassword',data);
      signOut();
      $('#loginError').textContent = 'Password changed. Sign in again.';
      return;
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
      await api('expectCall',expectationData(form));
      return changed(id ? 'Expected call updated.' : 'Expected call added.');
    case 'suggestion':
      await api('suggestion',{id,decision:'approve',edits:data});
      return changed('Contact updated.');
    case 'prompt':
      promptData = await api('savePrompt',{ key:promptTab, ...data });
      dirty = false;
      return notify('Instructions saved.');
    case 'profilePrompt':
    case 'library': {
      const change = libraryData(form,form.id==='profilePrompt'?promptData.library:settings.library);
      const result = await api('saveProfile',change);
      if (!form.isConnected) return;
      details.close();
      dirty = false;
      if (form.id==='profilePrompt') {
        settings.library = result.library;
        promptData.library = result.library;
        promptEditor();
      } else {
        settings = result;
        await showSettings();
      }
      return notify('Saved.');
    }
    case 'retention': {
      const historyDays = +data.historyDays || null;
      const contentDays = +data.contentDays || null;
      if ((historyDays || contentDays) && !confirm('Delete records past the selected limits now? This cannot be undone.')) return;
      settings.retention = await api('saveRetentionPolicy',{historyDays,contentDays});
      await showSettings();
      return notify('Saved.');
    }
    case 'settings': return apply(formChanges(form));
    case 'rates': {
      const changes = {};
      const lineName = id=>settings.system.gateways.find(g=>g.id===id)?.name || 'Gateway';
      const result = await api('rates',{ destination:data.destination.replace(/[ ().-]/g,''), changes });
      const reason = { any_available:'First available gateway',preferred_currency:'Preferred gateway · different currencies',fixed:'Preferred gateway',lowest_rate:'Lowest price',primary_tie:'Preferred at this price',unpriced_fallback:'Backup gateway' };
      if (form.isConnected && data.destination === form.elements.destination.value) $('#preview').innerHTML = html`<div class="route-result">${icon('routing')}
        <div><strong>${result.selected ? 'Would use '+lineName(result.selected) : result.reason}</strong>
        ${result.selected ? html`<small>${reason[result.reason]}${result.preview ? ' · Assuming all gateways are available':''}</small>` : ''}</div></div>
        ${result.prices.map(p => html`<div class="price"><strong>${lineName(p.id)}</strong><span>${!p.allowed ? 'Number blocked' :
          p.rate ? (p.currency || result.currency) + ' ' + p.rate.perMinute + ' per minute' : 'No matching price'}</span></div>`)}`;
      return;
    }
    case 'previewSchedule': return preview();
    case 'equipment': return saveEquipment(equipmentData(form,settings.system));
    case 'calendar': {
      const schedule = readCalendar(form);
      const schedules = settings.plan.schedules.slice();
      const index = schedules.findIndex(s=>s.id===schedule.id);
      schedules[index===-1?schedules.length:index] = schedule;
      const resume = continueRule;
      const current = revision;
      await savePlan({schedules});
      if (resume && current===revision) ruleEditor(settings,resume.index,{...resume.draft,scheduleId:schedule.id});
      continueRule = undefined;
      return;
    }
    case 'rule': {
      const rules = settings.plan.rules.slice();
      const i = form.dataset.index;
      const rule = readRule(form);
      if (rule.route === 'inherit') {
        if (i === '') return details.close();
        rules.splice(Number(i),1);
      } else rules[i === '' ? rules.length : Number(i)] = rule;
      selectedLine = rule.line;
      return savePlan({rules});
    }
  }
}

document.addEventListener('input', ({target}) => {
  if (details.open && target.closest('form')) {
    const alert = $('#details .form-error');
    if (alert) alert.textContent = '';
    target.removeAttribute('aria-invalid');
  }
  if (target.closest('#search')) {
    query.search = $('#callSearch').value;
    query.recent = !!$('#search [name=period]').value;
    query.status = $('#search [name=status]').value;
    query.direction = $('#search [name=direction]').value;
    query.gateway = $('#search [name=gateway]')?.value || '';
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
  } else if (target.id === 'instructionProfile') {
    if (!discard()) { target.value=instructionProfile; return; }
    instructionProfile=target.value;
    dirty=false;
    promptEditor();
  } else if (target.id === 'sectionPicker') {
    const next = target.value;
    target.value = section;
    void action('section', next).catch(report);
  } else if (target.id === 'fieldSearch') {
    fieldSearch = target.value;
    $('#sections').innerHTML = sectionMenu(section,fieldSearch);
  } else if (target.closest('#rule')) ruleVisibility(settings);
  else if (target.closest('#calendar')) periodFields();
  else if (target.closest('#equipment')) equipmentFields(target);
  else if (target.closest('#expect')) expectationFields();
  else if (target.closest('#contact') && target.name === 'kind') contactKind();
  else if (target.closest('#previewSchedule')) preview().catch(report);
  else if (target.closest('#settings,#prompt,#profilePrompt,#retention')) {
    const row = target.closest('.setting');
    edited(row);
    const fallback = row?.querySelector('.default');
    if (fallback) {
      const value = target.type === 'checkbox' ? String(target.checked) :
        target.dataset.scale ? String(Math.round(Number(target.value)*Number(target.dataset.scale))) : target.value;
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
  lastActivity = 0;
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
