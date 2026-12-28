export const $ = selector => document.querySelector(selector);
export const values = form => Object.fromEntries(new FormData(form));
const entities = { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' };
function escape(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => entities[ch]);
}
class Markup {
  constructor(content) { this.content = content; }
  toString() { return this.content; }
}
function render(value) {
  if (Array.isArray(value)) return value.map(render).join('');
  return value instanceof Markup ? value.content : escape(value);
}
export function html(parts, ...args) {
  return new Markup(parts.reduce((result, part, i) => result + render(args[i - 1]) + part, ''));
}

const paths = {
  storage:'M4 5h16l2 9v5H2v-5L4 5Zm-2 9h20M6 16.5h.2m3 0h.2',
  chevrons:'M7 9l5-5 5 5M7 15l5 5 5-5', schedules:'M4 5h16v16H4z M8 3v4m8-4v4M4 10h16M8 15h3m3 0h2',
  lock: 'M5 10h14v11H5z M8 10V7a4 4 0 0 1 8 0v3 M12 14v3',
  link: 'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2 M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  bell: 'M4 17h16l-2-4V9a6 6 0 0 0-12 0v4z M10 20a2 2 0 0 0 4 0',
  edit: 'M4 16 17 3l4 4L8 20l-5 1z M14 6l4 4',
  search: 'M18 10a8 8 0 1 1-16 0 8 8 0 1 1 16 0M16 16l6 6',
  up: 'M12 20V4m-6 6 6-6 6 6', down:'M12 4v16m-6-6 6 6 6-6',
  check: 'M4 12l5 5L20 6', back:'M20 12H4m6-6-6 6 6 6',
  personAdd:'M3 21v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M9 3a4 4 0 1 0 0 8 4 4 0 1 0 0-8 M19 6v6m-3-3h6',
  overview: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  calls: 'M3 5a2 2 0 0 1 2-2h3l2 5-2 2c1 3 3 5 6 6l2-2 5 2v3a2 2 0 0 1-2 2C11 21 3 13 3 5Z',
  voicemails: 'M6 17a5 5 0 1 1 0-10 5 5 0 0 1 0 10h12a5 5 0 1 0 0-10 5 5 0 0 0 0 10',
  envelope: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z M2 7l10 7 10-7',
  envelopeOpen: 'M2 9l10-7 10 7v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2Z M2 9l10 6 10-6',
  tasks: 'M3 10a9 9 0 1 1 2 8 M3 4v6h6 M12 7v5l3 2',
  contacts: 'M16 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2 M9.5 11a4 4 0 1 0 0-8 4 4 0 1 0 0 8 M17 4a4 4 0 0 1 0 7 M21 21v-2a4 4 0 0 0-3-4',
  routing: 'M5 21v-6c0-5 14-3 14-9V3 M15 7l4-4 4 4 M5 15V3 M1 7l4-4 4 4',
  prompts: 'M4 3h16v14H9l-5 4z M8 8h8 M8 12h5',
  settings: 'M3 6h5m4 0h9M3 12h11m4 0h3M3 18h3m4 0h11M8 4h4v4H8z M14 10h4v4h-4z M6 16h4v4H6z',
  refresh: 'M20 10a8 8 0 0 0-14-3L3 10m0-6v6h6m-5 4a8 8 0 0 0 14 3l3-3m0 6v-6h-6',
  device: 'M7 2h10a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1 M11 18h2',
  add: 'M5 12h14M12 5v14', close: 'M6 6l12 12M18 6 6 18', next: 'M9 6l6 6-6 6',
  arrow: 'M4 12h16m-6-6 6 6-6 6', menu: 'M3 5h18M3 12h18M3 19h18',
  logout: 'M10 3H4v18h6M9 12h12l-5-5m5 5-5 5',
  inbound: 'M19 5 5 19M5 7v12h12', outbound: 'M5 19 19 5H7m12 0v12',
  activity: 'M2 12h5l3-9 4 18 3-9h5', calendar:'M4 5h16v16H4z M8 3v4m8-4v4M4 10h16',
  clock:'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18 M12 7v5l3 2',
};
export const icon = name => html`<svg aria-hidden="true" class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`;
export const human = text => ({ inbound:'Incoming', outbound:'Outgoing', no_answer:'No answer', open:'Expected', pending:'Waiting', stale:'Unavailable', answered:'In progress', rejected:'Declined', warm:'With introduction', cold:'Direct', monitored:'With monitoring' })[text] || String(text ?? '').replaceAll('_', ' ').replaceAll('-', ' ').replace(/^./, x => x.toUpperCase());
let locale = globalThis.navigator?.languages;
export function dateStyle(format) {
  locale = format && format !== 'browser' ? format : globalThis.navigator?.languages;
}
export const stamp = (value, full = false) => value ? new Date(value).toLocaleString(locale, {
  year:full ? 'numeric' : undefined, month:'short', day:'numeric', hour:'2-digit', minute:'2-digit',
}) : '—';
export const time = value => value ? new Date(value).toLocaleTimeString(locale, {hour:'2-digit',minute:'2-digit'}) : 'Never';
export const localDateTime = value => {
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset()*60000).toISOString().slice(0,16);
};
export const displayDate = (value, options = {}) => new Date(value).toLocaleDateString(locale,options);

export const empty = text => html`<p class="empty">${text}</p>`;
export const button = (label, action, id = '', kind = '', glyph = '') =>
  html`<button type="button" class="${kind}" data-do="${action}" data-id="${id}">${glyph ? icon(glyph) : ''}${label}</button>`;
export const link = (label, action, id) => button(label, action, id, 'link');
export const pill = state => {
  const tone = ['open','online','completed','Message saved','success','answered','connected'].includes(state) ? 'green' :
    ['failed','offline','rejected','busy','disconnected'].includes(state) ? 'red' :
    ['pending','ringing','stale','no_answer','No transcript'].includes(state) ? 'amber' : '';
  return html`<span class="badge ${tone}">${human(state || 'unknown')}</span>`;
};
export const options = (entries, value) => entries.map(entry => {
  const [id, name, detail] = Array.isArray(entry) ? entry : [entry, human(entry)];
  return html`<option value="${id}" ${detail ? html`data-detail="${detail}"` : ''} ${id === value ? 'selected' : ''}>${name}</option>`;
});
export const input = (label, name, value = '', type = 'text', required = false) =>
  html`<label>${label}<input type="${type}" name="${name}" value="${value}" ${required ? 'required' : ''}></label>`;
export const textArea = (label, name, value, rows = 3) =>
  html`<label>${label}<textarea name="${name}" rows="${rows}">${value}</textarea></label>`;
export const select = (label, name, entries, value) =>
  html`<label>${label}<select name="${name}">${options(entries, value)}</select></label>`;
export const check = (label, name, checked, value = 'yes') =>
  html`<label class="check"><input name="${name}" type="checkbox" value="${value}" ${checked ? 'checked' : ''}>${label}</label>`;
export const info = (label, value) => value !== undefined && value !== '' && value !== null ?
  html`<div class="detail"><strong>${label}</strong><div>${value}</div></div>` : '';
export const finder = (id, label, value = '') => html`<div class="finder">${icon('search')}<input id="${id}" type="search" aria-label="${label}" placeholder="${label}" value="${value}" maxlength="200"></div>`;
export const tabs = (entries, current, action) => html`<div class="tabs">${Object.entries(entries).map(([id, label]) =>
  button(label, action, id, id === current ? 'selected' : ''))}</div>`;
export function modal(title, body) {
  const dialog = $('#details');
  dialog.innerHTML = html`<div class="dialoghead"><h2>${title}</h2>${button('','close','','icon','close')}</div>
    <section><p class="form-error error" role="alert"></p>${body}</section>`;
  dialog.querySelector('button').ariaLabel = 'Close';
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
  dialog.setAttribute('aria-labelledby','dialog-title');
  dialog.querySelector('h2').id = 'dialog-title';
  dialog.querySelector('input:not([type=checkbox]),textarea')?.focus();
}
