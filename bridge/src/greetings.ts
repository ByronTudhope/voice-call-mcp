import { z } from 'zod';
import { languageCode } from './languages.ts';

const scripts = z.array(z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/),
  direction: z.enum(['inbound', 'outbound']),
  language: z.string().transform(languageCode),
  when: z.string().trim().max(160).optional(),
  text: z.string().trim().min(1).max(1000),
}).strict()).max(50);

export type Greeting = z.infer<typeof scripts>[number];

export function readGreetings(raw = ''): Greeting[] {
  if (!raw.trim()) return [];
  try {
    const entries = scripts.parse(JSON.parse(raw));
    if (new Set(entries.map(g => g.id)).size === entries.length) return entries;
  } catch {}
  throw new Error('Invalid VOICE_GREETINGS. Check the JSON, language codes and unique greeting IDs.');
}

export function greetingChoices(entries: Greeting[], direction: Greeting['direction'], language: string, id?: string) {
  const base = new Intl.Locale(language).language;
  const matching = entries.filter(g => g.direction === direction && (g.language === language || g.language === base));
  if (id === undefined) return matching;
  const selected = matching.find(g => g.id === id);
  if (!selected) throw new Error('Greeting unavailable for this direction and language.');
  return [selected];
}

export function greetingTool(choices: Greeting[]) {
  return {
    name: 'choose_greeting',
    description: 'Before speaking, choose the opening that fits this call. Skip a menu, mailbox or recording. ' +
      JSON.stringify(choices.map(g => ({ id: g.id, when: g.when ?? g.text }))),
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', enum: ['', ...choices.map(g => g.id)], description: 'Use an empty id to skip a recording.' } },
      required: ['id'],
    },
  };
}
