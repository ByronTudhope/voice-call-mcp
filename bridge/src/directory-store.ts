import type { DatabaseSync } from 'node:sqlite';
import type { Contact, Suggestion } from './phone-book.ts';
import { normalizeNumber, type TrustedCaller } from './numbers.ts';

export type DirectoryKey = 'contacts' | 'contact-suggestions' | 'trusted';
export const directoryKey = (key: string): key is DirectoryKey => key === 'contacts' || key === 'contact-suggestions' || key === 'trusted';

export function migrateDirectory(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE contacts (
      id TEXT PRIMARY KEY, position INTEGER NOT NULL, name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('person','business')), note TEXT,
      greet_by_name INTEGER NOT NULL CHECK(greet_by_name IN (0,1) AND (kind='person' OR greet_by_name=0))
    ) STRICT;
    CREATE TABLE contact_numbers (
      number TEXT PRIMARY KEY, contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
      position INTEGER NOT NULL, label TEXT, note TEXT, UNIQUE(contact_id,position)
    ) STRICT;
    CREATE TABLE caller_access (
      number TEXT PRIMARY KEY, position INTEGER NOT NULL, name TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('trusted','owner')), note TEXT
    ) STRICT;
    CREATE TABLE contact_suggestions (
      id TEXT PRIMARY KEY, position INTEGER NOT NULL, call_id TEXT NOT NULL, number TEXT NOT NULL,
      contact_id TEXT, created_at TEXT NOT NULL, name TEXT, kind TEXT CHECK(kind IN ('person','business')),
      note TEXT, number_note TEXT
    ) STRICT;
    ALTER TABLE callback_tasks RENAME TO expected_calls;
    CREATE TABLE expected_numbers (
      expected_call_id TEXT NOT NULL REFERENCES expected_calls(id) ON DELETE CASCADE,
      number TEXT NOT NULL, position INTEGER NOT NULL,
      PRIMARY KEY(expected_call_id,number), UNIQUE(expected_call_id,position)
    ) STRICT;
    CREATE INDEX expected_numbers_by_number ON expected_numbers(number, expected_call_id);
    INSERT INTO expected_numbers
      SELECT t.id, n.value, n.key FROM expected_calls t, json_each(coalesce(t.numbers,json_array(t.number))) n;
    ALTER TABLE expected_calls DROP COLUMN numbers;
    CREATE VIEW callback_tasks AS SELECT t.*, (
      SELECT json_group_array(number ORDER BY position) FROM expected_numbers WHERE expected_call_id = t.id
    ) AS numbers FROM expected_calls t;
  `);
  for (const key of ['contacts', 'contact-suggestions', 'trusted'] as const) {
    const row = db.prepare('SELECT value,managed FROM documents WHERE key = ?').get(key);
    if (!row || (key === 'trusted' && !row.managed)) continue;
    writeDirectory(db, key, String(row.value));
    if (key === 'trusted') db.prepare("UPDATE documents SET value = '[]' WHERE key = 'trusted'").run();
    else db.prepare('DELETE FROM documents WHERE key = ?').run(key);
  }
}

const optional = (value: unknown) => value === null ? undefined : String(value);

export function readDirectory(db: DatabaseSync, key: DirectoryKey): unknown {
  if (key === 'trusted') {
    return db.prepare('SELECT * FROM caller_access ORDER BY position').all().map(row => ({ number: String(row.number),
      name: String(row.name), is_owner: row.role === 'owner', note: optional(row.note) } satisfies TrustedCaller));
  }
  if (key === 'contact-suggestions') {
    return db.prepare('SELECT * FROM contact_suggestions ORDER BY position').all().map(row => ({
      id: String(row.id), callId: String(row.call_id), number: String(row.number), contactId: optional(row.contact_id),
      createdAt: String(row.created_at), name: optional(row.name), kind: optional(row.kind) as Suggestion['kind'],
      note: optional(row.note), numberNote: optional(row.number_note), stale: row.stale ? true : undefined,
    } satisfies Suggestion));
  }
  const numbers = new Map<string, Contact['numbers']>();
  for (const row of db.prepare('SELECT * FROM contact_numbers ORDER BY position').all()) {
    const id = String(row.contact_id);
    const entries = numbers.get(id) ?? [];
    entries.push({ number: String(row.number), label: optional(row.label), note: optional(row.note) });
    numbers.set(id, entries);
  }
  return db.prepare('SELECT * FROM contacts ORDER BY position').all().map(row => ({ id: String(row.id),
    name: String(row.name), kind: row.kind as Contact['kind'], note: optional(row.note),
    greetByName: Boolean(row.greet_by_name), numbers: numbers.get(String(row.id)) ?? [],
  } satisfies Contact));
}

export function writeDirectory(db: DatabaseSync, key: DirectoryKey, value: string) {
  if (key === 'trusted') {
    const raw = JSON.parse(value) as TrustedCaller[] | { callers: TrustedCaller[] };
    const rows = Array.isArray(raw) ? raw : raw.callers;
    const add = db.prepare('INSERT OR IGNORE INTO caller_access VALUES (?,?,?,?,?)');
    db.exec('DELETE FROM caller_access');
    for (const [position, row] of rows.entries()) {
      if (!row || row.number === undefined) continue;
      const number = normalizeNumber(String(row.number));
      if (/^(?:[1-9]\d{1,5}|\+[1-9]\d{6,14})$/.test(number)) {
        add.run(number, position, String(row.name ?? ''), row.is_owner === true ? 'owner' : 'trusted', row.note ? String(row.note) : null);
      }
    }
    return;
  }
  if (key === 'contact-suggestions') {
    const rows = JSON.parse(value) as Suggestion[];
    db.exec('DELETE FROM contact_suggestions');
    const add = db.prepare(`INSERT INTO contact_suggestions
      (id,position,call_id,number,contact_id,created_at,name,kind,note,number_note) VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (const [position, row] of rows.entries()) {
      add.run(row.id, position, row.callId, row.number, row.contactId ?? null, row.createdAt, row.name ?? null,
        row.kind ?? null, row.note ?? null, row.numberNote ?? null);
      if (row.stale) db.prepare('UPDATE contact_suggestions SET stale = 1 WHERE id = ?').run(row.id);
    }
    return;
  }
  const rows = JSON.parse(value) as Contact[];
  const add = db.prepare('INSERT INTO contacts VALUES (?,?,?,?,?,?)');
  const addNumber = db.prepare('INSERT INTO contact_numbers VALUES (?,?,?,?,?)');
  db.exec('DELETE FROM contact_numbers; DELETE FROM contacts');
  for (const [position, row] of rows.entries()) {
    add.run(row.id, position, row.name, row.kind, row.note ?? null, row.greetByName ? 1 : 0);
    if (!row.numbers.length) throw new Error('Give the contact a phone number.');
    for (const [rank, line] of row.numbers.entries()) {
      const number = normalizeNumber(line.number);
      if (!/^(?:[1-9]\d{1,5}|\+[1-9]\d{6,14})$/.test(number)) throw new Error('Use an extension or a number with a calling code.');
      addNumber.run(number, row.id, rank, line.label ?? null, line.note ?? null);
    }
  }
}
