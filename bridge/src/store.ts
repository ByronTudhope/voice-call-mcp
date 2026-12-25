import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';

export const callsDir = () => path.join(config.dataDir, 'calls');

export function ensureDirs(): void {
  fs.mkdirSync(callsDir(), { recursive: true });
}

export function writeJson(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export function readJson<T>(file: string): T | undefined {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return undefined; }
}

export function appendLine(file: string, line: string): void {
  fs.appendFileSync(file, line + '\n');
}
