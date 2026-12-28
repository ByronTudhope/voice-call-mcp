import { displayDate, html, icon } from './view.js';

// Keep native form submission, validation and change events. Upgrade the
// visible controls after rendering, including controls inserted in dialogs.
let open;
const mounts = new WeakMap();
const temporal = '.hours input:is([type=date],[type=time])';
let nextPicker = 0;
const labelFor = select => select.ariaLabel || select.labels?.[0]?.childNodes[0]?.textContent.trim() ||
  select.closest('.setting')?.querySelector('label')?.childNodes[0].textContent || 'Choose';
function sync(select) {
  const trigger = mounts.get(select);
  if (!trigger) return;
  if (select.tagName === 'INPUT') {
    const date = select.type === 'date';
    const shown = select.value && (date ? displayDate(select.value + 'T00:00:00Z', {
      day:'numeric', month:'short', year:'numeric', timeZone:'UTC',
    }) : select.value);
    trigger.firstElementChild.textContent = shown || (date ? 'Choose date' : 'Choose time');
    trigger.ariaLabel = labelFor(select) + (shown ? ', ' + shown : '');
    trigger.disabled = select.disabled || select.readOnly;
    trigger.classList.toggle('placeholder', !shown);
    const invalid = !select.validity.valid && (!!select.value || trigger.hasAttribute('aria-invalid'));
    if (invalid) trigger.setAttribute('aria-invalid', 'true');
    else trigger.removeAttribute('aria-invalid');
    const error = trigger.nextElementSibling;
    error.textContent = invalid ? select.validationMessage : '';
    error.hidden = !invalid;
    if (trigger.disabled && open?.trigger === trigger) closePicker();
    return;
  }
  trigger.disabled = select.disabled;
  const picked = Array.from(select.selectedOptions,o=>o.label);
  const value = select.multiple ? picked.slice(0,2).join(', ') + (picked.length > 2 ? ' +' + (picked.length-2) : '') : picked[0];
  trigger.firstElementChild.textContent = value || select.dataset.placeholder || 'Choose';
  trigger.title = picked.join(', ');
  trigger.classList.toggle('placeholder',!value || select.selectedOptions[0]?.disabled === true);
}

function place(trigger,popup,minimumWidth = 244) {
  const anchor = trigger.getBoundingClientRect();
  const width = Math.min(Math.max(anchor.width,minimumWidth),innerWidth-20);
  const below = innerHeight - anchor.bottom - 16;
  const above = anchor.top - 16;
  const flip = below < Math.min(360, popup.scrollHeight + 12) && above > below;
  Object.assign(popup.style,{
    width:width+'px', left:Math.max(10, Math.min(anchor.left,innerWidth-width-10))+'px',
    maxHeight:Math.max(120,Math.min(flip ? above : below,392))+'px',
    top:flip ? 'auto' : anchor.bottom+6+'px', bottom:flip ? innerHeight-anchor.top+6+'px' : 'auto',
  });
}

function closePicker(focus = false) {
  if (!open) return;
  const {trigger,popup,events} = open;
  open = undefined;
  events.abort();
  popup.remove();
  trigger.setAttribute('aria-expanded','false');
  trigger.removeAttribute('aria-controls');
  trigger.removeAttribute('aria-activedescendant');
  if (focus) trigger.focus({preventScroll:true});
}

function show(select, trigger, term = '') {
  closePicker();
  const popup = document.createElement('div');
  const events = new AbortController();
  const {signal} = events;
  open = {trigger,popup,events};
  popup.className = 'picker-popover';
  popup.setAttribute('popover','manual');
  const search = select.options.length >= 7 || select.dataset.search !== undefined || term;
  popup.innerHTML = html`${search ? html`<div class="finder">${icon('search')}<input type="search" aria-label="Filter options" autocomplete="off" placeholder="Search…" value="${term}"></div>` : ''}
    <div class="picker-options" id="choices" role="listbox" aria-label="${trigger.ariaLabel}" aria-multiselectable="${select.multiple}"></div>
    ${select.multiple ? html`<div class="picker-footer"><small></small><button type="button" class="link">Done</button></div>` : ''}`;
  (trigger.closest('dialog') || document.body).append(popup);
  popup.showPopover?.();
  const input = popup.querySelector('input');
  const list = popup.querySelector('.picker-options');
  const control = input || trigger;
  trigger.setAttribute('aria-expanded','true');
  trigger.setAttribute('aria-controls',list.id);
  if (input) {
    input.setAttribute('role','combobox');
    input.setAttribute('aria-controls',list.id);
    input.setAttribute('aria-expanded','true');
    input.setAttribute('aria-autocomplete','list');
  }
  const rows = Array.from(select.options);
  if (select.multiple && search) rows.sort((a,b)=>Number(b.selected)-Number(a.selected));
  let filtered = [], index = 0;
  const position = () => place(trigger,popup);
  function highlight(next,scroll = true) {
    list.querySelector('.pointed')?.classList.remove('pointed');
    index = Math.min(Math.max(next,0),filtered.length-1);
    const option = list.querySelectorAll('[role=option]')[index];
    if (!option) { control.removeAttribute('aria-activedescendant'); return; }
    option.classList.add('pointed');
    control.setAttribute('aria-activedescendant',option.id);
    if (scroll) option.scrollIntoView({block:'nearest'});
  }
  function render() {
    const query = input?.value.trim().toLowerCase() || '';
    filtered = rows.filter(o=>!o.disabled && !o.hidden && (!query ||
      [o.label,o.dataset.detail,o.value].join(' ').toLowerCase().includes(query)));
    list.innerHTML = html`${filtered.map((option,i)=>html`
      <div role="option" id="choice-${i}" data-index="${i}" aria-selected="${option.selected}">
        <span>${option.label}${option.dataset.detail ? html`<small>${option.dataset.detail}</small>` : ''}</span>${icon('check')}
      </div>`)}${filtered.length ? '' : html`<small class="no-option">No matches</small>`}`;
    if (select.multiple) popup.querySelector('.picker-footer small').textContent = select.selectedOptions.length + ' selected';
    position();
    highlight(filtered.findIndex(o=>o.selected));
  }
  function choose(i) {
    const option = filtered[i];
    if (!option) return;
    if (select.multiple) option.selected = !option.selected;
    else { select.value = option.value; closePicker(true); }
    select.dispatchEvent(new Event('input',{bubbles:true}));
    select.dispatchEvent(new Event('change',{bubbles:true}));
    sync(select);
    if (select.multiple && trigger.isConnected) {
      list.querySelector('#choice-' + i).setAttribute('aria-selected',String(option.selected));
      popup.querySelector('.picker-footer small').textContent = select.selectedOptions.length + ' selected';
      highlight(i);
      control.focus({preventScroll:true});
      if (input?.value) input.select();
    }
  }
  render();
  input?.focus({preventScroll:true});
  input?.addEventListener('input',event=>{event.stopPropagation();render();});
  list.addEventListener('pointermove',event=>{
    if (event.pointerType !== 'mouse') return;
    const row = event.target.closest('[role=option]');
    if (row) highlight(+row.dataset.index,false);
  });
  list.addEventListener('click',event=>{
    const row = event.target.closest('[role=option]');
    if (row) choose(+row.dataset.index);
  });
  popup.querySelector('.picker-footer button')?.addEventListener('click',()=>closePicker(true));
  document.addEventListener('keydown',event=>{
    const {key} = event;
    if (key === 'Tab') { closePicker(true); return; }
    if (key === 'Escape') closePicker(true);
    else if (key === 'ArrowDown' || key === 'ArrowUp') highlight(index+(key==='ArrowDown'?1:-1));
    else if (!input && (key === 'Home' || key === 'End')) highlight(key === 'Home' ? 0 : filtered.length-1);
    else if (key === 'Enter' || (!input && key === ' ')) choose(index);
    else if (!input && key.length === 1) highlight(filtered.findIndex(o=>o.label.toLowerCase().startsWith(key.toLowerCase())));
    else return;
    event.stopPropagation();
    event.preventDefault();
  },{capture:true,signal});
  document.addEventListener('pointerdown',e=>{
    if (!popup.contains(e.target) && !trigger.contains(e.target)) closePicker();
  },{capture:true,signal});
  window.addEventListener('resize',position,{signal});
  document.addEventListener('scroll',e=>{
    if (!popup.contains(e.target)) position();
  },{signal,capture:true});
}

const isoDay = date => date.toISOString().slice(0,10);
const midnight = value => new Date(value + 'T00:00:00Z');
const two = value => String(value).padStart(2,'0');

function dateGrid(popup,source,commit,position) {
  const manual = popup.querySelector('[data-date-entry]');
  const monthLabel = popup.querySelector('[data-month-label]');
  const grid = popup.querySelector('.picker-days');
  const previous = popup.querySelector('[data-month="-1"]');
  const next = popup.querySelector('[data-month="1"]');
  const today = new Date();
  const localToday = `${String(today.getFullYear()).padStart(4,'0')}-${two(today.getMonth()+1)}-${two(today.getDate())}`;
  let active = [source.value || localToday,source.min].sort().at(-1);
  if (source.max && active > source.max) active = source.max;
  const within = value => /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= (source.min || '0001-01-01') && value <= (source.max || '9999-12-31');
  const monthAt = (value,delta = 0) => {
    const month = midnight(value.slice(0,7) + '-01');
    month.setUTCMonth(month.getUTCMonth()+delta);
    return month;
  };
  function render(focus = false) {
    const month = monthAt(active);
    const following = monthAt(active,1);
    monthLabel.textContent = displayDate(month,{month:'long',year:'numeric',timeZone:'UTC'});
    previous.disabled = !within(isoDay(new Date(month.getTime()-86400000))) && month <= midnight(source.min || '0001-01-01');
    next.disabled = !within(isoDay(following));
    const days = Math.round((following-month)/86400000);
    grid.innerHTML = html`${['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map(day=>html`<small aria-hidden="true">${day}</small>`)}
      ${Array.from({length:(month.getUTCDay()+6)%7},()=>html`<span aria-hidden="true"></span>`)}
      ${Array.from({length:days},(_,i)=>{
        const day = new Date(month.getTime()+i*86400000);
        const value = isoDay(day);
        return html`<button type="button" data-day="${value}" tabindex="${value===active ? 0 : -1}"
          aria-label="${displayDate(day,{dateStyle:'full',timeZone:'UTC'})}" aria-pressed="${source.value===value}"
          ${value===localToday ? html`aria-current="date"` : ''} ${within(value) ? '' : 'disabled'}>${i+1}</button>`;
      })}`;
    if (focus) grid.querySelector('[tabindex="0"]')?.focus({preventScroll:true});
    position();
  }
  function navigateMonth(delta) {
    let value = isoDay(monthAt(active,delta));
    if (source.min && value < source.min) value = source.min;
    if (!within(value)) return;
    active = value;
    render(true);
  }
  previous.onclick = () => navigateMonth(-1);
  next.onclick = () => navigateMonth(1);
  grid.onclick = event => {
    const choice = event.target.closest('[data-day]');
    if (choice) commit(choice.dataset.day);
  };
  grid.onkeydown = event => {
    if (!event.target.matches('[data-day]')) return;
    const delta = { ArrowLeft:-1, ArrowRight:1, ArrowUp:-7, ArrowDown:7 }[event.key];
    if (delta === undefined && !['PageUp','PageDown'].includes(event.key)) return;
    event.preventDefault();
    if (delta === undefined) return navigateMonth(event.key==='PageUp' ? -1 : 1);
    const value = isoDay(new Date(midnight(event.target.dataset.day).getTime()+delta*86400000));
    if (within(value)) { active = value; render(true); }
  };
  manual.addEventListener('change',()=>{
    if (within(manual.value) && Number.isFinite(+midnight(manual.value)) && isoDay(midnight(manual.value)) === manual.value) {
      active = manual.value;
      render();
    }
  });
  render();
}

function showTemporal(source,trigger) {
  closePicker();
  const popup = document.createElement('div');
  const events = new AbortController();
  const {signal} = events;
  const date = source.type === 'date';
  const [hour='',minute=''] = source.value.split(':');
  const position = () => place(trigger,popup,date ? 310 : 244);
  popup.className = 'picker-popover temporal-popover';
  popup.id = 'picker-' + ++nextPicker;
  popup.setAttribute('popover','manual');
  popup.setAttribute('role','dialog');
  popup.ariaLabel = labelFor(source);
  popup.innerHTML = html`${date ? html`
    <div class="picker-month">
      <button type="button" data-month="-1" aria-label="Previous month">${icon('back')}</button>
      <strong data-month-label aria-live="polite"></strong>
      <button type="button" data-month="1" aria-label="Next month">${icon('arrow')}</button>
    </div>
    <div class="picker-days" role="group" aria-label="Dates in the displayed month"></div>
    <label class="picker-manual">Enter date<input data-date-entry type="text" maxlength="10" autocomplete="off"
      placeholder="YYYY-MM-DD" value="${source.value}"></label>` : html`
    <div class="fields picker-manual">
      <label>Hour (0–23)<input type="number" inputmode="numeric" min="0" max="23" value="${hour}"></label>
      <label>Minute (0–59)<input type="number" inputmode="numeric" min="0" max="59" value="${minute}"></label>
    </div>`}
    <small class="error temporal-error" role="alert"></small>
    <div class="picker-footer">${source.required ? html`<button type="button" class="link" data-cancel>Cancel</button>` :
      html`<button type="button" class="link" data-clear>Clear</button>`}<button type="button" class="primary" data-select>Apply</button></div>`;
  open = {trigger,popup,events};
  trigger.setAttribute('aria-expanded','true');
  trigger.setAttribute('aria-controls',popup.id);
  (trigger.closest('dialog') || document.body).append(popup);
  popup.showPopover?.();
  function commit(value) {
    const probe = source.cloneNode();
    probe.value = value;
    if (probe.value !== value || !probe.validity.valid) {
      popup.querySelector('.temporal-error').textContent = probe.value !== value ? 'Enter a valid date as YYYY-MM-DD.' : probe.validationMessage;
      return;
    }
    source.value = value;
    closePicker(true);
    source.dispatchEvent(new Event('input',{bubbles:true}));
    source.dispatchEvent(new Event('change',{bubbles:true}));
    sync(source);
  }
  if (date) dateGrid(popup,source,commit,position);
  const entries = Array.from(popup.querySelectorAll('input'));
  const apply = () => {
    if (date) return commit(entries[0].value.trim());
    if (entries.some(entry=>!entry.value || !entry.validity.valid)) {
      popup.querySelector('.temporal-error').textContent = 'Choose an hour from 0 to 23 and a minute from 0 to 59.';
      return;
    }
    commit(entries.map(entry=>two(entry.valueAsNumber)).join(':'));
  };
  popup.querySelector('[data-select]').onclick = apply;
  popup.querySelector('[data-clear]')?.addEventListener('click',()=>commit(''));
  popup.querySelector('[data-cancel]')?.addEventListener('click',()=>closePicker(true));
  popup.addEventListener('input',()=>{ popup.querySelector('.temporal-error').textContent = ''; });
  document.addEventListener('keydown',event=>{
    if (event.key === 'Escape' || (event.key === 'Enter' && entries.includes(event.target))) {
      event.stopPropagation();
      event.preventDefault();
      if (event.key === 'Escape') closePicker(true);
      else apply();
    }
  },{capture:true,signal});
  const closeOutside = event=>{
    if (!popup.contains(event.target) && !trigger.contains(event.target)) closePicker();
  };
  document.addEventListener('pointerdown',closeOutside,{capture:true,signal});
  document.addEventListener('focusin',closeOutside,{signal});
  window.addEventListener('resize',position,{signal});
  document.addEventListener('scroll',position,{capture:true,signal});
  position();
  (popup.querySelector('[data-day][tabindex="0"]') || entries[0]).focus({preventScroll:true});
}

function mountTemporal(source) {
  if (mounts.has(source)) return;
  const label = source.closest('label');
  const container = document.createElement('div');
  container.className = 'temporal-field';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'picker';
  trigger.setAttribute('aria-haspopup','dialog');
  trigger.setAttribute('aria-expanded','false');
  trigger.innerHTML = html`<span></span>${icon(source.type === 'date' ? 'calendar' : 'clock')}`;
  const error = document.createElement('small');
  error.id = 'picker-error-' + ++nextPicker;
  error.className = 'error temporal-error';
  error.setAttribute('role','alert');
  trigger.setAttribute('aria-describedby',error.id);
  mounts.set(source,trigger);
  label.before(container);
  container.append(label,trigger,error);
  source.classList.add('picker-source');
  source.tabIndex = -1;
  source.setAttribute('aria-hidden','true');
  label.addEventListener('click',event=>{ event.preventDefault(); trigger.focus(); });
  source.addEventListener('invalid',event=>{ event.preventDefault(); trigger.setAttribute('aria-invalid','true'); sync(source); trigger.focus(); });
  trigger.onclick = () => open?.trigger === trigger ? closePicker(true) : showTemporal(source,trigger);
  sync(source);
}

function mount(select) {
  if (mounts.has(select)) return;
  const trigger = document.createElement('button');
  const focused = document.activeElement === select;
  trigger.type = 'button';
  trigger.className = 'picker';
  trigger.ariaLabel = labelFor(select);
  if (select.required) trigger.setAttribute('aria-required','true');
  trigger.setAttribute('role','combobox');
  trigger.setAttribute('aria-haspopup','listbox');
  trigger.setAttribute('aria-expanded','false');
  if (select.hasAttribute('aria-describedby')) trigger.setAttribute('aria-describedby',select.getAttribute('aria-describedby'));
  trigger.dataset.for = select.id || select.name;
  trigger.innerHTML = html`<span></span>${icon('chevrons')}`;
  mounts.set(select,trigger);
  select.before(trigger);
  select.classList.add('picker-source');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden','true');
  select.addEventListener('invalid',e=>{e.preventDefault();trigger.focus();trigger.setAttribute('aria-invalid','true');});
  trigger.addEventListener('click',e=>{
    e.preventDefault();
    if (open?.trigger === trigger) closePicker(true);
    else show(select,trigger);
  });
  trigger.addEventListener('keydown',event=>{
    if (!open && !event.altKey && !event.metaKey && !event.ctrlKey &&
        (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (event.key.length === 1 && event.key !== ' '))) {
      event.preventDefault();
      show(select,trigger,event.key.length === 1 ? event.key : '');
    }
  });
  select.addEventListener('input',()=>{trigger.removeAttribute('aria-invalid');sync(select);});
  sync(select);
  if (focused) trigger.focus({preventScroll:true});
}

export function installPickers() {
  const upgrade = node=>{
    if (node.nodeType !== 1) return;
    if (node.matches('select')) mount(node);
    else if (node.matches(temporal)) mountTemporal(node);
    else {
      node.querySelectorAll('select').forEach(mount);
      node.querySelectorAll(temporal).forEach(mountTemporal);
    }
  };
  upgrade(document.body);
  new MutationObserver(records=>{
    if (open && (!open.trigger.isConnected || open.trigger.closest('dialog:not([open])'))) closePicker();
    for (const record of records) {
      if (record.type === 'childList') record.addedNodes.forEach(upgrade);
      if (mounts.has(record.target)) sync(record.target);
    }
  }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','open','min','max','readonly']});
  document.addEventListener('input',({target})=>{
    for (const el of target.form?.querySelectorAll('select,' + temporal) ?? []) sync(el);
  });
  document.addEventListener('click',e=>{
    const label = e.target.closest('label[for]');
    const trigger = label && mounts.get(label.control);
    if (trigger && !e.target.closest('button')) { e.preventDefault(); trigger.focus(); }
  });
}
