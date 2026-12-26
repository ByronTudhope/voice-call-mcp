import { readFileSync } from 'node:fs';
import { config } from './config.ts';
import { previewSchedule, readSchedule } from './schedules.ts';
import { database, saveSetting } from './store.ts';

try {
  const [, , command, line, timestamp] = process.argv;
  const raw = readFileSync(0, 'utf8');
  if (!raw.trim()) throw new Error('Provide a JSON array of schedule rules.');
  const rules = readSchedule(raw);
  database();
  if (command === 'save') {
    if (process.env.INBOUND_SCHEDULE !== undefined) throw new Error('Remove the INBOUND_SCHEDULE environment override first.');
    saveSetting('INBOUND_SCHEDULE', JSON.stringify(rules));
    console.log('Saved. Restart the bridge to apply the schedule.');
  } else if (command === 'preview' && (line === 'android' || line === 'landline') && /(?:Z|[+-]\d\d:\d\d)$/.test(timestamp)) {
    console.log(JSON.stringify(previewSchedule(rules, line, new Date(timestamp), config.timezone), null, 2));
  } else throw new Error('Use preview android|landline ISO_TIMESTAMP_WITH_OFFSET or save. Send the rules as JSON on stdin.');
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
