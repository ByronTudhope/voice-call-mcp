import { z } from 'zod';

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const ruleSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  line: z.enum(['android', 'landline']),
  days: z.array(z.int().min(1).max(7)).min(1).max(7).optional(),
  date: z.iso.date().optional(),
  through: z.iso.date().optional(),
  start: clock.default('00:00'),
  end: z.union([clock, z.literal('24:00')]).default('24:00'),
  route: z.enum(['direct', 'agent', 'voicemail', 'ring-first']),
  target: z.string().regex(/^\d{3,7}$/).refine(v => !['600', '1002'].includes(v)).optional(),
  ringSeconds: z.int().min(1).max(180).optional(),
  fallback: z.enum(['agent', 'voicemail']).optional(),
  callbackPriority: z.boolean().default(false),
}).refine(r => Boolean(r.days) !== Boolean(r.date) && (!r.through || (r.date && r.through >= r.date)),
  'Choose weekdays or a valid date range')
  .refine(r => r.start !== r.end, 'Start and end must differ')
  .refine(r => (r.route === 'ring-first') === Boolean(r.fallback), 'Only ring-first requires a fallback')
  .refine(r => r.route === 'ring-first' || r.route === 'direct' ? !!r.target : !r.target && !r.ringSeconds,
    'Specify a phone target only for direct or ring-first');

export type ScheduleRule = z.infer<typeof ruleSchema>;
const dayNumber = (date: string) => Date.parse(date) / 86400000;
const priority = (r: ScheduleRule) => r.days ? 0 : r.through && r.through !== r.date ? 1 : 2;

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

export function readSchedule(raw?: string): ScheduleRule[] {
  if (!raw) return [];
  let input: unknown;
  try { input = JSON.parse(raw); } catch { throw new Error('Invalid JSON in INBOUND_SCHEDULE'); }
  const parsed = z.array(ruleSchema).max(200).safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`Invalid INBOUND_SCHEDULE [${issue.path.join('.')}]: ${issue.message}`);
  }
  const seen: { rule: ScheduleRule; window: ReturnType<typeof windows>[number] }[] = [];
  for (const rule of parsed.data) {
    for (const window of windows(rule)) {
      const conflict = seen.find(({ rule: other, window: w }) => other.line === rule.line &&
        priority(other) === priority(rule) && w.first <= window.last && window.first <= w.last &&
        w.start < window.end && window.start < w.end);
      if (conflict) throw new Error(`Overlapping INBOUND_SCHEDULE rules: ${conflict.rule.name} and ${rule.name}`);
      seen.push({ rule, window });
    }
  }
  return parsed.data;
}

export function previewSchedule(rules: ScheduleRule[], line: ScheduleRule['line'], at: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    hourCycle: 'h23', hour: '2-digit', minute: '2-digit',
  }).formatToParts(at);
  const { year, month, day, hour, minute } = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const date = `${year}-${month}-${day}`, time = `${hour}:${minute}`;
  const weekday = new Date(date).getUTCDay() || 7;
  const rule = rules.filter(r => {
    if (line !== r.line) return false;
    const d = r.days ? weekday : dayNumber(date);
    return windows(r).some(w => w.first <= d && d <= w.last && w.start <= time && time < w.end);
  }).sort((a, b) => priority(b) - priority(a)).at(0) ?? null;
  const ordinary = rule?.route ?? 'default';
  return { line, timezone, local: `${date}T${time}`, rule, ordinary, callback: rule?.callbackPriority ? 'agent' : ordinary } as const;
}
