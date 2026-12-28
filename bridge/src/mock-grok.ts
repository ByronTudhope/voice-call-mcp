// Mock of the Grok Voice realtime WebSocket for keyless end-to-end testing.
// Speaks the same event protocol subset the bridge uses. "Speech" is tones:
//   - everything the mock says (disclosure, replies) is a 1200 Hz tone,
//   - a caller utterance at ~400 Hz is echoed back verbatim (audio round trip),
//   - 600 Hz -> calls ask_operator, 800 Hz -> calls send_dtmf("12"),
//     1000 Hz -> says goodbye and calls end_call.
// Server VAD is a simple energy detector; speech during playback emits
// input_audio_buffer.speech_started like the real server (barge-in).
import { WebSocketServer, WebSocket } from 'ws';
import crypto from 'node:crypto';
import { tone, rms, dominant } from './audio.ts';

const PORT = Number(process.env.MOCK_PORT ?? 8091);
const id = (p: string) => `${p}_${crypto.randomBytes(4).toString('hex')}`;
const log = (m: string) => console.log(`${new Date().toISOString()} [mock-grok] ${m}`);

class Conn {
  ws: WebSocket;
  sid = id('sess');
  session: any = {};
  items: any[] = [];
  inSpeech = false;
  voiceRun = 0;
  silenceRun = 0;
  utter: Buffer[] = [];
  audioMs = 0;
  utterStart = 0;
  current?: { id: string; itemId: string; cancelled: boolean; interruptible: boolean };
  queue: (() => Promise<void>)[] = [];
  busy = false;
  remainder = Buffer.alloc(0);

  constructor(ws: WebSocket) {
    this.ws = ws;
    this.send({ type: 'session.created', session: { id: this.sid, model: 'mock-grok-voice' } });
    this.send({ type: 'conversation.created', conversation: { id: id('conv') } });
    ws.on('message', (d, bin) => {
      if (bin) { this.onAudio(d as Buffer); return; }
      let ev: any; try { ev = JSON.parse(d.toString()); } catch { return; }
      this.onEvent(ev);
    });
    ws.on('close', () => { if (this.current) this.current.cancelled = true; log(`session ${this.sid} closed`); });
  }

  send(o: any) { if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ event_id: id('evt'), ...o })); }

  onEvent(ev: any) {
    switch (ev.type) {
      case 'session.update': {
        this.session = { ...this.session, ...ev.session };
        const fi = ev.session?.audio?.input?.format?.type, fo = ev.session?.audio?.output?.format?.type;
        log(`session.update: voice=${ev.session?.voice} vad=${ev.session?.turn_detection?.type} in=${fi} out=${fo} tools=${(ev.session?.tools ?? []).map((t: any) => t.name ?? t.function?.name).join(',')} instructions=${(ev.session?.instructions ?? '').length} chars`);
        this.send({ type: 'session.updated', session: this.session });
        break;
      }
      case 'input_audio_buffer.append': this.onAudio(Buffer.from(ev.audio ?? '', 'base64')); break;
      case 'conversation.item.create': {
        const item = { id: ev.item?.id ?? id('item'), ...ev.item };
        this.items.push(item);
        if (item.type === 'force_message') {
          log(`force_message interruptible=${item.interruptible}`);
          this.enqueue(() => this.speak(item.content?.[0]?.text ?? '', tone(1200, 2000), item.interruptible !== false));
        } else {
          log(`conversation.item.create ${item.type}${item.role ? '/' + item.role : ''}`);
          this.send({ type: 'conversation.item.added', item });
        }
        break;
      }
      case 'response.create': this.enqueue(() => this.respondToContext()); break;
      case 'response.cancel': if (this.current) this.current.cancelled = true; break;
      case 'conversation.item.truncate':
        log(`truncate item=${ev.item_id} audio_end_ms=${ev.audio_end_ms}`);
        this.send({ type: 'conversation.item.truncated', item_id: ev.item_id, content_index: ev.content_index ?? 0, audio_end_ms: ev.audio_end_ms });
        break;
      default: log(`(ignored) ${ev.type}`);
    }
  }

  enqueue(f: () => Promise<void>) {
    this.queue.push(f);
    if (!this.busy) void this.drain();
  }
  async drain() {
    this.busy = true;
    while (this.queue.length) { try { await this.queue.shift()!(); } catch (e: any) { log(`error: ${e.message}`); } }
    this.busy = false;
  }

  async respondToContext() {
    const tool = this.session.tools?.map((t: any) => t.function ?? t).find((t: any) => t.name === 'choose_greeting');
    if (tool) return this.speak('', Buffer.alloc(0), true, { name: tool.name, args: { id: tool.parameters.properties.id.enum[1] } });
    const last = this.items[this.items.length - 1];
    if (last?.type === 'function_call_output') {
      const out = JSON.parse(last.output ?? '{}');
      if (out.status === 'answered') return this.speak(`Good news: ${out.answer}`, tone(1200, 1500));
      if (out.question_id) return this.speak("Let me check that with the assistant, one moment.", tone(1200, 1200));
      return this.speak('Done.', tone(1200, 600));
    }
    if (last?.type === 'message' && last.role === 'user' && (last.content?.[0]?.text ?? '').startsWith('[OPERATOR MESSAGE')) {
      const text = last.content?.[0]?.text ?? '';
      const m = /Answer to your question "([^"]*)": ([\s\S]*?)\nTell the other person/.exec(text);
      if (m) return this.speak(`Good news: ${m[2].trim()}`, tone(1200, 1500));
      return this.speak(`Understood, I'll follow the update.`, tone(1200, 1000));
    }
    if (last?.type === 'message' && last.role === 'user') {
      return this.speak(`You pressed ${(last.content?.[0]?.text ?? '').replace(/\D+/g, ' ').trim()}.`, tone(1200, 800));
    }
    const name = /You are ([A-Z][a-z]+),/.exec(this.session.instructions ?? '')?.[1] ?? 'the mock voice agent';
    return this.speak(`Hi, it's ${name}. How can I help?`, tone(1200, 1500));
  }

  async speak(text: string, audio: Buffer, interruptible = true, fn?: { name: string; args: any }) {
    const rid = id('resp'), itemId = id('item');
    const cur = { id: rid, itemId, cancelled: false, interruptible };
    this.current = cur;
    this.send({ type: 'response.created', response: { id: rid, object: 'realtime.response', status: 'in_progress', output: [] } });
    this.send({ type: 'response.output_item.added', response_id: rid, item: { id: itemId, type: 'message', role: 'assistant' } });
    this.send({ type: 'response.output_audio_transcript.delta', response_id: rid, item_id: itemId, delta: text });
    // stream ~2x real time in 100 ms chunks, like a fast TTS
    for (let i = 0; i < audio.length && !cur.cancelled; i += 800) {
      this.send({ type: 'response.output_audio.delta', response_id: rid, item_id: itemId, output_index: 0, content_index: 0, delta: audio.subarray(i, i + 800).toString('base64') });
      await new Promise((r) => setTimeout(r, 50));
    }
    this.send({ type: 'response.output_audio.done', response_id: rid, item_id: itemId });
    this.send({ type: 'response.output_audio_transcript.done', response_id: rid, item_id: itemId, transcript: text });
    if (fn && !cur.cancelled) {
      const callId = id('call');
      this.items.push({ type: 'function_call', name: fn.name, call_id: callId });
      log(`function call ${fn.name}`);
      this.send({ type: 'response.function_call_arguments.done', response_id: rid, item_id: id('item'), call_id: callId, name: fn.name, arguments: JSON.stringify(fn.args) });
    }
    this.send({ type: 'response.done', response: { id: rid, object: 'realtime.response', status: cur.cancelled ? 'cancelled' : 'completed' } });
    if (this.current === cur) this.current = undefined;
  }

  onAudio(buf: Buffer) {
    let data = Buffer.concat([this.remainder, buf]);
    while (data.length >= 160) {
      this.frame(data.subarray(0, 160));
      data = data.subarray(160);
    }
    this.remainder = Buffer.from(data);
  }

  frame(f: Buffer) {
    this.audioMs += 20;
    const voiced = rms(f) > 600;
    if (voiced) { this.voiceRun++; this.silenceRun = 0; } else { this.silenceRun++; this.voiceRun = 0; }
    if (this.inSpeech) this.utter.push(Buffer.from(f));
    if (!this.inSpeech && this.voiceRun >= 3) {
      this.inSpeech = true;
      this.utterStart = this.audioMs - 60;
      this.utter = [];
      this.send({ type: 'input_audio_buffer.speech_started', item_id: id('item'), audio_start_ms: this.utterStart });
      if (this.current && this.current.interruptible) { this.current.cancelled = true; log('barge-in: cancelling current response'); }
    } else if (this.inSpeech && this.silenceRun >= 20) {
      this.inSpeech = false;
      const audio = Buffer.concat(this.utter.slice(0, Math.max(0, this.utter.length - 20)));
      const ms = Math.round(audio.length / 8);
      const freq = dominant(audio, [400, 600, 800, 1000, 1200], 300);
      const itemId = id('item');
      this.send({ type: 'input_audio_buffer.speech_stopped', item_id: itemId, audio_end_ms: this.audioMs });
      this.send({ type: 'input_audio_buffer.committed', item_id: itemId });
      const transcript = `[mock caller utterance: ${ms} ms at ${freq ?? '?'} Hz]`;
      this.send({ type: 'conversation.item.input_audio_transcription.completed', item_id: itemId, content_index: 0, transcript });
      this.items.push({ type: 'message', role: 'user', id: itemId, transcript });
      log(`utterance ${ms} ms dominant=${freq}`);
      if (ms < 200) return;
      // server VAD auto-creates a response
      if (freq === 600) this.enqueue(() => this.speak('Let me find out.', tone(1200, 500), true, { name: 'ask_operator', args: { question: 'Mock question: which day works best for the appointment?', urgency: 'normal' } }));
      else if (freq === 800) this.enqueue(() => this.speak('Pressing one two.', tone(1200, 500), true, { name: 'send_dtmf', args: { digits: '12' } }));
      else if (freq === 1000) this.enqueue(() => this.speak('Thanks, goodbye!', tone(1200, 700), true, { name: 'end_call', args: { outcome: 'success', summary: 'Mock call: caller asked to finish; objective treated as complete.', follow_ups: ['Mock follow-up: confirm appointment by email'] } }));
      else this.enqueue(() => this.speak(`I heard ${ms} milliseconds of audio.`, audio));
    }
  }
}

const wss = new WebSocketServer({
  port: PORT,
  host: process.env.MOCK_HOST ?? '127.0.0.1',
  path: '/v1/realtime',
  verifyClient: (info: any, cb: (ok: boolean, code?: number) => void) => cb(/^Bearer \S+/.test(info.req.headers.authorization ?? ''), 401),
});
wss.on('connection', (ws, req) => { log(`connection ${req.url}`); new Conn(ws); });
log(`mock Grok realtime server on :${PORT}/v1/realtime`);
