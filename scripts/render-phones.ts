// Render only the installed revision. A saved dashboard draft can never
// create an account or a route. This host tool uses Node's standard library.
import { isIPv4 } from 'node:net';
import { readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { readSystem } from '../bridge/src/system-store.ts';
import type { PhoneSystem } from '../bridge/src/phone-system.ts';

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
const templates = 'asterisk/templates';
const template = (file:string) => readFileSync(join(templates,file),'utf8');
const expand = (text:string, fields:Record<string,string>) => text.replace(/(?<!\\)\$\{([A-Z0-9_]+)\}/g,
  (_,key:string) => {
    if (!Object.hasOwn(fields,key)) throw new Error('Missing phone template value.');
    return fields[key];
  }).replaceAll('\\${','${');
const part = (name:string, fields:Record<string,string>) => expand(template('managed/' + name + '.inc'),fields);
const prefix = (s:string) => safe(s,/^\+[1-9]\d{0,14}$/).slice(1);
const save = (dir:string, file:string, text:string) => {
  const path = join(dir,file);
  writeFileSync(path,text,{mode:0o600});
  chmodSync(path,0o600);
};

function render(system:PhoneSystem, out:string, revision:string) {
  const env = process.env;
  const host = address(env.HOST_LAN_IP);
  const pjsip = [expand(template('pjsip.conf.tmpl').split('; @managed endpoints')[0],{ HOST_LAN_IP:host })];
  const routes:string[] = [], phones:string[] = [];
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
  const providerAccounts = system.extensions.filter(e=>e.providerId);
  if (providerAccounts.length) pjsip.push(part('tls',{HOST_LAN_IP:host}));
  for (const phone of system.extensions) {
    const number = extension(phone.number);
    const base = (phone.dialExternal ?? phone.owner) === true ? 'from-owner' : 'from-internal';
    // Legacy phones could reach the service extension. New phones opt in.
    const context = phone.dialAssistant === false ? 'from-phone-' + label(phone.id) : base;
    if (context !== base) routes.push(`[${context}]\nexten => ${extension(system.serviceNumber)},1,Busy(5)\ninclude => ${base}\n`);
    const endpoint = phone.providerId ? label(phone.id) : number;
    const common = { ENDPOINT:endpoint, CONTEXT:context, PASSWORD:credential(phone.password) };
    if (!phone.providerId) {
      pjsip.push(part('local',{ ...common, MEDIA_ADDRESS:phone.localOnly ? '127.0.0.1' : host, USERNAME:number,
        IDENTITY:`callerid="Extension ${number}" <${number}>`, EXPIRY:'' }));
    } else {
      const server = system.providers.find(p=>p.id === phone.providerId);
      if (!server) throw new Error('An extension has no SIP provider.');
      pjsip.push(part('provider',{ ...common, HOST_LAN_IP:host, NUMBER:number, USERNAME:safe(phone.username),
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
    phones.push(part('extension',{NUMBER:number,ENDPOINT:endpoint,LIMIT:phone.providerId?'2':'128',TIMEOUT:phone.providerId?'45':'30'}));
  }
  phones.push(`exten => ${extension(system.serviceNumber)},1,Stasis(grok-bridge,inbound,\${CALLERID(num)})\n same => n,Hangup()\n`);
  for (const gateway of system.gateways) {
    if (gateway.incoming !== true && gateway.outgoing !== true) continue;
    const id = label(gateway.id);
    const duration = callDuration(gateway.limits.maxSeconds, Number(env.MAX_CALL_SECONDS || 3600));
    const fields = {ENDPOINT:safe(gateway.endpoint,/^[a-zA-Z][a-zA-Z0-9_.-]{0,48}$/),USERNAME:safe(gateway.username)};
    pjsip.push(part('local',{ ...fields, PASSWORD:credential(gateway.password),CONTEXT:'from-line-' + id,
      MEDIA_ADDRESS:host, IDENTITY:'trust_id_inbound=yes\nidentify_by=username,auth_username',
      EXPIRY:gateway.kind === 'landline' ? 'default_expiration=120\nmaximum_expiration=180' : '',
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
    extensions:phones.join('\n'), incoming:routes.join('\n'), test:'',
    'owner-dial':enabled && selected ? part('owner',{ID:label(selected.id)}) : ' same => n,Goto(refuse)',
  };
  const dialplan = template('extensions.conf.tmpl').replace(/; @managed ([a-z-]+)\n[\s\S]*?; @end/g,(_,key:string) => {
    if (!Object.hasOwn(blocks,key)) throw new Error('Unexpected phone template.');
    return '@@' + key + '@@';
  });
  const expanded = expand(dialplan,{
    // The authenticated inbound context sets this channel variable to validated digits.
    SCREENED_RING_EXTENSION:'${SCREENED_TARGET}',
    HOME_COUNTRY_CODE:country, DENIED_PREFIXES_RE:dial.DENIED_PREFIXES_RE,
    ANDROID_GW_ENABLED:String(!!selected), ENABLE_REAL_WORLD_DIALLING:String(enabled),
  });
  const header = '[globals]\nVOICE_CALL_REVISION=' + safe(revision) + '\n\n';
  save(out,'extensions.conf',header + expanded.replace(/@@([a-z-]+)@@/g,(_,key:string)=>blocks[key]));
  save(out,'pjsip.conf',pjsip.join('\n'));
}

try {
  const [, , dir, out] = process.argv;
  const version = readSystem(dir,process.env.PHONE_SYSTEM_REVISION);
  if (!version) throw new Error('Select an installed phone system before rendering.');
  render(version.data as PhoneSystem, out, version.revision);
} catch {
  console.error('Cannot render the installed phone settings. Check the revision, account fields and private SQLite file.');
  process.exitCode = 1;
}
