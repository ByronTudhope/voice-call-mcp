import { randomBytes, createHash } from 'node:crypto';
import { listMcpClients } from '../access-store.ts';
import { z } from 'zod';
import { assistantTypes, legacySystem, validateSystem, type PhoneSystem } from '../phone-system.ts';
import { readPlan } from '../schedules.ts';
import { isPbxExtension, readSystemApplyResult, incompleteAccounts, missingRule, readSystem, stageSystem, unlinkedRoutes, voicemailExtension } from '../system-store.ts';
import { aliases } from './history.ts';
import { extensionContactEdit, linkExtensionContact, listContacts } from '../phone-book.ts';

const kinds = z.enum(['gateways','extensions','providers','assistants']);
export const equipmentEdit = z.strictObject({
  action:z.literal('saveEquipment'), revision:z.string().max(60),
  collection:z.union([kinds,z.enum(['policy','serviceNumber'])]),
  id:z.string().min(1).max(60).optional(), remove:z.boolean().optional(), primary:z.boolean().optional(), values:z.record(z.string(),z.unknown()).optional(),
  extensionContact:extensionContactEdit.optional(),
});

export function equipment(env:NodeJS.ProcessEnv, includeDraft = true) {
  const version = readSystem(env.DATA_DIR || '/data', env.PHONE_SYSTEM_REVISION, includeDraft);
  const pending = !!version && version.revision !== env.PHONE_SYSTEM_REVISION;
  const data = version ? validateSystem(version.data,pending) : legacySystem(env,aliases());
  return { data, revision:version?.revision ?? '', pending };
}

// Manual device setup and live registration are independent. A new password,
// forwarding address or listener invalidates the previous confirmation.
function setupFingerprint(g:PhoneSystem['gateways'][number], system:PhoneSystem, env:NodeJS.ProcessEnv) {
  const values = [g.kind,g.username,g.endpoint,g.password,setupAddress(g,env),system.serviceNumber,g.incoming];
  if (g.transport || g.ataIp) values.push(g.transport || '',g.ataIp || '');
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function setupAddress(g:PhoneSystem['gateways'][number], env:NodeJS.ProcessEnv) {
  const fallback = env.HOST_LAN_IP?.trim();
  return g.deviceAddress || (fallback && !/^(localhost(?:\..*)?|127\.|0\.0\.0\.0$)/i.test(fallback) ? fallback : '');
}

function nextExtensionNumber(system:PhoneSystem, mailbox?:string) {
  const used = new Set([system.serviceNumber,mailbox,...system.extensions.map(extension=>extension.number)]);
  for (let number = 1001; number <= 9999; number++) {
    if (!used.has(String(number))) return String(number);
  }
  throw new Error('Enter an unused extension number.');
}

// Compare the private snapshots here. Only identifiers, field names and the
// display names of removed items leave this function, never old credentials.
function equipmentChanges(before:PhoneSystem, after:PhoneSystem) {
  const changes:{collection:string;id?:string;removed?:string;added?:boolean;external?:boolean;keys:string[]}[] = [];
  const changed = (a:object, b:object) => {
    const old = new Map(Object.entries(a)), next = new Map(Object.entries(b));
    return [...new Set([...old.keys(),...next.keys()])].filter(key=>
      JSON.stringify(old.get(key)) !== JSON.stringify(next.get(key)));
  };
  for (const collection of ['extensions','gateways','providers','assistants'] as const) {
    const previous = before[collection], current = after[collection];
    for (const row of current) {
      const prior = previous.find(p=>p.id===row.id);
      const keys = changed(prior ?? {},row);
      if (keys.length) changes.push({collection,id:row.id,added:!prior,keys,external:'number' in row && isPbxExtension(row)});
    }
    for (const row of previous) {
      if (!current.some(r=>r.id===row.id)) {
        const external = 'number' in row && isPbxExtension(row);
        changes.push({collection,removed:external?'Extension '+row.number:row.name,keys:[],external});
      }
    }
  }
  const policy = changed(before.policy,after.policy);
  if (policy.length) changes.push({collection:'policy',keys:policy});
  if (before.serviceNumber!==after.serviceNumber) changes.push({collection:'serviceNumber',keys:[]});
  return changes;
}

export function publicEquipment(env:NodeJS.ProcessEnv, installedEnv = env) {
  const {data,revision,pending} = equipment(env);
  const incomplete = incompleteAccounts(data);
  const unassigned = readPlan(env.INBOUND_SCHEDULE).rules.flatMap((r,i)=>missingRule(data,r) ? [i] : []);
  const contacts = listContacts({reportAccessFailure:false});
  const contactByNumber = new Map(contacts.flatMap(c=>c.numbers.map(n=>[n.number,c] as const)));
  return {
    changes:pending ? equipmentChanges(equipment(installedEnv,false).data,data) : [],
    revision, pending, incomplete, installedRevision:env.PHONE_SYSTEM_REVISION || '',
    lastApply:revision ? readSystemApplyResult(env.DATA_DIR || '/data',revision) : undefined, unassigned, unlinked:unlinkedRoutes(data,env),
    policy:data.policy, serviceNumber:data.serviceNumber, nextExtensionNumber:nextExtensionNumber(data,env.VOICEMAIL_EXTENSION), providers:data.providers, assistantTypes,
    gateways:data.gateways.map(g=>{
      const { password,setupFingerprint:confirmation,...row } = g;
      const address = setupAddress(g,env);
      return {...row,setupAddress:address,hasPassword:!!password && !incomplete.includes(row.id),
        setupConfirmed:!!address && confirmation === setupFingerprint(g,data,env)};
    }),
    extensionContacts:contacts.map(({id,name,kind})=>({id,name,kind})),
    extensions:data.extensions.map(({password,...row}) => {
      const contact = contactByNumber.get(row.number);
      return {...row,external:isPbxExtension(row),hasPassword:!!password && !incomplete.includes(row.id),contactId:contact?.id,contactName:contact?.name};
    }),
    assistants:data.assistants.map(({url,secret,...row}) => ({...row,hasAddress:!!url,hasSecret:!!secret})),
  };
}

function verifyReferences(current:PhoneSystem, next:PhoneSystem, env:NodeJS.ProcessEnv) {
  const {rules} = readPlan(env.INBOUND_SCHEDULE);
  const removed = (n:string) => current.extensions.some(e=>e.number === n) && !next.extensions.some(e=>e.number === n);
  if ([env.HANDOFF_TARGET, env.SCREENED_RING_EXTENSION, ...rules.map(r=>r.target)].some(n => n && removed(n))) {
    throw new Error('This phone is still used for routing, screening or transfers. Choose another phone there first.');
  }
  if (rules.some(r => current.gateways.some(g=>g.id === r.line) && !next.gateways.some(g=>g.id === r.line))) {
    throw new Error('Remove the incoming rules for this gateway first.');
  }
}

export function syncPbxExtensions(resources:string[], env:NodeJS.ProcessEnv) {
  const {data,revision} = equipment(env);
  const local = data.extensions.filter(e=>!isPbxExtension(e));
  const reserved = new Set([data.serviceNumber,env.VOICEMAIL_EXTENSION,'600',...local.map(e=>e.number)]);
  // A pending deletion may still be advertised until the next reload.
  for (const phone of equipment(env,false).data.extensions) {
    if (!isPbxExtension(phone)) reserved.add(phone.number);
  }
  const names = aliases();
  const numbers = [...new Set(resources)].filter(n=>/^[1-9]\d{2,5}$/.test(n) && !reserved.has(n))
    .sort((a,b)=>Number(a)-Number(b));
  const external = numbers.map(number=>({
    id:'pbx-'+number,number,name:names[number] || 'Extension '+number,providerId:'',username:'',password:'',
    owner:false,callable:false,localOnly:false,dialExternal:false,dialAssistant:false,
  }));
  const previous = data.extensions.filter(isPbxExtension);
  if (previous.length===external.length && previous.every((e,i)=>e.number===external[i].number && e.name===external[i].name)) return;
  if (local.length+external.length>150) throw new Error('This phone server has more than 150 extensions.');
  const next = validateSystem({...data,extensions:[...local,...external]},true);
  verifyReferences(data,next,env);
  stageSystem(env.DATA_DIR || '/data',env.PHONE_SYSTEM_REVISION ?? '',revision,next);
}

export function editEquipment(input:z.infer<typeof equipmentEdit>, env:NodeJS.ProcessEnv) {
  const { data, revision } = equipment(env);
  if (revision !== input.revision) throw new Error('Settings changed. Reopen the page before saving.');
  const next = structuredClone(data);
  const related:Record<string,string> = {};
  const { collection, remove, values = {} } = input;
  if (collection === 'assistants' && remove && listMcpClients(env.DATA_DIR || '/data')
    .some(client=>client.agentId===input.id && !client.revokedAt)) {
    throw new Error('Revoke the agent’s MCP tokens before deleting this connection.');
  }
  let changedId:string | undefined;
  if (collection === 'policy') {
    next.policy = { ...next.policy, ...values };
  } else if (collection === 'serviceNumber') {
    next.serviceNumber = String(values.number ?? '');
  } else {
    const rows: {id:string}[] = next[collection];
    const index = rows.findIndex(r=>r.id === input.id);
    if ((input.id || remove) && index === -1) throw new Error('This entry no longer exists.');
    if (collection==='extensions' && index>=0 && isPbxExtension(data.extensions[index])) {
      throw new Error('Manage this extension in Asterisk.');
    }
    const id = input.id || collection[0] + '-' + randomBytes(7).toString('hex');
    if (remove) rows.splice(index,1);
    else {
      changedId = id;
      const previous = rows[index];
      const row:Record<string,unknown> & {id:string} = { ...previous,...values,id };
      if (collection === 'assistants') {
        const old = data.assistants[index];
        if (!row.url) {
          row.url = '';
          row.auth = 'none';
          row.events = [];
          row.transcript = false;
        }
        if (row.auth === 'none' || (old && (row.url !== old.url || row.auth !== old.auth) && !Object.hasOwn(values,'secret'))) {
          row.secret = '';
        }
      }
      if (collection === 'extensions') {
        const old = data.extensions[index];
        if (!old && (row.number === undefined || row.number === '')) row.number = nextExtensionNumber(data,env.VOICEMAIL_EXTENSION);
        if (old && typeof row.number === 'string' && old.number !== row.number) {
          for (const key of ['HANDOFF_TARGET','SCREENED_RING_EXTENSION']) if (env[key]===old.number) related[key]=row.number;
          const plan = readPlan(env.INBOUND_SCHEDULE);
          for (const rule of plan.rules) if (rule.target === old.number) {
            rule.target = row.number;
            related.INBOUND_SCHEDULE = JSON.stringify(plan);
          }
          for (const g of next.gateways) if (g.screening === old.number) g.screening = row.number;
        }
        if (old && row.providerId !== old.providerId && !values.password) {
          throw new Error('Enter the password for the new phone account.');
        }
      }
      if (collection === 'providers') {
        const old = data.providers[index];
        if (old && (old.host !== row.host || old.port !== row.port || old.ip !== row.ip || old.kind !== row.kind)) {
          for (const ext of next.extensions) if (ext.providerId === id) ext.password = '';
        }
      }
      if (collection === 'gateways') {
        delete row.setupConfirmed;
        delete row.setupFingerprint;
        if (previous && data.gateways[index].setupFingerprint) row.setupFingerprint=data.gateways[index].setupFingerprint;
        for (const key of ['currency','nationalPrefix','internationalPrefix','deviceAddress','ataIp','transport']) {
          if (row[key] === null) delete row[key];
        }
        if (row.kind !== 'landline') delete row.ataIp;
        if (!previous || Object.hasOwn(values,'username') && values.username !== data.gateways[index]?.username) {
          row.endpoint = row.username;
        }
      }
      if (previous) rows[index] = row;
      else rows.push(row);
    }
    if (collection === 'assistants') {
      if (remove && next.policy.assistantId === id) next.policy.assistantId = '';
      if (!remove && input.primary) next.policy.assistantId = id;
      else if (input.primary === false && next.policy.assistantId === id) next.policy.assistantId = '';
    }
    if (collection === 'gateways') {
      const isOn = next.gateways.find(g=>g.id === id)?.outgoing;
      // Removing or switching off a route must never switch on another line.
      if (!isOn && next.policy.fixed === id) next.policy.fixed = '';
      if (!isOn && next.policy.fallback === id) next.policy.fallback = '';
      if (isOn && !input.id && next.gateways.length === 1) next.policy.fixed = id;
    }
  }
  const validated = validateSystem(next,true);
  voicemailExtension(env.VOICEMAIL_EXTENSION,validated);
  if (changedId && incompleteAccounts(validated).includes(changedId)) {
    throw new Error(collection === 'assistants' ? 'Enter the signing secret or access token for this connection.' :
      collection === 'providers' ? 'Enter the provider address and IP.' : 'Enter the sign-in details for this account.');
  }
  if (collection === 'gateways' && changedId && typeof values.setupConfirmed === 'boolean') {
    const gateway = validated.gateways.find(g=>g.id === changedId)!;
    if (values.setupConfirmed && !setupAddress(gateway,env)) throw new Error('Enter the SIP server address that the gateway can reach.');
    gateway.setupFingerprint = values.setupConfirmed ? setupFingerprint(gateway,validated,env) : undefined;
  }
  verifyReferences(data,validated,{...env,...related});
  if (input.extensionContact) {
    const extension = input.collection === 'extensions' && validated.extensions.find(e=>e.id === changedId);
    if (!extension) throw new Error('Select an extension to link to the contact.');
    linkExtensionContact(extension.number,input.extensionContact);
  }
  stageSystem(env.DATA_DIR || '/data',env.PHONE_SYSTEM_REVISION ?? '',revision,validated);
  return related;
}

export function discardEquipment(env:NodeJS.ProcessEnv) {
  const state = equipment(env);
  if (state.pending) stageSystem(env.DATA_DIR || '/data',env.PHONE_SYSTEM_REVISION ?? '',state.revision,null);
}
