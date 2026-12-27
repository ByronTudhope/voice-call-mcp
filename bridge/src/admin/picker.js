import { html, icon } from './view.js';

// Keep native form submission, validation and change events. Upgrade the
// visible controls after rendering, including controls inserted in dialogs.
let open;
const mounts = new WeakMap();
const labelFor = select => select.ariaLabel || select.labels?.[0]?.childNodes[0]?.textContent.trim() ||
  select.closest('.setting')?.querySelector('label')?.childNodes[0].textContent || 'Choose';
function sync(select) {
  const trigger = mounts.get(select);
  if (!trigger) return;
  trigger.disabled = select.disabled;
  const picked = Array.from(select.selectedOptions,o=>o.label);
  const value = select.multiple ? picked.slice(0,2).join(', ') + (picked.length > 2 ? ' +' + (picked.length-2) : '') : picked[0];
  trigger.firstElementChild.textContent = value || select.dataset.placeholder || 'Choose';
  trigger.title = picked.join(', ');
  trigger.classList.toggle('placeholder',!value || select.selectedOptions[0]?.disabled === true);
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
  function position() {
    const anchor = trigger.getBoundingClientRect();
    const width = Math.min(Math.max(anchor.width,244),innerWidth-20);
    const below = innerHeight - anchor.bottom - 16;
    const above = anchor.top - 16;
    const flip = below < Math.min(320, popup.scrollHeight + 12) && above > below;
    Object.assign(popup.style,{
      width:width+'px', left:Math.max(10, Math.min(anchor.left,innerWidth-width-10))+'px',
      maxHeight:Math.max(120,Math.min(flip ? above : below,392))+'px',
      top:flip ? 'auto' : anchor.bottom+6+'px', bottom:flip ? innerHeight-anchor.top+6+'px' : 'auto',
    });
  }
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
    else node.querySelectorAll('select').forEach(mount);
  };
  upgrade(document.body);
  new MutationObserver(records=>{
    if (open && (!open.trigger.isConnected || open.trigger.closest('dialog:not([open])'))) closePicker();
    for (const record of records) {
      if (record.type === 'childList') record.addedNodes.forEach(upgrade);
      if (record.target.tagName === 'SELECT') sync(record.target);
    }
  }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','open']});
  document.addEventListener('input',({target})=>{
    for (const el of target.form?.querySelectorAll('select') ?? []) sync(el);
  });
  document.addEventListener('click',e=>{
    const label = e.target.closest('label[for]');
    const trigger = label && mounts.get(label.control);
    if (trigger && !e.target.closest('button')) { e.preventDefault(); trigger.focus(); }
  });
}
