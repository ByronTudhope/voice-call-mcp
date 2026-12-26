import { existsSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';

export function maintenanceLocked(): boolean {
  return existsSync(path.join(config.dataDir, '.update-maintenance'));
}
