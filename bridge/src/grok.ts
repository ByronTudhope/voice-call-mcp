// Client for the Grok Voice realtime WebSocket (OpenAI-Realtime-compatible).
import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { log } from './config.ts';

export class GrokSession extends EventEmitter {
  ws?: WebSocket;
  openedAt?: number;
  closedAt?: number;
  textItems = 0;
  closed = false;
  label: string;

  constructor(label: string) { super(); this.label = label; }

  connect(url: string, apiKey: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${apiKey}` } });
      this.ws = ws;
      let opened = false;
      ws.on('open', () => { opened = true; this.openedAt = Date.now(); resolve(); });
      ws.on('message', (data, isBinary) => {
        if (isBinary) { this.emit('binary_audio', data as Buffer); return; }
        let ev: any;
        try { ev = JSON.parse(data.toString()); } catch { return; }
        this.emit('event', ev);
      });
      ws.on('unexpected-response', (_req, res) => {
        const msg = `realtime WebSocket refused: HTTP ${res.statusCode}${res.statusCode === 401 ? ' (check XAI_API_KEY)' : ''}`;
        log('grok', `${this.label}: ${msg}`);
        if (!opened) reject(new Error(msg));
        res.destroy();
        ws.terminate();
      });
      ws.on('close', (code, reason) => {
        if (!opened) reject(new Error('Voice AI socket closed before opening'));
        this.closed = true;
        this.closedAt = Date.now();
        this.emit('close', code, reason.toString());
      });
      ws.on('error', (e) => { if (!opened) reject(e); else log('grok', `${this.label}: socket error ${e.message}`); });
    });
  }

  get open(): boolean { return !!this.ws && this.ws.readyState === WebSocket.OPEN; }

  send(obj: Record<string, any>): void {
    if (!this.open) return;
    // Billing: every client conversation.item.create is a $0.004 text input,
    // except function_call_output (and audio items, which we never send).
    if (obj.type === 'conversation.item.create' && obj.item?.type !== 'function_call_output') this.textItems++;
    this.ws!.send(JSON.stringify(obj));
  }

  appendAudio(buf: Buffer): void {
    if (this.open) this.ws!.send(JSON.stringify({ type: 'input_audio_buffer.append', audio: buf.toString('base64') }));
  }

  close(): void {
    try { this.ws?.close(1000, 'call ended'); } catch { /* closed */ }
  }

  /** Seconds the realtime session was open (what xAI bills under server_vad). */
  seconds(): number {
    if (!this.openedAt) return 0;
    return ((this.closedAt ?? Date.now()) - this.openedAt) / 1000;
  }
}
