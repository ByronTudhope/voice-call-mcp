import type { DatabaseSync } from 'node:sqlite';
import type { CallDecision, CallEvent, CallRecord, OperatorQuestion, TranscriptEntry } from './call-types.ts';
import { carrierEstimate } from './rates.ts';

export function createHistory(db: DatabaseSync): void {
  db.exec(`
    ALTER TABLE calls RENAME TO legacy_calls;
    ALTER TABLE questions RENAME TO legacy_questions;
    CREATE TABLE call_records (
      id TEXT PRIMARY KEY, created_at TEXT NOT NULL, direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),
      status TEXT NOT NULL, destination TEXT, remote_party TEXT, line_id TEXT, contact_id TEXT, expected_call_id TEXT,
      config_version_id TEXT, event_agent_id TEXT, routing_snapshot TEXT CHECK(routing_snapshot IS NULL OR json_valid(routing_snapshot)),
      ringing_at TEXT, answered_at TEXT, ended_at TEXT, original_name TEXT, gateway_name TEXT,
      metadata TEXT NOT NULL CHECK(json_valid(metadata)), content_removed_at TEXT
    ) STRICT;
    CREATE INDEX history_by_time ON call_records(created_at DESC);
    CREATE INDEX history_expected_calls ON call_records(expected_call_id);
    CREATE TABLE call_content (
      call_id TEXT PRIMARY KEY REFERENCES call_records(id) ON DELETE CASCADE,
      objective TEXT, instructions TEXT, context TEXT, context_pack TEXT, contact_notes TEXT, summary TEXT,
      follow_ups TEXT CHECK(follow_ups IS NULL OR json_valid(follow_ups)),
      updates TEXT CHECK(updates IS NULL OR json_valid(updates)), caller_note TEXT,
      handoff_brief TEXT, handoff_message TEXT CHECK(handoff_message IS NULL OR json_valid(handoff_message)),
      markdown TEXT
    ) STRICT;
    CREATE TABLE transcript_entries (
      call_id TEXT NOT NULL REFERENCES call_records(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL CHECK(seq >= 0), at TEXT NOT NULL, role TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(call_id,seq)
    ) STRICT;
    CREATE TABLE operator_questions (
      id TEXT PRIMARY KEY, call_id TEXT NOT NULL REFERENCES call_records(id) ON DELETE CASCADE,
      question TEXT NOT NULL, urgency TEXT, asked_at TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','answered','expired')),
      answer TEXT, answered_at TEXT
    ) STRICT;
    CREATE INDEX history_questions_by_call ON operator_questions(call_id,asked_at);
    CREATE TABLE unresolved_questions (
      id TEXT PRIMARY KEY, original_call_id TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record))
    ) STRICT;
    CREATE TABLE call_legs (
      call_id TEXT NOT NULL REFERENCES call_records(id) ON DELETE CASCADE, id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('dial','ring','transfer')), extension_id TEXT, line_id TEXT,
      target_number TEXT, target_name TEXT, mode TEXT, requested_by TEXT, state TEXT NOT NULL,
      started_at TEXT NOT NULL, answered_at TEXT, ended_at TEXT, reason TEXT,
      PRIMARY KEY(call_id,id)
    ) STRICT;
    CREATE TABLE call_events (
      call_id TEXT NOT NULL REFERENCES call_records(id) ON DELETE CASCADE, seq INTEGER NOT NULL,
      occurred_at TEXT NOT NULL, event_type TEXT NOT NULL, status TEXT, reason_code TEXT, leg_id TEXT,
      PRIMARY KEY(call_id,seq),
      FOREIGN KEY(call_id,leg_id) REFERENCES call_legs(call_id,id)
    ) STRICT;
    CREATE TABLE deliveries (
      call_id TEXT NOT NULL, event_seq INTEGER NOT NULL, attempt INTEGER NOT NULL CHECK(attempt > 0),
      agent_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('delivered','failed')),
      attempted_at TEXT NOT NULL, included_transcript INTEGER NOT NULL CHECK(included_transcript IN (0,1)),
      http_status INTEGER CHECK(http_status BETWEEN 100 AND 599),
      PRIMARY KEY(call_id,event_seq,attempt),
      FOREIGN KEY(call_id,event_seq) REFERENCES call_events(call_id,seq) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE call_costs (
      call_id TEXT NOT NULL REFERENCES call_records(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('carrier','voice_time','voice_text')), quantity REAL NOT NULL,
      unit TEXT NOT NULL CHECK(unit IN ('seconds','items')), prefix TEXT, rate_micros INTEGER,
      currency TEXT NOT NULL, amount_micros INTEGER,
      PRIMARY KEY(call_id,kind)
    ) STRICT;
    CREATE TABLE retention_policy (
      id INTEGER PRIMARY KEY CHECK(id = 1), history_days INTEGER CHECK(history_days BETWEEN 1 AND 36500),
      content_days INTEGER CHECK(content_days BETWEEN 1 AND 36500),
      CHECK(history_days IS NULL OR content_days IS NULL OR content_days <= history_days)
    ) STRICT;
    INSERT INTO retention_policy VALUES (1,NULL,NULL);
    CREATE VIEW calls AS
    SELECT r.id,r.created_at,
      json_patch(
        json_object('id',r.id,'createdAt',r.created_at,'direction',r.direction,'status',r.status,
          'objective',coalesce(c.objective,''),'instructions',coalesce(c.instructions,''),
          'conversationContext',coalesce(c.context,''),'contextPack',coalesce(c.context_pack,''),
          'contact',coalesce(c.contact_notes,''),'summary',c.summary,'followUps',json(coalesce(c.follow_ups,'[]')),
          'liveUpdates',json(coalesce(c.updates,'[]')),
          'transcript',json(coalesce((SELECT json_group_array(json_object('t',at,'role',role,'text',body) ORDER BY seq)
            FROM transcript_entries t WHERE t.call_id = r.id),'[]'))),
        json_patch(r.metadata,json_object('destination',r.destination,'remoteParty',r.remote_party,'gateway',r.line_id,
          'contactId',r.contact_id,'callbackTaskId',r.expected_call_id,'decision',json(r.routing_snapshot),
          'ringingAt',r.ringing_at,'answeredAt',r.answered_at,'endedAt',r.ended_at,
          'callerInfo',CASE WHEN json_type(r.metadata,'$.callerInfo') = 'object'
            THEN json_set(json_extract(r.metadata,'$.callerInfo'),'$.note',c.caller_note) END,
          'handoff',CASE WHEN json_type(r.metadata,'$.handoff') = 'object'
            THEN json_patch(json_extract(r.metadata,'$.handoff'),json_object('brief',c.handoff_brief,'message',json(c.handoff_message))) END))
      ) AS record,c.markdown
    FROM call_records r LEFT JOIN call_content c ON c.call_id=r.id;
    CREATE TRIGGER delete_call_from_view INSTEAD OF DELETE ON calls BEGIN
      DELETE FROM call_records WHERE id=OLD.id;
    END;
    CREATE VIEW questions AS
      SELECT id,call_id,json_patch(json_object('id',id,'callId',call_id,'question',question,'askedAt',asked_at,'status',status),
        json_patch('{}',json_object('urgency',urgency,'answer',answer,'answeredAt',answered_at))) AS record,asked_at
      FROM operator_questions
      UNION ALL SELECT id,original_call_id,record,json_extract(record,'$.askedAt') FROM unresolved_questions;
  `);
  for (const row of db.prepare('SELECT record,markdown FROM legacy_calls').iterate()) {
    const record = JSON.parse(String(row.record)) as CallRecord;
    const containsKeypad = record.transcript?.some(turn => turn.role === 'dtmf_in' || turn.role === 'dtmf_out');
    writeCall(db,record,row.markdown === null || containsKeypad ? null : String(row.markdown));
  }
  const exists = db.prepare('SELECT 1 FROM call_records WHERE id = ?');
  for (const row of db.prepare('SELECT * FROM legacy_questions').iterate()) {
    if (exists.get(row.call_id)) writeQuestion(db,JSON.parse(String(row.record)) as OperatorQuestion);
    else db.prepare('INSERT INTO unresolved_questions VALUES (?,?,?)').run(row.id,row.call_id,row.record);
  }
  db.exec('DROP TABLE legacy_questions; DROP TABLE legacy_calls');
}

function json(value: unknown): string | null {
  return value == null ? null : JSON.stringify(value);
}

function decisionJson(decision?: CallDecision) {
  if (!decision) return null;
  const { versionId, route, ruleId, ruleName, extensionId, extensionName, extensionNumber, lineName,
    gatewayName, assistantId, assistantName, recipientId, recipientName, provider, model, voice, language,
    currency, ringSeconds, fallback, maxSeconds, contactName, transferExtensionId, transferNumber, transferName } = decision;
  return json({ versionId, route, ruleId, ruleName, extensionId, extensionName, extensionNumber, lineName,
    gatewayName, assistantId, assistantName, recipientId, recipientName, provider, model, voice, language,
    currency, ringSeconds, fallback, maxSeconds, contactName, transferExtensionId, transferNumber, transferName });
}

export function storedTurn(entry: TranscriptEntry): TranscriptEntry {
  if (entry.role !== 'dtmf_in' && entry.role !== 'dtmf_out') return entry;
  return { ...entry, text:'Keypad input' };
}

function reasonCode(value?: string) {
  const code = /^([a-z_]+)(?:[ :]|$)/.exec(value ?? '')?.[1];
  return code || null;
}

type HistoryWrite = Pick<CallRecord,'id'|'createdAt'|'direction'|'status'> & Partial<CallRecord>;

export function writeCall(db: DatabaseSync, r: HistoryWrite, markdown: string | null, rates?: { minute: number; item: number }): void {
  const { callerInfo: caller, handoff: transfer } = r;
  const session = r.sessionContext;
  const carrierRate = r.carrierRate && {currency:r.carrierRate.currency,prefix:r.carrierRate.prefix,perMinute:r.carrierRate.perMinute};
  const outboundVoicemail = r.outboundVoicemail && {state:r.outboundVoicemail.state,reason:r.outboundVoicemail.reason};
  const metadata = {
    gatewayReason:r.gatewayReason, carrierRate, voicemail:r.voicemail, outboundVoicemail,
    humanHandoffMode:r.humanHandoffMode, language:r.language, greetingId:r.greetingId, calleeIsOwner:r.calleeIsOwner,
    handoffMode:r.handoffMode, maxDurationSec:r.maxDurationSec, mode:r.mode, endReason:reasonCode(r.endReason) ?? undefined,
    screenedCount:r.screenedCount, hangupCause:r.hangupCause, outcome:reasonCode(r.outcome) ?? undefined,
    aiSeconds:r.aiSeconds, textItems:r.textItems, bargeIns:r.bargeIns, estimatedCostUsd:r.estimatedCostUsd,
    sessionContext:session && {chars:session.chars,has_default_profile:session.has_default_profile,
      has_default_instructions:session.has_default_instructions,has_context_pack:session.has_context_pack,
      has_conversation_context:session.has_conversation_context,prompt_source:session.prompt_source,prompt_hash:session.prompt_hash,
      persona_name:session.persona_name,has_persona:session.has_persona,has_ai_honesty_guardrail:session.has_ai_honesty_guardrail,
      has_privacy_rules:session.has_privacy_rules,has_contact:session.has_contact,callee_is_owner:session.callee_is_owner,
      has_non_owner_rule:session.has_non_owner_rule},
    callerInfo:caller && { known:caller.known,name:caller.name,trusted:caller.trusted,isOwner:caller.isOwner,
      number:caller.number,contactId:caller.contactId },
    handoff:transfer && { mode:transfer.mode,state:transfer.state,requestedBy:transfer.requestedBy,target:transfer.target,
      requestedAt:transfer.requestedAt,answeredAt:transfer.answeredAt,connectedAt:transfer.connectedAt,failedAt:transfer.failedAt,
      failedReason:reasonCode(transfer.failedReason) ?? undefined,monitoringEndedAt:transfer.monitoringEndedAt,messageSentAt:transfer.messageSentAt },
  };
  db.prepare(`INSERT INTO call_records(id,created_at,direction,status,destination,remote_party,line_id,contact_id,expected_call_id,
    config_version_id,event_agent_id,routing_snapshot,ringing_at,answered_at,ended_at,original_name,gateway_name,metadata)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,
      contact_id=excluded.contact_id,expected_call_id=excluded.expected_call_id,ringing_at=excluded.ringing_at,
      answered_at=excluded.answered_at,ended_at=excluded.ended_at,
      -- A later call save must preserve the dashboard's read marker.
      metadata=CASE WHEN json_extract(call_records.metadata,'$.voicemailReadAt') IS NULL THEN excluded.metadata
        ELSE json_set(excluded.metadata,'$.voicemailReadAt',json_extract(call_records.metadata,'$.voicemailReadAt')) END`).run(
    r.id,r.createdAt,r.direction,r.status,r.destination ?? null,r.remoteParty ?? null,r.gateway ?? null,r.contactId ?? null,
    r.callbackTaskId ?? null,r.decision?.versionId ?? null,r.decision?.recipientId ?? null,decisionJson(r.decision),
    r.ringingAt ?? null,r.answeredAt ?? null,r.endedAt ?? null,caller?.name ?? r.decision?.contactName ?? null,
    r.decision?.gatewayName ?? null,JSON.stringify(metadata));
  if (!db.prepare('SELECT content_removed_at FROM call_records WHERE id = ?').get(r.id)?.content_removed_at) {
    const turns = (r.transcript ?? []).map(storedTurn);
    db.prepare(`INSERT INTO call_content VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(call_id) DO UPDATE SET objective=excluded.objective,instructions=excluded.instructions,context=excluded.context,
      context_pack=excluded.context_pack,contact_notes=excluded.contact_notes,summary=excluded.summary,
      follow_ups=excluded.follow_ups,updates=excluded.updates,caller_note=excluded.caller_note,
      handoff_brief=excluded.handoff_brief,handoff_message=excluded.handoff_message,
      markdown=coalesce(excluded.markdown,call_content.markdown)`).run(
      r.id,r.objective ?? null,r.instructions ?? null,r.conversationContext ?? null,r.contextPack ?? null,r.contact ?? null,r.summary ?? null,
      json(r.followUps),json(r.liveUpdates),caller?.note ?? null,transfer?.brief ?? null,json(transfer?.message),markdown);
    const nextSeq = Number(db.prepare('SELECT coalesce(max(seq)+1,0) AS n FROM transcript_entries WHERE call_id = ?').get(r.id)?.n);
    const turn = db.prepare('INSERT INTO transcript_entries VALUES (?,?,?,?,?)');
    for (let seq = nextSeq; seq < turns.length; seq++) {
      const {t,role,text} = turns[seq];
      turn.run(r.id,seq,t,role,text);
    }
  }
  const leg = db.prepare(`INSERT INTO call_legs VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(call_id,id) DO UPDATE SET state=excluded.state,answered_at=excluded.answered_at,
    ended_at=excluded.ended_at,reason=excluded.reason`);
  if (r.direction === 'outbound') {
    leg.run(r.id,'dial','dial',r.decision?.extensionId ?? null,r.gateway ?? null,r.destination ?? null,
      r.decision?.extensionName ?? null,null,null,r.status,r.createdAt,r.answeredAt ?? null,r.endedAt ?? null,reasonCode(r.endReason));
  }
  if (r.ringAttempt && r.decision?.extensionNumber) {
    const ring = r.ringAttempt;
    leg.run(r.id,'initial-ring','ring',r.decision.extensionId ?? null,null,r.decision.extensionNumber,
      r.decision.extensionName ?? null,null,'routing',ring.state,ring.startedAt,ring.answeredAt ?? null,ring.endedAt ?? null,null);
  }
  if (transfer) {
    const targetNumber = transfer.target;
    const decision = r.decision;
    leg.run(r.id,'transfer:' + transfer.requestedAt,'transfer',
      decision?.transferNumber === targetNumber ? decision?.transferExtensionId ?? null : null,
      null,targetNumber,decision?.transferNumber === targetNumber ? decision?.transferName ?? null : null,
      transfer.mode,transfer.requestedBy,transfer.state,transfer.requestedAt,transfer.answeredAt ?? null,
      transfer.failedAt ?? r.endedAt ?? null,reasonCode(transfer.failedReason));
  }
  const cost = db.prepare(`INSERT INTO call_costs VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(call_id,kind)
    DO UPDATE SET quantity=excluded.quantity,amount_micros=excluded.amount_micros`);
  const carrier = r.carrierRate && carrierEstimate(r);
  if (carrier) cost.run(r.id,'carrier',carrier.connected_seconds,'seconds',carrier.prefix,micros(carrier.per_minute),
    carrier.currency,carrier.per_minute === null ? null : micros(carrier.per_minute * carrier.connected_seconds / 60));
  if (rates) {
    const aiSeconds = r.aiSeconds ?? 0, textItems = r.textItems ?? 0;
    cost.run(r.id,'voice_time',aiSeconds,'seconds',null,micros(rates.minute),'USD',micros(aiSeconds * rates.minute / 60));
    cost.run(r.id,'voice_text',textItems,'items',null,micros(rates.item),'USD',micros(textItems * rates.item));
  }
}

function micros(value: number | null) {
  if (value === null) return null;
  const result = Math.round(value * 1e6);
  return Number.isSafeInteger(result) ? result : null;
}

export function writeQuestion(db: DatabaseSync, q: OperatorQuestion): void {
  db.prepare(`INSERT INTO operator_questions
    SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM call_records WHERE id=? AND content_removed_at IS NULL)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status,answer=excluded.answer,answered_at=excluded.answered_at
      WHERE operator_questions.call_id=excluded.call_id`).run(
    q.id,q.callId,q.question,q.urgency ?? null,q.askedAt,q.status,q.answer ?? null,q.answeredAt ?? null,q.callId);
}

export function expireQuestions(db: DatabaseSync): void {
  db.exec(`UPDATE operator_questions SET status='expired' WHERE status='pending';
    UPDATE unresolved_questions SET record=json_set(record,'$.status','expired') WHERE json_extract(record,'$.status')='pending'`);
}

function appendEvent(db: DatabaseSync, callId: string, at: string, type: string, status: string | null,
    reason: string | null, legId?: string): number | undefined {
  const row = db.prepare(`INSERT INTO call_events (call_id,seq,occurred_at,event_type,status,reason_code,leg_id)
    SELECT id,coalesce((SELECT max(seq) FROM call_events WHERE call_id=call_records.id),0)+1,?,?,?,?,?
    FROM call_records WHERE id=? RETURNING seq`).get(at,type,status,reason,legId ?? null,callId);
  return row && Number(row.seq);
}

export function recordEvent(db: DatabaseSync, event: CallEvent): void {
  const leg = event.type === 'handoff' && db.prepare(`
    SELECT id FROM call_legs WHERE call_id=? AND kind='transfer' ORDER BY started_at DESC LIMIT 1
  `).get(event.call_id);
  appendEvent(db,event.call_id,event.at,event.type,event.status ?? event.handoff_status ?? null,
    reasonCode(event.end_reason ?? event.reason),leg ? String(leg.id) : undefined);
}

export function recordDelivery(db: DatabaseSync, entry: {
  callId: string; agentId: string; eventType: string; status: 'delivered' | 'failed'; attemptedAt: string;
  includedTranscript: boolean; httpStatus?: number;
}): void {
  const seq = appendEvent(db,entry.callId,entry.attemptedAt,entry.eventType,null,null);
  if (seq !== undefined) db.prepare('INSERT INTO deliveries VALUES (?,?,1,?,?,?,?,?)').run(
    entry.callId,seq,entry.agentId,entry.status,entry.attemptedAt,Number(entry.includedTranscript),entry.httpStatus ?? null);
}

export function retentionPolicy(db: DatabaseSync) {
  const row = db.prepare('SELECT history_days,content_days FROM retention_policy WHERE id=1').get()!;
  return { historyDays: row.history_days === null ? null : Number(row.history_days),
    contentDays: row.content_days === null ? null : Number(row.content_days) };
}

export function pruneHistory(db: DatabaseSync, now = Date.now()): void {
  const { historyDays, contentDays } = retentionPolicy(db);
  const cutoff = (days: number) => new Date(now - days * 86_400_000).toISOString();
  const terminalAge = "coalesce(ended_at,CASE WHEN status NOT IN ('queued','ringing','answered') THEN created_at END)";
  if (historyDays !== null) db.prepare(`DELETE FROM call_records WHERE ${terminalAge} < ?`).run(cutoff(historyDays));
  if (contentDays !== null) {
    const removed = new Date(now).toISOString();
    db.prepare(`UPDATE call_records SET content_removed_at=? WHERE ${terminalAge} < ? AND content_removed_at IS NULL`)
      .run(removed,cutoff(contentDays));
    for (const table of ['call_content','transcript_entries','operator_questions']) {
      db.prepare(`DELETE FROM ${table} WHERE call_id IN (SELECT id FROM call_records WHERE content_removed_at IS NOT NULL)`).run();
    }
  }
  const orphanDays = contentDays ?? historyDays;
  if (orphanDays !== null) db.prepare("DELETE FROM unresolved_questions WHERE json_extract(record,'$.askedAt') < ?").run(cutoff(orphanDays));
}
