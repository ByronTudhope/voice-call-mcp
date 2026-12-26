// One store per bridge. Active records take precedence over persisted snapshots.
import { carrierEstimate } from './rates.ts';
import { config, log } from './config.ts';
import { database } from './store.ts';
import { TERMINAL, type CallEvent, type Runtime, type Role, type CallRecord, type OperatorQuestion } from './call-types.ts';

export class CallStore {
  private calls: Map<string, Runtime>;
  private emitEvent: (event: Omit<CallEvent, 'seq' | 'at'>) => void;

  constructor(calls: Map<string, Runtime>,
              emit: (event: Omit<CallEvent, 'seq' | 'at'>) => void) {
    this.calls = calls;
    this.emitEvent = emit;
  }

  get(callId: string): CallRecord | undefined {
    const live = this.calls.get(callId);
    if (live) return live.rec;
    if (!/^call_\d{14}_[a-f0-9]{6}$/.test(callId)) return undefined;
    const row = database().prepare('SELECT record FROM calls WHERE id = ?').get(callId);
    return row && JSON.parse(String(row.record));
  }

  list(limit = 20): CallRecord[] {
    const rows = database().prepare('SELECT record FROM calls ORDER BY created_at DESC LIMIT ?').all(Math.max(0, limit) + this.calls.size);
    const saved: CallRecord[] = rows.map(row => JSON.parse(String(row.record)));
    return [...[...this.calls.values()].map(rt => rt.rec), ...saved.filter(r => !this.calls.has(r.id))]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, Math.max(0, limit));
  }

  addTranscript(rt: Runtime, role: Role, text: string): void {
    const e = { t: new Date().toISOString(), role, text };
    rt.rec.transcript.push(e);
    this.save(rt);
  }

  save(rt: Runtime): void {
    if (rt.lastStatus !== rt.rec.status) {
      rt.lastStatus = rt.rec.status;
      this.emitEvent({ type: TERMINAL.includes(rt.rec.status) ? 'call_ended' : 'status', call_id: rt.rec.id, status: rt.rec.status, end_reason: rt.rec.endReason });
    }
    if (rt.grok || rt.outboundAnswer) {
      rt.rec.aiSeconds = (rt.grok?.seconds() ?? 0) + (rt.outboundAnswer?.seconds() ?? 0);
      rt.rec.textItems = (rt.grok?.textItems ?? 0) + (rt.outboundAnswer?.textItems() ?? 0);
    }
    rt.rec.estimatedCostUsd = (rt.rec.aiSeconds / 60) * config.costPerMinute + rt.rec.textItems * config.costPerTextItem;
    this.persist(rt.rec, rt.ended);
  }

  persist(record: CallRecord, finished = false): void {
    try {
      database().prepare(`INSERT INTO calls VALUES (?, ?, ?, ?) ON CONFLICT(id)
        DO UPDATE SET record = excluded.record, markdown = coalesce(excluded.markdown, calls.markdown)`)
        .run(record.id, record.createdAt, JSON.stringify(record), finished ? this.markdown(record) : null);
    } catch { log('store', 'Could not save call. Check database permissions and free space.'); }
  }

  saveQuestion(q: OperatorQuestion): void {
    try {
      database().prepare('INSERT OR REPLACE INTO questions VALUES (?, ?, ?)').run(q.id, q.callId, JSON.stringify(q));
    } catch { log('store', 'Could not save operator question. Check database permissions and free space.'); }
  }

  private markdown(r: CallRecord): string {
    const carrier = carrierEstimate(r);
    const lines = [`# ${r.id}`, '', `- Direction: ${r.direction}`, `- Party: ${r.remoteParty}`, `- Status: ${r.status} (${r.endReason ?? ''})`,
      `- Mode: ${r.mode}`, ...(r.handoff ? [`- Handoff: ${r.handoff.mode} ${r.handoff.state}${r.handoff.failedReason ? ` (${r.handoff.failedReason})` : ''}${r.handoff.message ? `; message from ${r.handoff.message.from}: ${r.handoff.message.message}${r.handoff.message.callback_number ? ` (call back ${r.handoff.message.callback_number})` : ''}` : ''}`] : []), `- Objective: ${r.objective}`, `- Outcome: ${r.outcome ?? '-'}`, `- Summary: ${r.summary ?? '-'}`,
      `- Follow-ups: ${r.followUps.join('; ') || '-'}`, `- AI session: ${r.aiSeconds.toFixed(1)} s, text inputs ${r.textItems}, est. $${r.estimatedCostUsd.toFixed(4)}`,
      ...(carrier ? [`- Carrier (${r.gateway}): ${carrier.connected_seconds} s, est. ${carrier.estimated_cost ?? 'unknown'} ${carrier.currency}`] : []),
      '', '## Transcript', '',
      ...r.transcript.map((e) => `- \`${e.t.slice(11, 19)}\` **${e.role}**: ${e.text}`)];
    return lines.join('\n') + '\n';
  }
}
