import { applyPhones, PhoneSetupError } from './install.ts';
import { z } from 'zod';
import { historyRequest, history, unreadVoicemails, saveVoicemailRead, aliases, directoryIndex, retentionPolicy, saveRetentionPolicy } from './history.ts';
import { checkUpdates, lastUpdateCheck, updateTrack } from './updates.ts';
import type { Ari } from '../ari.ts';
import type { CallManager } from '../calls.ts';
import { config } from '../config.ts';
import { maintenanceLocked } from '../maintenance.ts';
import { database, saveDocument } from '../store.ts';
import { readOperatorRules } from '../operator.ts';
import { listContacts, listSuggestions, saveContact, removeDashboardContact, editDashboardContact, access, reviewSuggestion } from '../phone-book.ts';
import { expectationSchema, expectCall, listCallbacks } from '../callbacks.ts';
import { isPbxExtension, pendingEquipment } from '../system-store.ts';
import { legacySystem } from '../phone-system.ts';
import { previewLocal, previewSchedule } from '../schedules.ts';
import { gatewayCurrency, availableGateways, chooseGateway, permitsNumber, screeningFor } from '../gateways.ts';
import { carrierEstimate, lookupRate } from '../rates.ts';
import { libraryEdit, selectedProfile } from '../profiles.ts';
import { equipmentEdit } from './equipment.ts';
import { connectExternalPbx, createManagedPbx, pbxStatus, removeManagedPbx, repairManagedPbx, restartManagedPbx, testManagedPbx } from './pbx.ts';
import { syncExtensions, editProfile, pendingPhoneSettings, saveEquipment, activatePreferences, discardDeployment, discardPendingSetting, previewConfig, saveSettings, settingsView } from './settings.ts';

export class InvalidEdit extends Error {}
const string = z.string();
const id = string.min(1).max(120);
const changes = z.record(string, string);
const guidance = z.strictObject({
  standing:string, owner:string, answering:string, background:string,
  operator:string.trim().min(1).max(100000), base:string.min(20).max(100000),
}).partial();
const retainedDays = z.int().min(1).max(36500).nullable();
const endpoints = z.array(z.object({resource:string,state:string,channel_ids:z.array(string).default([])}));
const deploymentVersion = string.regex(/^[a-f0-9]{64}$/);
const request = z.discriminatedUnion('action', [
  z.object({ action: z.literal(['status', 'contacts', 'settings', 'prompts', 'tasks', 'checkUpdates', 'activatePreferences', 'discardDeployment']) }),
  z.strictObject({action:z.literal('syncExtensions'),version:deploymentVersion}),
  z.object({action:z.literal('applyPhones'),version:deploymentVersion}),
  z.strictObject({action:z.literal(['pbxStatus','restartManagedPbx','repairManagedPbx','testManagedPbx'])}),
  z.strictObject({action:z.literal('createManagedPbx'),address:string.max(64),confirm:z.boolean().optional(),version:deploymentVersion}),
  z.strictObject({action:z.literal('connectExternalPbx'),url:string.max(2000),address:string.max(64).optional(),
    user:string.max(80),controlPassword:string.max(160),mediaPassword:string.max(160),confirm:z.boolean().optional(),version:deploymentVersion}),
  z.strictObject({action:z.literal('removeManagedPbx'),confirm:z.boolean()}),
  historyRequest, libraryEdit,
  z.strictObject({ action:z.literal('saveVoicemailRead'), id, read:z.boolean() }),
  z.object({ action:z.literal('retentionPolicy') }),
  z.object({ action:z.literal('saveRetentionPolicy'), historyDays:retainedDays, contentDays:retainedDays }),
  equipmentEdit,
  z.object({ action: z.literal('renameDevice'), id, name: string.trim().max(60) }),
  z.object({ action: z.literal('expectCall'), number: string.trim().max(40).optional(), contactId: id.optional(),
    id: id.optional(), revision: z.int().nonnegative().optional(), expiresAt: z.int().positive().optional(),
    objective: string.trim().min(1).max(500), request: expectationSchema }),
  z.object({ action: z.literal('editContact'), contact: z.unknown(), roles: z.array(access).max(50), confirmed: z.boolean() }),
  z.object({ action: z.literal(['call', 'task', 'deleteContact']), id }),
  z.object({ action: z.literal('saveContact'), contact: z.unknown() }),
  z.object({ action: z.literal('suggestion'), id, decision: z.enum(['approve', 'dismiss']), edits: z.unknown() }),
  z.object({ action: z.literal('closeTask'), id, status: z.enum(['completed', 'cancelled']) }),
  z.object({ action: z.literal('savePrompt'), key: z.enum(['base', 'rules', 'default', 'inbound']), text: string, instructions: string.optional() }),
  z.object({ action: z.literal('saveSettings'), changes, previousSchedule:string.optional(), previous:changes.optional(), instructions:guidance.optional() }),
  z.object({ action: z.literal('discardPendingSetting'), key:id, version:string.regex(/^[a-f0-9]{64}$/) }),
  z.object({ action: z.literal('schedule'), changes, line:id, at:z.iso.datetime({offset:true}).optional(), local:string.max(16).optional() }),
  z.object({ action: z.literal('rates'), changes, destination: string.trim().max(20) }),
]);

// Request previews can contain numeric entry codes. Only show those in the original record.
const requestPreview = (text:unknown) => String(text ?? '').replace(/\b\d(?:[ -]?\d){3,}\b/g,'••••').replace(/\s+/g,' ').trim();

function routeView(current: typeof config, line:string, date:Date|string) {
  const preview = typeof date === 'string' ? previewLocal(current.inboundSchedule,line,date,current.timezone) :
      previewSchedule(current.inboundSchedule, line, date, current.timezone);
  const assistant = selectedProfile(current.system,line,preview.rule?.profileId);
  return {
    ...preview,
    voicemailEnabled: current.voicemailEnabled, voicemail: current.voicemailMode, target: current.handoffTarget, seconds: current.voicemailRingSeconds,
    ...screeningFor(current,current.gateways.lines.find(g=>g.id===line)), agent: assistant?.name ?? current.agentName,
  };
}

function promptView(calls: CallManager) {
  const { text, source } = calls.getBasePrompt();
  return { base: { text, source }, rules: { text: readOperatorRules() }, default: calls.defaults, inbound: calls.inbound };
}

function saveGuidance(calls:CallManager, input:z.infer<typeof guidance>) {
  const {standing,owner,answering,background,operator,base} = input;
  if ((answering ?? calls.inbound.instructions).length + (background ?? calls.inbound.context).length > config.maxPackChars)
    throw new Error('Shorten the incoming call instructions or background.');
  if (base!==undefined) calls.setBasePrompt(base);
  if (operator!==undefined) saveDocument('rules',operator);
  if (standing!==undefined || owner!==undefined) calls.setDefaultContext({instructions:standing,profile:owner});
  if (answering!==undefined || background!==undefined) calls.setInboundContext({instructions:answering,context:background});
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
    if (maintenanceLocked() && ['syncExtensions','applyPhones','saveProfile','activatePreferences', 'discardDeployment', 'discardPendingSetting', 'expectCall', 'editContact', 'renameDevice', 'checkUpdates', 'saveContact', 'deleteContact', 'suggestion', 'closeTask', 'savePrompt', 'saveSettings', 'saveEquipment', 'saveRetentionPolicy', 'saveVoicemailRead'].includes(data.action)) {
      throw new InvalidEdit('An update is in progress. Try saving again when it finishes.');
    }
    switch (data.action) {
      case 'syncExtensions': {
        if (pbxStatus(ari).mode!=='external' || !ari.connected) throw new InvalidEdit('Connect to an existing Asterisk server first.');
        const server = ari.base;
        const list = endpoints.safeParse(await ari.req('GET','/endpoints/PJSIP').catch(()=>null));
        if (!list.success) throw new InvalidEdit('Could not read extensions from Asterisk. Check the connection and try again.');
        if (!ari.connected || ari.base!==server || maintenanceLocked() || settingsView().deploymentVersion!==data.version)
          throw new InvalidEdit('Phone settings changed. Reopen Extensions and try again.');
        return edit(()=>syncExtensions(list.data.map(e=>e.resource)));
      }
      case 'pbxStatus': return pbxStatus(ari);
      case 'createManagedPbx':
      case 'connectExternalPbx':
      case 'restartManagedPbx':
      case 'repairManagedPbx':
      case 'removeManagedPbx':
      case 'testManagedPbx':
        try {
          switch (data.action) {
            case 'createManagedPbx': return await createManagedPbx(calls,ari,data);
            case 'connectExternalPbx': return await connectExternalPbx(calls,ari,data);
            case 'restartManagedPbx': return await restartManagedPbx(calls,ari);
            case 'repairManagedPbx': return await repairManagedPbx(calls,ari);
            case 'removeManagedPbx': return await removeManagedPbx(calls,ari,data.confirm);
            case 'testManagedPbx': return await testManagedPbx(calls,ari);
          }
        } catch (error) {
          throw new InvalidEdit(error instanceof PhoneSetupError ? error.message : 'Could not complete the phone server operation.');
        }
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
            const list = endpoints.parse(await ari.req('GET', '/endpoints/PJSIP'));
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
        const identify = directoryIndex(ari.connected || devices.length>0);
        const names = aliases();
        const active = config;
        const draft = !config.system && !ari.connected && !config.ariPassword ? edit(()=>previewConfig()) : undefined;
        const system = draft?.system ?? active.system ?? legacySystem(process.env,names);
        const phones = devices.filter(d=>!system.gateways.some(g=>g.endpoint === d.id)).map(device => {
          const extension = system.extensions.find(e=> (e.providerId ? e.id : e.number) === device.id ||
            (!config.system && e.providerId === 'siperb' && device.id === 'siperb'));
          const number = extension?.number ?? (/^\d+$/.test(device.id) ? device.id : device.id === 'siperb' ? '1006' : undefined);
          return { ...device, number, extensionId:config.system && extension && !isPbxExtension(extension) ? extension.id : undefined,
            provider:system.providers.find(p=>p.id === extension?.providerId)?.name ?? (device.id === 'siperb' ? 'Siperb' : '') };
        });
        for (const ext of system.extensions) {
          const id = ext.providerId ? ext.id : ext.number;
          if (!phones.some(phone=>phone.id===id || phone.number===ext.number)) {
            phones.push({id,number:ext.number,extensionId:isPbxExtension(ext) ? undefined : ext.id,state:'offline',channels:0,
              provider:system.providers.find(p=>p.id===ext.providerId)?.name || ''});
          }
        }
        const deviceNames = Object.fromEntries(phones.map(({id,number})=>[id,
          system.extensions.find(e=>e.number === number && !isPbxExtension(e))?.name || (Object.hasOwn(names,id) && names[id]) ||
          identify(id).name || (number ? 'Extension ' + number : id)]));
        // Keep the extension visible when two phones have similar names.
        const phoneNames = Object.fromEntries(system.extensions.map(e=>[e.number,
          isPbxExtension(e) && e.name==='Extension '+e.number ? e.name : e.name+' ('+e.number+')']));
        const gateways = system.gateways.map(({id,name,kind,endpoint,incoming,outgoing})=>{
          const device = devices.find(d=>d.id === endpoint);
          return {id,name,kind,incoming,outgoing,state:device?.state,channels:device?.channels};
        });
        const pending = pendingEquipment(config.dataDir);
        return {
          pendingPbx:pending.pending || pendingPhoneSettings(), pendingPhones:pending.extensions,
          revisionMismatch:ari.revisionMismatch, draftRoutes:!!draft?.system, devices:phones, deviceNames, phoneNames, gateways, aliases: names, dateFormat:config.dateFormat, track: updateTrack(), refreshed, stale, connected: ari.connected, mode: config.mode, agent: config.agentName,
          maintenance: maintenanceLocked(), update: lastUpdateCheck(),
          active: calls.activeCount(), counts, hourly, callbacks: open?.n, timezone: config.timezone,
          recent: history(undefined, 7).rows, unreadVoicemails: unreadVoicemails(),
          routes: system.gateways.filter(g=>g.incoming).map(g=>({ ...routeView(draft ?? active,g.id,new Date()), name:g.name })),
        };
      }
      case 'history': return history(data);
      case 'saveVoicemailRead': return edit(() => saveVoicemailRead(data.id, data.read));
      case 'retentionPolicy': return retentionPolicy();
      case 'saveRetentionPolicy': return edit(() => saveRetentionPolicy(data.historyDays,data.contentDays));
      case 'call': {
        const call = calls.get(data.id);
        if (!call) throw new InvalidEdit('Call no longer available.');
        const db = database();
        const questions = db.prepare('SELECT record FROM questions WHERE call_id = ? ORDER BY asked_at,id').all(call.id);
        const legs = db.prepare('SELECT * FROM call_legs WHERE call_id = ? ORDER BY started_at,id').all(call.id);
        const deliveries = db.prepare(`SELECT e.event_type,d.agent_id,d.status,d.attempted_at,d.included_transcript,d.http_status
          FROM deliveries d JOIN call_events e ON (e.call_id,e.seq) = (d.call_id,d.event_seq)
          WHERE d.call_id = ? ORDER BY e.seq,d.attempt`).all(call.id);
        const timeline = db.prepare('SELECT occurred_at,event_type,status,reason_code FROM call_events WHERE call_id = ? ORDER BY seq').all(call.id);
        const costs = db.prepare('SELECT kind,quantity,unit,prefix,rate_micros,currency,amount_micros FROM call_costs WHERE call_id = ?').all(call.id);
        const party = directoryIndex()(call.remoteParty || (call.direction === 'outbound' ? call.destination : ''));
        const gateway = (config.system ?? legacySystem(process.env,aliases())).gateways.find(g=>g.id===call.gateway);
        return { call, gatewayName:call.decision?.gatewayName ?? gateway?.name,
          party: { ...party, name: party.name || call.decision?.contactName || call.callerInfo?.name }, carrier: carrierEstimate(call),
          questions: questions.map(row => JSON.parse(String(row.record))), legs, deliveries, timeline, costs };
      }
      case 'contacts': return phoneBook();
      case 'saveContact': return edit(() => saveContact(data.contact));
      case 'editContact': return edit(() => editDashboardContact(data.contact, data.roles, data.confirmed));
      case 'deleteContact': return edit(() => removeDashboardContact(data.id));
      case 'expectCall': return edit(() => expectCall(data, data.objective, data.request));
      case 'suggestion': return edit(() => reviewSuggestion(data.id, data.decision, data.edits));
      case 'tasks': {
        const identify = directoryIndex();
        const contacts = new Map(listContacts().map(c => [c.id, c]));
        return listCallbacks(true).map(t => {
          const c = contacts.get(String(t.contact_id));
          const numbers: string[] = JSON.parse(String(t.numbers ?? 'null')) ?? [String(t.number)];
          const active = t.contact_id ? numbers.filter(number => c?.numbers.some(n => n.number === number)) : numbers;
          const {objective, ...task} = t;
          const preview = requestPreview(objective);
          return { ...task, ...(!t.contact_id ? identify(String(t.number)) : { contactId:c?.id, name:c?.name }),
            ...(!['pending','open'].includes(String(t.status)) && preview ?
              {objective:preview.length > 140 ? preview.slice(0,140)+'…' : preview} : {}),
            numbers: active, number: active[0] ?? '' };
        });
      }
      case 'task': {
        const task = database().prepare(`SELECT purpose, pack FROM callback_tasks
          WHERE id = ? AND (status = 'pending' OR (status = 'open' AND expires_at > ?))`).get(data.id, Date.now());
        const links = database().prepare(`SELECT r.id,r.created_at,r.direction,r.status,c.summary
          FROM call_records r LEFT JOIN call_content c ON c.call_id=r.id
          WHERE r.expected_call_id=? ORDER BY r.created_at DESC`).all(data.id)
          .map(row=>({...row,summary:requestPreview(row.summary)}));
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
      case 'applyPhones':
        try { return await applyPhones(calls,ari,data.version); }
        catch (error) {
          throw new InvalidEdit(error instanceof PhoneSetupError ? error.message :
            'Could not apply the phone settings. Check the server connection and retry.');
        }
      case 'settings': return settingsView();
      case 'saveProfile': return edit(()=>editProfile(data));
      case 'saveEquipment': return edit(() => saveEquipment(data));
      case 'discardDeployment': return edit(discardDeployment);
      case 'discardPendingSetting': return edit(() => discardPendingSetting(data.key,data.version));
      case 'saveSettings':
      case 'activatePreferences': {
        const view = edit(() => {
          if (data.action!=='saveSettings') return settingsView();
          const {instructions} = data;
          if (!instructions || !Object.keys(instructions).length) return saveSettings(data.changes,data.previousSchedule,data.previous);
          try {
            return saveSettings(data.changes,data.previousSchedule,data.previous,()=>saveGuidance(calls,instructions));
          } catch (error) {
            calls.reloadContexts();
            throw error;
          }
        });
        if (view.preferences && !ari.connected && !config.ariPassword && calls.idleForUpdate()) return edit(activatePreferences);
        if (!view.preferences || !calls.idleForUpdate() || !ari.connected) return view;
        // A scheduled call may be ringing in the dialplan, outside CallManager.
        const channels = await ari.req('GET', '/channels').catch(() => null);
        if (!Array.isArray(channels) || channels.length || !ari.connected || !calls.idleForUpdate() || maintenanceLocked()) return view;
        return edit(activatePreferences);
      }
      case 'schedule': {
        const draft = edit(() => previewConfig(data.changes));
        if (!draft.gateways.lines.some(g=>g.id === data.line)) throw new InvalidEdit('Choose an existing gateway.');
        return edit(() => routeView(draft, data.line, data.local || (data.at ? new Date(data.at) : new Date())));
      }
      case 'rates': {
        const draft = edit(() => previewConfig(data.changes));
        if (!/^\+[1-9]\d{7,14}$/.test(data.destination)) throw new InvalidEdit('Include the country code, starting with +.');
        if (draft.deniedPrefixes.some(prefix => data.destination.startsWith(prefix))) throw new InvalidEdit('This number starts with a blocked prefix.');
        const enabled = (draft.gateways.managed || draft.androidGwEnabled) && draft.realWorldDialling;
        const { lines, currency, mode, fixed } = draft.gateways;
        const outgoing = lines.filter(line=>line.enabled);
        const permitted = outgoing.filter(line=>permitsNumber(line,data.destination));
        const prices = outgoing.map(line=>({id:line.id,currency:gatewayCurrency(line,draft.gateways),allowed:permitted.includes(line),rate:lookupRate(line,data.destination)}));
        const candidates = mode === 'fixed' ? permitted.filter(line=>line.id === fixed) : permitted;
        if (!candidates.length) {
          const reason = !outgoing.length ? 'No gateways have outgoing calls enabled.' :
            mode === 'fixed' && !outgoing.some(g=>g.id===fixed) ? 'Choose a preferred outgoing gateway.' :
            mode === 'fixed' ? 'The preferred gateway blocks this number.' : 'No outgoing gateway permits this number.';
          return {prices,currency,reason};
        }
        // Without a live installation, test the policy assuming the configured
        // lines are idle. Never change permissions or originate a call.
        const preview = !ari.connected || !enabled || candidates.some(g=>!config.gateways.lines.some(l=>l.enabled && l.endpoint===g.endpoint));
        try {
          const available = preview ? candidates : await availableGateways(data.destination, draft, ari);
          if (!available.length) return { prices,currency,reason:'The selected gateways are busy or offline.' };
          const { line, reason } = chooseGateway(data.destination, draft.gateways, available);
          return { prices, currency:gatewayCurrency(line,draft.gateways), selected: line.id, reason, preview };
        } catch {
          if (mode === 'auto' && new Set(prices.filter(p=>p.allowed && p.rate).map(p=>p.currency)).size>1) {
            return {prices,currency,reason:'Prices use different currencies. Choose a preferred gateway or use any free gateway.'};
          }
          return { prices, currency, reason: preview ? 'Add a matching price or choose a backup gateway.' :
            'No available gateway matches. Check registrations, prices and your backup gateway.' };
        }
      }
    }
  };
}
