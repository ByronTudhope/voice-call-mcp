import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from './config.ts';
import { findContact, listContacts } from './phone-book.ts';
import { normalizeNumber } from './numbers.ts';
import { database, transaction } from './store.ts';
import type { CallRecord } from './call-types.ts';

const words = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const text = z.string().trim().min(1);
export const callbackSchema = z.strictObject({
  purpose: text.max(200).refine(s => words(s).length > 0).describe('Distinctive phrase the caller must say about the task. No private data.'),
  permitted_actions: z.array(text).min(1),
  constraints: text.describe('Hard limits. The agent must ask the operator for anything outside them.'),
  context: z.string().optional().describe('Only facts approved for the return call. The original context pack is never copied.'),
  progress: z.string().optional(),
  expires_in_hours: z.number().positive().optional().describe('Hours from the end of this call. Default 72.'),
});
// A dashboard expectation may match a number alone. Automated requests still
// require a distinctive phrase and cannot turn this option on.
export const expectationSchema = callbackSchema.extend({
  purpose: z.union([callbackSchema.shape.purpose, z.literal('')]).default(''),
  expires_in_hours: z.number().positive().max(8760).optional(),
});
export type CallbackRequest = z.infer<typeof callbackSchema>;
export type CallbackPack = Pick<CallbackRequest, 'permitted_actions' | 'constraints' | 'context' | 'progress'> & { objective: string };

export function prepareCallback(record: CallRecord, request: CallbackRequest): void {
  const { number, purpose, pack, windowMs } = callbackData(record.destination, record.objective, request);
  transaction(db => {
    assertNoConflict(db, record.id, [number], purpose, Date.now());
    db.prepare(`INSERT INTO expected_calls (id, number, purpose, pack, window_ms, status)
      VALUES (?, ?, ?, ?, ?, 'pending')`).run(record.id, number, purpose, pack, windowMs);
    db.prepare('INSERT INTO expected_numbers VALUES (?,?,0)').run(record.id, number);
  });
  record.callbackTaskId = record.id;
}

function callbackData(destination: string, objective: string, request: CallbackRequest, manual = false) {
  const { purpose, expires_in_hours = 72, ...details } = (manual ? expectationSchema : callbackSchema).parse(request);
  const number = normalizeNumber(destination);
  const pack = JSON.stringify({ objective, ...details });
  const windowMs = Math.round(expires_in_hours * 3600000);
  if (!Number.isSafeInteger(windowMs + Date.now()) || windowMs < 1) throw new Error('Invalid callback expiry.');
  if (pack.length > config.maxPackChars) throw new Error('Callback context is too large.');
  if (!/^(?:[1-9]\d{1,5}|\+[1-9]\d{7,14})$/.test(number)) throw new Error('Callback requires a dialable number.');
  return { number, purpose: words(purpose), pack, windowMs };
}

interface Caller {
  contactId?: string;
  number?: string;
  id?: string;
  revision?: number;
  expiresAt?: number;
}

function assertNoConflict(db: ReturnType<typeof database>, id: string, numbers: string[], purpose: string, now: number) {
  const candidates = db.prepare(`SELECT t.contact_id, n.number FROM expected_calls t
    JOIN expected_numbers n ON t.id = n.expected_call_id
    WHERE t.id != ? AND (t.purpose = ? OR t.purpose = '' OR ? = '')
    AND (t.status = 'pending' OR (t.status = 'open' AND t.expires_at > ?))
    AND n.number IN (SELECT value FROM json_each(?))`).all(id, purpose, purpose, now, JSON.stringify(numbers));
  if (candidates.some(t => !t.contact_id || findContact(String(t.number))?.id === t.contact_id)) {
    throw new Error('A request already covers this number. Give each request a different matching phrase.');
  }
}

// Keep one claim for the whole contact. Snapshot the approved numbers and
// recheck ownership when a call arrives. Contact edits cannot extend access.
export function expectCall(destination: string | Caller, objective: string, request: CallbackRequest) {
  const input = typeof destination === 'string' ? { number: destination } : destination;
  return transaction(db => {
    const now = Date.now();
    if (!!input.contactId === !!input.number) throw new Error('Choose a contact or enter one number.');
    const numbers = input.contactId
      ? listContacts().find(c => c.id === input.contactId)?.numbers.map(n => n.number)
      : [normalizeNumber(input.number!)];
    if (!numbers?.length) throw new Error('Select a contact that still has a phone number.');
    if (numbers.some(n => !/^(?:[1-9]\d{1,5}|\+[1-9]\d{7,14})$/.test(n))) {
      throw new Error('Enter an extension or a complete phone number with the calling code.');
    }
    const prior = input.id && db.prepare(`SELECT * FROM expected_calls WHERE id = ? AND status = 'open'
      AND claimed_by IS NULL AND expires_at > ? AND revision = ?`).get(input.id, now, input.revision ?? -1);
    if (input.id && !prior) throw new Error('The request changed or is already in use. Reopen it to see its current status.');
    if (prior && !prior.manual && (input.contactId || prior.number !== numbers[0] || !request.purpose)) {
      throw new Error('A return call needs the original number and a matching phrase.');
    }
    const { number, purpose, pack, windowMs } = callbackData(numbers[0], objective, request, !prior || !!prior.manual);
    const expires = input.expiresAt ?? (prior && !request.expires_in_hours ? Number(prior.expires_at) : now + windowMs);
    if (expires <= now || expires > now + 8760 * 3600000) throw new Error('Choose a future deadline within one year.');
    const id = input.id ?? randomUUID();
    assertNoConflict(db, id, numbers, purpose, now);
    if (prior) {
      db.prepare(`UPDATE expected_calls SET number = ?, contact_id = ?, purpose = ?, pack = ?,
          opened_at = ?, expires_at = ?, window_ms = ?, revision = revision + 1 WHERE id = ?`)
        .run(number, input.contactId ?? null, purpose, pack, now, expires, expires - now, id);
    } else {
      db.prepare(`INSERT INTO expected_calls (id, number, contact_id, purpose, pack, window_ms, status, opened_at, expires_at, manual)
        VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, 1)`).run(id, number, input.contactId ?? null, purpose, pack, expires - now, now, expires);
    }
    db.prepare('DELETE FROM expected_numbers WHERE expected_call_id = ?').run(id);
    const add = db.prepare('INSERT INTO expected_numbers VALUES (?,?,?)');
    for (const [position, item] of numbers.entries()) add.run(id, item, position);
    return { id };
  });
}

export function pendingCallback(id: string): boolean {
  return !!database().prepare("SELECT 1 FROM expected_calls WHERE id = ? AND status = 'pending'").get(id);
}

function matchingRequests(number: string, opened: number, now: number) {
  const normalized = normalizeNumber(number);
  if (!normalized) return [];
  const rows = database().prepare(`SELECT id, purpose, contact_id, claimed_by FROM expected_calls t
    JOIN expected_numbers n ON n.expected_call_id = t.id
    WHERE status = 'open' AND opened_at <= ? AND expires_at > ? AND n.number = ?`).all(opened, now, normalized);
  const current = rows.some(row => row.contact_id) && findContact(normalized)?.id;
  return rows.filter(row => !row.contact_id || row.contact_id === current);
}

export function hasActiveCallback(number: string, now = Date.now()): boolean {
  return matchingRequests(number, now, now).some(row => !row.claimed_by);
}

// Only the bridge process starting its call manager can recover interrupted calls.
export function recoverCallbacks(): void {
  database().exec(`UPDATE expected_calls SET claimed_by = NULL WHERE status = 'open' AND claimed_by IS NOT NULL;
    UPDATE expected_calls SET status = 'cancelled' WHERE status = 'pending'`);
}

export function listCallbacks(dashboard = false) {
  return database().prepare(`SELECT id, number, opened_at, expires_at, claimed_by,
    ${dashboard ? `contact_id, (SELECT json_group_array(number ORDER BY position) FROM expected_numbers
      WHERE expected_call_id = t.id) AS numbers, revision, manual,
      substr(json_extract(pack,'$.objective'),1,141) AS objective,
      (SELECT max(created_at) FROM call_records WHERE expected_call_id=t.id AND direction='inbound') AS last_inbound,` : ''}
    CASE WHEN status = 'open' AND expires_at <= ? THEN 'expired' ELSE status END AS status
    FROM expected_calls t ORDER BY t.rowid DESC`).all(Date.now());
}

export function claimCallback(record: CallRecord): { id: string; expiresAt: number; pack: CallbackPack } | undefined {
  if (record.direction !== 'inbound' || record.voicemail || record.callbackTaskId || !record.callerInfo?.number) return;
  const speech = record.transcript.findLast(e => e.role === 'caller')?.text;
  if (!speech || !words(speech)) return;
  const number = record.callerInfo.number;
  const utterance = ' ' + words(speech) + ' ';
  return transaction(db => {
    const now = Date.now();
    const candidates = matchingRequests(number, Date.parse(record.createdAt), now);
    const matches = candidates.filter(row => row.purpose ? utterance.includes(' ' + row.purpose + ' ') : candidates.length === 1);
    if (matches.length !== 1) return;
    const task = db.prepare(`UPDATE expected_calls SET claimed_by = ?, revision = revision + 1 WHERE id = ? AND claimed_by IS NULL
      AND status = 'open' AND expires_at > ? RETURNING id, expires_at, pack`).get(record.id, matches[0].id, Date.now());
    if (task) return { id: String(task.id), expiresAt: Number(task.expires_at), pack: JSON.parse(String(task.pack)) };
  });
}

export function closeCallback(id: string, status: 'completed' | 'cancelled'): string | undefined {
  if (status !== 'completed' && status !== 'cancelled') throw new Error('Invalid callback status.');
  const row = database().prepare(`UPDATE expected_calls SET status = ?
    WHERE id = ? AND (status = 'pending' OR (status = 'open' AND expires_at > ?)) RETURNING claimed_by`)
    .get(status, id, Date.now());
  if (!row) throw new Error('Callback task is no longer active.');
  return row.claimed_by ? String(row.claimed_by) : undefined;
}

export function finishCallback(record: CallRecord, progress?: string): void {
  if (!record.callbackTaskId) return;
  const ended = Date.parse(record.endedAt!);
  const status = record.outcome === 'success' ? 'completed' : record.status === 'failed' ? 'cancelled' : 'open';
  if (record.direction === 'outbound') {
    database().prepare(`UPDATE expected_calls SET status = ?, opened_at = ?, expires_at = ? + window_ms,
      pack = CASE WHEN ? IS NULL THEN pack ELSE json_set(pack, '$.progress', ?) END
      WHERE id = ? AND status = 'pending'`).run(status, ended, ended, progress ?? null, progress ?? null, record.id);
  } else {
    database().prepare(`UPDATE expected_calls SET status = ?, claimed_by = NULL,
      pack = CASE WHEN ? IS NULL THEN pack ELSE json_set(pack, '$.progress', ?) END
      WHERE id = ? AND status = 'open' AND claimed_by = ? AND expires_at > ?`)
      .run(status, progress ?? null, progress ?? null, record.callbackTaskId, record.id, ended);
  }
}
