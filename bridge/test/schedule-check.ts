import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import type { Ari } from '../src/ari.ts';
import { previewLocal, previewSchedule, readSchedule } from '../src/schedules.ts';
import { testDataDir } from './test-data.ts';

const base = { line: 'android', name: 'Office', route: 'direct', target: '1005' };
const night = { ...base, days: [7], start: '22:00', end: '02:00' };
const holiday = { line: 'android', name: 'Closed', date: '2026-12-24', through: '2026-12-28', route: 'voicemail' };
const special = { ...base, date: '2026-12-27', callbackPriority: true };
const parse = (...rules: unknown[]) => readSchedule(JSON.stringify(rules));
const rules = parse(night, holiday, special);
const view = (at: string) => previewSchedule(rules, 'android', new Date(at), 'UTC');
assert.equal(view('2026-12-20T21:59Z').ordinary, 'default');
assert.equal(view('2026-12-20T22:00Z').ordinary, 'direct');
assert.equal(view('2026-12-21T01:59Z').callback, 'direct');
assert.equal(view('2026-12-21T02:00Z').ordinary, 'default');
assert.equal(view('2026-12-28T01:00Z').rule?.name, 'Closed');
assert.equal(view('2026-12-27T22:00Z').callback, 'agent');
assert.equal(view('2026-12-27T22:00Z').ordinary, 'direct');
assert.equal(previewSchedule(rules, 'landline', new Date('2026-12-27T22:00Z'), 'UTC').rule, null);
const sunday = parse({ ...night, start: '01:00', end: '03:00' });
const local = (at: string) => previewSchedule(sunday, 'android', new Date(at), 'America/New_York');
assert.equal(local('2026-03-08T06:59Z').ordinary, 'direct');
assert.equal(local('2026-03-08T07:00Z').ordinary, 'default');
assert.equal(local('2026-11-01T05:30Z').ordinary, 'direct');
assert.equal(local('2026-11-01T06:30Z').ordinary, 'direct');
assert.throws(() => parse(night, { ...base, days: [1], start: '01:59' }), /Overlapping/);
assert.throws(() => parse(holiday, { ...holiday, date: '2026-12-28', through: '2026-12-31' }), /Overlapping/);
for (const patch of [{ target: '1002' }, { days: [0] }, { date: '2026-03-32' }, { route: 'ring-first' }, { start: '24:00' }]) {
  assert.throws(() => parse({ ...night, ...patch }));
}
const schedules = [
  {id:'week',name:'Office hours',periods:[{days:[1],start:'22:00',end:'02:00'},{days:[3],start:'09:00',end:'17:00'}]},
  {id:'holiday',name:'Holiday',periods:[{date:'2026-12-28'}]},
  {id:'second',name:'Second window',periods:[{days:[1],start:'21:00',end:'23:00'}]},
];
const first = {line:'android',scheduleId:'week',route:'direct',target:'1005'};
const outside = {line:'android',scheduleId:'week',scheduleMatch:'outside',route:'voicemail'};
const dated = {line:'android',scheduleId:'holiday',route:'agent'};
const second = {line:'android',scheduleId:'second',route:'voicemail'};
const plan = (...rules:unknown[]) => readSchedule(JSON.stringify({schedules,rules}));
const match = (rules:ReturnType<typeof plan>, local:string) => previewLocal(rules,'android',local,'UTC');
const inverse = plan(first,outside);
assert.equal(match(inverse,'2026-12-28T21:59').ordinary,'voicemail');
assert.equal(match(inverse,'2026-12-28T22:00').ordinary,'direct');
assert.equal(match(inverse,'2026-12-29T01:59').ordinary,'direct');
assert.equal(match(inverse,'2026-12-29T02:00').rule?.ruleId,'android/week/outside');
assert.equal(match(inverse,'2026-12-30T11:00').ordinary,'direct');
assert.equal(match(plan(first,dated),'2026-12-28T22:30').ordinary,'agent');
assert.equal(match(plan({...first,priority:10},dated),'2026-12-28T22:30').ordinary,'direct');
assert.equal(match(plan(first,second),'2026-12-28T22:30').ordinary,'direct');
assert.equal(match(plan(second,first),'2026-12-28T22:30').ordinary,'voicemail');
assert.throws(() => plan(first,{...first,scheduleMatch:'inside'}),/already/);

Object.assign(process.env, { DATA_DIR: testDataDir(), CALL_WEBHOOK_URL: '', INBOUND_SCREENING: 'true',
  VOICEMAIL_RING_SECONDS: '0', INBOUND_ANSWER_DELAY_MS: '0', SCREENED_RING_EXTENSION: '1005' });
const { CallManager } = await import('../src/calls.ts');
const { config } = await import('../src/config.ts');
const { screeningFor } = await import('../src/gateways.ts');
const { closeStore, database, saveSetting } = await import('../src/store.ts');
saveSetting('INBOUND_SCHEDULE', JSON.stringify(rules));
assert.throws(() => saveSetting('INBOUND_SCHEDULE', 'invalid'));
closeStore();
database();
assert.deepEqual(config.inboundSchedule, rules);

const actions: string[] = [];
const ari = Object.assign(new EventEmitter(), {
  continueInDialplan: async (_id: string, context: string, route: string) => actions.push(context + ':' + route),
  hangup: async () => actions.push('hangup'),
  answer: async () => { actions.push('answer'); throw new Error('stop before media'); },
});
let expected = true;
const calls = new CallManager(ari as unknown as Ari, () => expected);
const channel = { id: 'synthetic', caller: { number: '+12025550123' }, dialplan: { context: 'from-android-gw' } };
async function inbound(context: string, fallback?: string) {
  channel.dialplan.context = context;
  ari.emit('event', { type: 'StasisStart', channel, args: ['inbound', 'unknown', 'cellular', fallback] });
  await setImmediate();
  return actions.splice(0);
}
const daily = { ...base, days: [1, 2, 3, 4, 5, 6, 7] };
// A phone can ring while the assistant is busy. A refused fallback must close
// the original history entry even if the PBX destroys the channel afterwards.
config.inboundSchedule = parse({ ...daily, route:'ring-first', fallback:'agent' });
const activeCount = calls.activeCount;
try {
  calls.activeCount = () => config.maxConcurrent;
  assert.deepEqual(await inbound('from-android-gw'), ['scheduled-ring:1005*30*cellular*agent']);
  const [ring] = calls.list();
  assert.equal(ring.status, 'ringing');
  assert.deepEqual(await inbound('scheduled-ring','agent'), ['hangup']);
  ari.emit('event', { type:'ChannelDestroyed', channel });
  await setImmediate();
  const ended = calls.get(ring.id)!;
  assert.equal(ended.status, 'rejected');
  assert.equal(ended.endReason, 'concurrency_limit');
  assert.ok(ended.endedAt);
  const leg = database().prepare("SELECT state FROM call_legs WHERE call_id=? AND id='initial-ring'").get(ring.id);
  assert.equal(leg?.state, 'no_answer');
  assert.equal(calls.eventLog.filter(e => e.call_id === ring.id && e.type === 'call_ended').length, 1);
} finally {
  calls.activeCount = activeCount;
}
config.inboundSchedule = parse(daily);
assert.deepEqual(await inbound('from-android-gw'), ['scheduled-ring:1005*30*cellular*none']);
assert.equal(calls.calls.size, 0);
config.inboundSchedule = parse({ ...daily, callbackPriority: true });
assert.equal((await inbound('from-android-gw'))[0], 'answer');
expected = false;
config.inboundSchedule = parse({ ...daily, route: 'ring-first', fallback: 'agent', ringSeconds: 12 });
assert.deepEqual(await inbound('from-android-gw'), ['scheduled-ring:1005*12*cellular*agent']);
ari.emit('event', { type: 'StasisEnd', channel });
assert.equal(actions.length, 0);
assert.deepEqual(await inbound('scheduled-ring', 'agent'), ['hangup']);
expected = true;
config.inboundSchedule = parse(daily);
assert.equal((await inbound('scheduled-ring', 'voicemail'))[0], 'answer');
assert.equal([...calls.calls.values()].at(-1)?.rec.voicemail, true);
assert.equal((await inbound('scheduled-ring', 'agent'))[0], 'answer');
assert.equal([...calls.calls.values()].at(-1)?.rec.voicemail, undefined);
expected = false;
config.inboundSchedule = [];
config.unknownCallerAction = 'voicemail';
assert.equal((await inbound('from-android-gw'))[0], 'answer');
assert.equal([...calls.calls.values()].at(-1)?.rec.voicemail, true);
config.voicemailEnabled = false;
assert.deepEqual(await inbound('from-android-gw'), ['hangup']);
config.unknownCallerAction = 'agent';
assert.equal((await inbound('from-android-gw'))[0], 'answer');
assert.equal([...calls.calls.values()].at(-1)?.rec.voicemail, undefined);
config.unknownCallerAction = 'voicemail';
config.inboundSchedule = parse({ ...daily, route:'ring-first', fallback:'agent' });
assert.deepEqual(await inbound('from-android-gw'), ['scheduled-ring:1005*30*cellular*agent']);
assert.deepEqual(await inbound('scheduled-ring','agent'), ['hangup']);
// An internal voicemail call skips normal routing, ringing and expected-call matching.
config.voicemailExtension = '3199';
config.voicemailMode = 'unavailable';
config.voicemailRingSeconds = 20;
expected = true;
async function dialMailbox(context:string, exten='3199') {
  ari.emit('event', {type:'StasisStart',channel:{...channel,dialplan:{context,exten}},args:['voicemail']});
  await setImmediate();
  return actions.splice(0);
}
assert.deepEqual(await dialMailbox('from-internal'),['hangup']); // disabled
config.voicemailEnabled = true;
assert.deepEqual(await dialMailbox('from-android-gw'),['hangup']);
assert.deepEqual(await dialMailbox('from-internal','3198'),['hangup']);
assert.equal((await dialMailbox('from-owner'))[0],'answer');
const message = [...calls.calls.values()].at(-1)!;
assert.equal(message.rec.voicemail,true);
assert.equal(message.rec.destination,'3199');
assert.equal(message.expectedCallback,false);
const defaultLine = config.gateways.lines[0];
assert.equal(screeningFor(config,{...defaultLine,screening:'agent'}).unknownAction,'agent');
assert.equal(screeningFor(config,{...defaultLine,screening:'shared'}).unknownAction,'voicemail');
assert.equal(screeningFor(config,{...defaultLine,screening:'busy'}).screening,true);
saveSetting('INBOUND_SCHEDULE', JSON.stringify({schedules,rules:[first,{...outside,priority:15}]}));
const recordedRules = database().prepare('SELECT id,schedule_match,priority FROM incoming_rules ORDER BY id').all();
assert.deepEqual(recordedRules.map(row=>[row.id,row.schedule_match,row.priority]),[
  ['android/week','inside',0],['android/week/outside','outside',15],
]);
await calls.shutdown();
closeStore();
console.log('PASS schedules, DST, callback priority and screened fallbacks');
