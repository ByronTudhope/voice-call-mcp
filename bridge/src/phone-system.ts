import { z } from 'zod';
import { countryCodes, readGateways, type GatewayConfig } from './gateways.ts';
import { readRates } from './rates.ts';
import { incompleteAccounts, readSystem } from './system-store.ts';

// Provider-specific adapters can implement this same event contract. A type
// never confers MCP privileges or enables transcript sharing.
export const assistantTypes = {
  'grok-bot':'Grok Bot', openclaw:'OpenClaw', dots:'Dots', hermes:'Hermes', webhook:'Other webhook',
};
const id = z.string().regex(/^[a-z][a-z0-9-]{0,50}$/);
const optionalId = z.union([id, z.literal('')]);
const name = z.string().trim().min(1).max(65).regex(/^[^\p{C}]+$/u);
const number = z.string().regex(/^[1-9]\d{2,5}$/).refine(v => v !== '600');
const username = z.string().regex(/^[A-Za-z0-9_.+-]{1,80}$/);
const password = z.string().regex(/^[a-zA-Z0-9_@+.,:%=/-]{0,160}$/);
const countries = z.array(z.string().refine(code => /^\+\d+$/.test(code) && countryCodes.has(code.slice(1)))).max(240);
const currencies = new Set(Intl.supportedValuesOf('currency'));
const deviceHost = z.string().trim().max(253).refine(value => {
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i.test(value) || /^(localhost(?:\..*)?|127\.|0\.0\.0\.0)/i.test(value)) return false;
  return !/^[\d.]+$/.test(value) || z.ipv4().safeParse(value).success;
});
const gateway = z.strictObject({
  id, name, kind:z.enum(['android','landline']),
  endpoint:z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,48}$/), username, password,
  incoming:z.boolean(), outgoing:z.boolean(), profileId:optionalId.optional(), setupFingerprint:z.string().max(64).optional(),
  screening:z.union([z.enum(['shared','busy','agent','voicemail']),number]).optional(),
  dialFormat:z.enum(['e164','pstn']), callback:z.string().regex(/^(?:\+[1-9]\d{7,14})?$/),
  currency:z.string().refine(value=>currencies.has(value)).optional(),
  nationalPrefix:z.string().regex(/^\d{0,5}$/).optional(), internationalPrefix:z.string().regex(/^\d{1,5}$/).optional(),
  deviceAddress:deviceHost.optional(), ataIp:z.ipv4().refine(value=>!value.startsWith('127.') && value !== '0.0.0.0').optional(),
  transport:z.enum(['udp','tcp']).optional(),
  allow:countries, block:countries, denied:z.array(z.string().regex(/^\+[1-9]\d{0,14}$/)).max(150),
  rates:z.string().max(30000), assistantId:optionalId, notifications:z.boolean().default(true),
  limits:z.strictObject({
    defaultSeconds:z.int().min(1).max(2147483), maxSeconds:z.int().min(0).max(2147483).default(3600),
    simultaneous:z.int().min(1).max(128), ringSeconds:z.int().min(1).max(3600),
  }),
});
const provider = z.strictObject({
  id, name, kind:z.enum(['siperb','sip']), host:z.string().regex(/^(?:[a-z0-9][a-z0-9.-]{0,251})?$/i),
  ip:z.union([z.ipv4(),z.literal('')]), port:z.int().min(1).max(65535),
});
const extension = z.strictObject({
  id, name, number, providerId:optionalId, username:z.union([username,z.literal('')]), password,
  owner:z.boolean(), dialExternal:z.boolean().optional(), dialAssistant:z.boolean().optional(), callable:z.boolean(), localOnly:z.boolean(),
});
const assistant = z.strictObject({
  id, name, kind:z.enum(Object.keys(assistantTypes) as (keyof typeof assistantTypes)[]),
  url:z.union([z.literal(''),z.url({ protocol:/^https?$/ }).max(2000).refine(raw => {
    const url = new URL(raw);
    return !url.username && !url.password && !url.hash;
  })]),
  auth:z.enum(['hmac','bearer','none']), secret:z.string().max(2000).regex(/^[\x20-\x7e]*$/),
  transcript:z.boolean(),
  events:z.array(z.enum(['call_started','call_ended','missed_call_screened','handoff_unanswered','voicemail'])).max(5).optional(),
  timeoutSeconds:z.int().min(1).max(25).optional(),
});
const policy = z.strictObject({
  mode:z.enum(['fixed','auto','any']), fixed:optionalId, fallback:optionalId, assistantId:optionalId,
});
export const profileSchema = z.strictObject({
  gateways:z.array(gateway).max(64), extensions:z.array(extension).max(150),
  providers:z.array(provider).max(30), assistants:z.array(assistant).max(64),
  serviceNumber:number, policy,
});
export type PhoneSystem = z.infer<typeof profileSchema>;
export type Assistant = PhoneSystem['assistants'][number];

export function validateSystem(input:unknown, draft = false): PhoneSystem {
  const parsed = profileSchema.safeParse(input);
  if (!parsed.success) {
    const key = String(parsed.error.issues[0].path.at(-1));
    const fields:Record<string,string> = {
      name:'Give this entry a name.', ip:'Enter the provider’s IPv4 address.', host:'Enter a server name without a protocol or path.',
      number:'Use a 3–6 digit extension other than 600.', serviceNumber:'Use a 3–6 digit extension other than 600.',
      password:'Enter a phone password using letters, digits or _ @ + . , : % = / -',
      username:'Use letters, digits or + . _ - in the username.', endpoint:'Start the sign-in name with a letter. Use letters, digits, dots, dashes or underscores.',
      callback:'Include the country code starting with +.', url:'Enter an HTTP or HTTPS address without credentials.',
      currency:'Choose a supported currency.', deviceAddress:'Enter an address the gateway can reach, without a scheme or port.',
      ataIp:'Enter the adapter’s LAN IPv4 address.', nationalPrefix:'Enter up to five digits for the domestic prefix.',
      internationalPrefix:'Enter one to five digits for the international prefix.',
      simultaneous:'Choose between 1 and 128 simultaneous calls.', ringSeconds:'Choose a ring time between 1 and 3,600 seconds.',
    };
    throw new Error(Object.hasOwn(fields,key) ? fields[key] : 'Check the phone settings and try again.');
  }
  const system = parsed.data;
  const unique = (items:string[], message:string) => {
    if (new Set(items.map(s => s.toLowerCase())).size !== items.length) throw new Error(message);
  };
  const { gateways, providers, extensions, assistants, policy } = system;
  unique([system.serviceNumber,...extensions.map(e=>e.number)],'This extension is already in use.');
  unique(gateways.map(g=>g.name),'Give each gateway a distinct name.');
  unique(gateways.map(g=>g.username),'Each gateway needs a different sign-in name.');
  unique([...gateways.map(g=>g.endpoint),...extensions.map(e=>e.providerId ? e.id : e.number),
    'transport-udp','transport-provider-tls','ep-common','aor-common','global','system'],
    'Choose a different sign-in name for the gateway.');
  unique([...gateways,...extensions,...providers,...assistants].map(row=>row.id),'Duplicate phone settings.');
  unique(providers.map(p=>p.name),'Give each provider a distinct name.');
  unique(assistants.map(a=>a.name),'Give each assistant a distinct name.');
  if (extensions.some(e=>e.providerId && !providers.some(p=>p.id === e.providerId))) throw new Error('An extension still uses this provider. Reassign it first.');
  if (!draft && incompleteAccounts(system).length) throw new Error('Finish setting up the phone accounts before installation.');
  if ([...gateways,policy].some(g=>g.assistantId && !assistants.some(a=>a.id === g.assistantId))) {
    throw new Error('This assistant is still assigned. Change the assignment first.');
  }
  for (const g of gateways) {
    if (g.screening && !['shared','busy','agent','voicemail'].includes(g.screening) && !extensions.some(e=>e.number === g.screening)) {
      throw new Error('This gateway needs a phone for unknown callers. Change its screening settings first.');
    }
    if (g.ataIp && g.kind !== 'landline') throw new Error('The ATA address belongs to a landline gateway.');
    if (g.limits.maxSeconds && g.limits.defaultSeconds > g.limits.maxSeconds) throw new Error('The starting time limit cannot exceed the maximum.');
    if (g.block.some(code => g.allow.includes(code))) throw new Error('Remove calling codes that are both allowed and blocked.');
    readRates(g.rates,'gateway prices');
  }
  for (const selected of [policy.fixed,policy.fallback]) {
    if (selected && !gateways.some(g=>g.id === selected && g.outgoing)) throw new Error('Choose a gateway with outgoing calls enabled.');
  }
  return system;
}

export function installedSystem(env:NodeJS.ProcessEnv) {
  const version = readSystem(env.DATA_DIR || '/data',env.PHONE_SYSTEM_REVISION);
  return version && validateSystem(version.data);
}

export function managedGateways(profile:PhoneSystem, currency:string):GatewayConfig {
  if (!Intl.supportedValuesOf('currency').includes(currency)) throw new Error('Invalid MCP_CARRIER_CURRENCY');
  const { mode, fixed, fallback } = profile.policy;
  return { managed:true, mode, fixed, fallback:fallback || undefined, currency,
    lines:profile.gateways.map(({id,name,kind,endpoint,incoming,outgoing,screening,dialFormat,allow,block,denied,rates,limits,assistantId,
      currency,nationalPrefix,internationalPrefix}) =>
      ({id,name,kind,endpoint,incoming,screening,enabled:outgoing,dialFormat,allow,block,denied,rates:readRates(rates,'gateway prices'),limits,assistantId,
        currency,nationalPrefix,internationalPrefix})),
  };
}

const on = (value?:string) => /^(1|true|yes|on)$/i.test(value || '');
const clean = (v = '') => v.replace(/[ ().-]/g,'');

// Only adopt accounts actually configured by the installation. Never create
// credentials or enable a phone while viewing settings.
export function legacySystem(env:NodeJS.ProcessEnv, names:Record<string,string>):PhoneSystem {
  const old = readGateways(env);
  const alias = (id:string, fallback:string) => Object.hasOwn(names,id) && names[id] || fallback;
  const allowed = env.ALLOWED_EXTENSIONS?.split(',').map(n=>n.trim()) ?? ['1001'];
  const callable = (n:string) => allowed.includes(n) || allowed.includes('*');
  const serviceNumber = '1002';
  const providers:PhoneSystem['providers'] = [];
  const extensions:PhoneSystem['extensions'] = [];
  for (const [n,label] of [['1001','Softphone'],['1003','Test phone'],['1005','Owner phone']]) {
    const password = env['SIP_' + n + '_PASSWORD'];
    if (password) extensions.push({id:'ext-'+n,name:alias(n,label),number:n,providerId:'',username:'',
      password,owner:n === '1005',callable:callable(n),localOnly:n === '1003'});
  }
  if (on(env.SIPERB_ENABLED)) {
    providers.push({ id:'siperb',name:'Siperb',kind:'siperb',host:env.SIPERB_HOST || '',ip:env.SIPERB_SBC_IP || '',port:5061 });
    extensions.push({ id:'ext-siperb',name:alias('siperb','Siperb app'),number:'1006',providerId:'siperb',
      username:env.SIPERB_USERNAME || '',password:env.SIPERB_PASSWORD || '',owner:true,callable:callable('1006'),localOnly:false });
  }
  const gateways:PhoneSystem['gateways'] = [];
  for (const line of old.lines) {
    const kind = line.id === 'android' ? 'android' : 'landline';
    const prefix = kind === 'android' ? 'ANDROID_GW_' : 'HT813_GW_';
    const key = 'MCP_' + kind.toUpperCase() + '_';
    const password = env[prefix+'PASSWORD'];
    if (!on(env[prefix+'ENABLED']) && !on(env[key+'ENABLED']) &&
        (!password || /^(?:MISSING_|CHANGE[_-]?ME|REPLACE[_-]?ME)/i.test(password))) continue;
    gateways.push({
      id:kind, kind, name:alias(line.endpoint,kind === 'android' ? 'Android' : 'Landline'), endpoint:line.endpoint,
      username:env[prefix+'USERNAME'] || line.endpoint, password:env[prefix+'PASSWORD'] || '',
      incoming:on(env[prefix+'ENABLED']), outgoing:line.enabled && on(env.ANDROID_GW_ENABLED),
      callback:clean(env[key+'CALLBACK_NUMBER']), dialFormat:line.dialFormat, allow:line.allow, block:line.block,
      denied:[], rates:env[key+'RATES'] || '', assistantId:'', notifications:true,
      limits:{ defaultSeconds:Number(env.DEFAULT_CALL_SECONDS || 300), maxSeconds:Number(env.MAX_CALL_SECONDS || 3600),
        simultaneous:1, ringSeconds:Number(env.RING_TIMEOUT_SECONDS || 30) },
    });
  }
  const assistants:Assistant[] = [];
  if (env.CALL_WEBHOOK_URL) assistants.push({ id:'existing', name:'Call notifications',kind:'webhook',url:env.CALL_WEBHOOK_URL,
    auth:!env.CALL_WEBHOOK_SECRET ? 'none' : env.CALL_WEBHOOK_AUTH === 'bearer' ? 'bearer' : 'hmac',secret:env.CALL_WEBHOOK_SECRET || '',transcript:on(env.CALL_ENDED_WEBHOOK) });
  const usable = (id?:string) => gateways.find(g=>g.id === id && g.outgoing)?.id || '';
  return { gateways,providers,extensions,assistants,serviceNumber,policy:{
    mode:old.mode, fixed:usable(old.fixed),fallback:usable(old.fallback),assistantId:assistants[0]?.id || '',
  }};
}
