import { setTimeout as sleep } from 'node:timers/promises';
import type { CallStore } from './call-store.ts';
import type { Runtime } from './call-types.ts';
import { config } from './config.ts';
import { tone } from './audio.ts';
import * as playback from './playback.ts';

const voicemailBeep = tone(1000, 200);

// A single scripted turn followed by caller transcription. This session never
// enters the conversation handler or dispatches a tool, even on model errors.
export function startVoicemail(rt: Runtime, records: CallStore, hangup: () => void): void {
  const grok = rt.grok!;
  const greeting = [config.disclosureGreeting && config.inboundDisclosure, config.voicemailGreeting].filter(Boolean).join(' ');
  const listen = () => {
    if (rt.ended || rt.rec.endReason) return;
    rt.voicemailListening = true;
    rt.timers.push(setTimeout(() => {
      if (rt.ended) return;
      rt.rec.endReason ??= 'voicemail_limit';
      hangup();
    }, rt.rec.maxDurationSec * 1000));
  };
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
        if (ev.delta) playback.playAudio(rt, Buffer.from(ev.delta, 'base64'), ev.item_id ?? 'voicemail');
        break;
      case 'response.output_audio.done':
      case 'response.audio.done':
      case 'response.done':
        if (!rt.play.sentBytes) {
          rt.rec.endReason = 'voicemail_greeting_failed';
          hangup();
          return;
        }
        // Append the cue to the buffered greeting, then wait for both to play.
        playback.playAudio(rt, voicemailBeep, rt.play.itemId ?? 'voicemail');
        rt.muted = true;
        playback.endPlaybackSegment(rt);
        if (rt.play.playing) rt.drainWaiters.push(listen);
        else listen();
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
