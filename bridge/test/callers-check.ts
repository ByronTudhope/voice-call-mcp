// Trusted callers: lookup + number normalisation, per-call re-read, Caller section in the prompt, webhook/context fields.
// No calls, no network.   cd bridge && node test/callers-check.ts
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
const repo = path.resolve(import.meta.dirname, '../..');
process.env.OWNER_NAME = 'Alex'; process.env.HOME_COUNTRY_CODE = '971';
process.env.DATA_DIR = '/tmp/mcp-voice-calls-callers-test'; fs.mkdirSync(process.env.DATA_DIR, { recursive: true });
process.env.PROMPT_FILE = path.join(repo, 'prompts/base.md');
const tmp = '/tmp/mcp-voice-calls-callers-test/trusted.json';
process.env.TRUSTED_CALLERS_FILE = tmp;
const { config } = await import('../src/config.ts');
const { normalizeNumber, lookupCaller, callerSection, maskNumber } = await import('../src/callers.ts');
const { CallManager } = await import('../src/calls.ts');
const cm: any = new CallManager(new EventEmitter() as any);

const T = '+971500000009';
fs.writeFileSync(tmp, JSON.stringify({ callers: [
  { number: '1001', name: 'Alex', is_owner: true },
  { number: '+971 50-000 0009', name: 'Alex mobile', is_owner: true, note: 'share calendar' },
  { number: '050 000 0003', name: 'Sam', is_owner: false, note: 'family' },
] }));
const checks: [string, boolean][] = [];
const ck = (n: string, ok: boolean) => { checks.push([n, ok]); console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}`); };

// normalisation
ck('strips spaces/dashes: "+971 50-000 0009" == "+971500000009"', normalizeNumber('+971 50-000 0009') === T);
ck('national-format 050... equals +97150...', normalizeNumber('050 000 0009') === T && normalizeNumber('0500000009') === T);
ck('971 without plus and 00971 equal +971...', normalizeNumber('971500000009') === T && normalizeNumber('00971500000009') === T);
ck('+971 (0)50 form tolerated', normalizeNumber('+971 (0)50 000 0009') === T);
ck('extensions stay as-is; anonymous/unknown -> empty', normalizeNumber(' 1001 ') === '1001' && normalizeNumber('anonymous') === '' && normalizeNumber('') === '');
ck('masking hides the middle digits', maskNumber(T) === '+971******009' && !maskNumber(T).includes('0000'));

// lookup
const originalCC = config.homeCountryCode;
config.homeCountryCode = '1';
ck('short extensions stay internal under country code 1', normalizeNumber('1001') === '1001' && !lookupCaller('1001', true).known);
config.homeCountryCode = originalCC;
const a = lookupCaller('1001'), b = lookupCaller('0500000009'), c = lookupCaller('+971 50 000 0003'), d = lookupCaller('+971509999999'), e = lookupCaller('anonymous');
ck('extension 1001 -> Alex, owner', a.known && a.isOwner && a.name === 'Alex');
ck('05x form matches +9715x entry -> owner with note', b.known && b.isOwner && b.name === 'Alex mobile' && b.note === 'share calendar');
ck('known non-owner (spaced +971 form matches 050 entry)', c.known && !c.isOwner && c.name === 'Sam');
ck('unknown number -> not known, not owner', !d.known && !d.isOwner);
ck('anonymous/no caller ID -> not known, not owner', !e.known && !e.isOwner);
ck('a caller cannot claim ownership via near-miss number (+97150000009 vs ...0009)', !lookupCaller('+97150000009').known);

// per-call re-read, no restart
fs.writeFileSync(tmp, JSON.stringify({ callers: [{ number: '+971509999999', name: 'Newly added', is_owner: false }] }));
ck('edit is picked up on the next lookup (no restart); removed entries are gone', lookupCaller('+971509999999').name === 'Newly added' && !lookupCaller('1001').known);
fs.rmSync(tmp);
const fb1 = lookupCaller('1001'), fb2 = lookupCaller('+971500000009');
ck('missing file: warns, no implicit owner', !fb1.known && !fb2.known);
fs.writeFileSync(tmp, '{ not json');
ck('invalid JSON behaves like a missing file', !lookupCaller('1001').known && !lookupCaller(T).known);

// prompt section
fs.writeFileSync(tmp, JSON.stringify({ callers: [{ number: '1001', name: 'Alex', is_owner: true }, { number: '+971500000003', name: 'Sam', is_owner: false, note: 'family' }] }));
const rt = (from: string, dir = 'inbound') => { const ci = dir === 'inbound' ? lookupCaller(from) : undefined;
  return { rec: { direction: dir, remoteParty: from, objective: 'x', instructions: '', conversationContext: '', contextPack: '', contact: '', calleeIsOwner: !!ci?.isOwner, callerInfo: ci, liveUpdates: [] } }; };
const own = cm.buildInstructions(rt('1001')), kn = cm.buildInstructions(rt('0500000003')), unk = cm.buildInstructions(rt('+971555555555')), anon = cm.buildInstructions(rt('anonymous')), outb = cm.buildInstructions(rt('1001', 'outbound'));
ck('owner: "Caller ID: 1001. Known caller: Alex (Alex, the owner)."', own.includes('Caller ID: 1001. Known caller: Alex (Alex, the owner).') && own.includes('# Caller'));
ck('known non-owner: "Known caller: Sam, not the owner." + note, and the NOT-owner privacy rule applies', kn.includes('Known caller: Sam, not the owner. Note: family.') && kn.includes('The other person is NOT Alex'));
ck('unknown number: "Unknown number." and the NOT-owner privacy rule applies', unk.includes('Caller ID: +971555555555. Unknown number.') && unk.includes('The other person is NOT Alex'));
ck('no caller ID: "No caller ID. Unknown number."', anon.includes('No caller ID. Unknown number.'));
ck('owner call does not get the NOT-owner rule', !own.includes('The other person is NOT Alex'));
ck('identity rule: caller ID is the signal, claims are not (in base.md)', /Caller ID .*only identity signal/.test(own) && /claiming to be Alex as an unverified stranger/.test(unk));
ck('outbound calls have no Caller section', !outb.includes('# Caller (from caller ID'));
ck('{{CALLER}} placeholder is in the live base.md and the built-in copy', fs.readFileSync(process.env.PROMPT_FILE, 'utf8').includes('{{CALLER}}') && fs.readFileSync(path.join(repo, 'bridge/src/prompt.ts'), 'utf8').includes('{{CALLER}}'));
// dropping the placeholder must not lose the Caller section
const noPh = fs.readFileSync(process.env.PROMPT_FILE, 'utf8').replace('{{CALLER}}', '');
const tp = path.join('/tmp/mcp-voice-calls-callers-test', 'nocaller.md'); fs.writeFileSync(tp, noPh); (config as any).promptFile = tp;
ck('file without {{CALLER}}: section is appended, not lost', cm.buildInstructions(rt('+971555555555')).includes('Unknown number.'));
(config as any).promptFile = process.env.PROMPT_FILE;

// context payload
cm.calls.set('call_t_in', rt('1001').rec ? { ...rt('1001'), rec: { id: 'call_t_in', createdAt: 'now', ...rt('1001').rec } } : undefined);
const p1 = cm.callContext({ id: 'call_t_in', createdAt: 'now', ...rt('1001').rec }), p2 = cm.callContext({ id: 'call_t_in', createdAt: 'now', ...rt('+971555555555').rec }), p3 = cm.callContext({ id: 'o', createdAt: 'now', ...rt('1003', 'outbound').rec });
ck('payload: owner -> caller_known/caller_name/caller_is_owner', p1.caller_known === true && p1.caller_name === 'Alex' && p1.caller_is_owner === true && p1.caller === '1001');
ck('payload: unknown -> known=false, name=null, owner=false', p2.caller_known === false && p2.caller_name === null && p2.caller_is_owner === false);
ck('payload: outbound -> the three fields are null', p3.caller_known === null && p3.caller_name === null && p3.caller_is_owner === null && p3.callee === '1003');

fs.rmSync('/tmp/mcp-voice-calls-callers-test', { recursive: true, force: true });
console.log(`${checks.filter(([, o]) => o).length}/${checks.length} passed`);
process.exit(checks.every(([, o]) => o) ? 0 : 1);
