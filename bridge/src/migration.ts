import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { config, settingKeys } from './config.ts';

export class ImportError extends Error {}

function read(file: string): string | undefined {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(file));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw new ImportError(`Check access and UTF-8 encoding of ${path.basename(file)}.`);
  }
}

function parse<T>(raw: string, schema: z.ZodType<T>, source: string): T {
  try { return schema.parse(JSON.parse(raw)); }
  catch { throw new ImportError(`Repair invalid JSON or unexpected fields in ${source}.`); }
}

const callers = z.array(z.object({ number: z.union([z.string(), z.number()]), is_owner: z.boolean().optional() }));
const trusted = z.union([callers, z.object({ callers })]);
export type Source = 'base' | 'rules' | 'trusted';

export function readSource(key: Source): string | undefined {
  const file = { base: config.promptFile, rules: config.operatorRulesFile, trusted: config.trustedCallersFile }[key];
  const text = read(file);
  if (key === 'trusted' && text !== undefined) parse(text, trusted, path.basename(file));
  return text;
}

const timestamp = z.string().refine(value => Number.isFinite(Date.parse(value)));
const entry = z.looseObject({ t: timestamp, role: z.string(), text: z.string() });
type Entry = z.infer<typeof entry>;
const call = z.looseObject({
  id: z.string(), createdAt: timestamp, direction: z.enum(['inbound', 'outbound']),
  status: z.string(), transcript: z.array(entry).default([]),
});
const questions = z.array(z.looseObject({
  id: z.string().min(1), callId: z.string().min(1), askedAt: timestamp, question: z.string(),
  status: z.enum(['pending', 'expired', 'answered']),
}));

// A snapshot can trail the append log or contain entries missing from it.
// Preserve repeated utterances and their original order, including timestamp ties.
function reconcile(a: Entry[], b: Entry[], id: string): Entry[] {
  const merged: Entry[] = [];
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (isDeepStrictEqual(a[i], b[j])) { merged.push(a[i++]); j++; }
    else if (Date.parse(a[i].t) < Date.parse(b[j].t)) merged.push(a[i++]);
    else if (Date.parse(a[i].t) > Date.parse(b[j].t)) merged.push(b[j++]);
    else throw new ImportError(`Resolve conflicting transcript entries for ${id} at snapshot row ${i + 1}, JSONL row ${j + 1}.`);
  }
  return merged.concat(a.slice(i), b.slice(j));
}

function importCall(db: DatabaseSync, dir: string, id: string, files: Set<string>): void {
  const get = (suffix: string) => {
    const file = id + suffix;
    if (!files.has(file)) return;
    const text = read(path.join(dir, file));
    if (text === undefined) throw new ImportError(`Restore missing ${file} and retry with the old bridge stopped.`);
    return text;
  };
  const snapshot = get('.json');
  if (!snapshot) throw new ImportError(`Restore ${id}.json to link its transcripts.`);
  const record = parse(snapshot, call, id + '.json');
  if (record.id !== id) throw new ImportError(`Correct the call ID in ${id}.json or its filename.`);
  const log = get('.transcript.jsonl') ?? '';
  const entries = log.split('\n').flatMap((line, index) =>
    line.trim() ? [parse(line, entry, `${id}.transcript.jsonl line ${index + 1}`)] : []);
  record.transcript = reconcile(record.transcript, entries, id);
  const md = get('.transcript.md') ?? null;
  if (md !== null) {
    const [heading, ...lines] = md.replaceAll('\r\n', '\n').split('\n');
    if (heading !== '# ' + id) throw new ImportError(`Check the heading in ${id}.transcript.md.`);
    const start = lines.lastIndexOf('## Transcript');
    const body = lines.slice(start + 1).join('\n').trim();
    const rendered = record.transcript.map(e => `- \`${e.t.slice(11, 19)}\` **${e.role}**: ${e.text}`).join('\n').replaceAll('\r\n', '\n');
    if (start < 0 || !rendered.startsWith(body)) {
      throw new ImportError(`Reconcile the Markdown transcript with ${id}.json and its JSONL before retrying.`);
    }
  }
  const json = JSON.stringify(record);
  db.prepare('INSERT INTO calls VALUES (?, ?, ?, ?)').run(id, record.createdAt, json, md);
  const row = db.prepare('SELECT created_at, record, markdown FROM calls WHERE id = ?').get(id);
  if (row?.record !== json || row.markdown !== md || row.created_at !== record.createdAt) {
    throw new ImportError(`Verify the record and transcripts for ${id}.`);
  }
}

export function importLegacy(db: DatabaseSync): void {
  db.exec(`
    PRAGMA application_id = 0x564f4943;
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE documents (key TEXT PRIMARY KEY, value TEXT NOT NULL, managed INTEGER NOT NULL) STRICT;
    CREATE TABLE calls (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)), markdown TEXT) STRICT;
    CREATE INDEX calls_recent ON calls(created_at DESC);
    CREATE TABLE questions (id TEXT PRIMARY KEY, call_id TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record))) STRICT;
    CREATE INDEX questions_by_call ON questions(call_id);
  `);
  const settings = new Map<string, string>(), documents = new Map<string, string>();
  for (const key of settingKeys) {
    const value = process.env[key];
    if (value === undefined) continue;
    settings.set(key, value);
    db.prepare('INSERT INTO settings VALUES (?, ?)').run(key, value);
  }
  for (const key of ['base', 'rules', 'trusted'] as const) {
    const text = readSource(key);
    if (text !== undefined) documents.set(key, text);
  }
  for (const key of ['default', 'inbound']) {
    const file = key + '-context.json';
    const text = read(path.join(config.dataDir, file));
    if (text === undefined) continue;
    parse(text, z.object({ instructions: z.string(), [key === 'default' ? 'profile' : 'context']: z.string() }), file);
    documents.set(key, text);
  }
  for (const [key, value] of documents) db.prepare('INSERT INTO documents VALUES (?, ?, 0)').run(key, value);
  const dir = path.join(config.dataDir, 'calls');
  let files = new Set<string>();
  try { files = new Set(fs.readdirSync(dir)); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new ImportError('Check access to the calls directory.');
  }
  const ids = new Set<string>();
  for (const file of files) {
    if (!/\.(json|jsonl|md)$/.test(file)) continue;
    const match = /^(call_\d{14}_[a-f0-9]{6})(?:\.json|\.transcript\.(?:jsonl|md))$/.exec(file);
    if (!match) throw new ImportError(`Check unrecognised call file ${file}.`);
    ids.add(match[1]);
  }
  for (const id of ids) importCall(db, dir, id, files);

  const history = parse(read(path.join(config.dataDir, 'questions.json')) ?? '[]', questions, 'questions.json');
  for (const [index, q] of history.entries()) {
    const json = JSON.stringify(q);
    const result = db.prepare('INSERT OR IGNORE INTO questions VALUES (?, ?, ?)').run(q.id, q.callId, json);
    const row = db.prepare('SELECT call_id, record FROM questions WHERE id = ?').get(q.id);
    if (!result.changes || row?.record !== json || row.call_id !== q.callId) {
      throw new ImportError(`Check questions.json row ${index + 1} for duplicate IDs or missing data.`);
    }
  }
  function verified(sql: string, expected: Map<string, string>): boolean {
    const rows = db.prepare(sql).all();
    return rows.length === expected.size && rows.every(row => expected.get(String(row.key)) === row.value);
  }
  if (!verified('SELECT key, value FROM settings', settings) || !verified('SELECT key, value FROM documents', documents) ||
      db.prepare('SELECT count(*) AS n FROM calls').get()?.n !== ids.size ||
      db.prepare('SELECT count(*) AS n FROM questions').get()?.n !== history.length ||
      db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') {
    throw new ImportError('Import verification failed. Check source records and disk integrity before retrying.');
  }
}
