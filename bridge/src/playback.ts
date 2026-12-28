import type { Runtime } from './call-types.ts';
import type { Ari } from './ari.ts';
import { log } from './config.ts';

const cues = {
  connect: { frequency: '880', duration: 180 },
  voicemail: { frequency: '1000+1500', duration: 520 },
};

// Play on one phone, independently of the voice provider and its media queue.
export async function playChannelTone(ari: Ari, channelId: string, cue: keyof typeof cues): Promise<void> {
  const id = encodeURIComponent(channelId);
  const playbackId = `${cue}-${id}`;
  const { frequency, duration } = cues[cue];
  try {
    await ari.req('POST', `/channels/${id}/play/${playbackId}`, { media: `tone:!${frequency}/${duration}` });
    await new Promise(resolve => setTimeout(resolve, duration + 20));
  } finally {
    // Asterisk may wait for an explicit stop even after a one-shot tone ends.
    await ari.req('DELETE', `/playbacks/${playbackId}`).catch(e => {
      if (e.status !== 404) log('media', `Could not stop ${cue} tone`);
    });
  }
}

// ---- playback toward the caller (direct send; Asterisk's chan_websocket does the framing/timing) ----
export function playAudio(rt: Runtime, buf: Buffer, itemId: string): void {
  const m = rt.media;
  if (!m || rt.muted || rt.interrupted.has(itemId)) return;
  if (rt.play.itemId !== itemId || !rt.play.buffering) {
    if (rt.play.buffering && rt.play.itemId !== itemId) endPlaybackSegment(rt);
    rt.play.itemId = itemId;
    rt.play.startedAt = Date.now();
    rt.play.sentBytes = 0;
    rt.play.buffering = true;
    rt.play.playing = true;
    m.command('START_MEDIA_BUFFERING');
  }
  m.sendAudio(buf);
  rt.play.sentBytes += buf.length;
}

export function endPlaybackSegment(rt: Runtime): void {
  if (!rt.play.buffering) return;
  rt.play.buffering = false;
  rt.media?.command('STOP_MEDIA_BUFFERING', { correlation_id: rt.play.itemId ?? 'seg' });
}

export function onPlaybackDone(rt: Runtime, correlationId?: string): void {
  if (correlationId && rt.play.itemId && correlationId !== rt.play.itemId) return;
  if (rt.play.buffering) return;
  rt.protectedSpeech = false;
  rt.play.playing = false;
  const w = rt.drainWaiters; rt.drainWaiters = []; w.forEach((f) => f());
}

export function waitForPlayback(rt: Runtime, timeoutMs = 20000): Promise<void> {
  if (!rt.play.playing) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(() => { rt.play.playing = false; resolve(); }, timeoutMs);
    rt.drainWaiters.push(() => { clearTimeout(t); resolve(); });
  });
}

/** Stop what the agent is saying right now: flush queued audio and tell Grok how much was actually heard. Returns ms played. */
export function cutPlayback(rt: Runtime): number | undefined {
  const p = rt.play;
  if (!p.playing || !p.itemId || !rt.media) return undefined;
  const playedMs = Math.max(0, Math.min(p.sentBytes / 8, Date.now() - (p.startedAt ?? Date.now())));
  rt.media.flush();
  rt.interrupted.add(p.itemId);
  p.buffering = false;
  p.playing = false;
  const w = rt.drainWaiters; rt.drainWaiters = []; w.forEach((f) => f());
  rt.grok?.send({ type: 'conversation.item.truncate', item_id: p.itemId, content_index: 0, audio_end_ms: Math.floor(playedMs) });
  return playedMs;
}
