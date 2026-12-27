// WebSocket server that Asterisk's chan_websocket connects to (one connection per call).
// Binary frames = raw ulaw audio, text frames = JSON control events/commands.
import { WebSocketServer, WebSocket } from 'ws';
import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { createServer, type ServerOptions } from 'node:https';
import { log } from './config.ts';
import { probeMediaPassword, routePbxProbe } from './pbx-probe.ts';

const MAX_MSG = 32000; // stay well under chan_websocket's 65500 byte limit

export class MediaConn extends EventEmitter {
  ws: WebSocket;
  callId: string;
  channelId?: string;
  started = false;
  xoff = false;
  private held: (Buffer | string)[] = [];

  constructor(ws: WebSocket, callId: string) {
    super();
    this.ws = ws;
    this.callId = callId;
    ws.on('message', (data, isBinary) => {
      if (isBinary) { this.emit('audio', data as Buffer); return; }
      let ev: any;
      try { ev = JSON.parse(data.toString()); } catch { log('media', `non-JSON control message: ${data.toString().slice(0, 120)}`); return; }
      switch (ev.event) {
        case 'MEDIA_START': this.started = true; this.channelId = ev.channel_id; this.emit('start', ev); break;
        case 'MEDIA_XOFF': this.xoff = true; break;
        case 'MEDIA_XON': this.xoff = false; this.flushHeld(); break;
        case 'DTMF_END': this.emit('dtmf', ev.digit); break;
        default: this.emit('control', ev);
      }
    });
    ws.on('close', () => this.emit('close'));
    ws.on('error', (e) => log('media', `socket error ${callId}: ${e.message}`));
  }

  get open(): boolean { return this.ws.readyState === WebSocket.OPEN; }

  sendAudio(buf: Buffer): void {
    for (let i = 0; i < buf.length; i += MAX_MSG) {
      const chunk = buf.subarray(i, i + MAX_MSG);
      if (this.xoff) this.held.push(chunk);
      else if (this.open) this.ws.send(chunk, { binary: true });
    }
  }

  private flushHeld(): void {
    while (!this.xoff && this.held.length && this.open) this.ws.send(this.held.shift()!);
  }

  command(command: string, extra: Record<string, unknown> = {}): void {
    const frame = JSON.stringify({ command, ...extra });
    // Playback boundaries must not overtake audio queued during XOFF.
    if (this.xoff && command !== 'FLUSH_MEDIA') this.held.push(frame);
    else if (this.open) this.ws.send(frame);
  }

  /** Drop everything queued for playback (barge-in). */
  flush(): void {
    this.held = [];
    this.command('FLUSH_MEDIA');
  }

  close(): void { try { this.ws.close(); } catch { /* closed */ } }
}

export function startMediaServer(port: number, user: string, password: string | (()=>string), onConn: (c: MediaConn) => void, host = '0.0.0.0', tls?: ServerOptions): WebSocketServer {

  const server = tls ? createServer(tls) : undefined;
  const wss = new WebSocketServer({
    ...(server ? {server} : {port, host}),
    path: '/media',
    handleProtocols: (protocols) => (protocols.has('media') ? 'media' : false),
    verifyClient: (info: { req: IncomingMessage }, cb: (ok: boolean, code?: number) => void) => {
      const callId = new URL(info.req.url ?? '/', 'http://bridge').searchParams.get('call_id') ?? '';
      const credential = probeMediaPassword(callId) ?? (typeof password === 'function' ? password() : password);
      if (!credential) { cb(false,401); return; }
      const expected = Buffer.from('Basic ' + Buffer.from(`${user}:${credential}`).toString('base64'));
      const got = Buffer.from(info.req.headers.authorization ?? '');
      const ok = got.length === expected.length && crypto.timingSafeEqual(got, expected);
      if (!ok) log('media', 'rejected media connection with bad/missing credentials');
      cb(ok, 401);
    },
  });
  wss.on('connection', (ws, req) => {
    const u = new URL(req.url ?? '/', 'http://x');
    const callId = u.searchParams.get('call_id') ?? '';
    log('media', `chan_websocket connected for call ${callId || '(none)'}`);
    const connection = new MediaConn(ws, callId);
    if (!routePbxProbe(connection)) onConn(connection);
  });
  if (server) {
    wss.once('close', () => server.close());
    server.listen(port,host);
  }
  log('media', `media WebSocket server listening on ${host}:${port}/media`);
  return wss;
}
