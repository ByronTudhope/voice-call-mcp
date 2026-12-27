import { z } from 'zod';
import { historyRequest, history, aliases, directoryIndex } from './history.ts';
import { checkUpdates, lastUpdateCheck, updateTrack } from './updates.ts';
import type { Ari } from '../ari.ts';
import type { CallManager } from '../calls.ts';
import { config } from '../config.ts';
import { maintenanceLocked } from '../maintenance.ts';
import { database, saveDocument } from '../store.ts';
import { readOperatorRules } from '../operator.ts';
import { listContacts, listSuggestions, saveContact, removeDashboardContact, editDashboardContact, access, reviewSuggestion } from '../phone-book.ts';
import { callbackSchema, expectCall, listCallbacks } from '../callbacks.ts';
import { previewSchedule } from '../schedules.ts';
import { availableGateways, chooseGateway, eligibleGateways } from '../gateways.ts';
import { carrierEstimate, lookupRate } from '../rates.ts';
import { activatePreferences, discardDeployment, previewConfig, saveSettings, settingsView } from './settings.ts';

export class InvalidEdit extends Error {}
const string = z.string();
const id = string.min(1).max(120);
const changes = z.record(string, string);
const request = z.discriminatedUnion('action', [
  z.object({ action: z.literal(['status', 'contacts', 'settings', 'prompts', 'tasks', 'checkUpdates', 'activatePreferences', 'discardDeployment']) }),
  historyRequest,
  z.object({ action: z.literal('renameDevice'), id, name: string.trim().max(60) }),
  z.object({ action: z.literal('expectCall'), number: string.trim().max(40), objective: string.trim().min(1).max(500), request: callbackSchema }),
  z.object({ action: z.literal('editContact'), contact: z.unknown(), roles: z.array(access).max(50), confirmed: z.boolean() }),
  z.object({ action: z.literal(['call', 'task', 'deleteContact']), id }),
  z.object({ action: z.literal('saveContact'), contact: z.unknown() }),
  z.object({ action: z.literal('suggestion'), id, decision: z.enum(['approve', 'dismiss']), edits: z.unknown() }),
  z.object({ action: z.literal('closeTask'), id, status: z.enum(['completed', 'cancelled']) }),
  z.object({ action: z.literal('savePrompt'), key: z.enum(['base', 'rules', 'default', 'inbound']), text: string, instructions: string.optional() }),
  z.object({ action: z.literal('saveSettings'), changes }),
  z.object({ action: z.literal('schedule'), changes, line: z.enum(['android', 'landline']), at: z.iso.datetime({ offset: true }) }),
  z.object({ action: z.literal('rates'), changes, destination: string.trim().max(20) }),
]);

function routeView(current: typeof config, line: 'android' | 'landline', date: Date) {
  return {
    ...previewSchedule(current.inboundSchedule, line, date, current.timezone),
    voicemail: current.voicemailMode, target: current.handoffTarget, seconds: current.voicemailRingSeconds,
    screening: current.inboundScreening, screenedTarget: current.screenedRingExtension, agent: current.agentName,
  };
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
    if (maintenanceLocked() && ['activatePreferences', 'discardDeployment', 'expectCall', 'editContact', 'renameDevice', 'checkUpdates', 'saveContact', 'deleteContact', 'suggestion', 'closeTask', 'savePrompt', 'saveSettings'].includes(data.action)) {
      throw new InvalidEdit('An update is in progress. Try saving again when it finishes.');
    }
    switch (data.action) {
      case 'checkUpdates':
        try { return await checkUpdates(); }
        catch { throw new InvalidEdit('Could not reach or verify the update service. Try again later.'); }
      case 'renameDevice': {
        if (!devices.some(d => d.id === data.id)) throw new InvalidEdit('This phone is no longer listed.');
        const names = new Map(Object.entries(aliases()));
        if (data.name) names.set(data.id, data.name);
        else names.delete(data.id);
        return saveDocument('device-names', JSON.stringify(Object.fromEntries(names)));
      }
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
        const hourly = Array<number>(24).fill(0);
        const now = Math.floor(Date.now() / 1000);
        for (const row of database().prepare(`SELECT CAST((? - unixepoch(created_at)) / 3600 AS INTEGER) AS age, count(*) AS n
          FROM calls WHERE created_at > ? GROUP BY age`).all(now, new Date((now-86400)*1000).toISOString())) {
          if (Number(row.age) >= 0 && Number(row.age) < 24) hourly[23 - Number(row.age)] = Number(row.n);
        }
        const open = database().prepare("SELECT count(*) AS n FROM callback_tasks WHERE status='open' AND expires_at > ?").get(Date.now());
        const identify = directoryIndex();
        const names = aliases();
        const deviceNames = Object.fromEntries(devices.map(({ id }) => [id,
          (Object.hasOwn(names, id) && names[id]) || identify(id).name || (/^\d+$/.test(id) ? 'Extension ' + id : id)]));
        return {
          devices, deviceNames, aliases: names, track: updateTrack(), refreshed, stale, connected: ari.connected, mode: config.mode, agent: config.agentName,
          maintenance: maintenanceLocked(), update: lastUpdateCheck(),
          active: calls.activeCount(), counts, hourly, callbacks: open?.n, timezone: config.timezone,
          recent: history(undefined, 7).rows,
          routes: (['android', 'landline'] as const).map(line =>
            routeView(config, line, new Date())),
        };
      }
      case 'history': return history(data);
      case 'call': {
        const call = calls.get(data.id);
        if (!call) throw new InvalidEdit('Call no longer available.');
        const questions = database().prepare('SELECT record FROM questions WHERE call_id = ? ORDER BY rowid').all(call.id);
        const party = directoryIndex()(call.remoteParty || (call.direction === 'outbound' ? call.destination : ''));
        return { call, party: { ...party, name: party.name || call.callerInfo?.name }, carrier: carrierEstimate(call),
          questions: questions.map(row => JSON.parse(String(row.record))) };
      }
      case 'contacts': return phoneBook();
      case 'saveContact': return edit(() => saveContact(data.contact));
      case 'editContact': return edit(() => editDashboardContact(data.contact, data.roles, data.confirmed));
      case 'deleteContact': return edit(() => removeDashboardContact(data.id));
      case 'expectCall': return edit(() => expectCall(data.number, data.objective, data.request));
      case 'suggestion': return edit(() => reviewSuggestion(data.id, data.decision, data.edits));
      case 'tasks': {
        const identify = directoryIndex();
        return listCallbacks().map(t => ({ ...t, ...identify(String(t.number)) }));
      }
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
      case 'discardDeployment': return edit(discardDeployment);
      case 'saveSettings':
      case 'activatePreferences': {
        const view = edit(() => data.action === 'saveSettings' ? saveSettings(data.changes) : settingsView());
        if (!view.preferences || !calls.idleForUpdate() || !ari.connected) return view;
        // A scheduled call may be ringing in the dialplan, outside CallManager.
        const channels = await ari.req('GET', '/channels').catch(() => null);
        if (!Array.isArray(channels) || channels.length || !ari.connected || !calls.idleForUpdate() || maintenanceLocked()) return view;
        return edit(activatePreferences);
      }
      case 'schedule': {
        const draft = edit(() => previewConfig(data.changes));
        return routeView(draft, data.line, new Date(data.at));
      }
      case 'rates': {
        const draft = edit(() => previewConfig(data.changes));
        if (!/^\+[1-9]\d{7,14}$/.test(data.destination)) throw new InvalidEdit('Include the country code, starting with +.');
        if (draft.deniedPrefixes.some(prefix => data.destination.startsWith(prefix))) throw new InvalidEdit('This number starts with a blocked prefix.');
        const enabled = draft.androidGwEnabled && draft.realWorldDialling;
        // Prices can be explored with external calls disabled. Never originate a call.
        const lines = enabled ? eligibleGateways(data.destination, draft) : draft.gateways.lines.filter(line => line.enabled &&
          !line.block.some(code => data.destination.startsWith(code)) &&
          (!line.allow.length || line.allow.some(code => data.destination.startsWith(code))));
        const prices = lines.map(line => ({ id: line.id, rate: lookupRate(line, data.destination) }));
        const currency = draft.gateways.currency;
        if (!enabled) return { prices, currency, reason: 'External calls are off. These are estimated prices only.' };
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
