import { html, options, select } from './view.js';

const regionNames = new Intl.DisplayNames('en',{type:'region'});
export function countryOptions(settings, plus = false) {
  return Object.entries(settings.countryRegions).map(([code,regions])=>{
    const names = regions.map(region=>regionNames.of(region));
    const label = names.length > 2 ? names.slice(0,2).join(', ') + ' & more' : names.join(' & ');
    return [(plus ? '+' : '') + code, label + ' (+' + code + ')', names.length > 2 ? names.slice(2).join(', ') : ''];
  }).sort((a,b)=>a[1].localeCompare(b[1]));
}

export function multi(name, entries, picked, placeholder, label) {
  return html`<select multiple name="${name}" aria-label="${label}" data-placeholder="${placeholder}">
    ${entries.map(([value,text,detail])=>html`<option value="${value}" ${picked.includes(value) ? 'selected' : ''}
      ${detail ? html`data-detail="${detail}"` : ''}>${text}</option>`)}</select>`;
}

export function gatewayLabel(row) {
  const type = row.kind === 'android' ? 'Android' : 'Landline';
  return row.name.toLowerCase() === type.toLowerCase() ? '' : type;
}

export function extensionLabel(phone, picker = false) {
  if (phone.external && phone.name==='Extension '+phone.number) return phone.name;
  return phone.name + (picker ? ' · '+phone.number : ' ('+phone.number+')');
}

export function extensionChoices(settings,current) {
  const rows = settings.system.extensions.map(e=>[e.number,extensionLabel(e,true)]);
  if (current && !rows.some(([id])=>current===id)) rows.push([current,'Extension ' + current + ' · check setup']);
  return rows;
}

export function unknownCallerAction(settings,mode = 'shared') {
  const get = key => settings.fields.find(f=>f.key===key).value;
  const shared = mode === 'shared';
  if (shared && get('INBOUND_SCREENING')!=='true') return 'Same as trusted callers';
  const choice = shared ? get('SCREENED_RING_EXTENSION') : mode;
  if (!choice || choice==='busy') return 'Busy signal';
  if (choice==='agent') return 'Assistant';
  if (choice==='voicemail') return settings.fields.some(f=>f.key==='VOICEMAIL_ENABLED' && f.value==='false') ?
    'Busy signal · Voicemail off' : 'Voicemail';
  const phone = settings.system.extensions.find(e=>e.number===choice);
  return 'Ring ' + (phone ? extensionLabel(phone) : 'extension '+choice);
}

export const lengthText = value => {
  const minutes = Math.floor(value / 60);
  const seconds = +(value % 60).toFixed(3);
  return [minutes && (minutes + (minutes === 1 ? ' minute' : ' minutes')),
    (seconds || !minutes) && (seconds + (seconds === 1 ? ' second' : ' seconds'))].filter(Boolean).join(' ');
};
export function durationOptions(value,minutes = false,unlimited = false) {
  const choices = minutes ? [1,2,3,5,10,15,20,30,45,60,90,120,180].map(n=>n*60) : [5,10,15,20,25,30,40,45,60,90,120,180];
  if (unlimited) choices.unshift(0);
  return [...new Set([...choices,+value])].sort((a,b)=>a-b).map(t=>[String(t),unlimited && t === 0 ? 'No limit' : lengthText(t)]);
}
export const durationMenu = (label,name,value,minutes = false,unlimited = false) => select(label,name,durationOptions(value,minutes,unlimited),String(value));
export const durationControl = (key,value,minutes,unlimited = false) => html`<select name="${key}">${options(durationOptions(value,minutes,unlimited),value)}</select>`;

export function switchRow(label,name,checked,hint) {
  return html`<label class="switch-row"><span>${label}${hint ? html`<small>${hint}</small>`:''}</span>
    <input type="checkbox" role="switch" name="${name}" ${checked?'checked':''}></label>`;
}
