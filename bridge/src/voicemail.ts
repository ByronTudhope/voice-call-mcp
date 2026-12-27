import { setTimeout as sleep } from 'node:timers/promises';
import type { CallStore } from './call-store.ts';
import type { Runtime } from './call-types.ts';
import { config } from './config.ts';
import { silence, tone } from './audio.ts';
import * as playback from './playback.ts';

const voicemailCue = Buffer.concat([silence(160), tone(1000, 400), silence(40)]);

// A single scripted turn followed by caller transcription. This session never
// enters the conversation handler or dispatches a tool, even on model errors.
export function startVoicemail(rt: Runtime, records: CallStore, hangup: () => void): void {
  const grok = rt.grok!;
  const greeting = [config.disclosureGreeting && config.inboundDisclosure, config.voicemailGreeting].filter(Boolean).join(' ');
  let queuedUntil = 0;
  let idle: NodeJS.Timeout | undefined;
  let fallback: NodeJS.Timeout | undefined;
  const listen = () => {
    if (rt.ended || rt.rec.endReason || rt.voicemailListening) return;
    clearTimeout(fallback);
    rt.voicemailListening = true;
    records.addTranscript(rt, 'event', 'Listening for a voicemail message');
    rt.timers.push(setTimeout(() => {
      if (rt.ended) return;
      rt.rec.endReason ??= 'voicemail_limit';
      hangup();
    }, rt.rec.maxDurationSec * 1000));
  };
  // PCMU is one byte per sample at 8 kHz. Account for both bursts and gaps
  // in the audio stream if Asterisk never acknowledges the playback boundary.
  const queue = (audio: Buffer) => {
    playback.playAudio(rt, audio, 'voicemail');
    queuedUntil = Math.max(queuedUntil, Date.now()) + audio.length / 8;
  };
  const finishGreeting = () => {
    if (rt.ended || rt.rec.endReason || rt.muted) return;
    clearTimeout(idle);
    if (!rt.play.sentBytes) {
      rt.rec.endReason = 'voicemail_greeting_failed';
      hangup();
      return;
    }
    queue(voicemailCue);
    rt.muted = true;
    rt.drainWaiters.push(listen);
    fallback = setTimeout(listen, queuedUntil - Date.now() + 100);
    rt.timers.push(fallback);
    playback.endPlaybackSegment(rt);
  };
  const greetingAudio = (audio: Buffer) => {
    if (!audio.length || rt.ended || rt.rec.endReason || rt.muted) return;
    queue(audio);
    // A provider may stop sending audio without sending an audio.done event.
    if (idle) idle.refresh();
    else {
      idle = setTimeout(finishGreeting, 1200);
      rt.timers.push(idle);
    }
  };
  grok.on('binary_audio', greetingAudio);
  grok.on('event', (ev) => {
    if (rt.voicemailListening && ev.type === 'conversation.item.input_audio_transcription.completed') {
      if (ev.transcript?.trim()) records.addTranscript(rt, 'caller', ev.transcript.trim());
      return;
    }
    if (rt.ended) return;
    if (rt.muted) {
      if (ev.type === 'response.created') grok.send({ type: 'response.cancel' });
      return;
    }
    switch (ev.type) {
      case 'error':
        rt.rec.endReason = 'voicemail_greeting_failed';
        hangup();
        break;
      case 'response.output_audio.delta':
      case 'response.audio.delta':
        if (ev.delta) greetingAudio(Buffer.from(ev.delta, 'base64'));
        break;
      case 'response.output_audio.done':
      case 'response.audio.done':
      case 'response.done':
        finishGreeting();
        break;
    }
  });
  grok.send({ type: 'conversation.item.create', item: { type: 'force_message', role: 'assistant',
    interruptible: false, content: [{ type: 'output_text', text: greeting }] } });
  records.addTranscript(rt, 'assistant', greeting);
}

export async function finishVoicemail(rt: Runtime): Promise<void> {
  if (rt.voicemailListening && rt.grok?.open) {
    // A caller may hang up mid-utterance. Give server VAD a final second of
    // PCMU silence and a bounded window to return the last transcript.
    rt.grok.appendAudio(Buffer.alloc(8000, 0xff));
    await sleep(1500);
  }
  rt.voicemailListening = false;
  const received = rt.rec.transcript.some(e => e.role === 'caller');
  rt.rec.outcome = received ? 'voicemail' : 'voicemail_empty';
  rt.rec.summary = received ? 'Voicemail received.' : 'No voicemail was transcribed.';
}
