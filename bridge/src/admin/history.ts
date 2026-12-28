import { z } from 'zod';
import { database, readDocument, transaction } from '../store.ts';
import { pruneHistory, retentionPolicy as readRetentionPolicy } from '../history-schema.ts';
import { normalizeNumber } from '../numbers.ts';
import { config } from '../config.ts';
import { listContacts } from '../phone-book.ts';

export const historyRequest = z.object({
  action: z.literal('history'), offset: z.int().nonnegative().default(0), search: z.string().max(200).default(''),
  recent: z.boolean().default(false),
  mailbox: z.enum(['all','unread','read']).optional(),
  direction: z.enum(['', 'inbound', 'outbound', 'voicemail']).default(''),
  gateway: z.string().max(60).default(''),
  status: z.enum(['', 'active', 'queued', 'ringing', 'answered', 'completed', 'failed', 'busy', 'no_answer', 'rejected']).default(''),
  sort: z.enum(['createdAt', 'direction', 'status', 'name', 'duration', 'gateway']).default('createdAt'),
  ascending: z.boolean().default(false),
});

export const aliases = () => readDocument<Record<string, string>>('device-names') ?? {};
export const retentionPolicy = () => readRetentionPolicy(database());

export function saveRetentionPolicy(historyDays:number|null, contentDays:number|null) {
  if (historyDays !== null && contentDays !== null && contentDays > historyDays) {
    throw new Error('Private content cannot be kept longer than call history.');
  }
  return transaction(db => {
    db.prepare('UPDATE retention_policy SET history_days=?,content_days=? WHERE id=1').run(historyDays,contentDays);
    pruneHistory(db);
    return readRetentionPolicy(db);
  });
}
const knownPhones: Record<string, string> = {
  '1001': 'Softphone', '1003': 'Test phone', '1005': 'Owner phone', '1006': 'Siperb app',
  siperb: 'Siperb app', 'android-gw': 'Android', 'ht813-gw': 'Landline',
};

export function directoryIndex(observed = false) {
  const contacts = new Map(listContacts().flatMap(c => c.numbers.map(n => [n.number, { name: c.name, id: c.id }] as const)));
  const names = new Map(Object.entries({ ...(config.system || (!observed && !config.ariPassword) ? {} : knownPhones), ...aliases() }));
  for (const ext of config.system?.extensions ?? []) names.set(ext.number,ext.name);
  return (number: string) => {
    const contact = contacts.get(normalizeNumber(number));
    return { name: contact?.name || names.get(number), contactId: contact?.id };
  };
}

// Only messages with retained caller speech belong in the inbox. Attempts
// without a transcript remain visible in the full call history.
const callerSpeech = "role = 'caller' AND trim(body) <> ''";
const savedMessage = `direction = 'inbound' AND status = 'completed' AND content_removed_at IS NULL
  AND json_extract(metadata,'$.voicemail') = 1 AND json_extract(metadata,'$.outcome') = 'voicemail'
  AND EXISTS (SELECT 1 FROM transcript_entries WHERE call_id = call_records.id AND ${callerSpeech})`;
const readAt = "json_extract(metadata,'$.voicemailReadAt')";

export function unreadVoicemails() {
  return Number(database().prepare(`SELECT count(*) AS n FROM call_records
    WHERE ${savedMessage} AND ${readAt} IS NULL`).get()!.n);
}

export function saveVoicemailRead(id: string, read: boolean) {
  const result = database().prepare(`UPDATE call_records
    SET metadata = json_patch(metadata,json_object('voicemailReadAt',?))
    WHERE id = ? AND ${savedMessage}`).run(read ? new Date().toISOString() : null, id);
  if (!result.changes) throw new Error('This voicemail is no longer available.');
  return { unreadVoicemails: unreadVoicemails() };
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
  const currentGatewayNames = new Map(config.gateways.lines.map(line => [line.id,line.name ?? line.kind ?? line.id]));
  db.function('gateway_name', (id, saved) => saved || currentGatewayNames.get(String(id)) || id);
  const order = { name: 'coalesce(name,number) COLLATE NOCASE', createdAt: 'createdAt',
    direction: 'direction', status: 'status', duration: 'duration', gateway: 'gatewayName COLLATE NOCASE' }[query.sort];
  const since = query.recent ? new Date(Date.now() - 86400000).toISOString() : '';
  const mailboxFilter = query.mailbox === 'read' ? `AND ${readAt} IS NOT NULL` :
    query.mailbox === 'unread' ? `AND ${readAt} IS NULL` : '';
  const rows = db.prepare(`WITH summary AS (
    SELECT id, created_at AS createdAt, direction, status, ${readAt} AS voicemailReadAt,
      coalesce(nullif(remote_party,''), CASE WHEN direction = 'outbound' THEN destination END) AS number,
      original_name AS originalName, line_id AS gateway, gateway_name(line_id,gateway_name) AS gatewayName,
      CASE WHEN json_extract(metadata,'$.voicemail') = 1 THEN
        CASE WHEN content_removed_at IS NOT NULL THEN 'removed'
             WHEN json_extract(metadata,'$.outcome') = 'voicemail_empty' THEN 'empty'
             WHEN json_extract(metadata,'$.outcome') = 'voicemail' THEN 'received'
             ELSE 'pending' END
      END AS voicemailState,
      max(0,unixepoch(ended_at) - unixepoch(answered_at)) AS duration
    FROM call_records WHERE created_at >= ? ${query.mailbox ? `AND ${savedMessage} ${mailboxFilter}` : ''}
  ), named AS (SELECT *, party_name(number, originalName) AS name FROM summary)
  SELECT id, createdAt, direction, status, number, name, duration, gateway, gatewayName, voicemailState, voicemailReadAt
    ${query.mailbox ? `, (SELECT substr(body,1,180) FROM transcript_entries
      WHERE call_id = named.id AND ${callerSpeech} ORDER BY seq LIMIT 1) AS preview` : ''}
  FROM named
  WHERE (? = '' OR direction = ? OR (? = 'voicemail' AND voicemailState IS NOT NULL))
    AND (? = '' OR status = ? OR (? = 'active' AND status IN ('queued','ringing','answered')))
    AND (? = '' OR gateway = ?)
    AND (? = '' OR matches_party(name,number,id))
  ORDER BY ${order} ${query.ascending ? 'ASC' : 'DESC'}, id DESC LIMIT ? OFFSET ?`)
    .all(since, query.direction, query.direction, query.direction, query.status, query.status, query.status,
      query.gateway,query.gateway,search,limit + 1, query.offset);
  return {
    rows: rows.slice(0, limit).map(row => ({ ...row, contactId: identify(String(row.number)).contactId })),
    more: rows.length > limit,
  };
}
