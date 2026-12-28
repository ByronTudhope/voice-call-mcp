// Small ARI client: REST over fetch + the /ari/events WebSocket.
import WebSocket from 'ws';
import { EventEmitter } from 'node:events';
import { log } from './config.ts';
import { maintenanceLocked } from './maintenance.ts';

export class AriError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export type AriEvent = { type: string; [k: string]: any };

export class Ari extends EventEmitter {
  base: string;
  app: string;
  connected = false;
  revisionMismatch = false;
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

  private generation = 0;

  reconnect(next:Ari, revision:string, managedRender = '') {
    this.stop();
    this.connected = this.revisionMismatch = this.stopped = false;
    this.base = next.base;
    this.auth = next.auth;
    this.start(revision,managedRender);
  }

  start(revision = '', managedRender = ''): void {
    const generation = ++this.generation;
    const open = () => {
      if (this.stopped || generation !== this.generation) return;
      const url = `${this.base.replace(/^http/, 'ws')}/ari/events?app=${encodeURIComponent(this.app)}&subscribeAll=false`;
      const ws = new WebSocket(url, { headers: { Authorization: this.auth } });
      this.ws = ws;
      // A managed dialplan identifies its installed phone configuration. Keep
      // the socket available for existing calls while blocking new admissions.
      const verify = async () => {
        const loaded = revision ? await this.globalVariable('VOICE_CALL_REVISION').catch(()=>undefined) : undefined;
        const rendered = managedRender ? await this.globalVariable('VOICE_RENDER_REVISION').catch(()=>undefined) : undefined;
        if (ws !== this.ws || ws.readyState !== WebSocket.OPEN) return;
        this.revisionMismatch = (!!revision && loaded !== revision) || (!!managedRender && rendered !== managedRender);
        if (this.revisionMismatch) { this.connected = false; return; }
        if (managedRender) {
          try {
            if (await this.globalVariable('VOICE_CALL_ADMISSION') !== 'open' && !maintenanceLocked()) {
              if (ws !== this.ws || ws.readyState !== WebSocket.OPEN) return;
              await this.setManagedAdmission(true);
            }
          } catch { this.connected = false; return; }
          if (ws !== this.ws || ws.readyState !== WebSocket.OPEN) return;
        }
        if (this.connected) return;
        this.connected = true;
        this.warned = false;
        log('ari', 'Connected to the phone server');
        this.emit('connected');
      };
      ws.on('open', verify);
      const timer = revision ? setInterval(verify, 15000) : undefined;
      ws.once('close', () => { clearInterval(timer); if (generation === this.generation) this.revisionMismatch = false; });
      ws.on('message', (data) => {
        if (generation !== this.generation) return;
        let ev: AriEvent;
        try { ev = JSON.parse(data.toString()); } catch { return; }
        this.emit('event', ev);
      });
      ws.on('close', () => {
        if (generation !== this.generation) return;
        if (this.connected) log('ari', 'events socket closed, reconnecting');
        this.connected = false;
        if (!this.stopped) setTimeout(open, 2000);
      });
      ws.on('error', (e) => { if (!this.warned) { log('ari', `connect error: ${e.message}`); this.warned = true; } });
    };
    open();
  }

  stop(): void {
    this.stopped = true;
    this.connected = false;
    this.revisionMismatch = false;
    ++this.generation;
    this.ws?.close();
  }

  detach(): void {
    this.stop();
    this.base = '';
    this.auth = '';
  }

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
  async globalVariable(variable:string): Promise<string|undefined> {
    const result = await this.req('GET','/asterisk/variable',{variable});
    return typeof result?.value === 'string' ? result.value : undefined;
  }
  setManagedAdmission(open:boolean) {
    return this.req('POST','/asterisk/variable',{variable:'VOICE_CALL_ADMISSION',value:open?'open':'closed'});
  }
  endpoint(tech: string, resource: string) { return this.req('GET', `/endpoints/${tech}/${encodeURIComponent(resource)}`); }
}
