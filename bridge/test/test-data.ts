import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function testDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-test-'));
  process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
