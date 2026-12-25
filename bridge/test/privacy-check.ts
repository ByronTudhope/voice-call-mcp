// Quick check of the privacy rules in the generated system prompt (no calls, no network).
process.env.OWNER_NAME = 'Alex'; process.env.AGENT_NAME = 'Ava';
process.env.DATA_DIR = '/tmp/mcp-voice-calls-privacy-test';
import fs from 'node:fs'; fs.mkdirSync('/tmp/mcp-voice-calls-privacy-test', { recursive: true });
import { EventEmitter } from 'node:events';
const { CallManager } = await import('../src/calls.ts');
const cm: any = new CallManager(new EventEmitter() as any);
const mk = (owner: boolean, dir = 'outbound') => cm.buildInstructions({ rec: { direction: dir, remoteParty: '1001', objective: 'Ask for the balance', instructions: '', conversationContext: '', contextPack: 'PACK-SECRET', contact: 'Phone: 123-CONTACT', calleeIsOwner: owner, liveUpdates: [] } });
cm.defaults.profile = 'PRIVATE-PROFILE';
const non = mk(false), own = mk(true);
const checks: [string, boolean][] = [
  ['profile restricted to explicit owner outbound calls', own.includes('PRIVATE-PROFILE') && !non.includes('PRIVATE-PROFILE') && !mk(true, 'inbound').includes('PRIVATE-PROFILE')],
  ['privacy section present (non-owner)', non.includes('# Privacy') && non.includes('PRIVATE reference') && non.includes('never recite') || non.includes('Never recite')],
  ['non-owner rule present when callee_is_owner=false', non.includes('The other person is NOT Alex') && non.includes('Politely decline')],
  ['non-owner rule absent when callee_is_owner=true, privacy still on', !own.includes('The other person is NOT') && own.includes('# Privacy') && own.includes('only what they ask for')],
  ['context pack labelled private', non.includes('Context pack (PRIVATE reference')],
  ['opening: only "Hi, it is Ava", no "Alex assistant" unless asked', non.includes('Introduce yourself as just "Ava"') && non.includes("Do NOT say \"Alex's assistant\"") && non.includes('unless they ask who you are or who you')],
  ['first name only; surname/email/phone only when explicitly asked, one at a time', non.includes('first name only') && non.includes('ONLY when they explicitly ask for it') && non.includes('one item at a time')],
  ['approved contact section present and usable without ask_operator', non.includes('# Approved contact details') && non.includes('123-CONTACT') && non.includes('no ask_operator needed')],
  ['privacy rules from a5cf8c2 intact', non.includes('# Privacy') && non.includes('PRIVATE reference') && non.includes('The other person is NOT Alex')],
  ['relay answers verbatim rule', cm.constructor.toString().includes('exactly as given')],
];
for (const [n, ok] of checks) console.log(`${ok ? 'PASS' : 'FAIL'}  ${n}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
