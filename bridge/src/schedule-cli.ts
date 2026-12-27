import { readFileSync } from 'node:fs';
import { config } from './config.ts';
import { previewSchedule, readSchedule } from './schedules.ts';
import { database, saveSetting } from './store.ts';

try {
  const [, , command, line, timestamp] = process.argv;
  const raw = readFileSync(0, 'utf8');
  if (!raw.trim()) throw new Error('Provide a schedule plan or an array of rules.');
  database();
  const rules = readSchedule(raw,config.system);
  if (command === 'save') {
    if (process.env.INBOUND_SCHEDULE !== undefined) throw new Error('Remove the INBOUND_SCHEDULE environment override first.');
    saveSetting('INBOUND_SCHEDULE', JSON.stringify(JSON.parse(raw)));
    console.log('Saved. Restart the bridge to apply the schedule.');
  } else if (command === 'preview' && config.gateways.lines.some(g=>g.id === line) && /(?:Z|[+-]\d\d:\d\d)$/.test(timestamp)) {
    console.log(JSON.stringify(previewSchedule(rules, line, new Date(timestamp), config.timezone), null, 2));
  } else throw new Error('Use preview GATEWAY_ID ISO_TIMESTAMP_WITH_OFFSET or save. Send the rules as JSON on stdin.');
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
