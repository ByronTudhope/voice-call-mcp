// One store per bridge. Active records take precedence over persisted snapshots.
import fs from 'node:fs';
import path from 'node:path';
import { carrierEstimate } from './rates.ts';
import { config, log } from './config.ts';
import { callsDir, writeJson, readJson, appendLine } from './store.ts';
import { TERMINAL, type CallEvent, type Runtime, type Role, type CallRecord, type OperatorQuestion } from './call-types.ts';

export class CallStore {
  private calls: Map<string, Runtime>;
  private questions: Map<string, OperatorQuestion>;
  private emitEvent: (event: Omit<CallEvent, 'seq' | 'at'>) => void;

  constructor(calls: Map<string, Runtime>, questions: Map<string, OperatorQuestion>,
              emit: (event: Omit<CallEvent, 'seq' | 'at'>) => void) {
    this.calls = calls;
    this.questions = questions;
    this.emitEvent = emit;
  }

  get(callId: string): CallRecord | undefined {
    const live = this.calls.get(callId);
    if (live) return live.rec;
    if (!/^call_\d{14}_[a-f0-9]{6}$/.test(callId)) return undefined;
    return readJson<CallRecord>(path.join(callsDir(), `${callId}.json`));
  }

  list(limit = 20): CallRecord[] {
    const fromDisk: CallRecord[] = [];
    try {
      for (const f of fs.readdirSync(callsDir())) {
        if (!f.endsWith('.json')) continue;
        const id = f.slice(0, -5);
        if (this.calls.has(id)) continue;
        const r = readJson<CallRecord>(path.join(callsDir(), f));
        if (r) fromDisk.push(r);
      }
    } catch { /* no dir yet */ }
    return [...[...this.calls.values()].map((r) => r.rec), ...fromDisk]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }

  addTranscript(rt: Runtime, role: Role, text: string): void {
    const e = { t: new Date().toISOString(), role, text };
    rt.rec.transcript.push(e);
    try { appendLine(path.join(callsDir(), `${rt.rec.id}.transcript.jsonl`), JSON.stringify(e)); } catch { /* dir missing */ }
    this.save(rt);
  }

  private saveTimer = new Map<string, NodeJS.Timeout>();
  save(rt: Runtime): void {
    if (rt.lastStatus !== rt.rec.status) {
      rt.lastStatus = rt.rec.status;
      this.emitEvent({ type: TERMINAL.includes(rt.rec.status) ? 'call_ended' : 'status', call_id: rt.rec.id, status: rt.rec.status, end_reason: rt.rec.endReason });
    }
    if (rt.grok) { rt.rec.aiSeconds = rt.grok.seconds(); rt.rec.textItems = rt.grok.textItems; }
    rt.rec.estimatedCostUsd = (rt.rec.aiSeconds / 60) * config.costPerMinute + rt.rec.textItems * config.costPerTextItem;
    if (this.saveTimer.has(rt.rec.id)) return;
    this.saveTimer.set(rt.rec.id, setTimeout(() => {
      this.saveTimer.delete(rt.rec.id);
      try { writeJson(path.join(callsDir(), `${rt.rec.id}.json`), rt.rec); } catch (e: any) { log('store', e.message); }
    }, rt.ended ? 0 : 200));
  }

  saveQuestions(): void {
    try { writeJson(path.join(config.dataDir, 'questions.json'), [...this.questions.values()].slice(-200)); } catch (e: any) { log('store', e.message); }
  }

  writeTranscriptMd(r: CallRecord): void {
    const carrier = carrierEstimate(r);
    const lines = [`# ${r.id}`, '', `- Direction: ${r.direction}`, `- Party: ${r.remoteParty}`, `- Status: ${r.status} (${r.endReason ?? ''})`,
      `- Mode: ${r.mode}`, ...(r.handoff ? [`- Handoff: ${r.handoff.mode} ${r.handoff.state}${r.handoff.failedReason ? ` (${r.handoff.failedReason})` : ''}${r.handoff.message ? `; message from ${r.handoff.message.from}: ${r.handoff.message.message}${r.handoff.message.callback_number ? ` (call back ${r.handoff.message.callback_number})` : ''}` : ''}`] : []), `- Objective: ${r.objective}`, `- Outcome: ${r.outcome ?? '-'}`, `- Summary: ${r.summary ?? '-'}`,
      `- Follow-ups: ${r.followUps.join('; ') || '-'}`, `- AI session: ${r.aiSeconds.toFixed(1)} s, text inputs ${r.textItems}, est. $${r.estimatedCostUsd.toFixed(4)}`,
      ...(carrier ? [`- Carrier (${r.gateway}): ${carrier.connected_seconds} s, est. ${carrier.estimated_cost ?? 'unknown'} ${carrier.currency}`] : []),
      '', '## Transcript', '',
      ...r.transcript.map((e) => `- \`${e.t.slice(11, 19)}\` **${e.role}**: ${e.text}`)];
    try { fs.writeFileSync(path.join(callsDir(), `${r.id}.transcript.md`), lines.join('\n') + '\n'); } catch (e: any) { log('store', e.message); }
  }
}
