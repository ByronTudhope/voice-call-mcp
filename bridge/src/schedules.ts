import { z } from 'zod';
import type { PhoneSystem } from './phone-system.ts';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const name = z.string().trim().min(1).max(80);
const line = z.string().regex(/^(?:android|landline|g-[a-f0-9]{14})$/);
const scheduleId = z.string().regex(/^[a-zA-Z0-9-]{1,64}$/);
const period = z.strictObject({
  days: z.array(z.int().min(1).max(7)).min(1).max(7).optional(),
  date: z.iso.date().optional(),
  through: z.iso.date().optional(),
  start: clock.default('00:00'),
  end: z.union([clock, z.literal('24:00')]).default('24:00'),
});
const route = z.strictObject({
  line,
  scheduleMatch: z.enum(['inside','outside']).optional(),
  priority: z.int().min(0).max(100).optional(),
  profileId:z.string().regex(/^v-[a-f0-9]{16}$/).optional(),
  route: z.enum(['direct', 'agent', 'voicemail', 'ring-first']),
  target: z.string().regex(/^\d{3,7}$/).refine(v => v !== '600').optional(),
  ringSeconds: z.int().min(1).max(180).optional(),
  fallback: z.enum(['agent', 'voicemail']).optional(),
  callbackPriority: z.boolean().default(false),
});
const ruleSchema = z.strictObject({
  name,...period.shape,...route.shape,
}).refine(r => Boolean(r.days) !== Boolean(r.date) && (!r.through || (r.date && r.through >= r.date)),
  'Choose weekdays or a valid date range')
  .refine(r => r.start !== r.end, 'Start and end must differ')
  .refine(r => (r.route === 'ring-first') === Boolean(r.fallback), 'Only ring-first requires a fallback')
  .refine(r => r.route === 'ring-first' || r.route === 'direct' ? !!r.target : !r.target && !r.ringSeconds,
    'Specify a phone target only for direct or ring-first');

export type ScheduleRule = z.infer<typeof ruleSchema> & {
  regular?:boolean; ruleId?:string; excludedPeriods?:ScheduleRule[];
};
const planSchema = z.strictObject({
  schedules:z.array(z.strictObject({ id:scheduleId, name, periods:z.array(period).min(1).max(60) })).max(200),
  rules:z.array(z.strictObject({ scheduleId:z.union([scheduleId,z.literal('')]), ...route.shape })).max(500),
});
type Plan = z.infer<typeof planSchema>;
const dayNumber = (date: string) => Date.parse(date) / 86400000;
const specificity = (r: ScheduleRule) => r.regular ? -2 : r.scheduleMatch === 'outside' ? -1 :
  r.days ? 0 : r.through && r.through !== r.date ? 1 : 2;
const priority = (r: ScheduleRule) => r.regular ? -1 : r.priority ?? 0;

// Split at local midnight so a night shift also participates in next-day overlap checks.
function windows(r: ScheduleRule) {
  const days = r.days ?? [dayNumber(r.date!)];
  return days.flatMap(first => {
    const last = r.through ? dayNumber(r.through) : first;
    if (r.end > r.start) return [{ first, last, start: r.start, end: r.end }];
    const next = r.days && first === 7 ? 1 : first + 1;
    return [
      { first, last, start: r.start, end: '24:00' },
      { first: next, last: r.days ? next : last + 1, start: '00:00', end: r.end },
    ].filter(w => w.start < w.end);
  });
}

function checkOverlap(rules:ScheduleRule[]) {
  const seen: { rule: ScheduleRule; window: ReturnType<typeof windows>[number] }[] = [];
  for (const rule of rules) {
    for (const window of windows(rule)) {
      const conflict = seen.find(({ rule: other, window: w }) => other.line === rule.line &&
        priority(other) === priority(rule) && specificity(other) === specificity(rule) &&
        w.first <= window.last && window.first <= w.last &&
        w.start < window.end && window.start < w.end);
      if (conflict) throw new Error(`Overlapping INBOUND_SCHEDULE rules: ${conflict.rule.name} and ${rule.name}`);
      seen.push({ rule, window });
    }
  }
}

// Convert old inline rules without linking unrelated entries that happen to
// share a display name. New references always point at a stable schedule ID.
export function readPlan(raw?:string):Plan {
  let input:unknown;
  try { input = JSON.parse(raw || '[]'); } catch { throw new Error('Invalid JSON in INBOUND_SCHEDULE'); }
  if (Array.isArray(input)) {
    const legacy = z.array(ruleSchema).max(200).safeParse(input);
    if (!legacy.success) throw new Error('Invalid INBOUND_SCHEDULE rule. Check its hours and destination.');
    checkOverlap(legacy.data);
    const plan:Plan = {schedules:[],rules:[]};
    for (const [index,r] of legacy.data.entries()) {
      const id = 'schedule-' + (index+1);
      const {name,days,date,through,start,end,...action} = r;
      let label = name;
      for (let n=2; plan.schedules.some(s=>s.name.toLowerCase() === label.toLowerCase()); n++) label = name.slice(0,74) + ' (' + n + ')';
      plan.schedules.push({id,name:label,periods:[period.parse({days,date,through,start,end})]});
      plan.rules.push({...action,scheduleId:id});
    }
    return plan;
  }
  const parsed = planSchema.safeParse(input);
  if (!parsed.success) throw new Error('Invalid INBOUND_SCHEDULE. Check the schedule and phone destination.');
  return parsed.data;
}

export function readSchedule(raw?:string, system?:PhoneSystem, draft = false):ScheduleRule[] {
  const plan = readPlan(raw);
  const byId = new Map(plan.schedules.map(s=>[s.id,s]));
  if (byId.size !== plan.schedules.length || new Set(plan.schedules.map(s=>s.name.toLowerCase())).size !== byId.size) {
    throw new Error('Give each schedule a different name.');
  }
  const valid = (input:unknown) => {
    const parsed = ruleSchema.safeParse(input);
    if (!parsed.success) throw new Error('Invalid INBOUND_SCHEDULE period or destination.');
    return parsed.data;
  };
  for (const s of plan.schedules) {
    checkOverlap(s.periods.map(p=>valid({...p,name:s.name,line:'android',route:'agent'})));
  }
  const rules:ScheduleRule[] = [];
  let periodCount = 0;
  const used = new Set<string>();
  const append = (rule:ScheduleRule,ruleId:string) => {
    Object.defineProperty(rule,'ruleId',{value:ruleId});
    rules.push(rule);
  };
  for (const {scheduleId,...action} of plan.rules) {
    if (!draft && action.target && (action.target === (system?.serviceNumber ?? '1002') ||
        (system && !system.extensions.some(e=>e.number === action.target)))) {
      throw new Error('Choose an available phone extension for this rule.');
    }
    if (!draft && system && !system.gateways.some(g=>g.id === action.line)) throw new Error('Select a configured gateway for this rule.');
    const outside = action.scheduleMatch === 'outside';
    const key = action.line + '/' + scheduleId + (outside && scheduleId ? '/outside' : '');
    if (used.has(key)) throw new Error('This gateway already has a rule for that schedule and time condition.');
    used.add(key);
    if (!scheduleId) {
      if (outside) throw new Error('Choose a schedule for a rule outside its hours.');
      append({...valid({...action,name:'Regular answering rule',days:[1,2,3,4,5,6,7]}),regular:true},key);
      continue;
    }
    const schedule = byId.get(scheduleId);
    if (!schedule) throw new Error('A rule still uses this schedule. Remove it from call routing first.');
    periodCount += schedule.periods.length;
    if (periodCount > 1000) throw new Error('Too many scheduled periods. Combine days with the same hours.');
    const periods = schedule.periods.map(p => valid({...p,...action,name:schedule.name}));
    if (outside) {
      // The inverse applies only when none of this schedule's periods match.
      const inverse = { ...periods[0] };
      Object.defineProperty(inverse,'excludedPeriods',{value:periods});
      append(inverse,key);
    } else {
      for (const p of periods) append(p,key);
    }
  }
  return rules;
}

export function previewSchedule(rules: ScheduleRule[], line: ScheduleRule['line'], at: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
  }).formatToParts(at);
  const { year, month, day, hour, minute } = Object.fromEntries(parts.map(part => [part.type, part.value]));
  return previewLocal(rules,line,`${year}-${month}-${day}T${hour}:${minute}`,timezone);
}

export function previewLocal(rules:ScheduleRule[], line:string, local:string, timezone:string) {
  const [date,time] = local.split('T');
  if (!z.iso.date().safeParse(date).success || !clock.safeParse(time).success) throw new Error('Choose a date and time.');
  const weekday = new Date(date).getUTCDay() || 7;
  const matchesPeriod = (r:ScheduleRule) => {
    const d = r.days ? weekday : dayNumber(date);
    return windows(r).some(w => w.first <= d && d <= w.last && w.start <= time && time < w.end);
  };
  const rule = rules.filter(r => line === r.line &&
    (r.excludedPeriods ? !r.excludedPeriods.some(matchesPeriod) : matchesPeriod(r)))
    // Stable sort keeps the configured order when priority and period type tie.
    .sort((a, b) => priority(b) - priority(a) || specificity(b) - specificity(a)).at(0) ?? null;
  const ordinary = rule?.route ?? 'default';
  return { line, timezone, local: `${date}T${time}`, rule, ordinary, callback: rule?.callbackPriority ? 'agent' : ordinary } as const;
}
