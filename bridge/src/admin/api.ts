import { z } from 'zod';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ari } from '../ari.ts';
import type { CallManager } from '../calls.ts';
import { config } from '../config.ts';
import { maintenanceLocked } from '../maintenance.ts';
import { database, saveDocument } from '../store.ts';
import { readOperatorRules } from '../operator.ts';
import { listContacts, listSuggestions, saveContact, deleteContact, reviewSuggestion } from '../phone-book.ts';
import { listCallbacks } from '../callbacks.ts';
import { previewSchedule } from '../schedules.ts';
import { availableGateways, chooseGateway, eligibleGateways } from '../gateways.ts';
import { carrierEstimate, lookupRate } from '../rates.ts';
import { previewConfig, saveSettings, settingsView } from './settings.ts';

export class InvalidEdit extends Error {}
const updateStatus = z.object({
  checked_at: z.iso.datetime({ offset: true }),
  track: z.enum(['stable', 'beta', 'development']),
  current: z.string().max(100),
  revision: z.string().regex(/^(?:sha256:[0-9a-f]{64}|[0-9a-f]{40})$/),
  target: z.string().max(100),
  target_revision: z.string().regex(/^[0-9a-f]{40}$/),
});

function lastUpdateCheck() {
  try {
    const text = readFileSync(join(config.dataDir, 'update-status.json'), 'utf8');
    return updateStatus.parse(JSON.parse(text));
  } catch { return null; }
}

const string = z.string();
const id = string.min(1).max(120);
const changes = z.record(string, string);
const request = z.discriminatedUnion('action', [
  z.object({ action: z.literal(['status', 'contacts', 'settings', 'prompts', 'tasks']) }),
  z.object({ action: z.literal('history'), offset: z.int().nonnegative().default(0), search: string.max(200).default('') }),
  z.object({ action: z.literal(['call', 'task', 'deleteContact']), id }),
  z.object({ action: z.literal('saveContact'), contact: z.unknown() }),
  z.object({ action: z.literal('suggestion'), id, decision: z.enum(['approve', 'dismiss']), edits: z.unknown() }),
  z.object({ action: z.literal('closeTask'), id, status: z.enum(['completed', 'cancelled']) }),
  z.object({ action: z.literal('savePrompt'), key: z.enum(['base', 'rules', 'default', 'inbound']), text: string, instructions: string.optional() }),
  z.object({ action: z.literal('saveSettings'), changes }),
  z.object({ action: z.literal('schedule'), changes, line: z.enum(['android', 'landline']), at: z.iso.datetime({ offset: true }) }),
  z.object({ action: z.literal('rates'), changes, destination: string.trim().max(20) }),
]);

function history(search: string, offset: number) {
  const rows = database().prepare(`SELECT id, created_at AS createdAt,
    json_extract(record,'$.direction') AS direction, json_extract(record,'$.status') AS status,
    json_extract(record,'$.remoteParty') AS number, json_extract(record,'$.callerInfo.name') AS name,
    json_extract(record,'$.contactId') AS contactId, json_extract(record,'$.gateway') AS gateway,
    json_extract(record,'$.outcome') AS outcome, json_extract(record,'$.callbackTaskId') AS callbackTaskId
    FROM calls WHERE ? = '' OR instr(lower(coalesce(json_extract(record,'$.remoteParty'),'') || ' ' ||
      coalesce(json_extract(record,'$.callerInfo.name'),'') || ' ' || id), lower(?)) > 0
    ORDER BY created_at DESC, id DESC LIMIT 26 OFFSET ?`).all(search, search, offset);
  return { rows: rows.slice(0, 25), more: rows.length > 25 };
}

function promptView(calls: CallManager) {
  const { text, source } = calls.getBasePrompt();
  return { base: { text, source }, rules: { text: readOperatorRules() }, default: calls.defaults, inbound: calls.inbound };
}

function phoneBook() {
  return { contacts: listContacts(), suggestions: listSuggestions() };
}

function edit<T>(work: () => T): T {
  try { return work(); }
  catch (e) {
    if (e instanceof Error && e.constructor === Error && !('code' in e) && e.message.length <= 220) throw new InvalidEdit(e.message);
    throw new InvalidEdit('Could not save. Check the values and storage permissions.');
  }
}

export function adminApi(calls: CallManager, ari: Ari) {
  let devices: { id: string; state: string; channels: number }[] = [];
  let refreshed: number | null = null;

  return async (input: unknown) => {
    const data = request.parse(input);
    if (maintenanceLocked() && ['saveContact', 'deleteContact', 'suggestion', 'closeTask', 'savePrompt', 'saveSettings'].includes(data.action)) {
      throw new InvalidEdit('An update is in progress. Try saving again when it finishes.');
    }
    switch (data.action) {
      case 'status': {
        let stale = true;
        if (ari.connected) {
          try {
            const list = z.array(z.object({ resource: string, state: string, channel_ids: z.array(string).default([]) }))
              .parse(await ari.req('GET', '/endpoints/PJSIP'));
            devices = list.map(item => ({ id: item.resource, state: item.state, channels: item.channel_ids.length }));
            refreshed = Date.now();
            stale = false;
          } catch { /* Display the previous sample with its timestamp. */ }
        }
        const counts = database().prepare(`SELECT count(*) AS total,
          count(*) FILTER (WHERE created_at >= ?) AS recent FROM calls`).get(new Date(Date.now() - 86400000).toISOString());
        const open = database().prepare("SELECT count(*) AS n FROM callback_tasks WHERE status='open' AND expires_at > ?").get(Date.now());
        return {
          devices, refreshed, stale, connected: ari.connected, mode: config.mode, agent: config.agentName,
          maintenance: maintenanceLocked(), update: lastUpdateCheck(),
          active: calls.activeCount(), counts, callbacks: open?.n, timezone: config.timezone,
          recent: history('', 0).rows.slice(0, 6),
          routes: (['android', 'landline'] as const).map(line =>
            previewSchedule(config.inboundSchedule, line, new Date(), config.timezone)),
        };
      }
      case 'history': return history(data.search.trim(), data.offset);
      case 'call': {
        const call = calls.get(data.id);
        if (!call) throw new InvalidEdit('Call no longer available.');
        const questions = database().prepare('SELECT record FROM questions WHERE call_id = ? ORDER BY rowid').all(call.id);
        return { call, carrier: carrierEstimate(call), questions: questions.map(row => JSON.parse(String(row.record))) };
      }
      case 'contacts': return phoneBook();
      case 'saveContact': return edit(() => saveContact(data.contact));
      case 'deleteContact': return edit(() => deleteContact(data.id));
      case 'suggestion': return edit(() => reviewSuggestion(data.id, data.decision, data.edits));
      case 'tasks': return listCallbacks();
      case 'task': {
        const task = database().prepare(`SELECT purpose, pack FROM callback_tasks
          WHERE id = ? AND (status = 'pending' OR (status = 'open' AND expires_at > ?))`).get(data.id, Date.now());
        const links = database().prepare("SELECT id FROM calls WHERE json_extract(record,'$.callbackTaskId') = ? ORDER BY created_at").all(data.id);
        return { purpose: task?.purpose, pack: task && JSON.parse(String(task.pack)), links };
      }
      case 'closeTask': return edit(() => calls.closeCallback(data.id, data.status));
      case 'prompts': return promptView(calls);
      case 'savePrompt':
        return edit(() => {
          if (data.key === 'base') calls.setBasePrompt(data.text);
          if (data.key === 'rules') {
            if (!data.text.trim() || data.text.length > 100_000) throw new Error('Use 1–100,000 characters for operator rules.');
            saveDocument('rules', data.text);
          }
          if (data.key === 'default') calls.setDefaultContext({ profile: data.text, instructions: data.instructions });
          if (data.key === 'inbound') {
            if (data.text.length + (data.instructions?.length ?? 0) > config.maxPackChars) throw new Error('Inbound context is too long.');
            calls.setInboundContext({ context: data.text, instructions: data.instructions });
          }
          return promptView(calls);
        });
      case 'settings': return settingsView();
      case 'saveSettings': return edit(() => saveSettings(data.changes));
      case 'schedule': {
        const draft = edit(() => previewConfig(data.changes));
        return previewSchedule(draft.inboundSchedule, data.line, new Date(data.at), draft.timezone);
      }
      case 'rates': {
        const draft = edit(() => previewConfig(data.changes));
        const lines = edit(() => eligibleGateways(data.destination, draft));
        const prices = lines.map(line => ({ id: line.id, rate: lookupRate(line, data.destination) }));
        const currency = draft.gateways.currency;
        try {
          const available = await availableGateways(data.destination, draft, ari);
          const { line, reason } = chooseGateway(data.destination, draft.gateways, available);
          return { prices, currency, selected: line.id, reason };
        } catch {
          return { prices, currency, reason: 'No eligible route is available. Check the line state, rates and fallback.' };
        }
      }
    }
  };
}
