import fs from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

// One literal assignment per line. Never evaluate shell syntax or expand variables.
function load(file: string) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Use a regular, unlinked .env file.');
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split(/\r?\n/);
  const indexes = new Map<string, number>();
  const values: Record<string, string> = {};
  for (const [i, line] of lines.entries()) {
    if (/^\s*(#|$)/.test(line)) continue;
    const match = /^([A-Z_][A-Z_0-9]*)=(.*)$/.exec(line);
    if (!match || indexes.has(match[1])) throw new Error(`Invalid or duplicate .env entry on line ${i + 1}.`);
    const [, key, value] = match;
    indexes.set(key, i);
    const raw = value.trim();
    try {
      if (raw.startsWith('"')) values[key] = JSON.parse(raw).split('$$').join('$');
      else if (raw.startsWith("'")) {
        if (!/^'(?:[^']|\\')*'$/.test(raw)) throw new Error();
        values[key] = raw.slice(1, -1).replaceAll("\\'", "'");
      } else values[key] = raw;
    } catch { throw new Error(`Invalid quoted .env value for ${key}.`); }
  }
  return { text, lines, indexes, values };
}

export function readEnv(file: string): Record<string, string> {
  return load(file).values;
}

function encode(value: string): string {
  if (typeof value !== 'string' || /[\x00-\x1f\x7f]/.test(value)) throw new Error('Use single-line .env values.');
  if (/^[A-Za-z0-9_.:/@,+%-]*$/.test(value)) return value;
  if (!value.includes("'") && !value.includes('\\')) return `'${value}'`;
  return JSON.stringify(value).split('$').join('$$');
}

export function updateEnv(file: string, changes: Record<string, string | null>, expected?: Record<string, string>): void {
  const { text, lines, indexes, values } = load(file);
  if (expected && !isDeepStrictEqual(expected, values)) throw new Error('.env changed. Reload and try again.');
  const removed = new Set<number>();
  for (const [key, value] of Object.entries(changes)) {
    if (!/^[A-Z_][A-Z_0-9]*$/.test(key)) throw new Error('Invalid .env key.');
    const index = indexes.get(key);
    if (value === null) {
      if (index !== undefined) removed.add(index);
    } else if (value !== values[key]) {
      const assignment = key + '=' + encode(value);
      if (index === undefined) lines.push(assignment);
      else lines[index] = assignment;
    }
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const next = lines.filter((_, i) => !removed.has(i)).join(eol);
  const pending = file + '.pending';
  const fd = fs.openSync(pending, 'wx', 0o600);
  let renamed = false;
  try {
    fs.writeFileSync(fd, next.endsWith(eol) ? next : next + eol);
    fs.fsyncSync(fd);
    if (fs.readFileSync(file, 'utf8') !== text) throw new Error('.env changed. Reload and try again.');
    fs.renameSync(pending, file);
    renamed = true;
  } finally {
    fs.closeSync(fd);
    if (!renamed) fs.rmSync(pending, { force: true });
  }
}
