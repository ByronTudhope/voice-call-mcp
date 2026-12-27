import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { config } from './config.ts';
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
export type CallbackRequest = z.infer<typeof callbackSchema>;
export type CallbackPack = Pick<CallbackRequest, 'permitted_actions' | 'constraints' | 'context' | 'progress'> & { objective: string };

export function prepareCallback(record: CallRecord, request: CallbackRequest): void {
  const { number, purpose, pack, windowMs } = callbackData(record.destination, record.objective, request);
  database().prepare(`INSERT INTO callback_tasks (id, number, purpose, pack, window_ms, status)
    VALUES (?, ?, ?, ?, ?, 'pending')`).run(record.id, number, purpose, pack, windowMs);
  record.callbackTaskId = record.id;
}

function callbackData(destination: string, objective: string, request: CallbackRequest) {
  const { purpose, expires_in_hours = 72, ...details } = callbackSchema.parse(request);
  const number = normalizeNumber(destination);
  const pack = JSON.stringify({ objective, ...details });
  const windowMs = Math.round(expires_in_hours * 3600000);
  if (!Number.isSafeInteger(windowMs + Date.now()) || windowMs < 1) throw new Error('Invalid callback expiry.');
  if (pack.length > config.maxPackChars) throw new Error('Callback context is too large.');
  if (!/^(?:[1-9]\d{1,5}|\+[1-9]\d{7,14})$/.test(number)) throw new Error('Callback requires a dialable number.');
  return { number, purpose: words(purpose), pack, windowMs };
}

// A manual expectation opens immediately and never creates an outgoing call.
export function expectCall(destination: string, objective: string, request: CallbackRequest) {
  const { number, purpose, pack, windowMs } = callbackData(destination, objective, request);
  return transaction(db => {
    const now = Date.now();
    if (db.prepare(`SELECT 1 FROM callback_tasks WHERE number = ? AND purpose = ?
        AND (status = 'pending' OR (status = 'open' AND expires_at > ?))`).get(number, purpose, now)) {
      throw new Error('You are already expecting this caller for the same reason.');
    }
    const id = randomUUID();
    db.prepare(`INSERT INTO callback_tasks (id, number, purpose, pack, window_ms, status, opened_at, expires_at)
      VALUES (?, ?, ?, ?, ?, 'open', ?, ?)`).run(id, number, purpose, pack, windowMs, now, now + windowMs);
    return { id };
  });
}

export function pendingCallback(id: string): boolean {
  return !!database().prepare("SELECT 1 FROM callback_tasks WHERE id = ? AND status = 'pending'").get(id);
}

export function hasActiveCallback(number: string, now = Date.now()): boolean {
  return !!database().prepare(`SELECT 1 FROM callback_tasks WHERE number = ? AND status = 'open'
    AND claimed_by IS NULL AND opened_at <= ? AND expires_at > ? LIMIT 1`).get(normalizeNumber(number), now, now);
}

// Only the bridge process starting its call manager can recover interrupted calls.
export function recoverCallbacks(): void {
  database().exec(`UPDATE callback_tasks SET claimed_by = NULL WHERE status = 'open' AND claimed_by IS NOT NULL;
    UPDATE callback_tasks SET status = 'cancelled' WHERE status = 'pending'`);
}

export function listCallbacks() {
  return database().prepare(`SELECT id, number, opened_at, expires_at, claimed_by,
    CASE WHEN status = 'open' AND expires_at <= ? THEN 'expired' ELSE status END AS status
    FROM callback_tasks ORDER BY rowid DESC`).all(Date.now());
}

export function claimCallback(record: CallRecord): { id: string; expiresAt: number; pack: CallbackPack } | undefined {
  if (record.direction !== 'inbound' || record.voicemail || record.callbackTaskId || !record.callerInfo?.number) return;
  const speech = record.transcript.findLast(e => e.role === 'caller')?.text;
  if (!speech) return;
  const number = normalizeNumber(record.callerInfo.number);
  const utterance = ' ' + words(speech) + ' ';
  return transaction(db => {
    const now = Date.now();
    const candidates = db.prepare(`SELECT id, purpose FROM callback_tasks WHERE number = ?
      AND status = 'open' AND opened_at <= ? AND expires_at > ?`).all(number, Date.parse(record.createdAt), now);
    const matches = candidates.filter(row => utterance.includes(' ' + row.purpose + ' '));
    if (matches.length !== 1) return;
    const task = db.prepare(`UPDATE callback_tasks SET claimed_by = ? WHERE id = ? AND claimed_by IS NULL
      AND status = 'open' AND expires_at > ? RETURNING id, expires_at, pack`).get(record.id, matches[0].id, Date.now());
    if (task) return { id: String(task.id), expiresAt: Number(task.expires_at), pack: JSON.parse(String(task.pack)) };
  });
}

export function closeCallback(id: string, status: 'completed' | 'cancelled'): string | undefined {
  if (status !== 'completed' && status !== 'cancelled') throw new Error('Invalid callback status.');
  const row = database().prepare(`UPDATE callback_tasks SET status = ?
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
    database().prepare(`UPDATE callback_tasks SET status = ?, opened_at = ?, expires_at = ? + window_ms,
      pack = CASE WHEN ? IS NULL THEN pack ELSE json_set(pack, '$.progress', ?) END
      WHERE id = ? AND status = 'pending'`).run(status, ended, ended, progress ?? null, progress ?? null, record.id);
  } else {
    database().prepare(`UPDATE callback_tasks SET status = ?, claimed_by = NULL,
      pack = CASE WHEN ? IS NULL THEN pack ELSE json_set(pack, '$.progress', ?) END
      WHERE id = ? AND status = 'open' AND claimed_by = ? AND expires_at > ?`)
      .run(status, progress ?? null, progress ?? null, record.callbackTaskId, record.id, ended);
  }
}
