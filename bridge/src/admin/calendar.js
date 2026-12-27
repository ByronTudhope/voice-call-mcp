import { $, html, input, select, button, check, icon, link, empty, modal, displayDate } from './view.js';
import { notices } from './settings.js';

const days = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const dateText = date => displayDate(date+'T12:00',{day:'numeric',month:'short',year:'numeric'});
function weekdays(numbers) {
  if (numbers.length === 7) return 'Every day';
  const sorted = days.flatMap((_,i)=>numbers.includes(i+1) ? [i] : []);
  const groups = [];
  for (const index of sorted) {
    const last = groups.at(-1);
    if (last && last[1] === index-1) last[1] = index;
    else groups.push([index,index]);
  }
  return groups.map(([a,b])=>a===b ? days[a] : days[a]+'–'+days[b]).join(', ');
}
export const periodText = p=>{
  const dates = p.days ? weekdays(p.days) : [dateText(p.date),p.through && dateText(p.through)].filter(Boolean).join(' – ');
  const hours = p.start === '00:00' && p.end === '24:00' ? 'All day' :
    p.start + '–' + (p.end==='24:00' ? 'midnight' : p.end) + (p.start > p.end ? ' next day' : '');
  return dates + ' · ' + hours;
};
export const scheduleText = item => item?.periods.map(periodText).join(' / ') || '';
const usage = (settings,id)=>[...new Set(settings.plan.rules.filter(r=>r.scheduleId===id)
  .map(r=>settings.system.gateways.find(g=>g.id===r.line)?.name || 'Unconnected gateway'))];

export function calendarPage(settings) {
  const zone = settings.fields.find(f=>f.key==='OWNER_TIMEZONE').value;
  const cards = settings.plan.schedules.map(s=>{
    const usedBy = usage(settings,s.id);
    const weekly = s.periods.filter(p=>p.days);
    return html`<section class="panel schedule-card">
      <div class="line"><div class="row"><span class="phone-icon">${icon('calendar')}</span><h2>${s.name}</h2></div>
        ${button('Edit','schedule',s.id)}</div>
      <div class="stack compact schedule-body">
        ${weekly.length ? html`<div class="week-strip" aria-hidden="true">${days.map((day,i)=>
          html`<span class="${weekly.some(p=>p.days.includes(i+1))?'active':''}">${day}</span>`)}</div>` : ''}
        <div>${s.periods.map(p=>html`<div class="period">${periodText(p)}</div>`)}</div>
      </div>
      <div class="foot"><small>${usedBy.length ? 'Used by '+usedBy.join(', ') : 'Not assigned'}</small>
        ${settings.system.gateways.some(g=>g.incoming && settings.plan.rules.filter(r=>r.scheduleId===s.id && r.line===g.id).length < 2) ?
          link('Use in routing','assignSchedule',s.id) : link('View routing','page','routing')}</div>
    </section>`;
  });
  return html`${notices(settings)}<div class="row muted">${icon('clock')}${zone}${link('Change time zone','goSettings','identity')}</div>
    ${cards.length ? html`<div class="schedule-grid">${cards}</div>` :
      html`<div class="panel">${empty('Create a schedule for working hours, weekends or holidays. You can use it on multiple gateways.')}</div>`}`;
}

export function periodRow(p = {}) {
  const allDay = p.start==='00:00' && p.end==='24:00';
  return html`<fieldset class="hours stack compact">
    <div class="line">
      ${select('Repeats','repeat',[['week','Weekly'],['dates','Specific dates']],p.date?'dates':'week')}
      ${button('Remove','removeHours','','link danger')}
    </div>
    <div class="weekdays">
      <div class="day-picker">${days.map((d,i)=>check(d,'days',(p.days || [1,2,3,4,5]).includes(i+1),i+1))}</div>
    </div>
    <div class="date-fields fields">${input('First date','date',p.date,'date',true)}${input('Last date (optional)','through',p.through,'date')}</div>
    ${check('All day','allDay',allDay)}
    <div class="time-fields fields">
      ${input('Start','start',p.start || '09:00','time',true)}${input('End','end',p.end==='24:00' ? '00:00' : p.end || '17:00','time',true)}
    </div>
    <small class="overnight">Ends the following day.</small>
  </fieldset>`;
}
export function calendarEditor(settings,id = '',returnToRule = false) {
  const item = settings.plan.schedules.find(s=>s.id===id);
  const usedBy = id ? usage(settings,id) : [];
  const zone = settings.fields.find(f=>f.key==='OWNER_TIMEZONE').value;
  modal(item ? 'Edit schedule' : 'New schedule',html`<form id="calendar" class="stack" data-id="${id}">
    ${input('Schedule name','name',item?.name,'text',true)}
    <div class="row muted">${icon('clock')}${zone}</div>
    <div id="periods" class="stack compact">${(item?.periods || [{}]).map(periodRow)}</div>
    ${button('Add another time','addHours','','link','add')}
    ${usedBy.length ? html`<p class="notice">Changes apply to ${usedBy.join(', ')}. Remove the schedule from those gateways before deleting it.</p>`:''}
    <div class="buttons">${item && !usedBy.length ? button('Delete schedule','removeSchedule',id,'danger') :
      button('Cancel',returnToRule?'resumeRule':'close')}
      <button class="primary">${returnToRule?'Save and use schedule':'Save schedule'}</button></div>
  </form>`);
  $('#calendar [name=name]').maxLength = 80;
  periodFields();
}
export function periodFields() {
  for (const group of document.querySelectorAll('.hours')) {
    const weekly = group.querySelector('[name=repeat]').value==='week';
    const allDay = group.querySelector('[name=allDay]').checked;
    group.querySelector('.weekdays').hidden = !weekly;
    group.querySelector('.date-fields').hidden = weekly;
    group.querySelector('.time-fields').hidden = allDay;
    for (const el of group.querySelectorAll('input')) el.disabled = !!el.closest('[hidden]');
    const start = group.querySelector('[name=start]').value;
    const end = group.querySelector('[name=end]').value;
    group.querySelector('.overnight').hidden = allDay || !end || end >= start;
    group.querySelector('[name=through]').min = group.querySelector('[name=date]').value;
  }
}
export function readCalendar(form) {
  const name = form.elements.namedItem('name').value.trim();
  if (!name) throw new Error('Give this schedule a name.');
  const periods = Array.from(form.querySelectorAll('.hours'),row=>{
    const get = field=>row.querySelector('[name='+field+']').value;
    const all = row.querySelector('[name=allDay]').checked;
    const p = { start:all?'00:00':get('start'), end:all || get('end')==='00:00'?'24:00':get('end') };
    if (p.start===p.end) throw new Error('Choose different start and end times, or select All day.');
    if (get('repeat')==='week') {
      p.days = Array.from(row.querySelectorAll('[name=days]:checked'),el=>Number(el.value));
      if (!p.days.length) throw new Error('Select at least one weekday.');
    } else {
      p.date = get('date');
      if (get('through')) p.through = get('through');
    }
    return p;
  });
  const id = form.dataset.id || 's-'+Array.from(crypto.getRandomValues(new Uint32Array(3)),n=>n.toString(16)).join('');
  return {id,name,periods};
}
