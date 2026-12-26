import { readFileSync } from 'node:fs';
import { deleteContact, listContacts, listSuggestions, reviewSuggestion, saveContact } from './phone-book.ts';

function input(): unknown {
  try { return JSON.parse(readFileSync(0, 'utf8')); }
  catch { throw new Error('Provide one JSON object on standard input.'); }
}

function run(command: string, id?: string) {
  if (command === 'list') return listContacts();
  if (command === 'pending') return listSuggestions();
  if (command === 'save') return saveContact(input());
  if (id && command === 'delete') return deleteContact(id);
  if (id && command === 'dismiss') return reviewSuggestion(id, 'dismiss');
  if (id && command === 'approve') return reviewSuggestion(id, 'approve');
  if (id && command === 'edit-approve') return reviewSuggestion(id, 'approve', input());
  throw new Error('Use list, pending, save, delete ID, approve ID, edit-approve ID or dismiss ID.');
}

try {
  const result = run(process.argv[2], process.argv[3]);
  if (result) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
