// Exercise the same browser templates and labels served by the dashboard without a DOM dependency.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { testDataDir } from './test-data.ts';
import { names, sections, lineSections, friendlyError } from '../src/admin/labels.js';
import { settingsPage, entry } from '../src/admin/settings.js';
import { routeName } from '../src/admin/routing.js';
import { callTable, tasks } from '../src/admin/directory.js';

const dir = testDataDir();
process.env = {
  DATA_DIR: dir, PROMPT_FILE: join(dir,'base.md'), TRUSTED_CALLERS_FILE: join(dir,'trusted.json'),
  OPERATOR_RULES_FILE: join(dir,'rules.md'), AGENT_NAME: 'Test & "Voice"', OWNER_TIMEZONE: 'Asia/Dubai',
  DASHBOARD_PASSWORD: 'synthetic-admin-password', MCP_ANDROID_RATES: '1:0.05',
};
const { settingsView } = await import('../src/admin/settings.ts');
const { closeStore } = await import('../src/store.ts');
const settings = settingsView();
const pages = Object.fromEntries(Object.keys({...sections,...lineSections})
  .map(id => [id,String(settingsPage(settings,id))]));
const all = Object.values(pages).join('');
const controls = [...all.matchAll(/data-key="([^"]+)"/g)].map(match => match[1]);
// The schedule has its own visual rule editor. Every other setting has exactly one home.
assert.deepEqual([...controls,'INBOUND_SCHEDULE'].sort(),settings.fields.map(f => f.key).sort());
for (const { key } of settings.fields) {
  assert.ok(names[key] && !names[key].includes('_'), key);
  assert.ok(!friendlyError('Invalid ' + key).includes(key), key);
}
assert.doesNotMatch(all,/synthetic-admin-password|Grok AI|>undefined<|>\[\]</);
assert.match(pages.identity,/Test &amp; &quot;Voice&quot;/);
assert.match(pages.identity,/<select name="OWNER_TIMEZONE">/);
assert.match(pages.identity,/Default · UTC/);
assert.match(pages.dashboard,/role="switch" name="DASHBOARD_LAN_ENABLED"/);
assert.equal(pages.transfer.match(/name="HANDOFF_ALLOWED_MODES"/g).length,3);
assert.match(pages.android,/name="price" type="number" value="0.05"/);
assert.match(String(entry('VOICE_GREETINGS')),/Opening line/);
assert.match(String(settingsPage(settings,'phones','container')),/<details class="advanced" open>/);
const route = { ordinary:'ring-first', callback:'agent', agent:'Mira', screening:true,
  rule:{ target:'1005', ringSeconds:15, fallback:'voicemail' }, phones:{1005:'My desk'} };
assert.equal(routeName(route),'Ring My desk for 15s → Voicemail');
assert.equal(routeName(route,'unknown'),'Ring My desk for 15s → Busy signal');
assert.equal(routeName(route,'expected'),'Mira answers');
const table = String(callTable([{ id:'synthetic', status:'completed', direction:'outbound',
  name:'<em>Example</em>', number:'1001', createdAt:new Date().toISOString() }]));
assert.match(table,/&lt;em&gt;Example&lt;\/em&gt;/);
assert.match(table,/Outgoing/);
assert.match(table,/Add contact/);
assert.match(String(tasks([{id:'1', number:'1005', status:'open', expires_at:Date.now()+60000}])),/Until /);
closeStore();
console.log('PASS dashboard controls, field coverage, escaped caller names, routing labels and defaults');
