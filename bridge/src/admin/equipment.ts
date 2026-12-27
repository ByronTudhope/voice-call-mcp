import { randomBytes, createHash } from 'node:crypto';
import { z } from 'zod';
import { assistantTypes, legacySystem, validateSystem, type PhoneSystem } from '../phone-system.ts';
import { readPlan } from '../schedules.ts';
import { readSystemApplyResult, incompleteAccounts, missingRule, readSystem, stageSystem, unlinkedRoutes } from '../system-store.ts';
import { aliases } from './history.ts';

const kinds = z.enum(['gateways','extensions','providers','assistants']);
export const equipmentEdit = z.strictObject({
  action:z.literal('saveEquipment'), revision:z.string().max(60),
  collection:z.union([kinds,z.enum(['policy','serviceNumber'])]),
  id:z.string().min(1).max(60).optional(), remove:z.boolean().optional(), primary:z.boolean().optional(), values:z.record(z.string(),z.unknown()).optional(),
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
  return createHash('sha256').update(JSON.stringify([g.kind,g.username,g.endpoint,g.password,
    env.HOST_LAN_IP,system.serviceNumber,g.incoming])).digest('hex');
}

export function publicEquipment(env:NodeJS.ProcessEnv) {
  const {data,revision,pending} = equipment(env);
  const incomplete = incompleteAccounts(data);
  const unassigned = readPlan(env.INBOUND_SCHEDULE).rules.flatMap((r,i)=>missingRule(data,r) ? [i] : []);
  return {
    revision, pending, incomplete, installedRevision:env.PHONE_SYSTEM_REVISION || '',
    lastApply:revision ? readSystemApplyResult(env.DATA_DIR || '/data',revision) : undefined, unassigned, unlinked:unlinkedRoutes(data,env),
    policy:data.policy, serviceNumber:data.serviceNumber, providers:data.providers, assistantTypes,
    gateways:data.gateways.map(g=>{
      const { password,setupFingerprint:confirmation,...row } = g;
      return {...row,hasPassword:!!password && !incomplete.includes(row.id),
        setupConfirmed:!!env.HOST_LAN_IP && confirmation === setupFingerprint(g,data,env)};
    }),
    extensions:data.extensions.map(({password,...row}) => ({...row,hasPassword:!!password && !incomplete.includes(row.id)})),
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

export function editEquipment(input:z.infer<typeof equipmentEdit>, env:NodeJS.ProcessEnv) {
  const { data, revision } = equipment(env);
  if (revision !== input.revision) throw new Error('Settings changed. Reopen the page before saving.');
  const next = structuredClone(data);
  const related:Record<string,string> = {};
  const { collection, remove, values = {} } = input;
  let changedId:string | undefined;
  if (collection === 'policy') {
    next.policy = { ...next.policy, ...values };
  } else if (collection === 'serviceNumber') {
    next.serviceNumber = String(values.number ?? '');
  } else {
    const rows: {id:string}[] = next[collection];
    const index = rows.findIndex(r=>r.id === input.id);
    if ((input.id || remove) && index === -1) throw new Error('This entry no longer exists.');
    const id = input.id || collection[0] + '-' + randomBytes(7).toString('hex');
    if (remove) rows.splice(index,1);
    else {
      changedId = id;
      const previous = rows[index];
      const row:Record<string,unknown> & {id:string} = { ...previous,...values,id };
      if (collection === 'assistants') {
        const old = data.assistants[index];
        if (row.auth === 'none' || (old && (row.url !== old.url || row.auth !== old.auth) && !Object.hasOwn(values,'secret'))) {
          row.secret = '';
        }
      }
      if (collection === 'extensions') {
        const old = data.extensions[index];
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
  if (changedId && incompleteAccounts(validated).includes(changedId)) {
    throw new Error(collection === 'assistants' ? 'Enter the signing secret or access token for this connection.' :
      collection === 'providers' ? 'Enter the provider address and IP.' : 'Enter the sign-in details for this account.');
  }
  if (collection === 'gateways' && changedId && typeof values.setupConfirmed === 'boolean') {
    const gateway = validated.gateways.find(g=>g.id === changedId)!;
    if (values.setupConfirmed && !env.HOST_LAN_IP) throw new Error('Set the phone server address before confirming setup.');
    gateway.setupFingerprint = values.setupConfirmed ? setupFingerprint(gateway,validated,env) : undefined;
  }
  verifyReferences(data,validated,{...env,...related});
  stageSystem(env.DATA_DIR || '/data',env.PHONE_SYSTEM_REVISION ?? '',revision,validated);
  return related;
}

export function discardEquipment(env:NodeJS.ProcessEnv) {
  const state = equipment(env);
  if (state.pending) stageSystem(env.DATA_DIR || '/data',env.PHONE_SYSTEM_REVISION ?? '',state.revision,null);
}
