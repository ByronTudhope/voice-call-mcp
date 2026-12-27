import { z } from 'zod';
import { database, readDocument } from '../store.ts';
import { normalizeNumber } from '../numbers.ts';
import { config } from '../config.ts';
import { listContacts } from '../phone-book.ts';

export const historyRequest = z.object({
  action: z.literal('history'), offset: z.int().nonnegative().default(0), search: z.string().max(200).default(''),
  recent: z.boolean().default(false),
  direction: z.enum(['', 'inbound', 'outbound']).default(''),
  gateway: z.string().max(60).default(''),
  status: z.enum(['', 'active', 'queued', 'ringing', 'answered', 'completed', 'failed', 'busy', 'no_answer', 'rejected']).default(''),
  sort: z.enum(['createdAt', 'direction', 'status', 'name', 'duration']).default('createdAt'),
  ascending: z.boolean().default(false),
});

export const aliases = () => readDocument<Record<string, string>>('device-names') ?? {};
const knownPhones: Record<string, string> = {
  '1001': 'Softphone', '1003': 'Test phone', '1005': 'Owner phone', '1006': 'Siperb app',
  siperb: 'Siperb app', 'android-gw': 'Android', 'ht813-gw': 'Landline',
};

export function directoryIndex() {
  const contacts = new Map(listContacts().flatMap(c => c.numbers.map(n => [n.number, { name: c.name, id: c.id }] as const)));
  const names = new Map(Object.entries({ ...(config.system ? {} : knownPhones), ...aliases() }));
  for (const ext of config.system?.extensions ?? []) names.set(ext.number,ext.name);
  return (number: string) => {
    const contact = contacts.get(normalizeNumber(number));
    return { name: contact?.name || names.get(number), contactId: contact?.id };
  };
}

export function history(query = historyRequest.parse({ action: 'history' }), limit = 25) {
  const db = database();
  const identify = directoryIndex();
  // Resolve both directions against today's phone book before sorting and paging.
  const search = query.search.trim().toLowerCase();
  db.function('party_name', (number, fallback) => identify(String(number)).name || fallback || null);
  db.function('matches_party', (name, number, id) => Number(
    [name, number, id].some(value => String(value ?? '').toLowerCase().includes(search)) ||
    (/^[+\d ().-]+$/.test(search) && String(number).includes(search.replace(/[ ().-]/g, '')))));
  const order = { name: 'coalesce(name,number) COLLATE NOCASE', createdAt: 'createdAt',
    direction: 'direction', status: 'status', duration: 'duration' }[query.sort];
  const since = query.recent ? new Date(Date.now() - 86400000).toISOString() : '';
  const rows = db.prepare(`WITH summary AS (
    SELECT id, created_at AS createdAt, record ->> 'direction' AS direction, record ->> 'status' AS status,
      coalesce(nullif(record ->> 'remoteParty',''), CASE WHEN record ->> 'direction' = 'outbound' THEN record ->> 'destination' END) AS number,
      record ->> '$.callerInfo.name' AS originalName, record ->> 'gateway' AS gateway,
      max(0,unixepoch(record ->> 'endedAt') - unixepoch(record ->> 'answeredAt')) AS duration
    FROM calls WHERE created_at >= ?
  ), named AS (SELECT *, party_name(number, originalName) AS name FROM summary)
  SELECT id, createdAt, direction, status, number, name, duration, gateway FROM named
  WHERE (? = '' OR direction = ?) AND (? = '' OR status = ? OR (? = 'active' AND status IN ('queued','ringing','answered')))
    AND (? = '' OR gateway = ?)
    AND (? = '' OR matches_party(name,number,id))
  ORDER BY ${order} ${query.ascending ? 'ASC' : 'DESC'}, id DESC LIMIT ? OFFSET ?`)
    .all(since, query.direction, query.direction, query.status, query.status, query.status,
      query.gateway,query.gateway,search,limit + 1, query.offset);
  return {
    rows: rows.slice(0, limit).map(row => ({ ...row, contactId: identify(String(row.number)).contactId })),
    more: rows.length > limit,
  };
}
