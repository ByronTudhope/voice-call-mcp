import type { Ari } from './ari.ts';
import type { CallStore } from './call-store.ts';
import { BUSY_CAUSES, NOANSWER_CAUSES, type CallEvent, type Runtime, type HandoffInfo, type HandoffState } from './call-types.ts';
import { assertHandoffModeAllowed, config, log, transfersEnabled, type HandoffMode } from './config.ts';
import { fireHandoffUnansweredWebhook, formatOwnerTime } from './operator.ts';
import { maintenanceLocked } from './maintenance.ts';

const nowIso = () => new Date().toISOString();
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

interface HandoffHost {
  ari: Ari;
  records: CallStore;
  trackChannel(channelId: string, callId: string): void;
  emitEvent(event: Omit<CallEvent, 'seq' | 'at'>): void;
  hangupCaller(rt: Runtime): Promise<void>;
  operatorMessage(rt: Runtime, message: string): void;
  requestResponse(rt: Runtime): void;
  startHumanBrief(rt: Runtime): Promise<void>;
  humanHandoffMissed(rt: Runtime): void;
}

export class Handoffs {
  private readonly host: HandoffHost;

  constructor(host: HandoffHost) {
    this.host = host;
  }

  // ---- handoff to the owner (warm / cold / monitored) ----------------------
  // The remote party is moved to a private hold bridge, the owner's phone (HANDOFF_TARGET via from-internal)
  // is originated into Stasis and joins the agent in the main bridge. warm/monitored: the agent briefs them, then the
  // remote party is moved back in. cold: moved back in as soon as they answer. warm/cold: the agent's media leg and
  // realtime session are then dropped. monitored: her media leg is muted at Asterisk (direction=in) and her
  // output is discarded/cancelled in the bridge, but she keeps receiving audio for the transcript.
  checkHandoff(rt: Runtime, p: { mode?: HandoffMode; by?: 'agent' | 'operator'; humanAnswer?: boolean } = {}): Exclude<HandoffMode, 'off'> {
    if (maintenanceLocked()) throw new Error('Bridge is paused for an update.');
    if (!transfersEnabled()) throw new Error('Transfers are disabled by HANDOFF_ALLOWED_MODES.');
    if (rt.outboundAnswer?.active && !p.humanAnswer) throw new Error('The outbound answer is still being handled.');
    const m = p.mode ?? rt.rec.handoffMode ?? 'off';
    if (rt.ended || rt.ending || rt.rec.status !== 'answered' || rt.aiDetached) throw new Error(`Call ${rt.rec.id} is not answered/active.`);
    if (m === 'off') throw new Error('Handoff is off for this call.');
    if (p.by === 'operator' || p.humanAnswer) assertHandoffModeAllowed(m);
    if (rt.rec.calleeIsOwner) throw new Error(`The other party is ${config.ownerName} themselves.`);
    const st = rt.rec.handoff?.state;
    if (st === 'ringing' || st === 'briefing' || st === 'connected') throw new Error(`A handoff is already ${st} on this call.`);
    if (!this.host.ari.connected) throw new Error('Asterisk ARI is not connected.');
    return m;
  }

  /** MCP handoff_call: the operator puts the call through (the agent tells the other party to hold first). */
  async handoff(rt: Runtime, p: { mode?: HandoffMode; brief?: string }): Promise<HandoffInfo> {
    this.checkHandoff(rt, { mode: p.mode, by: 'operator' });
    this.host.operatorMessage(rt, `${config.ownerName} is taking over this call. Tell the other person in one short sentence that you're putting them through to them and ask them to hold. Say nothing else and do not call any tool.`);
    this.host.requestResponse(rt);
    const started = this.startHandoff(rt, { mode: p.mode, brief: p.brief, by: 'operator' });
    started.catch((e) => log('calls', `${rt.rec.id} handoff error: ${e.message}`));
    return rt.rec.handoff!;
  }

  private emitHandoff(rt: Runtime, status: HandoffState, extra: Partial<CallEvent> = {}): void {
    this.host.emitEvent({ type: 'handoff', call_id: rt.rec.id, handoff_status: status, handoff_mode: rt.rec.handoff?.mode, ...extra });
    this.host.records.save(rt);
  }

  /** Until the agent has finished speaking (her "please hold" line), max ~12 s. */
  private async waitForQuiet(rt: Runtime, maxMs = 12000): Promise<void> {
    const t0 = Date.now();
    await sleep(300);
    while (!rt.ended && Date.now() - t0 < maxMs && (rt.responseActive || rt.responseQueued || rt.play.playing || rt.deferredResponse)) await sleep(150);
    await sleep(300);
  }

  private async dialOwner(rt: Runtime): Promise<void> {
    if (maintenanceLocked()) throw new Error('Bridge is paused for an update.');
    const rec = rt.rec, h = rt.handoff!;
    this.host.trackChannel(h.ownerChannelId, rec.id);
    const num = /^\+?\d{3,15}$/.test(rec.remoteParty) ? rec.remoteParty : config.callerIdNum;
    await this.host.ari.originate({
      endpoint: `Local/${config.handoffTarget}@from-internal/n`, appArgs: `handoff,${rec.id}`,
      callerId: `"${config.agentName}: ${rec.remoteParty.replace(/"/g, '')}" <${num}>`, timeout: config.handoffRingSeconds, channelId: h.ownerChannelId,
    });
  }

  /** The owner's existing leg can become a handoff. Missing this call never interrupts the agent. */
  async startListening(rt: Runtime): Promise<'ringing' | 'listening'> {
    if (!config.liveListen || !config.handoffTarget) throw new Error('Live listening is disabled.');
    if (maintenanceLocked()) throw new Error('Bridge is paused for an update.');
    if (!this.host.ari.connected || !rt.bridgeId || !rt.mediaChannelId || rt.rec.status !== 'answered' ||
        rt.ended || rt.ending || rt.aiDetached || rt.rec.voicemail || rt.rec.humanHandoffMode || rt.outboundAnswer?.active ||
        rt.handoff || rt.rec.handoff || rt.rec.calleeIsOwner || rt.rec.remoteParty === config.handoffTarget) {
      throw new Error('Live listening is unavailable for this call.');
    }
    if (rt.listenerRequested) throw new Error('A live-listening invitation was already sent for this call.');
    rt.listenerRequested = true;
    const h: NonNullable<Runtime['handoff']> = { ownerChannelId: `listen-${rt.rec.id}`, listener: 'ringing' };
    rt.handoff = h;
    try {
      await this.dialOwner(rt);
    } catch {
      if (rt.handoff === h && h.listener === 'ringing') await this.dropListener(rt);
      throw new Error('Could not ring the listening phone.');
    }
    if (rt.ended || rt.handoff !== h || h.ownerGone) {
      await this.host.ari.hangup(h.ownerChannelId).catch(() => undefined);
      throw new Error('The listening phone is no longer available for this call.');
    } else if (h.listener === 'ringing') {
      h.timer = setTimeout(() => {
        if (rt.handoff === h && h.listener === 'ringing') void this.dropListener(rt);
      }, (config.handoffRingSeconds + 5) * 1000);
    }
    return h.listener === 'listening' ? 'listening' : 'ringing';
  }

  private async dropListener(rt: Runtime): Promise<void> {
    const id = rt.handoff!.ownerChannelId;
    await this.onOwnerGone(rt);
    await this.host.ari.hangup(id).catch(() => undefined);
  }

  /** Only the owner's ARI channel can trigger this, never caller or media DTMF. */
  async takeOver(rt: Runtime): Promise<void> {
    const h = rt.handoff;
    if (!transfersEnabled() || h?.listener !== 'listening' || h.ownerGone || rt.ended || rt.ending || rt.rec.handoff) return;
    const at = nowIso();
    rt.rec.handoff = {
      requestedBy: 'owner', mode: rt.rec.handoffMode === 'monitored' ? 'monitored' : 'cold',
      target: config.handoffTarget, state: 'ringing', requestedAt: at, answeredAt: at,
    };
    await this.connectOwner(rt);
  }

  private async startWaitAudio(target: string, resource: 'channels' | 'bridges' = 'bridges'): Promise<void> {
    const id = encodeURIComponent(target);
    if (config.handoffWaitAudio === 'music') {
      if (resource === 'bridges') await this.host.ari.startBridgeMoh(target);
      else await this.host.ari.req('POST', `/channels/${id}/moh`);
    }
    if (config.handoffWaitAudio === 'ringback') {
      await this.host.ari.req('POST', `/${resource}/${id}/play/ring-${id}`, { media: 'tone:ring' });
    }
  }

  async stopWaitAudio(target: string, resource: 'channels' | 'bridges' = 'bridges'): Promise<void> {
    if (config.handoffWaitAudio === 'music') {
      if (resource === 'bridges') await this.host.ari.stopBridgeMoh(target);
      else await this.host.ari.req('DELETE', `/channels/${encodeURIComponent(target)}/moh`);
    }
    if (config.handoffWaitAudio === 'ringback') {
      await this.host.ari.req('DELETE', `/playbacks/ring-${encodeURIComponent(target)}`);
    }
  }

  private async holdCaller(rt: Runtime, h: NonNullable<Runtime['handoff']>): Promise<boolean> {
    const hold = await this.host.ari.createBridge(`${rt.rec.id}-hold`);
    if (rt.ended || rt.handoff !== h || rt.rec.handoff?.state !== 'ringing') {
      await this.host.ari.destroyBridge(hold.id).catch(() => undefined);
      return false;
    }
    h.holdBridgeId = hold.id;
    await this.host.ari.removeFromBridge(rt.bridgeId!, rt.callerChannelId!);
    await this.host.ari.addToBridge(hold.id, rt.callerChannelId!);
    if (rt.ended) return false;
    await this.startWaitAudio(hold.id).catch(() => log('calls', `${rt.rec.id} handoff audio unavailable`));
    if (rt.ended || rt.handoff !== h) return false;
    h.callerHeld = true;
    return true;
  }

  async startHandoff(rt: Runtime, p: { mode?: HandoffMode; brief?: string; by: 'agent' | 'operator'; humanAnswer?: boolean }): Promise<void> {
    const rec = rt.rec;
    const mode = this.checkHandoff(rt, p);
    const h: NonNullable<Runtime['handoff']> = rt.handoff?.listener ? rt.handoff : { ownerChannelId: `owner-${rec.id}-${Date.now().toString(36)}` };
    rt.handoff = h;
    h.humanAnswer = p.humanAnswer;
    rec.handoff = { mode, state: 'ringing', requestedBy: p.by, target: config.handoffTarget, brief: p.brief || undefined, requestedAt: nowIso() };
    this.host.records.addTranscript(rt, 'event', `Handoff (${mode}) to ${config.ownerName} requested by ${p.by === 'agent' ? config.agentName : 'the operator'}${p.brief ? `: ${p.brief}` : ''}`);
    this.emitHandoff(rt, 'ringing');
    if (!h.humanAnswer) await this.waitForQuiet(rt);
    if (rt.ended || rec.handoff.state !== 'ringing') return;
    if (maintenanceLocked()) {
      await this.failHandoff(rt, 'unavailable');
      return;
    }
    try {
      if (h.humanAnswer) {
        await this.startWaitAudio(rt.callerChannelId!, 'channels').catch(() => log('calls', `${rec.id} handoff audio unavailable`));
        if (h.ownerGone || rt.ended || rt.handoff !== h) {
          await this.stopWaitAudio(rt.callerChannelId!, 'channels').catch(() => undefined);
          return;
        }
      } else if (!await this.holdCaller(rt, h)) return;
      if (h.listener) {
        if (h.ownerGone) await this.failHandoff(rt, 'unavailable');
        else if (h.listener === 'listening') await this.ownerReady(rt);
        return; // If still ringing, onOwnerAnswered will finish the transfer.
      }
      await this.dialOwner(rt);
    } catch (e: any) {
      log('calls', `${rec.id} handoff setup failed: ${e.message}`);
      if (rt.handoff === h && !rec.handoff.answeredAt) await this.failHandoff(rt, 'unavailable');
      return;
    }
    if (h.humanAnswer && (rt.ended || h.ownerGone || rt.handoff !== h)) {
      await this.host.ari.hangup(h.ownerChannelId).catch(() => undefined);
      return;
    }
    if (rt.ended || rt.handoff !== h || h.ownerGone || rec.handoff.answeredAt) return;
    h.timer = setTimeout(() => {
      if (rt.handoff === h && !rec.handoff?.answeredAt) void this.failHandoff(rt, 'no_answer');
    }, (config.handoffRingSeconds + 5) * 1000);
  }

  cancelHumanRing(rt: Runtime): boolean {
    const h = rt.handoff, info = rt.rec.handoff;
    if (!h?.humanAnswer || info?.state !== 'ringing' || info.answeredAt || rt.ended) return false;
    h.ownerGone = true;
    if (h.timer) clearTimeout(h.timer);
    info.state = 'cancelled';
    info.failedReason = 'recording_detected';
    void this.stopWaitAudio(rt.callerChannelId!, 'channels').catch(() => undefined);
    this.emitHandoff(rt, 'cancelled', { reason: info.failedReason });
    void this.host.ari.hangup(h.ownerChannelId).catch(() => undefined);
    return true;
  }

  async onOwnerAnswered(rt: Runtime): Promise<void> {
    const h = rt.handoff!, info = rt.rec.handoff;
    if (rt.ended || h.ownerGone || (!h.listener && info?.state !== 'ringing')) {
      await this.host.ari.hangup(h.ownerChannelId).catch(() => undefined);
      return;
    }
    if (h.listener && h.listener !== 'ringing') return;
    if (h.timer) clearTimeout(h.timer);
    if (h.listener) h.listener = 'joining';
    else {
      if (info!.answeredAt) return;
      info!.answeredAt = nowIso();
    }
    if (h.humanAnswer) {
      h.holding = true;
      try {
        await this.stopWaitAudio(rt.callerChannelId!, 'channels').catch(() => undefined);
        if (!await this.holdCaller(rt, h)) return;
      } catch {
        await this.failHandoff(rt, 'unavailable');
        return;
      } finally {
        h.holding = false;
      }
      if (h.ownerGone || rt.ended || rt.handoff !== h) {
        await this.failHandoff(rt, 'owner_hung_up');
        return;
      }
      rt.outboundAnswer?.releaseHuman();
    }
    try { await this.host.ari.addToBridge(rt.bridgeId!, h.ownerChannelId, !!h.listener); }
    catch (e: any) {
      if (rt.ended || rt.handoff !== h || h.ownerGone) return;
      if (h.listener) await this.dropListener(rt);
      else await this.failHandoff(rt, 'unavailable');
      return;
    }
    if (rt.ended || rt.handoff !== h || h.ownerGone) return;
    if (h.listener) {
      h.listener = 'listening';
      this.host.records.addTranscript(rt, 'event', `${config.ownerName} joined on mute`);
      if (!h.callerHeld) return;
    }
    await this.ownerReady(rt);
  }

  private async ownerReady(rt: Runtime): Promise<void> {
    const h = rt.handoff!, info = rt.rec.handoff!;
    info.answeredAt ??= nowIso();
    if (info.mode === 'cold') {
      this.host.records.addTranscript(rt, 'event', `${config.ownerName} answered`);
      await this.connectOwner(rt);
      return;
    }
    info.state = 'briefing';
    this.host.records.addTranscript(rt, 'event', `${config.ownerName} answered; ${config.agentName} briefing them (other party on hold)`);
    this.emitHandoff(rt, 'briefing');
    h.briefResp = rt.respCount;
    h.timer = setTimeout(() => void this.connectOwner(rt), config.handoffBriefMaxSec * 1000);
    if (h.humanAnswer) {
      await this.host.startHumanBrief(rt);
      if (rt.ended || rt.ending || rt.rec.endReason || rt.handoff !== h || info.state !== 'briefing') return;
    }
    this.host.operatorMessage(rt, `${config.ownerName} has answered. You are now speaking privately to ${config.ownerName}; the other person is on hold and cannot hear you. Brief them in one or two short sentences: who is on the line, why, and what they need to decide${info.brief ? ` (your notes: ${info.brief})` : ''}. End with "Putting you through now." Don't ask them anything or wait for a reply, and don't call any tool: you are connected automatically.`);
    this.host.requestResponse(rt);
  }

  async connectOwner(rt: Runtime): Promise<void> {
    const h = rt.handoff, info = rt.rec.handoff;
    if (!h || !info || rt.ended || h.connecting || (info.state !== 'briefing' && info.state !== 'ringing')) return;
    h.connecting = true;
    if (h.timer) clearTimeout(h.timer);
    // Never reconnect a caller to a bridge with audible private audio,
    // even when the briefing timer fires before playback has drained.
    rt.muted = true;
    rt.media?.flush();
    if (rt.responseActive) rt.grok?.send({ type: 'response.cancel' });
    const stale = () => rt.ended || h.ownerGone || rt.handoff !== h;
    try {
      if (!rt.mediaChannelId) throw new Error('Missing media channel');
      await this.host.ari.mute(rt.mediaChannelId, 'in');
      if (stale()) return;
      if (h.holdBridgeId) {
        await this.stopWaitAudio(h.holdBridgeId).catch(() => undefined);
        await this.host.ari.removeFromBridge(h.holdBridgeId, rt.callerChannelId!).catch(() => undefined);
        if (stale()) return;
        await this.host.ari.addToBridge(rt.bridgeId!, rt.callerChannelId!);
      }
      if (h.listener && !stale()) {
        // Rejoin the same handset as a normal participant to restore speech and keypad input.
        await this.host.ari.removeFromBridge(rt.bridgeId!, h.ownerChannelId);
        if (stale()) return;
        await this.host.ari.addToBridge(rt.bridgeId!, h.ownerChannelId);
        h.listener = undefined;
      }
    } catch (e: any) {
      log('calls', `${rt.rec.id} handoff connect failed: ${e.message}`);
      if (stale()) return;
      await this.failHandoff(rt, 'unavailable');
      return;
    }
    if (stale()) return;
    if (h.holdBridgeId) { void this.host.ari.destroyBridge(h.holdBridgeId).catch(() => undefined); h.holdBridgeId = undefined; }
    info.state = 'connected';
    info.connectedAt = nowIso();
    rt.timers.forEach(clearTimeout); rt.timers = []; // the owner runs the call now: no duration limit or wrap-up prompt
    rt.rec.outcome ??= 'handed_off';
    rt.rec.summary ??= `${config.agentName} handed the call to ${config.ownerName} (${info.mode}).${info.brief ? ` Brief: ${info.brief}` : ''}`;
    this.emitHandoff(rt, 'connected');
    if (config.handoffConnectTone) {
      void this.playConnectTone(h.ownerChannelId).catch(() => log('calls', `${rt.rec.id} handoff tone unavailable`));
    }
    if (info.mode === 'monitored') {
      this.host.operatorMessage(rt, `${config.ownerName} is now talking to the other person. You are a silent monitor: say nothing at all and call no tools, whatever is said, until the call ends.`);
      this.host.records.addTranscript(rt, 'event', `Connected ${config.ownerName} with the other party; ${config.agentName} monitoring silently (from here "caller" lines are both parties)`);
      rt.timers.push(setTimeout(() => void this.detachAi(rt, 'Monitoring time limit reached; call continues without the AI'), config.handoffMonitorMaxSec * 1000));
    } else {
      await this.detachAi(rt, `Connected ${config.ownerName} with the other party; ${config.agentName} left the call`);
    }
    this.host.records.save(rt);
  }

  private async playConnectTone(channelId: string): Promise<void> {
    const id = encodeURIComponent(channelId);
    // Play once on the recipient's channel. Bridge playback would also reach the caller.
    try {
      await this.host.ari.req('POST', `/channels/${id}/play/connect-${id}`, { media: 'tone:!880/180' });
      await sleep(200);
    } finally {
      // Even a non-repeating tone can leave Asterisk waiting for an explicit playback stop.
      await this.host.ari.req('DELETE', `/playbacks/connect-${id}`).catch(e => {
        if (e.status !== 404) throw e;
      });
    }
  }

  /** Drop the agent's realtime session and media leg; the owner and the remote party stay bridged. */
  async detachAi(rt: Runtime, note: string): Promise<void> {
    if (rt.aiDetached || rt.ended) return;
    rt.aiDetached = true;
    rt.muted = true;
    if (rt.rec.handoff?.mode === 'monitored') rt.rec.handoff.monitoringEndedAt = nowIso();
    this.host.records.addTranscript(rt, 'event', note);
    rt.grok?.close();
    rt.media?.close();
    if (rt.mediaChannelId) await this.host.ari.hangup(rt.mediaChannelId).catch(() => undefined);
    this.host.records.save(rt);
  }

  async onOwnerGone(rt: Runtime, cause?: number, causeTxt?: string): Promise<void> {
    const h = rt.handoff, info = rt.rec.handoff;
    if (!h || h.ownerGone) return;
    h.ownerGone = true;
    if (h.timer) clearTimeout(h.timer);
    if (rt.ended) return;
    if (!info) {
      rt.handoff = undefined;
      this.host.records.addTranscript(rt, 'event', h.listener === 'listening' ? 'Live listener left' : 'Live listen unavailable');
      return;
    }
    // Let startHandoff finish moving the caller before returning them from hold.
    if (h.holding || (h.listener && !h.callerHeld && !h.connecting)) return;
    if (info.state === 'connected') {
      rt.rec.endReason ??= 'owner_hangup';
      this.host.records.addTranscript(rt, 'event', `${config.ownerName} hung up`);
      await this.host.hangupCaller(rt); // teardown ends the agent's monitoring leg too
      return;
    }
    if (info.state === 'ringing' || info.state === 'briefing') {
      const c = cause ?? -1;
      const reason = info.state === 'briefing' ? 'owner_hung_up' : BUSY_CAUSES.has(c) ? 'busy' : NOANSWER_CAUSES.has(c) ? 'no_answer' : `unavailable${causeTxt ? ` (${causeTxt})` : cause !== undefined ? ` (cause ${cause})` : ''}`;
      await this.failHandoff(rt, reason);
    }
  }

  /** Owner did not answer (or dropped during the brief): remote party back to the agent, who takes a message. */
  private async failHandoff(rt: Runtime, reason: string): Promise<void> {
    const h = rt.handoff, info = rt.rec.handoff;
    if (!h || !info || rt.ended || (info.state !== 'ringing' && info.state !== 'briefing')) return;
    if (h.timer) clearTimeout(h.timer);
    const wasBriefing = info.state === 'briefing';
    h.listener = undefined;
    info.state = 'failed';
    info.failedAt = nowIso();
    info.failedReason = reason;
    // A private turn may still be streaming. Never reuse that session
    // with the caller if the owner drops or isolation cannot be confirmed.
    if (wasBriefing || h.connecting) {
      rt.ending = true;
      rt.muted = true;
      rt.media?.flush();
      this.emitHandoff(rt, 'failed', { reason });
      rt.rec.endReason ??= 'handoff_interrupted';
      await this.host.hangupCaller(rt);
      return;
    }
    if (!h.ownerGone) { h.ownerGone = true; await this.host.ari.hangup(h.ownerChannelId).catch(() => undefined); }

    if (h.holdBridgeId) {
      await this.stopWaitAudio(h.holdBridgeId).catch(() => undefined);
      await this.host.ari.removeFromBridge(h.holdBridgeId, rt.callerChannelId!).catch(() => undefined);
      void this.host.ari.destroyBridge(h.holdBridgeId).catch(() => undefined);
      h.holdBridgeId = undefined;
      await this.host.ari.addToBridge(rt.bridgeId!, rt.callerChannelId!).catch((e) => log('calls', `${rt.rec.id} return from hold: ${e.message}`));
    }
    if (h.humanAnswer) {
      await this.stopWaitAudio(rt.callerChannelId!, 'channels').catch(() => undefined);
      rt.rec.outcome ??= 'handoff_unanswered';
      rt.rec.summary ??= 'The owner could not take the call.';
    }
    this.host.records.addTranscript(rt, 'event', `Handoff to ${config.ownerName} failed (${reason}); other party back with ${config.agentName}`);
    this.emitHandoff(rt, 'failed', { reason });
    if (h.humanAnswer) { this.host.humanHandoffMissed(rt); return; }
    this.host.operatorMessage(rt, `${config.ownerName} can't take the call right now (${reason.replace(/_/g, ' ')}). The other person is back on the line with you and can hear you again. Apologise briefly, tell them ${config.ownerName} isn't available right now, and offer to take a message: who they are, the message, and a callback number if relevant. When you have it, call take_message, then continue the call or wrap up as normal.`);
    this.host.requestResponse(rt);
  }

  takeMessage(rt: Runtime, a: any): Record<string, unknown> {
    const info = rt.rec.handoff;
    if (info?.state !== 'failed') return { error: `take_message is only for after a failed handoff to ${config.ownerName}. Otherwise put the message in your end_call summary.` };
    if (info.messageSentAt) return { status: 'saved' };
    info.message = {
      from: String(a.from ?? '').slice(0, 300) || 'unknown', message: String(a.message ?? '').slice(0, 2000),
      callback_number: a.callback_number ? String(a.callback_number).slice(0, 40) : null,
    };
    this.host.records.addTranscript(rt, 'event', `Message taken for ${config.ownerName} from ${info.message.from}`);
    this.sendHandoffUnanswered(rt);
    return { status: 'saved', instruction: `The message is on its way to ${config.ownerName}. Confirm briefly that you'll pass it on, then continue or wrap up and call end_call.` };
  }

  /** handoff_unanswered: call-webhook POST (wakes Call Operator) + MCP event, same path as missed_call_screened. */
  sendHandoffUnanswered(rt: Runtime): void {
    const r = rt.rec, info = r.handoff;
    if (info?.state !== 'failed' || info.messageSentAt) return;
    info.messageSentAt = nowIso();
    fireHandoffUnansweredWebhook({
      type: 'handoff_unanswered', call_id: r.id, direction: r.direction, remote_party: r.remoteParty, remote_name: r.callerInfo?.name ?? null,
      objective: r.objective, handoff_mode: info.mode, reason: info.failedReason ?? 'unknown', message: info.message ?? null, summary: r.summary ?? null,
      ...(r.callbackTaskId ? { callback_task_id: r.callbackTaskId } : {}),
      time: formatOwnerTime(new Date(info.failedAt ?? Date.now())), timezone: config.timezone, started_at: r.createdAt,
      instruction: `${config.agentName} tried to put a call through to ${config.ownerName} and they didn't answer. Relay it to them in one or two lines: who it was, the message and any callback number. Don't call back unless they ask.`,
    },r.gateway);
    this.host.emitEvent({ type: 'handoff', call_id: r.id, handoff_status: 'unanswered_message', handoff_mode: info.mode,
      reason: info.failedReason, message: info.message ?? null, summary: r.summary, callback_task_id: r.callbackTaskId });
    log('calls', `${r.id} handoff_unanswered sent (${info.message ? 'message taken' : 'no message'})`);
    this.host.records.save(rt);
  }
}
