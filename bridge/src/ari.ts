// Small ARI client: REST over fetch + the /ari/events WebSocket.
import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { log } from './config.ts';

export class AriError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export type AriEvent = { type: string; [k: string]: any };

export class Ari extends EventEmitter {
  base: string;
  app: string;
  connected = false;
  private auth: string;
  private ws?: WebSocket;
  private stopped = false;
  private warned = false;

  constructor(base: string, user: string, password: string, app: string) {
    super();
    this.base = base.replace(/\/$/, '');
    this.app = app;
    this.auth = 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');
  }

  start(): void {
    const open = () => {
      if (this.stopped) return;
      const url = `${this.base.replace(/^http/, 'ws')}/ari/events?app=${encodeURIComponent(this.app)}&subscribeAll=false`;
      const ws = new WebSocket(url, { headers: { Authorization: this.auth } });
      this.ws = ws;
      ws.on('open', () => { this.connected = true; this.warned = false; log('ari', `connected, Stasis app "${this.app}" registered`); this.emit('connected'); });
      ws.on('message', (data) => {
        let ev: AriEvent;
        try { ev = JSON.parse(data.toString()); } catch { return; }
        this.emit('event', ev);
      });
      ws.on('close', () => {
        if (this.connected) log('ari', 'events socket closed, reconnecting');
        this.connected = false;
        if (!this.stopped) setTimeout(open, 2000);
      });
      ws.on('error', (e) => { if (!this.warned) { log('ari', `connect error: ${e.message}`); this.warned = true; } });
    };
    open();
  }

  stop(): void { this.stopped = true; this.ws?.close(); }

  async req(method: string, path: string, query?: Record<string, string | number | undefined>, body?: unknown): Promise<any> {
    const u = new URL(`${this.base}/ari${path}`);
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) u.searchParams.set(k, String(v));
    const r = await fetch(u, {
      method, redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { Authorization: this.auth, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    if (!r.ok) throw new AriError(r.status, `${method} ${path} -> ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  }

  originate(p: { endpoint: string; appArgs: string; callerId: string; timeout: number; channelId: string }) {
    return this.req('POST', '/channels', { endpoint: p.endpoint, app: this.app, appArgs: p.appArgs, callerId: p.callerId, timeout: p.timeout, channelId: p.channelId });
  }
  ring(channelId: string) { return this.req('POST', `/channels/${encodeURIComponent(channelId)}/ring`); }
  answer(channelId: string) { return this.req('POST', `/channels/${encodeURIComponent(channelId)}/answer`); }
  hangup(channelId: string, reason = 'normal') { return this.req('DELETE', `/channels/${encodeURIComponent(channelId)}`, { reason }); }
  continueInDialplan(channelId: string, context: string, extension: string, priority = 1) {
    return this.req('POST', `/channels/${encodeURIComponent(channelId)}/continue`, { context, extension, priority });
  }
  createBridge(name: string) { return this.req('POST', '/bridges', { type: 'mixing', name }); }
  addToBridge(bridgeId: string, channelId: string, listenOnly = false) {
    // Apply isolation on entry so no audio or keypad tones can leak before a separate mute request.
    const options = listenOnly ? { mute: 'true', absorbDTMF: 'true', inhibitConnectedLineUpdates: 'true' } : {};
    return this.req('POST', `/bridges/${encodeURIComponent(bridgeId)}/addChannel`, { channel: channelId, ...options });
  }
  removeFromBridge(bridgeId: string, channelId: string) { return this.req('POST', `/bridges/${encodeURIComponent(bridgeId)}/removeChannel`, { channel: channelId }); }
  startBridgeMoh(bridgeId: string) { return this.req('POST', `/bridges/${encodeURIComponent(bridgeId)}/moh`); }
  stopBridgeMoh(bridgeId: string) { return this.req('DELETE', `/bridges/${encodeURIComponent(bridgeId)}/moh`); }
  /** direction 'in' = audio the channel sends into Asterisk (for the media channel: everything the agent says). */
  mute(channelId: string, direction: 'in' | 'out' | 'both') { return this.req('POST', `/channels/${encodeURIComponent(channelId)}/mute`, { direction }); }
  destroyBridge(bridgeId: string) { return this.req('DELETE', `/bridges/${encodeURIComponent(bridgeId)}`); }
  sendDtmf(channelId: string, dtmf: string) { return this.req('POST', `/channels/${encodeURIComponent(channelId)}/dtmf`, { dtmf, duration: 120, between: 120 }); }
  externalMediaWs(p: { channelId: string; connection: string; callId: string }) {
    return this.req('POST', '/channels/externalMedia', {
      channelId: p.channelId, app: this.app, external_host: p.connection, transport: 'websocket',
      encapsulation: 'none', format: 'ulaw', transport_data: `f(json)v(call_id=${p.callId})`,
    });
  }
  info() { return this.req('GET', '/asterisk/info'); }
  endpoint(tech: string, resource: string) { return this.req('GET', `/endpoints/${tech}/${encodeURIComponent(resource)}`); }
}
