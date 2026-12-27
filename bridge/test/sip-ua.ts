// Minimal SIP UA (UDP, digest auth, PCMU + RFC 4733) for automated testing of
// the Asterisk setup from the Mac host, exactly like Linphone would connect.
//   node test/sip-ua.ts register      -> REGISTER 1001 and report
//   node test/sip-ua.ts echo          -> call 600, send a 1 kHz tone, measure the echo
// Credentials are read from ../.env and never printed.
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { tone, rms, dominant } from '../src/audio.ts';

const rnd = (n = 10) => crypto.randomBytes(n).toString('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Msg {
  start: string; method?: string; uri?: string; status?: number; reason?: string;
  headers: Map<string, string[]>; body: string; raw: string;
}
const COMPACT: Record<string, string> = { v: 'via', f: 'from', t: 'to', i: 'call-id', m: 'contact', l: 'content-length', c: 'content-type' };

export function parseSip(raw: string): Msg {
  const idx = raw.indexOf('\r\n\r\n');
  const head = idx >= 0 ? raw.slice(0, idx) : raw;
  const body = idx >= 0 ? raw.slice(idx + 4) : '';
  const lines = head.split('\r\n');
  const headers = new Map<string, string[]>();
  for (const l of lines.slice(1)) {
    const c = l.indexOf(':');
    if (c < 0) continue;
    let k = l.slice(0, c).trim().toLowerCase();
    k = COMPACT[k] ?? k;
    const v = l.slice(c + 1).trim();
    if (!headers.has(k)) headers.set(k, []);
    headers.get(k)!.push(v);
  }
  const m: Msg = { start: lines[0], headers, body, raw };
  const p = lines[0].split(' ');
  if (lines[0].startsWith('SIP/2.0')) { m.status = Number(p[1]); m.reason = p.slice(2).join(' '); }
  else { m.method = p[0]; m.uri = p[1]; }
  return m;
}
const hdr = (m: Msg, k: string) => m.headers.get(k)?.[0] ?? '';
const tagOf = (v: string) => /;tag=([^;>\s]+)/.exec(v)?.[1];
const uriOf = (v: string) => /<([^>]+)>/.exec(v)?.[1] ?? v.split(';')[0].trim();
const branchOf = (via: string) => /branch=([^;,\s]+)/.exec(via)?.[1] ?? '';

function digest(www: string, method: string, uri: string, user: string, pass: string): string {
  const p: Record<string, string> = {};
  www.replace(/(\w+)=("([^"]*)"|([^,\s]*))/g, (_m, k: string, _v, q?: string, u?: string) => { p[k.toLowerCase()] = q ?? u ?? ''; return ''; });
  const md5 = (s: string) => crypto.createHash('md5').update(s).digest('hex');
  const ha1 = md5(`${user}:${p.realm}:${pass}`);
  const ha2 = md5(`${method}:${uri}`);
  const qop = p.qop?.split(',').map((s) => s.trim()).includes('auth') ? 'auth' : undefined;
  const cnonce = rnd(8);
  const nc = '00000001';
  const resp = qop ? md5(`${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${p.nonce}:${ha2}`);
  let s = `Digest username="${user}", realm="${p.realm}", nonce="${p.nonce}", uri="${uri}", response="${resp}", algorithm=MD5`;
  if (p.opaque) s += `, opaque="${p.opaque}"`;
  if (qop) s += `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"`;
  return s;
}

// ------------------------------------------------------------------ RTP
const DTMF_CHARS = '0123456789*#ABCD';
interface TxItem { pt: number; payload: Buffer; marker?: boolean; holdTs?: boolean }
export interface RxFrame { t: number; payload: Buffer }

export class Rtp {
  sock = dgram.createSocket('udp4');
  port = 0;
  remote?: { ip: string; port: number };
  seq = crypto.randomInt(0, 65535);
  ts = crypto.randomInt(0, 2 ** 31);
  ssrc = crypto.randomInt(1, 2 ** 31);
  queue: TxItem[] = [];
  rx: RxFrame[] = [];
  dtmfRx: { t: number; digit: string }[] = [];
  private lastDtmfTs = -1;
  private timer?: NodeJS.Timeout;
  private next = 0;

  async bind(): Promise<void> {
    await new Promise<void>((r) => this.sock.bind(0, '0.0.0.0', () => r()));
    this.port = this.sock.address().port;
    this.sock.on('message', (b) => this.onPacket(b));
  }
  start(): void {
    if (this.timer) return;
    this.next = Date.now();
    const tick = () => {
      this.sendOne();
      this.next += 20;
      this.timer = setTimeout(tick, Math.max(0, this.next - Date.now()));
    };
    tick();
  }
  stop(): void { if (this.timer) clearTimeout(this.timer); this.timer = undefined; try { this.sock.close(); } catch { /* closed */ } }
  play(buf: Buffer): void {
    for (let i = 0; i + 160 <= buf.length; i += 160) this.queue.push({ pt: 0, payload: buf.subarray(i, i + 160) });
  }
  clearQueue(): void { this.queue = this.queue.filter((q) => q.pt !== 0); }
  sendDtmf(digits: string, ms = 120): void {
    for (const d of digits) {
      const code = DTMF_CHARS.indexOf(d.toUpperCase());
      if (code < 0) continue;
      const steps = Math.max(1, Math.round(ms / 20));
      for (let i = 1; i <= steps; i++) {
        const dur = i * 160;
        const end = i === steps;
        const p = Buffer.from([code, (end ? 0x80 : 0) | 10, (dur >> 8) & 0xff, dur & 0xff]);
        this.queue.push({ pt: 101, payload: p, marker: i === 1, holdTs: true });
        if (end) { this.queue.push({ pt: 101, payload: p, holdTs: true }); this.queue.push({ pt: 101, payload: p, holdTs: false }); }
      }
      for (let i = 0; i < 4; i++) this.queue.push({ pt: 0, payload: Buffer.alloc(160, 0xff) });
    }
  }
  private eventTs?: number;
  private sendOne(): void {
    const item = this.queue.shift() ?? { pt: 0, payload: Buffer.alloc(160, 0xff) };
    if (!this.remote) return;
    let ts = this.ts;
    if (item.pt === 101) {
      if (this.eventTs === undefined) this.eventTs = this.ts;
      ts = this.eventTs;
    }
    const h = Buffer.alloc(12);
    h[0] = 0x80;
    h[1] = (item.marker ? 0x80 : 0) | item.pt;
    h.writeUInt16BE(this.seq & 0xffff, 2);
    h.writeUInt32BE(ts >>> 0, 4);
    h.writeUInt32BE(this.ssrc >>> 0, 8);
    this.seq++;
    this.sock.send(Buffer.concat([h, item.payload]), this.remote.port, this.remote.ip);
    if (item.pt === 101 && item.holdTs === false) { this.eventTs = undefined; }
    this.ts = (this.ts + 160) >>> 0;
  }
  private onPacket(b: Buffer): void {
    if (b.length < 12) return;
    const cc = b[0] & 0x0f;
    const off = 12 + cc * 4;
    const pt = b[1] & 0x7f;
    const ts = b.readUInt32BE(4);
    const payload = b.subarray(off);
    if (pt === 0) this.rx.push({ t: Date.now(), payload: Buffer.from(payload) });
    else if (pt === 101 && payload.length >= 4) {
      if ((payload[1] & 0x80) && ts !== this.lastDtmfTs) {
        this.lastDtmfTs = ts;
        this.dtmfRx.push({ t: Date.now(), digit: DTMF_CHARS[payload[0]] ?? '?' });
      }
    }
  }
  /** Count 20 ms frames since t0 whose dominant frequency is freq. */
  heard(freq: number, since: number, until = Infinity, cands = [400, 600, 800, 1000, 1200]): { frames: number; first?: number } {
    let frames = 0;
    let first: number | undefined;
    for (const f of this.rx) {
      if (f.t < since || f.t > until) continue;
      if (dominant(f.payload, cands, 300) === freq) { frames++; first ??= f.t; }
    }
    return { frames, first };
  }
  energyFrames(since: number, until = Infinity, min = 300): number {
    return this.rx.filter((f) => f.t >= since && f.t <= until && rms(f.payload) > min).length;
  }
  lastEnergyAt(min = 300): number | undefined {
    for (let i = this.rx.length - 1; i >= 0; i--) if (rms(this.rx[i].payload) > min) return this.rx[i].t;
    return undefined;
  }
}

// ------------------------------------------------------------------ UA
export interface UAOptions { user: string; password: string; server?: string; port?: number }
interface Dialog {
  callId: string; localTag: string; remoteTag?: string; localUri: string; remoteUri: string;
  remoteTarget: string; cseq: number; rtp: Rtp; established: boolean; ended: boolean; direction: 'out' | 'in';
}

export class SipUA extends EventEmitter {
  sock = dgram.createSocket('udp4');
  localPort = 0;
  readonly ip = '127.0.0.1';
  user: string; password: string; server: string; port: number;
  cseq = 1;
  regCallId = rnd();
  regTag = rnd(4);
  registeredFor = 0;
  dialog?: Dialog;
  /** null = don't answer, number = reject with that status */
  answerMode: { delayMs: number; reject?: number } = { delayMs: 800 };
  log: string[] = [];
  private waiters = new Map<string, (m: Msg) => void>();
  private pendingInvite?: { msg: Msg; timer?: NodeJS.Timeout };

  constructor(o: UAOptions) {
    super();
    this.user = o.user; this.password = o.password;
    this.server = o.server ?? '127.0.0.1'; this.port = o.port ?? 5060;
  }
  async start(): Promise<void> {
    await new Promise<void>((r) => this.sock.bind(0, '0.0.0.0', () => r()));
    this.localPort = this.sock.address().port;
    this.sock.on('message', (b) => this.onMessage(b.toString()));
  }
  close(): void { try { this.sock.close(); } catch { /* closed */ } this.dialog?.rtp.stop(); }
  private send(s: string): void { this.log.push('> ' + s.split('\r\n')[0]); this.sock.send(s, this.port, this.server); }
  private via(branch: string) { return `SIP/2.0/UDP ${this.ip}:${this.localPort};branch=${branch};rport`; }
  private get aor() { return `sip:${this.user}@${this.server}`; }
  private get contact() { return `<sip:${this.user}@${this.ip}:${this.localPort}>`; }

  private request(build: (branch: string) => string, timeoutMs = 8000, onProvisional?: (m: Msg) => void): Promise<Msg> {
    const branch = 'z9hG4bK' + rnd(8);
    const raw = build(branch);
    return new Promise((resolve, reject) => {
      let got = false;
      let tries = 0;
      const resend = setInterval(() => { if (!got && tries++ < 4) this.send(raw); }, 500);
      const to = setTimeout(() => { clearInterval(resend); this.waiters.delete(branch); reject(new Error('SIP timeout: ' + raw.split('\r\n')[0])); }, timeoutMs);
      this.waiters.set(branch, (m) => {
        got = true;
        clearInterval(resend);
        if ((m.status ?? 0) < 200) { onProvisional?.(m); return; }
        clearTimeout(to);
        this.waiters.delete(branch);
        resolve(m);
      });
      this.send(raw);
    });
  }

  async register(expires = 300): Promise<number> {
    const build = (auth?: string) => (branch: string) => [
      `REGISTER sip:${this.server} SIP/2.0`,
      `Via: ${this.via(branch)}`, 'Max-Forwards: 70',
      `From: <${this.aor}>;tag=${this.regTag}`, `To: <${this.aor}>`,
      `Call-ID: ${this.regCallId}`, `CSeq: ${this.cseq++} REGISTER`,
      `Contact: ${this.contact}`, `Expires: ${expires}`, 'User-Agent: mcp-voice-calls-test-ua',
      ...(auth ? [`Authorization: ${auth}`] : []), 'Content-Length: 0', '', ''].join('\r\n');
    let r = await this.request(build());
    if (r.status === 401 || r.status === 407) {
      const www = hdr(r, r.status === 401 ? 'www-authenticate' : 'proxy-authenticate');
      r = await this.request(build(digest(www, 'REGISTER', `sip:${this.server}`, this.user, this.password)));
    }
    this.registeredFor = Number(/;expires=(\d+)/i.exec(hdr(r, 'contact'))?.[1] ?? hdr(r, 'expires'));
    return r.status ?? 0;
  }

  private sdp(rtpPort: number): string {
    return ['v=0', `o=- ${Date.now()} 1 IN IP4 ${this.ip}`, 's=mcp-voice-calls-test', `c=IN IP4 ${this.ip}`, 't=0 0',
      `m=audio ${rtpPort} RTP/AVP 0 101`, 'a=rtpmap:0 PCMU/8000', 'a=rtpmap:101 telephone-event/8000',
      'a=fmtp:101 0-16', 'a=ptime:20', 'a=sendrecv', ''].join('\r\n');
  }
  private applyRemoteSdp(d: Dialog, body: string): void {
    const ip = /c=IN IP4 (\S+)/.exec(body)?.[1];
    const port = Number(/m=audio (\d+)/.exec(body)?.[1]);
    if (ip && port) {
      // Asterisk advertises 127.0.0.1 (published port) - reachable from the Mac.
      d.rtp.remote = { ip, port };
    }
  }

  provisionals: number[] = [];
  async call(ext: string): Promise<number> {
    const rtp = new Rtp();
    await rtp.bind();
    const d: Dialog = { callId: rnd(), localTag: rnd(4), localUri: this.aor, remoteUri: `sip:${ext}@${this.server}`,
      remoteTarget: `sip:${ext}@${this.server}`, cseq: this.cseq++, rtp, established: false, ended: false, direction: 'out' };
    this.dialog = d;
    const body = this.sdp(rtp.port);
    const build = (auth?: string) => (branch: string) => [
      `INVITE ${d.remoteTarget} SIP/2.0`, `Via: ${this.via(branch)}`, 'Max-Forwards: 70',
      `From: <${d.localUri}>;tag=${d.localTag}`, `To: <${d.remoteUri}>`, `Call-ID: ${d.callId}`, `CSeq: ${d.cseq} INVITE`,
      `Contact: ${this.contact}`, 'User-Agent: mcp-voice-calls-test-ua', 'Content-Type: application/sdp',
      ...(auth ? [`Authorization: ${auth}`] : []), `Content-Length: ${Buffer.byteLength(body)}`, '', body].join('\r\n');
    const ackNon2xx = (r: Msg) => {
      const via = r.headers.get('via')![0];
      this.send([`ACK ${d.remoteTarget} SIP/2.0`, `Via: ${via}`, 'Max-Forwards: 70', `From: <${d.localUri}>;tag=${d.localTag}`,
        `To: ${hdr(r, 'to')}`, `Call-ID: ${d.callId}`, `CSeq: ${d.cseq} ACK`, 'Content-Length: 0', '', ''].join('\r\n'));
    };
    this.provisionals = [];
    const prov = (m: Msg) => { this.provisionals.push(m.status ?? 0); };
    let r = await this.request(build(), 40000, prov);
    if (r.status === 401 || r.status === 407) {
      ackNon2xx(r);
      const www = hdr(r, r.status === 401 ? 'www-authenticate' : 'proxy-authenticate');
      d.cseq = this.cseq++;
      r = await this.request(build(digest(www, 'INVITE', d.remoteTarget, this.user, this.password)), 40000, prov);
    }
    if (r.status !== 200) { if ((r.status ?? 0) >= 300) ackNon2xx(r); d.ended = true; return r.status ?? 0; }
    d.remoteTag = tagOf(hdr(r, 'to'));
    d.remoteTarget = uriOf(hdr(r, 'contact')) || d.remoteTarget;
    this.applyRemoteSdp(d, r.body);
    this.send([`ACK ${d.remoteTarget} SIP/2.0`, `Via: ${this.via('z9hG4bK' + rnd(8))}`, 'Max-Forwards: 70',
      `From: <${d.localUri}>;tag=${d.localTag}`, `To: <${d.remoteUri}>;tag=${d.remoteTag}`, `Call-ID: ${d.callId}`,
      `CSeq: ${d.cseq} ACK`, 'Content-Length: 0', '', ''].join('\r\n'));
    d.established = true;
    rtp.start();
    this.emit('established', d);
    return 200;
  }

  async hangup(): Promise<number> {
    const d = this.dialog;
    if (!d || d.ended) return 0;
    d.ended = true;
    const cseq = d.direction === 'out' ? ++d.cseq : this.cseq++;
    const r = await this.request((branch) => [
      `BYE ${d.remoteTarget} SIP/2.0`, `Via: ${this.via(branch)}`, 'Max-Forwards: 70',
      `From: <${d.localUri}>;tag=${d.localTag}`, `To: <${d.remoteUri}>${d.remoteTag ? ';tag=' + d.remoteTag : ''}`,
      `Call-ID: ${d.callId}`, `CSeq: ${cseq} BYE`, 'Content-Length: 0', '', ''].join('\r\n')).catch(() => ({ status: 0 } as Msg));
    d.rtp.stop();
    this.emit('ended', 'local');
    return r.status ?? 0;
  }

  waitFor(event: string, timeoutMs: number): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.off(event, h); reject(new Error(`timeout waiting for ${event}`)); }, timeoutMs);
      const h = (v: unknown) => { clearTimeout(t); resolve(v); };
      this.once(event, h);
    });
  }

  private respond(req: Msg, status: number, reason: string, extra: string[] = [], body = '', toTag?: string): void {
    const to = hdr(req, 'to');
    const lines = [`SIP/2.0 ${status} ${reason}`, ...req.headers.get('via')!.map((v) => `Via: ${v}`),
      `From: ${hdr(req, 'from')}`, `To: ${to}${toTag && !tagOf(to) ? ';tag=' + toTag : ''}`,
      `Call-ID: ${hdr(req, 'call-id')}`, `CSeq: ${hdr(req, 'cseq')}`, 'User-Agent: mcp-voice-calls-test-ua', ...extra,
      `Content-Length: ${Buffer.byteLength(body)}`, '', body];
    this.send(lines.join('\r\n'));
  }

  private async onIncomingInvite(m: Msg): Promise<void> {
    const callId = hdr(m, 'call-id');
    if (this.dialog && this.dialog.callId === callId) {
      // re-INVITE (e.g. session refresh) - accept with our SDP
      this.respond(m, 200, 'OK', [`Contact: ${this.contact}`, 'Content-Type: application/sdp'], this.sdp(this.dialog.rtp.port), this.dialog.localTag);
      return;
    }
    if (this.dialog && !this.dialog.ended) { this.respond(m, 486, 'Busy Here'); return; }
    const localTag = rnd(4);
    this.respond(m, 100, 'Trying');
    this.emit('invite', m);
    if (this.answerMode.reject) {
      this.respond(m, this.answerMode.reject, this.answerMode.reject === 486 ? 'Busy Here' : 'Decline', [], '', localTag);
      return;
    }
    this.respond(m, 180, 'Ringing', [`Contact: ${this.contact}`], '', localTag);
    const rtp = new Rtp();
    await rtp.bind();
    const d: Dialog = { callId, localTag, remoteTag: tagOf(hdr(m, 'from')), localUri: uriOf(hdr(m, 'to')), remoteUri: uriOf(hdr(m, 'from')),
      remoteTarget: uriOf(hdr(m, 'contact')), cseq: 0, rtp, established: false, ended: false, direction: 'in' };
    this.dialog = d;
    this.applyRemoteSdp(d, m.body);
    await sleep(this.answerMode.delayMs);
    if (d.ended) return;
    const ok = () => this.respond(m, 200, 'OK', [`Contact: ${this.contact}`, 'Content-Type: application/sdp'], this.sdp(rtp.port), localTag);
    ok();
    rtp.start();
    let n = 0;
    const timer = setInterval(() => { if (d.established || d.ended || n++ > 8) clearInterval(timer); else ok(); }, 500);
    this.pendingInvite = { msg: m, timer };
  }

  private onMessage(raw: string): void {
    if (raw.trim() === '') return; // keepalive
    const m = parseSip(raw);
    this.log.push('< ' + m.start);
    if (m.status !== undefined) {
      const w = this.waiters.get(branchOf(hdr(m, 'via')));
      w?.(m);
      return;
    }
    switch (m.method) {
      case 'OPTIONS': this.respond(m, 200, 'OK', ['Allow: INVITE, ACK, BYE, CANCEL, OPTIONS']); break;
      case 'INVITE': void this.onIncomingInvite(m); break;
      case 'ACK': {
        const d = this.dialog;
        if (d && d.callId === hdr(m, 'call-id') && !d.established && d.direction === 'in') {
          d.established = true;
          if (this.pendingInvite?.timer) clearInterval(this.pendingInvite.timer);
          this.emit('established', d);
        }
        break;
      }
      case 'BYE':
      case 'CANCEL': {
        this.respond(m, 200, 'OK');
        const d = this.dialog;
        if (d && d.callId === hdr(m, 'call-id') && !d.ended) {
          d.ended = true;
          d.rtp.stop();
          this.emit('ended', m.method === 'BYE' ? 'remote-bye' : 'remote-cancel');
        }
        break;
      }
      default: this.respond(m, 200, 'OK');
    }
  }
}

// ------------------------------------------------------------------ helpers / CLI
export function loadEnv(file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.env')): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
  return out;
}

async function cli(): Promise<void> {
  const cmd = process.argv[2] ?? 'register';
  const env = loadEnv();
  const ua = new SipUA({ user: '1003', password: env.SIP_1003_PASSWORD });
  await ua.start();
  const status = await ua.register();
  const result: Record<string, unknown> = { register: status };
  let pass = status === 200;
  if (cmd === 'echo' && pass) {
    const code = await ua.call('600');
    result.invite = code;
    if (code === 200) {
      const rtp = ua.dialog!.rtp;
      await sleep(600);
      const t0 = Date.now();
      rtp.play(tone(1000, 2000));
      await sleep(2800);
      const h = rtp.heard(1000, t0);
      result.echo = { rtpRemote: rtp.remote, packetsReceived: rtp.rx.length, toneFramesSent: 100, toneFramesHeardBack: h.frames,
        roundTripMs: h.first ? h.first - t0 : null };
      pass = h.frames >= 60;
      result.bye = await ua.hangup();
    } else pass = false;
  }
  result.unregister = await ua.register(0);
  result.pass = pass;
  console.log(JSON.stringify(result, null, 2));
  ua.close();
  process.exit(pass ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  cli().catch((e) => { console.error(e); process.exit(1); });
}
