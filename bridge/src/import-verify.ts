import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { InstallationImportError } from './import-source.ts';

export function checkDatabase(db: DatabaseSync, label: string) {
  if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get()) {
    throw new InstallationImportError(`The ${label} database failed its integrity check.`);
  }
}

export function checkedVoiceRecords(db: DatabaseSync) {
  const exists = (name: string) => !!db.prepare('SELECT 1 FROM sqlite_schema WHERE name = ?').get(name);
  const requireMatch = (sql: string) => db.prepare(sql).iterate();
  const hash = createHash('sha256');
  let calls = 0, transcriptEntries = 0, questions = 0, callbacks = 0;
  if (exists('calls')) for (const row of requireMatch('SELECT id, created_at, record, markdown FROM calls ORDER BY id')) {
    const call = JSON.parse(String(row.record));
    if (call.id !== row.id || call.createdAt !== row.created_at || (call.transcript !== undefined && !Array.isArray(call.transcript))) {
      throw new InstallationImportError('A call record has invalid history or transcript metadata.');
    }
    const turns = (call.transcript ?? []).map(({ t, role, text }: { t: string; role: string; text: string }) =>
      [t, role, role === 'dtmf_in' || role === 'dtmf_out' ? 'Keypad input' : text]);
    const markdown = turns.some((entry: string[]) => entry[1] === 'dtmf_in' || entry[1] === 'dtmf_out') ? null : row.markdown;
    hash.update(JSON.stringify([call.id, call.createdAt, call.direction, call.status, call.destination ?? null,
      call.remoteParty ?? null, call.gateway ?? null, call.contactId ?? null, call.callbackTaskId ?? null,
      call.answeredAt ?? null, call.endedAt ?? null, call.summary ?? null, call.objective ?? '',
      call.instructions ?? '', call.conversationContext ?? '', call.contextPack ?? '', call.contact ?? '',
      call.followUps ?? [], turns, markdown]));
    transcriptEntries += call.transcript?.length ?? 0;
    calls++;
  }
  if (exists('questions')) for (const row of requireMatch('SELECT id, call_id, record FROM questions ORDER BY id')) {
    const question = JSON.parse(String(row.record));
    if (row.id !== question.id || row.call_id !== question.callId) throw new InstallationImportError('A question has an invalid call link.');
    hash.update(JSON.stringify([question.id, question.callId, question.question, question.askedAt,
      question.status, question.urgency ?? null, question.answer ?? null, question.answeredAt ?? null]));
    questions++;
  }
  if (exists('callback_tasks')) for (const row of requireMatch(`SELECT id, number, purpose, pack, window_ms,
    status, opened_at, expires_at, claimed_by FROM callback_tasks ORDER BY id`)) {
    hash.update(JSON.stringify(row));
    callbacks++;
  }
  return { calls, transcriptEntries, questions, callbacks, digest: hash.digest('hex') };
}

export function unresolvedLinks(db: DatabaseSync): number {
  return Number(db.prepare(`SELECT
    (SELECT count(*) FROM questions q WHERE NOT EXISTS (SELECT 1 FROM calls c WHERE c.id = q.call_id)) +
    (SELECT count(*) FROM callback_tasks t WHERE t.claimed_by IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM calls c WHERE c.id = t.claimed_by)) +
    (SELECT count(*) FROM calls c WHERE json_extract(c.record, '$.callbackTaskId') IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM callback_tasks t WHERE t.id = json_extract(c.record, '$.callbackTaskId'))) AS n`).get()?.n);
}
