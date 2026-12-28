import crypto from 'node:crypto';
import type { Ari } from './ari.ts';
import type { CallStore } from './call-store.ts';
import type { CallRecord } from './call-types.ts';
import { config, log } from './config.ts';
import { maskNumber, lookupCaller, normalizeNumber } from './callers.ts';
import { fireMissedCallWebhook, formatOwnerTime, webhookFor, type MissedCallScreenedPayload } from './operator.ts';

type Gateway = MissedCallScreenedPayload['source'];

/** Gateway screening: a trunk caller is trusted only if caller ID is a real +E.164 number on the trusted list
 *  (extension-style IDs like "1001" never count on a trunk, withheld numbers never do). */
export function trunkCallerAllowed(from: string): boolean {
  const c = lookupCaller(from, true);
  return c.trusted === true && normalizeNumber(from).startsWith('+');
}

export class Screening {
  private ari: Ari;
  private records: CallStore;
  private screenedRings = new Map<string, { from: string; source: Gateway; gateway?:string; dest:string }>();
  /** A call to one gateway must not suppress a notification for the other. */
  private screenedDebounce = new Map<string, { callId: string; firstAt: number; count: number }>();

  constructor(ari: Ari, records: CallStore) {
    this.ari = ari;
    this.records = records;
  }

  /** If the gateway has a screening phone, leave Stasis without answering and let
   *  [screened-ring] dial that extension. Otherwise reject with 486, never answering.
   *  The missed_call_screened webhook is fired only when the extension does not answer (see onScreenedMissed)
   *  or immediately in the 486 path. */
  async rejectScreenedCall(ch: any, from: string, source: Gateway, alreadyRang = false, gateway?:string,
    screenedTarget = config.screenedRingExtension, routedCall?:CallRecord): Promise<void> {
    const dest = alreadyRang ? '' : screenedTarget;
    if (dest) {
      log('calls', `${source} call from ${maskNumber(from) || 'withheld number'} screened: ringing extension ${dest}, not answering`);
      try {
        // Dial rings for 30s. Expire answered calls and lost notifications
        // without inferring a missed call from silence.
        this.screenedRings.set(ch.id, { from, source, gateway, dest });
        setTimeout(() => this.screenedRings.delete(ch.id), 60000).unref();
        await this.ari.continueInDialplan(ch.id, 'screened-ring', 's', 1);
      } catch (e: any) {
        if (!this.screenedRings.delete(ch.id)) return;
        log('calls', `failed to hand screened call to ${dest}: ${e.message}; falling back to reject`);
        await this.ari.hangup(ch.id, 'busy').catch(() => undefined);
        try { this.recordScreenedCall(from, dest, source, gateway); }
        catch (e2: any) { log('calls', `failed to record screened call: ${e2.message}`); }
      }
      return;
    }
    log('calls', `${source} call from ${maskNumber(from) || 'withheld number'} screened out (not in trusted callers): rejected, not answered`);
    await this.ari.hangup(ch.id, 'busy').catch(() => undefined);
    try { this.recordScreenedCall(from, ch.dialplan?.exten ?? config.callerIdNum, source, gateway, routedCall); }
    catch (e: any) { log('calls', `failed to record screened call: ${e.message}`); }
  }

  /** A cancelled ring reports on a Local channel. Consume the original caller and source once. */
  async onScreenedMissed(ch: { id: string }, original: string): Promise<void> {
    const pending = this.screenedRings.get(original);
    if (pending) {
      this.screenedRings.delete(original);
      const { from, source, gateway, dest } = pending;
      log('calls', `screened ${source} call from ${maskNumber(from)}: extension ${dest} did not answer`);
      try { this.recordScreenedCall(from, dest, source, gateway); }
      catch (e: any) { log('calls', `failed to record screened call: ${e.message}`); }
    }
    await this.ari.hangup(ch.id).catch(() => undefined);
  }

  /** Persist a rejected inbound record (masked number only) and maybe fire the missed-call webhook (full number). */
  recordScreenedCall(from: string, destination = config.callerIdNum, source: Gateway = 'landline', gateway?:string,
    routedCall?:CallRecord): { rec: CallRecord; debounced: boolean } {
    const now = Date.now();
    const normalized = normalizeNumber(from);
    const caller = /^\+[1-9]\d{6,14}$/.test(normalized) ? normalized : 'withheld number';
    const key = (gateway ?? source) + ':' + caller;
    const windowMs = config.screenedCallDebounceMs;
    for (const [k, v] of this.screenedDebounce) if (now - v.firstAt >= windowMs) this.screenedDebounce.delete(k);
    const prev = this.screenedDebounce.get(key);
    if (!routedCall && prev && now - prev.firstAt < windowMs) {
      prev.count += 1;
      const rec = this.records.get(prev.callId);
      if (rec) {
        rec.screenedCount = prev.count;
        rec.endedAt = new Date().toISOString();
        this.records.persist(rec);
        log('calls', `screened call ${rec.id} count=${prev.count} (debounced, no extra webhook)`);
        return { rec, debounced: true };
      }
    }
    const id = routedCall?.id ?? `call_${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}_${crypto.randomBytes(3).toString('hex')}`;
    const createdAt = routedCall?.createdAt ?? new Date().toISOString();
    const display = caller === 'withheld number' ? caller : maskNumber(from);
    const line = config.system?.gateways.find(g => g.id === gateway);
    const recipient = webhookFor(gateway);
    const recipientId = recipient?.url ? recipient.id : undefined;
    const rec: CallRecord = {
      id, direction: 'inbound', gateway:routedCall?.gateway ?? gateway, destination:routedCall?.destination ?? destination, remoteParty: display,
      decision:routedCall?.decision ?? { route:'screening', versionId:process.env.PHONE_SYSTEM_REVISION || undefined,
        gatewayName:line?.name ?? (source === 'landline' ? 'Landline' : 'Android'), recipientId,
        recipientName:config.system?.assistants.find(a => a.id === recipientId)?.name },
      ringingAt:routedCall?.ringingAt, ringAttempt:routedCall?.ringAttempt,
      objective: `Screened inbound ${source} call: unknown or withheld caller, not answered.`,
      instructions: '', conversationContext: '', contextPack: '', contact: '', calleeIsOwner: false,
      callerInfo: { known: false, isOwner: false, number: display },
      liveUpdates: [], maxDurationSec: 0, mode: config.mode, status: 'rejected', createdAt, endedAt: new Date().toISOString(),
      endReason: 'screened_unknown_caller', screenedCount: 1, followUps: [],
      transcript: [{ t: createdAt, role: 'event', text: `Screened inbound ${source} call from ${display}: rejected, not answered` }],
      aiSeconds: 0, textItems: 0, bargeIns: 0, estimatedCostUsd: 0,
    };
    this.records.persist(rec);
    this.screenedDebounce.set(key, { callId: id, firstAt: now, count: 1 });
    fireMissedCallWebhook({
      type: 'missed_call_screened', source, call_id: id, direction: 'inbound', status: 'rejected',
      caller, time: formatOwnerTime(new Date(createdAt)), timezone: config.timezone,
      reason: 'screened_unknown_caller', count: 1, started_at: createdAt,
    },gateway);
    return { rec, debounced: false };
  }
}
