// Offline regression checks for media backpressure and MCP state.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WebSocket } from 'ws';
import type { Ari } from '../src/ari.ts';
import { languagePolicy } from '../src/languages.ts';

const languages = languagePolicy({
  VOICE_LANGUAGE_POLICY: 'allowlist', VOICE_LANGUAGES: 'es, en', INBOUND_VOICE_LANGUAGE: 'es',
});
assert.deepEqual(languages.defaults, { inbound: 'es', outbound: 'en' });
assert.equal(languages.check('es-mx'), 'es-MX');
assert.throws(() => languages.check('fr'));
assert.throws(() => languages.check('unknown'));
assert.throws(() => languagePolicy({ VOICE_LANGUAGE_POLICY: 'allowlist' }));
assert.throws(() => languagePolicy({ VOICE_LANGUAGE_POLICY: 'blocklist', VOICE_LANGUAGES: 'en' }));
assert.equal(languagePolicy({}).check('ja'), 'ja');
assert.match(languages.instructions('es'), /Default to Spanish.*\nSpeak only these languages/);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-runtime-'));
process.env.DATA_DIR = dir;
process.env.MAX_CONTEXT_PACK_CHARS = '10';
const { MediaConn } = await import('../src/media.ts');
const frames: (Buffer | string)[] = [];
const socket = Object.assign(new EventEmitter(), {
  readyState: 1, send: (frame: Buffer | string) => frames.push(frame),
});
const media = new MediaConn(socket as unknown as WebSocket, 'mock');
const control = (event: string) => socket.emit('message', JSON.stringify({ event }), false);
control('MEDIA_XOFF');
media.command('START_MEDIA_BUFFERING');
media.sendAudio(Buffer.from([1]));
media.command('STOP_MEDIA_BUFFERING');
assert.equal(frames.length, 0);
control('MEDIA_XON');
assert.deepEqual(frames, [
  JSON.stringify({ command: 'START_MEDIA_BUFFERING' }), Buffer.from([1]),
  JSON.stringify({ command: 'STOP_MEDIA_BUFFERING' }),
]);
frames.length = 0;
control('MEDIA_XOFF');
media.sendAudio(Buffer.from([2]));
media.command('STOP_MEDIA_BUFFERING');
media.flush();
control('MEDIA_XON');
assert.deepEqual(frames, [JSON.stringify({ command: 'FLUSH_MEDIA' })]);

try {
  const { CallManager } = await import('../src/calls.ts');
  const calls = new CallManager(new EventEmitter() as Ari);
  calls.setDefaultContext({ profile: 'original' });
  assert.throws(() => calls.setDefaultContext({ profile: 'too much', append: true }));
  assert.equal(calls.defaults.profile, 'original');
  fs.mkdirSync(path.join(dir, 'calls'), { recursive: true });
  assert.equal(calls.get('../default-context'), undefined);
  const opts = { wake: 'any' as const, timeoutMs: 1000 };
  const reset = await calls.waitForEvents({ ...opts, sinceSeq: 20 });
  assert.ok(reset.cursor_reset && !reset.timed_out);
  const controller = new AbortController();
  const wait = calls.waitForEvents({ ...opts, signal: controller.signal });
  assert.equal(calls.listenerCount('event'), 1);
  controller.abort();
  await wait;
  assert.equal(calls.listenerCount('event'), 0);

  const { config } = await import('../src/config.ts');
  const { maintenanceLocked } = await import('../src/maintenance.ts');
  const marker = path.join(dir, '.update-maintenance');
  config.voicemailMode = 'unavailable';
  let releaseRoute!: () => void;
  const continued = new Promise<void>(resolve => { releaseRoute = resolve; });
  const routes: string[] = [];
  const ari = Object.assign(new EventEmitter(), {
    connected: true,
    continueInDialplan: async () => { routes.push('routed'); await continued; },
    hangup: async (_id: string, reason: string) => { routes.push(reason); },
  });
  const manager = new CallManager(ari as unknown as Ari);
  const inbound = { type: 'StasisStart', args: ['inbound', '1001', 'internal'],
    channel: { id: 'test', caller: { number: '1001' }, dialplan: { context: 'from-internal' } } };
  assert(manager.idleForUpdate());
  ari.emit('event', inbound);
  assert(!manager.idleForUpdate());
  fs.writeFileSync(marker, '', { mode: 0o600 });
  assert(maintenanceLocked());
  await assert.rejects(manager.makeCall({ destination: '1001', objective: 'test', confirm: true }), /paused for an update/);
  ari.emit('event', inbound);
  assert.deepEqual(routes, ['routed', 'busy']);
  releaseRoute();
  await new Promise(resolve => setImmediate(resolve));
  assert(manager.idleForUpdate());
  fs.unlinkSync(marker);
  assert(!maintenanceLocked());
  await manager.shutdown();
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log('PASS media buffering, context validation, MCP event cleanup and maintenance admission');
