import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { operatorMenuKey } from '../src/answer-detector.ts';
import { silence, tone } from '../src/audio.ts';
import type { Ari } from '../src/ari.ts';
import type { MediaConn } from '../src/media.ts';
import { testDataDir } from './test-data.ts';

process.env.DATA_DIR = testDataDir();
process.env.HANDOFF_TARGET = '1006';
process.env.GROK_MODE = 'mock';
process.env.LIVE_LISTEN_ENABLED = 'true';
process.env.DISCLOSURE_GREETING = 'true';
process.env.CALL_WEBHOOK_URL = '';
process.env.ALLOWED_EXTENSIONS = '1001';
delete process.env.HANDOFF_ALLOWED_MODES;

const { config } = await import('../src/config.ts');
const { CallManager } = await import('../src/calls.ts');
const { GrokSession } = await import('../src/grok.ts');
const realConnect = GrokSession.prototype.connect;
const voiceSessions: { voice: InstanceType<typeof GrokSession>; sent: Record<string, any>[] }[] = [];
GrokSession.prototype.connect = async function () {
  const sent: Record<string, any>[] = [];
  Object.defineProperty(this, 'open', { value: true });
  this.send = event => { sent.push(event); };
  this.appendAudio = () => {};
  voiceSessions.push({ voice: this, sent });
};

const tick = () => new Promise<void>(resolve => setImmediate(resolve));
const menu = 'Press 1 for billing. To speak to a live person, press 0.';
assert.equal(operatorMenuKey(menu), '0');
assert.equal(operatorMenuKey('Press 1 for an operator or press 2 for customer service.'), undefined);
assert.equal(operatorMenuKey('Do not press one for an operator.'), undefined);
assert.equal(operatorMenuKey('Press 25 to speak to an operator.'), undefined);
assert.equal(operatorMenuKey('For English, press one. For Spanish, press two.', 'English'), '1');
assert.equal(operatorMenuKey('Press 2 for reservations. Press 3 for billing.', 'reservations'), '2');
assert.equal(operatorMenuKey('Press 1 for sales.', 'billing'), undefined);
assert.equal(operatorMenuKey('Press 1 for sales.', '.*'), undefined);

class FakeAri extends EventEmitter {
  connected = true;
  events: string[] = [];
  originated: string[] = [];
  async originate({ endpoint }: { endpoint: string }) { this.originated.push(endpoint); }
  async sendDtmf(_id: string, key: string) { this.events.push(`key ${key}`); }
  async hangup(id: string) { this.events.push(`hangup ${id}`); }
  async createBridge(id: string) { this.events.push(`bridge ${id}`); return { id }; }
  async addToBridge(id: string, channel: string) { this.events.push(`add ${id} ${channel}`); }
  async removeFromBridge(id: string, channel: string) { this.events.push(`remove ${id} ${channel}`); }
  async destroyBridge() {}
  async externalMediaWs() {}
  async mute(id: string) { this.events.push(`mute ${id}`); }
  async req(method: string, path: string) { this.events.push(method + ' ' + path); }
}

async function setup(mode: 'warm' | 'cold' | undefined, callback = false, maxDurationSec?: number) {
  const before = voiceSessions.length;
  const ari = new FakeAri();
  const manager = new CallManager(ari as unknown as Ari);
  const rec = await manager.makeCall({
    destination: '1001', objective: 'Synthetic service request', confirm: true, handoffOnHuman: mode, maxDurationSec,
    callback: callback ? { purpose: 'service request', permitted_actions: ['confirm'], constraints: 'No charges' } : undefined,
    ...(callback && { outboundVoicemail: { name: 'Synthetic', reason: 'Please call back', callbackNumber: '+447700900004' } }),
  });
  ari.emit('event', { type: 'StasisStart', args: ['outbound', rec.id], channel: { id: `out-${rec.id}` } });
  await tick();
  const audio: Buffer[] = [];
  const media = Object.assign(new EventEmitter(), { callId: rec.id, command() {}, close() {}, flush() {},
    sendAudio(buf: Buffer) { audio.push(buf); } });
  manager.attachMedia(media as unknown as MediaConn);
  media.emit('start');
  await tick();
  const primary = voiceSessions[before];
  assert(primary);
  const transcript = (text: string) => primary.voice.emit('event', {
    type: 'conversation.item.input_audio_transcription.completed', transcript: text,
  });
  const hello = async () => {
    media.emit('audio', silence(200));
    transcript('Hello?');
    await sleep(420);
  };
  const owner = () => manager.calls.get(rec.id)?.handoff?.ownerChannelId;
  const answer = () => ari.emit('event', { type: 'StasisStart', args: ['handoff', rec.id], channel: { id: owner() } });
  const next = () => voiceSessions[before + 1];
  return { rec, manager, ari, media, audio, primary, transcript, hello, owner, answer, next };
}

try {
  {
    const ari = new FakeAri();
    const calls = new CallManager(ari as unknown as Ari);
    const allowed = config.handoffAllowedModes;
    config.handoffAllowedModes = ['cold'];
    await assert.rejects(calls.makeCall({ destination: '1001', objective: 'test', confirm: true, handoffOnHuman: 'warm' }), /HANDOFF_ALLOWED_MODES/);
    config.handoffAllowedModes = [];
    await assert.rejects(calls.makeCall({ destination: '1001', objective: 'test', confirm: true, handoffOnHuman: 'cold' }), /HANDOFF_ALLOWED_MODES/);
    config.handoffAllowedModes = allowed;
    assert.equal(ari.originated.length, 0);
    await calls.shutdown();
  }
  {
    const f = await setup(undefined);
    assert.equal(f.ari.originated.length, 1, 'enabled listening never rings automatically');
    assert(f.primary.sent.some(event => event.item?.type === 'force_message'));
    await f.manager.shutdown();
  }
  for (const mode of ['warm', 'cold'] as const) {
    const f = await setup(mode);
    assert.equal(f.ari.originated.length, 1, 'SIP answer cannot ring the owner');
    f.primary.voice.emit('event', { type: 'response.output_audio.delta', delta: tone(800, 200).toString('base64') });
    assert.equal(f.audio.length, 0, 'screening cannot speak to a recording');
    for (const text of [menu, menu, 'To reach customer service, press 2.', 'Press three for reception.', 'Press 4 to speak with an operator.']) {
      f.transcript(text);
      await tick();
    }
    assert.deepEqual(f.ari.events.filter(event => event.startsWith('key ')), ['key 0', 'key 2', 'key 3']);
    f.transcript('All our agents are busy. Please remain on the line.');
    assert.equal(f.ari.originated.length, 1);
    await f.hello();
    assert.equal(f.ari.originated.length, 2);
    assert.equal(f.manager.get(f.rec.id)?.handoff?.state, 'ringing');
    assert(f.ari.events.includes(`POST /channels/out-${f.rec.id}/play/ring-out-${f.rec.id}`));
    assert(!f.ari.events.some(event => event.includes('-hold')), 'the classifier can still hear the caller while the owner rings');
    f.answer();
    await tick();
    if (mode === 'warm') {
      assert.equal(f.manager.get(f.rec.id)?.handoff?.state, 'briefing');
      assert(f.ari.events.indexOf(`remove ${f.rec.id} out-${f.rec.id}`) < f.ari.events.indexOf(`add ${f.rec.id} ${f.owner()}`));
      const voice = f.next();
      assert(voice.sent.some(event => event.item?.content?.[0]?.text?.includes('speaking privately')));
      assert(!voice.sent.some(event => event.item?.type === 'force_message'), 'the saved or disclosure greeting is not used for the private brief');
      voice.voice.emit('event', { type: 'response.created' });
      voice.voice.emit('event', { type: 'response.output_audio.delta', item_id: 'brief', delta: tone(800, 200).toString('base64') });
      voice.voice.emit('event', { type: 'response.done' });
      f.media.emit('control', { event: 'MEDIA_BUFFERING_COMPLETED', correlation_id: 'brief' });
      await sleep(460);
    }
    assert.equal(f.manager.get(f.rec.id)?.handoff?.state, 'connected');
    assert.equal(f.rec.outcome, 'handed_off');
    await f.manager.shutdown();
  }
  {
    const f = await setup('cold');
    await f.hello();
    assert.equal(f.ari.originated.length, 2);
    f.transcript('Please leave a message after the tone.');
    await tick();
    assert.equal(f.manager.get(f.rec.id)?.handoff?.state, 'cancelled');
    assert(f.ari.events.includes(`DELETE /playbacks/ring-out-${f.rec.id}`));
    assert.equal(f.rec.outcome, 'voicemail');
    assert(f.ari.events.includes(`hangup ${f.owner()}`));
    f.answer(); // A late owner answer cannot join after cancellation.
    await tick();
    assert(!f.ari.events.includes(`add ${f.rec.id} ${f.owner()}`));
    assert.equal(f.ari.originated.length, 2);
    await f.manager.shutdown();
  }
  {
    const f = await setup('cold', true);
    const originalFetch = globalThis.fetch;
    const notices: Record<string, any>[] = [];
    globalThis.fetch = async (_url, request) => {
      notices.push(JSON.parse(String(request?.body)));
      return new Response('', { status: 200 });
    };
    config.callWebhookUrl = 'http://fixture.invalid';
    try {
      await f.hello();
      f.ari.emit('event', { type: 'ChannelDestroyed', cause: 19, channel: { id: f.owner() } });
      await tick();
      assert.equal(f.manager.get(f.rec.id)?.handoff?.state, 'failed');
      const voice = f.next();
      assert(voice.sent.some(event => event.item?.content?.[0]?.text?.includes('Ask them to call us back at plus 4 4')));
      voice.voice.emit('event', { type: 'response.done' });
      for (const id of ['first', 'repeated']) {
        voice.voice.emit('event', { type: 'response.function_call_arguments.done', name: 'take_message', call_id: id,
          arguments: '{"from":"Synthetic caller","message":"Will call back later"}' });
        voice.voice.emit('event', { type: 'response.done' });
        await tick();
      }
      await f.manager.shutdown();
      const missed = notices.filter(event => event.type === 'handoff_unanswered');
      assert.equal(missed.length, 1);
      assert.equal(missed[0].callback_task_id, f.rec.id);
      assert.equal(missed[0].message.message, 'Will call back later');
      assert.equal(f.rec.outcome, 'handoff_unanswered');
      assert.equal(f.ari.originated.length, 2);
    } finally {
      config.callWebhookUrl = '';
      globalThis.fetch = originalFetch;
    }
  }

  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const previous = config.maxCallSeconds;
    try {
      config.maxCallSeconds = 0;
      for (const mode of [undefined, 'warm'] as const) {
        const f = await setup(mode, false, 0);
        assert.equal(f.rec.maxDurationSec, 0);
        mock.timers.tick(3_600_000);
        assert.equal(f.rec.status, 'answered');
        assert.equal(f.rec.endReason, undefined);
        assert.equal(f.ari.originated.length, 1);
        await f.manager.shutdown();
      }
      config.maxCallSeconds = 120;
      const capped = await setup(undefined, false, 0);
      assert.equal(capped.rec.maxDurationSec, 120);
      await capped.manager.shutdown();
      const short = await setup(undefined, false, 8);
      assert.equal(short.rec.maxDurationSec, 8);
      mock.timers.tick(8_000);
      assert.equal(short.rec.endReason, 'max_duration');
      await short.manager.shutdown();
    } finally {
      config.maxCallSeconds = previous;
    }
    for (const text of ['', 'Your call is important. Please wait.', 'This mailbox is full.']) {
      const f = await setup('warm');
      if (text) f.transcript(text);
      mock.timers.tick(60_000);
      if (!text.includes('mailbox')) assert.equal(f.rec.outcome, undefined);
      mock.timers.tick((f.rec.maxDurationSec - 60) * 1000);
      assert.equal(f.ari.originated.length, 1);
      assert.equal(f.rec.outcome, text.includes('mailbox') ? 'voicemail' : 'no_human_answer');
      await f.manager.shutdown();
    }
  } finally {
    mock.timers.reset();
  }
} finally {
  GrokSession.prototype.connect = realConnect;
}

console.log('PASS bounded menu navigation, queue and mailbox screening, warm and cold handoffs, cancellation and one callback summary');
