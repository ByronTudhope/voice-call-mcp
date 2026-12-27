import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mock } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { AnswerDetector } from '../src/answer-detector.ts';
import { encode, silence, tone } from '../src/audio.ts';
import type { Ari } from '../src/ari.ts';
import type { MediaConn } from '../src/media.ts';
import { testDataDir } from './test-data.ts';

process.env.DATA_DIR = testDataDir();
process.env.HANDOFF_TARGET = '1006';
process.env.GROK_MODE = 'mock';
process.env.CALL_WEBHOOK_URL = '';
process.env.LIVE_LISTEN_ENABLED = 'true';
process.env.DISCLOSURE_GREETING = 'true';
process.env.ALLOWED_EXTENSIONS = '1001';
process.env.HANDOFF_DEFAULT_MODE = 'warm';
process.env.MCP_ANDROID_CALLBACK_NUMBER = '+447700900002';
process.env.MCP_LANDLINE_CALLBACK_NUMBER = '+447700900003';

const { config } = await import('../src/config.ts');
const { CallManager } = await import('../src/calls.ts');
const { GrokSession } = await import('../src/grok.ts');
const { approveOutboundMessage } = await import('../src/outbound-voicemail.ts');

const message = { name: 'Synthetic Owner', reason: 'Please return my call about the appointment' };
const voicemail = 'Please leave a message after the tone.';
const cue = Buffer.concat([tone(977, 240), silence(200)]);
const quiet = silence(200);
const tick = () => new Promise<void>(resolve => setImmediate(resolve));

{
  const detector = new AnswerDetector();
  for (let i = 0; i < cue.length; i += 217) detector.observeAudio(cue.subarray(i, i + 217));
  assert.equal(detector.recordingReady, false, 'a narrow tone alone is ambiguous');
  assert.equal(detector.observeTranscript(voicemail), 'voicemail');
  assert.equal(detector.recordingReady, true, 'a late transcript can corroborate the recording cue');
  detector.observeAudio(encode(Array.from({ length: 960 }, (_, i) => Math.sin(i * 0.157) * 4000 + Math.sin(i * 0.78) * 2000)));
  assert.equal(detector.recordingReady, false);
  assert.equal(detector.remoteActive, true);
}
{
  const detector = new AnswerDetector();
  detector.observeTranscript(voicemail);
  const dtmf = encode(Array.from({ length: 1920 }, (_, i) =>
    4000 * Math.sin(i * 2 * Math.PI * 770 / 8000) + 8000 * Math.sin(i * 2 * Math.PI * 1336 / 8000)));
  detector.observeAudio(Buffer.concat([dtmf, quiet]));
  assert.equal(detector.recordingReady, false, 'two-frequency keypad audio is not a recording cue');
  detector.observeAudio(Buffer.concat([tone(1100, 1200), quiet]));
  assert.equal(detector.recordingReady, false, 'a steady line tone is not a recording cue');
  assert.equal(detector.observeTranscript('This mailbox is full.'), 'mailbox_full');
}
{
  const detector = new AnswerDetector();
  assert.equal(detector.observeTranscript('Press one to make a booking.'), 'menu');
  assert.equal(detector.observeModel('human'), 'menu');
  assert.equal(detector.observeTranscript('All our agents are busy.'), 'queue');
  assert.equal(detector.observeModel('human'), 'queue');
  detector.speechStarted();
  detector.observeTranscript('Bonjour, comment puis-je vous aider ?');
  assert.equal(detector.observeModel('human'), 'human', 'a new turn after a queue may be in another language');
  assert.equal(detector.observeTranscript('Hello?'), 'human');
  assert.equal(detector.observeTranscript('Long ambiguous message with no clear intent.'), 'unknown');
  detector.speechStarted();
  assert.equal(detector.observeModel('voicemail'), 'unknown', 'model output waits for a transcript');
  assert.equal(detector.observeTranscript('Veuillez enregistrer votre nom.'), 'voicemail');
  assert.equal(detector.recordingReady, false, 'model classification never certifies a recording cue');
}
assert.equal(approveOutboundMessage(message, 'android').callbackNumber, '+447700900002');
assert.equal(approveOutboundMessage(message, 'landline').callbackNumber, '+447700900003');
assert.equal(approveOutboundMessage({ ...message, callbackNumber: '+44 7700 900004' }, 'landline').callbackNumber, '+447700900004');

type VoiceEvent = { type: string; item?: { type: string; content: { text: string }[] }; session?: { instructions: string; tools: { name: string }[] } };
const voices: { voice: InstanceType<typeof GrokSession>; sent: VoiceEvent[] }[] = [];
const realConnect = GrokSession.prototype.connect;
GrokSession.prototype.connect = async function () {
  const sent: VoiceEvent[] = [];
  Object.defineProperty(this, 'open', { value: true });
  this.send = event => { sent.push(event as VoiceEvent); };
  this.appendAudio = () => {};
  voices.push({ voice: this, sent });
};

class FakeAri extends EventEmitter {
  connected = true;
  originated: string[] = [];
  originate({ endpoint }: { endpoint: string }) { this.originated.push(endpoint); return Promise.resolve(); }
  hangup() { return Promise.resolve(); }
  createBridge(id: string) { return Promise.resolve({ id }); }
  addToBridge() { return Promise.resolve(); }
  destroyBridge() { return Promise.resolve(); }
  externalMediaWs() { return Promise.resolve(); }
}

async function setup(callbackTask = true, number: string | null = '+447700900004') {
  const before = voices.length;
  const ari = new FakeAri();
  const calls = new CallManager(ari as unknown as Ari);
  const rec = await calls.makeCall({ destination: '1001', objective: 'PRIVATE-OBJECTIVE', confirm: true,
    // Each case leaves its own open callback in the shared test database.
    callback: callbackTask ? { purpose: 'appointment ' + before, constraints: 'PRIVATE-LIMITS', permitted_actions: ['confirm'] } : undefined,
    contextPack: 'PRIVATE-PACK', outboundVoicemail: { ...message, callbackNumber: number ?? undefined } });
  ari.emit('event', { type: 'StasisStart', args: ['outbound', rec.id], channel: { id: `out-${rec.id}` } });
  await tick();
  const audio: Buffer[] = [];
  let flushed = 0;
  const media = Object.assign(new EventEmitter(), { callId: rec.id, command() {}, close() {},
    sendAudio(buf: Buffer) { audio.push(buf); }, flush() { flushed++; } });
  calls.attachMedia(media as unknown as MediaConn);
  media.emit('start');
  await tick();
  assert.equal(voices.length, before + 1);
  const classifier = voices[before];
  const transcript = (text: string) => classifier.voice.emit('event', { type: 'conversation.item.input_audio_transcription.completed', transcript: text });
  assert.equal(classifier.sent[0].session?.tools[0].name, 'classify_answer');
  assert(!JSON.stringify(classifier.sent).includes('PRIVATE-'));
  assert.equal(ari.originated.length, 1, 'only the destination rings while screening');
  return { rec, calls, media, audio, ari, transcript, classifier, flushed: () => flushed, speaker: () => voices[before + 1] };
}

const force = (voice: (typeof voices)[number]) => voice.sent.filter(e => e.item?.type === 'force_message');

try {
  {
    const f = await setup();
    f.classifier.voice.emit('event', { type: 'response.output_audio.delta', delta: cue.toString('base64') });
    assert.equal(f.audio.length, 0, 'classifier audio is never played');
    await assert.rejects(f.calls.handoff(f.rec.id, { mode: 'cold' }), /outbound answer/);
    await assert.rejects(f.calls.say(f.rec.id, 'private operator words'), /outbound answer/);
    f.transcript(voicemail);
    f.media.emit('audio', cue);
    await tick();
    const speaker = f.speaker();
    assert.equal(force(speaker).length, 1);
    const text = force(speaker)[0].item!.content[0].text;
    assert(text.includes(message.name) && text.includes(message.reason) && text.includes('4 4 7 7 0 0 9 0 0 0 0 4'));
    assert(!JSON.stringify(speaker.sent).includes('PRIVATE-'));
    assert.equal(f.rec.outboundVoicemail?.state, 'attempted');
    speaker.voice.emit('event', { type: 'response.output_audio.delta', delta: tone(1200, 100).toString('base64') });
    speaker.voice.emit('event', { type: 'response.done', response: { status: 'completed' } });
    f.media.emit('control', { event: 'MEDIA_BUFFERING_COMPLETED', correlation_id: 'other' });
    assert.equal(f.rec.outboundVoicemail?.state, 'attempted', 'synthesis alone cannot confirm playback');
    f.media.emit('control', { event: 'MEDIA_BUFFERING_COMPLETED', correlation_id: 'outbound-voicemail' });
    f.media.emit('audio', cue);
    assert.equal(force(speaker).length, 1);
    assert.equal(f.rec.outboundVoicemail?.state, 'played');
    assert.equal(f.calls.result(f.rec.id).callback_task_id, f.rec.id);
    assert.equal(f.rec.outcome, 'voicemail');
    assert.equal(f.ari.originated.length, 1);
    await f.calls.shutdown();
  }
  {
    const f = await setup();
    f.transcript(voicemail);
    f.media.emit('audio', cue);
    await tick();
    const speaker = f.speaker();
    speaker.voice.emit('event', { type: 'response.output_audio.delta', delta: tone(1200, 100).toString('base64') });
    f.media.emit('audio', tone(380, 200));
    assert.deepEqual(f.rec.outboundVoicemail, { state: 'attempted', reason: 'interrupted' });
    assert.equal(f.flushed(), 1);
    assert.equal(force(speaker).length, 1);
    await f.calls.shutdown();
  }
  {
    const f = await setup();
    f.transcript(voicemail);
    f.calls.closeCallback(f.rec.id, 'cancelled');
    f.media.emit('audio', cue);
    await tick();
    assert.equal(f.speaker(), undefined);
    assert.equal(f.rec.outboundVoicemail?.reason, 'callback_task_required');
    await f.calls.shutdown();
  }
  for (const [callbackTask, number, transcript, expected] of [
    [false, '+447700900004', voicemail, 'callback_task_required'],
    [true, null, voicemail, 'no_callback_number'],
    [true, '+447700900004', 'The mailbox is full.', 'mailbox_full'],
  ] as const) {
    const f = await setup(callbackTask, number);
    f.transcript(transcript);
    f.media.emit('audio', cue);
    assert.deepEqual(f.rec.outboundVoicemail, { state: 'skipped', reason: expected });
    assert.equal(f.rec.outcome, 'voicemail');
    assert.equal(f.speaker(), undefined);
    assert.equal(f.ari.originated.length, 1);
    await f.calls.shutdown();
  }
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    for (const [transcript, audio, reason] of [
      [voicemail, quiet, 'no_recording_cue'], ['Unclear announcement', cue, 'answer_uncertain'],
    ] as const) {
      const f = await setup();
      f.transcript(transcript);
      f.media.emit('audio', audio);
      mock.timers.tick(20_000);
      assert.equal(f.speaker(), undefined);
      assert.equal(f.ari.originated.length, 1);
      assert.deepEqual(f.rec.outboundVoicemail, { state: 'skipped', reason });
      await f.calls.shutdown();
    }
  } finally {
    mock.timers.reset();
  }
  {
    const f = await setup();
    f.media.emit('audio', quiet);
    f.transcript('Hello?');
    await sleep(420);
    assert.equal(f.rec.outboundVoicemail?.reason, 'human_answer');
    assert.equal(f.ari.originated.length, 1, 'a human answer does not ring the listening phone');
    assert.equal(await f.calls.listen(f.rec.id, true), 'ringing');
    assert.equal(f.ari.originated.length, 2);
    assert.equal(force(f.speaker())[0]?.item?.content[0].text, config.disclosure);
    await f.calls.shutdown();
  }
} finally {
  GrokSession.prototype.connect = realConnect;
}

console.log('PASS outbound voicemail cues, approval, interruption, playback acknowledgement and human release');
