import { isIPv4 } from 'node:net';
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { phoneContexts, isPbxExtension, voicemailExtension } from './system-store.ts';
import type { PhoneSystem } from './phone-system.ts';

const safe = (value:unknown, pattern:RegExp = /^[a-zA-Z0-9_.+-]{1,80}$/) => {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('Check the phone account fields.');
  return value;
};
const digits = (n:number) => {
  if (!Number.isSafeInteger(n) || n < 1 || n > 2147483) throw new Error('Check the calling limits.');
  return String(n);
};
const callDuration = (line:number, system:number) => {
  const limits = [line,system].map(value=>value === 0 ? Infinity : Number(digits(value)));
  const duration = Math.min(...limits);
  return Number.isFinite(duration) ? duration : 0;
};
const credential = (value:string) => safe(value,/^[a-zA-Z0-9_@+.,:%=/-]{1,160}$/);
const extension = (value:string) => safe(value,/^[1-9]\d{2,5}$/);
const label = (value:string) => safe(value,/^[a-z][a-z0-9-]{0,50}$/);
const address = (value?:string) => {
  if (!value || !isIPv4(value)) throw new Error('Check the private phone server and provider addresses.');
  return value;
};
const templates = join(import.meta.dirname,'../../asterisk/templates');
const template = (file:string) => readFileSync(join(templates,file),'utf8');
const expand = (text:string, fields:Record<string,string>) => text.replace(/(?<!\\)\$\{([A-Z0-9_]+)\}/g,
  (_,key:string) => {
    if (!Object.hasOwn(fields,key)) throw new Error('Missing phone template value.');
    return fields[key];
  }).replaceAll('\\${','${');
const part = (name:string, fields:Record<string,string>) => expand(template('managed/' + name + '.inc'),fields);
const replaceBlocks = (source:string, blocks:Record<string,string>) =>
  source.replace(/; @managed ([a-z-]+)\n([\s\S]*?); @end/g, (_,key:string,body:string) =>
    Object.hasOwn(blocks,key) ? blocks[key] : body);
const prefix = (s:string) => safe(s,/^\+[1-9]\d{0,14}$/).slice(1);
const save = (dir:string, file:string, text:string) => {
  const path = join(dir,file);
  writeFileSync(path,text,{mode:0o600});
  chmodSync(path,0o600);
};

export const managedPbxFiles = [
  'asterisk.conf','ari.conf','chan_websocket.conf','extensions.conf','http.conf','modules.conf','pjsip.conf','rtp.conf','websocket_client.conf',
] as const;

export function managedPhoneAddress(value:string): boolean {
  if (!isIPv4(value)) return false;
  const [first, second] = value.split('.').map(Number);
  return first === 10 || first === 127 ||
    (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127);
}

export function renderPhones(system:PhoneSystem, out:string, revision:string, env:NodeJS.ProcessEnv = process.env,
  options:{renderRevision?:string; includes?:boolean} = {}) {
  const {renderRevision,includes} = options;
  const host = includes && !system.gateways.length && system.extensions.every(isPbxExtension) ? '' : address(env.HOST_LAN_IP);
  // Existing servers supply their own global settings and listening transports.
  const base = template('pjsip.conf.tmpl').split('; @managed endpoints')[0];
  const sipTemplate = (source:string) => includes ?
    source.replaceAll('ep-common','voice-call-ep').replaceAll('aor-common','voice-call-aor') : source;
  let sipHeader = base;
  if (includes) sipHeader = base.slice(base.indexOf('[ep-common]'));
  if (renderRevision) sipHeader = '; Managed Asterisk container\n'+base.slice(base.indexOf('[global]'));
  const pjsip = [expand(sipTemplate(replaceBlocks(sipHeader,renderRevision ? {
    transports:part('transports',{PHONE_ADDRESS:host}),
    'media-bind':'bind_rtp_to_media_address=no',
  } : {})),{HOST_LAN_IP:host})];
  const account = (name:string, fields:Record<string,string>) =>
    expand(sipTemplate(template('managed/' + name + '.inc')),fields);
  const routes:string[] = [], phones:string[] = [];
  const {internalContext:internal,ownerContext:owner} = phoneContexts(includes);
  const ingress = new Set<string>();
  const endpointContext = (context:string) => {
    if (!renderRevision) return context;
    ingress.add(context);
    return 'admit-' + context;
  };
  const country = safe(env.HOME_COUNTRY_CODE || '',/^\d{0,3}$/);
  const dial = {
    COUNTRY:country,LENGTH:String(country.length),
    INTERNATIONAL:safe(env.PSTN_INTERNATIONAL_PREFIX,/^\d{1,5}$/),
    NATIONAL:safe(env.PSTN_NATIONAL_PREFIX,/^\d{0,5}$/),
    DENIED_PREFIXES_RE:safe(env.DENIED_PREFIXES_RE,/^[1-9]\d{0,14}(?:\|[1-9]\d{0,14})*$/),
  };
  const enabled = env.ENABLE_REAL_WORLD_DIALLING === 'true';
  const screeningExtension = (value = '') => ['agent','voicemail','busy'].includes(value) ? '' :
    safe(value,/^(?:\d{3,7})?$/);
  const sharedScreening = screeningExtension(env.SCREENED_RING_EXTENSION);
  // The desktop relay gets new UDP source ports on restart. Renew contacts
  // before the relay's two-minute idle timeout, even for quiet phones.
  const relayExpiry = renderRevision ? 'default_expiration=60\nmaximum_expiration=60' : '';
  const providerAccounts = system.extensions.filter(e=>e.providerId);
  if (providerAccounts.length && !includes) {
    const transport = part('tls',{HOST_LAN_IP:renderRevision ? '0.0.0.0' : host});
    pjsip.push(renderRevision ? transport + `external_signaling_address=${host}\nexternal_media_address=${host}\n` : transport);
  }
  const service = extension(system.serviceNumber);
  const mailbox = voicemailExtension(env.VOICEMAIL_EXTENSION,system);
  const restricted = [service,mailbox].filter(Boolean).map(n=>`exten => ${n},1,Busy(5)`).join('\n');
  for (const phone of system.extensions) {
    const number = extension(phone.number);
    const endpoint = phone.providerId ? label(phone.id) : number;
    phones.push(part('extension',{NUMBER:number,ENDPOINT:endpoint,LIMIT:phone.providerId?'2':'128',TIMEOUT:phone.providerId?'45':'30'}));
    if (isPbxExtension(phone)) continue;
    const base = (phone.dialExternal ?? phone.owner) === true ? owner : internal;
    // Legacy phones could reach the service extension. New phones opt in.
    const context = phone.dialAssistant === false ? 'from-phone-' + label(phone.id) : base;
    if (context !== base) routes.push(`[${context}]\n${restricted}\ninclude => ${base}\n`);
    const common = { ENDPOINT:endpoint, CONTEXT:endpointContext(context), PASSWORD:credential(phone.password) };
    if (!phone.providerId) {
      pjsip.push(account('local',{ ...common, MEDIA_ADDRESS:phone.localOnly ? '127.0.0.1' : host, USERNAME:number,
        IDENTITY:`callerid="Extension ${number}" <${number}>`, EXPIRY:relayExpiry }));
    } else {
      const server = system.providers.find(p=>p.id === phone.providerId);
      if (!server) throw new Error('An extension has no SIP provider.');
      pjsip.push(account('provider',{ ...common, HOST_LAN_IP:host, NUMBER:number, USERNAME:safe(phone.username),
        HOST:safe(server.host,/^[a-z0-9][a-z0-9.-]{0,251}$/i), PORT:digits(server.port),
        MEDIA:server.kind === 'siperb' ? 'webrtc=yes\ndtls_auto_generate_cert=yes\ndisallow=all\nallow=opus,ulaw' : '',
      }));
      // Shared provider addresses use the registration's line parameter to
      // select an account. An IP match alone cannot distinguish two phones.
      const ip = address(server.ip);
      if (providerAccounts.filter(e=>system.providers.find(p=>p.id === e.providerId)?.ip === ip).length === 1) {
        pjsip.push(`[${endpoint}-ip]\ntype=identify\nendpoint=${endpoint}\nmatch=${ip}\n`);
      }
    }
  }
  if (!renderRevision || system.extensions.some(phone=>phone.dialAssistant !== false)) {
    phones.push(`exten => ${service},1,Stasis(grok-bridge,inbound,\${CALLERID(num)})\n same => n,Hangup()\n`);
    if (mailbox) phones.push(`exten => ${mailbox},1,Stasis(grok-bridge,voicemail)\n same => n,Hangup()\n`);
  }
  for (const gateway of system.gateways) {
    if (gateway.incoming !== true && gateway.outgoing !== true) continue;
    const id = label(gateway.id);
    const duration = callDuration(gateway.limits.maxSeconds, Number(env.MAX_CALL_SECONDS || 3600));
    const fields = {ENDPOINT:safe(gateway.endpoint,/^[a-zA-Z][a-zA-Z0-9_.-]{0,48}$/),USERNAME:safe(gateway.username)};
    pjsip.push(account('local',{ ...fields, PASSWORD:credential(gateway.password),CONTEXT:endpointContext('from-line-' + id),
      MEDIA_ADDRESS:host, IDENTITY:'trust_id_inbound=yes\nidentify_by=username,auth_username',
      EXPIRY:relayExpiry || (gateway.kind === 'landline' ? 'default_expiration=120\nmaximum_expiration=180' : ''),
    }));
    const target = !gateway.screening || gateway.screening === 'shared' ? sharedScreening :
      screeningExtension(gateway.screening);
    if (target && !system.extensions.some(phone => phone.number === target)) throw new Error('Choose a screening extension.');
    routes.push(part('incoming',{ ID:id,USERNAME:fields.USERNAME,SCREENED_TARGET:target,LIMIT:digits(gateway.limits.simultaneous),
      INCOMING:String(gateway.incoming === true),DURATION:String(duration) }));
    if (!enabled || gateway.outgoing !== true) continue;
    const allow = gateway.allow.map(prefix);
    const blocked = [...gateway.block,...gateway.denied].map(prefix);
    const restrictions = [
      ...(allow.length ? [` same => n,GotoIf(\${REGEX("^(${allow.join('|')})" \${EXTEN})}?:refuse)`] : []),
      ...(blocked.length ? [` same => n,GotoIf(\${REGEX("^(${blocked.join('|')})" \${EXTEN})}?refuse)`] : []),
    ];
    routes.push(part('outgoing',{...dial, ...fields, ID:id,FORMAT:gateway.dialFormat==='pstn'?'pstn':'e164',
      INTERNATIONAL:safe(gateway.internationalPrefix ?? dial.INTERNATIONAL,/^\d{1,5}$/),
      NATIONAL:safe(gateway.nationalPrefix ?? dial.NATIONAL,/^\d{0,5}$/),
      LIMIT:digits(gateway.limits.simultaneous),TIMEOUT:digits(gateway.limits.ringSeconds),
      DURATION:duration ? ',S(' + duration + ')' : '',RESTRICTIONS:restrictions.join('\n')}));
  }

  const selected = system.gateways.find(g=>g.id === system.policy.fixed && g.outgoing === true);
  const blocks: Record<string,string> = {
    extensions:phones.join('\n'), incoming:[...routes,...[...ingress].map(context=>part('ingress',{CONTEXT:context}))].join('\n'), test:'',
    'owner-dial':enabled && selected ? part('owner',{ID:label(selected.id)}) : ' same => n,Goto(refuse)',
  };
  if (renderRevision || includes) blocks['echo-test'] = '';
  const dialplan = replaceBlocks(template('extensions.conf.tmpl'),Object.fromEntries(Object.keys(blocks).map(key=>[key,'@@' + key + '@@'])));
  const source = includes ? dialplan.slice(dialplan.indexOf('[from-internal]'))
    .replaceAll('from-internal',internal).replaceAll('from-owner',owner).replaceAll('owner-dialout','voice-call-dialout') : dialplan;
  const expanded = expand(source,{
    // The authenticated inbound context sets this channel variable to validated digits.
    SCREENED_RING_EXTENSION:'${SCREENED_TARGET}',
    HOME_COUNTRY_CODE:country, DENIED_PREFIXES_RE:dial.DENIED_PREFIXES_RE,
    ANDROID_GW_ENABLED:String(!!selected), ENABLE_REAL_WORLD_DIALLING:String(enabled),
  });
  const header = '[globals]\nVOICE_CALL_REVISION=' + safe(revision) +
    (renderRevision ? '\nVOICE_RENDER_REVISION=' + safe(renderRevision) + '\nVOICE_CALL_ADMISSION=closed' : '') + '\n\n';
  save(out,'extensions.conf',header + expanded.replace(/@@([a-z-]+)@@/g,(_,key:string)=>blocks[key]) +
    (renderRevision ? '\n' + part('health',{}) : ''));
  save(out,'pjsip.conf',pjsip.join('\n'));
}

export function renderManagedPbx(system:PhoneSystem, out:string, revision:string, rendering:string, env:NodeJS.ProcessEnv) {
  if (!env.HOST_LAN_IP || !managedPhoneAddress(env.HOST_LAN_IP)) throw new Error('Use a private IPv4 address that your phones can reach.');
  const user = safe(env.ARI_USER,/^[A-Za-z0-9_.-]{1,80}$/);
  if (user === 'general') throw new Error('Choose a different phone control username.');
  const auth = { ARI_USER:user,ARI_PASSWORD:credential(env.ARI_PASSWORD ?? ''),MEDIA_WS_PASSWORD:credential(env.MEDIA_WS_PASSWORD ?? '') };
  const siperb = system.extensions.some(phone=>system.providers.some(provider=>provider.id===phone.providerId && provider.kind==='siperb'));
  renderPhones(system,out,revision,env,{renderRevision:rendering});
  for (const name of ['asterisk.conf','ari.conf','chan_websocket.conf','modules.conf']) {
    save(out,name,expand(template(name+'.tmpl'),auth));
  }
  save(out,'http.conf',part('http',{}));
  save(out,'rtp.conf',part('rtp',{ICE_SUPPORT:siperb?'yes':'no',STUN_SETTING:siperb?'stunaddr=stun.l.google.com:19302':''}));
  save(out,'websocket_client.conf',part('websocket_client',auth));
}
