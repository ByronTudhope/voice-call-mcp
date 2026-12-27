import type { Ari } from './ari.ts';
import { lookupRate, readRates, type Rate } from './rates.ts';

export type GatewayId = string;

export interface Gateway {
  id: GatewayId;
  name?: string;
  kind?: 'android' | 'landline';
  incoming?: boolean;
  screening?: string;
  assistantId?: string;
  currency?: string;
  nationalPrefix?: string;
  internationalPrefix?: string;
  denied?: string[];
  limits?: { defaultSeconds:number; maxSeconds:number; simultaneous:number; ringSeconds:number };
  enabled: boolean;
  endpoint: string;
  dialFormat: 'e164' | 'pstn';
  allow: string[];
  block: string[];
  rates: Rate[];
}

export function screeningFor(policy:{ inboundScreening:boolean; screenedRingExtension:string; unknownCallerAction?:'agent'|'voicemail' }, line?:Gateway) {
  const choice = line?.screening;
  const action = !choice || choice === 'shared' ? policy.unknownCallerAction : choice;
  if (action === 'agent' || action === 'voicemail') return { screening:false,screenedTarget:'',unknownAction:action };
  if (!choice || choice === 'shared') return { screening:policy.inboundScreening, screenedTarget:policy.screenedRingExtension };
  return { screening:true, screenedTarget:choice === 'busy' ? '' : choice };
}

// ITU national numbering plans, excluding global networks. Shared codes occur once.
// https://www.itu.int/oth/T0202.aspx?parent=T0202
export const countryRegions:Record<string,string[]> = Object.fromEntries(`
1USCAASAIAGBSBBBMVGKYDMDOGDGUJMMSMPPRKNLCVCSXTTTCVI 7RUKZ 20EG 27ZA 30GR 31NL 32BE 33FR 34ES 36HU
39IT 40RO 41CH 43AT 44GBGGJEIM 45DK 46SE 47NO 48PL 49DE 51PE 52MX 53CU 54AR 55BR 56CL 57CO 58VE 60MY
61AU 62ID 63PH 64NZ 65SG 66TH 81JP 82KR 84VN 86CN 90TR 91IN 92PK 93AF 94LK 95MM 98IR 211SS 212MA
213DZ 216TN 218LY 220GM 221SN 222MR 223ML 224GN 225CI 226BF 227NE 228TG 229BJ 230MU 231LR 232SL
233GH 234NG 235TD 236CF 237CM 238CV 239ST 240GQ 241GA 242CG 243CD 244AO 245GW 246DG 247AC 248SC
249SD 250RW 251ET 252SO 253DJ 254KE 255TZ 256UG 257BI 258MZ 260ZM 261MG 262REYT 263ZW 264NA 265MW
266LS 267BW 268SZ 269KM 290SH 291ER 297AW 298FO 299GL 350GI 351PT 352LU 353IE 354IS 355AL 356MT
357CY 358FI 359BG 370LT 371LV 372EE 373MD 374AM 375BY 376AD 377MC 378SM 380UA 381RS 382ME 383XK
385HR 386SI 387BA 389MK 420CZ 421SK 423LI 500FK 501BZ 502GT 503SV 504HN 505NI 506CR 507PA 508PM
509HT 590GPBLMF 591BO 592GY 593EC 594GF 595PY 596MQ 597SR 598UY 599BQCW 670TL 672NF 673BN 674NR
675PG 676TO 677SB 678VU 679FJ 680PW 681WF 682CK 683NU 685WS 686KI 687NC 688TV 689PF 690TK 691FM
692MH 850KP 852HK 853MO 855KH 856LA 880BD 886TW 960MV 961LB 962JO 963SY 964IQ 965KW 966SA 967YE
968OM 970PS 971AE 972IL 973BH 974QA 975BT 976MN 977NP 992TJ 993TM 994AZ 995GE 996KG 998UZ
`.trim().split(/\s+/).map(entry => [entry.replace(/\D/g,''),entry.match(/[A-Z]{2}/g)!]));
export const countryCodes = new Set(Object.keys(countryRegions));

function countries(value: string | undefined, key: string): string[] {
  if (!value) return [];
  return value.split(',').map(entry => {
    const code = entry.trim().replace(/^\+/, '');
    if (!countryCodes.has(code)) throw new Error(`Invalid country calling code in ${key}`);
    return '+' + code;
  });
}

export interface GatewayConfig {
  managed?: boolean;
  mode: 'fixed' | 'auto' | 'any';
  fixed: GatewayId;
  fallback?: GatewayId;
  currency: string;
  lines: Gateway[];
}

export function readGateways(env: NodeJS.ProcessEnv): GatewayConfig {
  const mode = env.MCP_GATEWAY_MODE || 'fixed';
  if (mode !== 'auto' && mode !== 'fixed' && mode !== 'any') throw new Error('Invalid MCP_GATEWAY_MODE');
  const fallback = env.MCP_GATEWAY_FALLBACK || undefined;
  if (fallback !== undefined && fallback !== 'android' && fallback !== 'landline') throw new Error('Invalid MCP_GATEWAY_FALLBACK');
  const currency = env.MCP_CARRIER_CURRENCY || 'USD';
  if (!Intl.supportedValuesOf('currency').includes(currency)) throw new Error('Invalid MCP_CARRIER_CURRENCY');
  const legacy = env.ANDROID_GW_ENDPOINT === 'ht813-gw' ? 'landline' : 'android';
  const fixed = env.MCP_GATEWAY || legacy;
  if (fixed !== 'android' && fixed !== 'landline') throw new Error('Invalid MCP_GATEWAY');

  function line(id: GatewayId): Gateway {
    const prefix = 'MCP_' + id.toUpperCase() + '_';
    const on = env[prefix + 'ENABLED'];
    if (on && !/^(true|false|yes|no|on|off|1|0)$/i.test(on)) throw new Error(`Invalid ${prefix}ENABLED`);
    const endpoint = env[prefix + 'ENDPOINT'] || (id === legacy && env.ANDROID_GW_ENDPOINT)
      || (id === 'android' ? 'android-gw' : 'ht813-gw');
    if (!/^[a-zA-Z0-9_.-]+$/.test(endpoint)) throw new Error(`Invalid ${prefix}ENDPOINT`);
    const dialFormat = env[prefix + 'DIAL_FORMAT'] || (id === legacy ? env.GW_DIAL_FORMAT || 'e164'
      : id === 'android' ? 'e164' : 'pstn');
    if (dialFormat !== 'pstn' && dialFormat !== 'e164') throw new Error(`Invalid ${prefix}DIAL_FORMAT`);
    return {
      id, enabled: on ? /^(true|yes|on|1)$/i.test(on) : id === fixed, endpoint, dialFormat,
      rates: readRates(env[prefix + 'RATES'], prefix + 'RATES'),
      allow: countries(env[prefix + 'ALLOW_COUNTRIES'], prefix + 'ALLOW_COUNTRIES'),
      block: countries(env[prefix + 'BLOCK_COUNTRIES'], prefix + 'BLOCK_COUNTRIES'),
    };
  }

  const lines = [line('android'), line('landline')];
  if (lines.every(line => line.enabled) && lines[0].endpoint === lines[1].endpoint) {
    throw new Error('Enabled MCP gateways need distinct endpoints');
  }
  return { mode, fixed, fallback, currency, lines };
}

interface Policy {
  androidGwEnabled: boolean;
  realWorldDialling: boolean;
  deniedPrefixes: string[];
  gateways: GatewayConfig;
}

// Used by both the offline price preview and actual selection. Authorisation,
// number validation and the system-wide blocklist remain in eligibleGateways.
export function permitsNumber(line:Gateway, e164:string) {
  const matches = (code:string) => e164.startsWith(code);
  return !line.denied?.some(matches) && !line.block.some(matches) && (!line.allow.length || line.allow.some(matches));
}

export function eligibleGateways(e164: string, policy: Policy): Gateway[] {
  // Keep the original opt-in for untouched installations. Managed lines
  // have independent outgoing permissions, plus the global external-call lock.
  if (!policy.realWorldDialling || (!policy.gateways.managed && !policy.androidGwEnabled)) {
    throw new Error('Real-world dialling is disabled. Enable external calls and select an outgoing gateway.');
  }
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) throw new Error('Real-world numbers must be full E.164 with a leading + and 8-15 digits.');
  if (policy.deniedPrefixes.some(prefix => e164.startsWith(prefix))) throw new Error('Refused: premium-rate / short-code number range.');
  return policy.gateways.lines.filter(line => line.enabled && permitsNumber(line,e164));
}

export function fixedGateway(e164: string, policy: Policy): Gateway {
  const line = eligibleGateways(e164, policy).find(line => line.id === policy.gateways.fixed);
  if (!line) throw new Error(`Refused: ${policy.gateways.fixed} gateway is disabled or does not permit this country.`);
  return line;
}

export interface GatewayChoice {
  line: Gateway;
  rate?: Rate;
  reason: 'fixed' | 'lowest_rate' | 'primary_tie' | 'unpriced_fallback' | 'any_available' | 'preferred_currency';
}

export const gatewayCurrency = (line:Gateway, config:GatewayConfig) => line.currency ?? config.currency;

export async function availableGateways(
  e164: string, policy: Policy, ari: Pick<Ari, 'connected' | 'endpoint'>,
): Promise<Gateway[]> {
  const fixed = policy.gateways.mode === 'fixed';
  const permitted = fixed ? [fixedGateway(e164, policy)] : eligibleGateways(e164, policy);
  if (fixed && !policy.gateways.managed) return permitted;
  if (!permitted.length) throw new Error('No enabled gateway permits this destination.');
  if (!ari.connected) throw new Error('Asterisk ARI is not connected.');
  const checks = await Promise.all(permitted.map(async line => {
    try {
      const endpoint = await ari.endpoint('PJSIP', line.endpoint);
      if (endpoint.state === 'online' && Array.isArray(endpoint.channel_ids) && endpoint.channel_ids.length < (line.limits?.simultaneous ?? 1)) return line;
    } catch { /* Unverified endpoints are unavailable. */ }
  }));
  if (!ari.connected) throw new Error('Asterisk ARI disconnected during gateway selection.');
  return checks.filter(line => line !== undefined);
}

export function chooseGateway(e164: string, gateways: GatewayConfig, available: Gateway[]): GatewayChoice {
  const { mode, fixed, fallback } = gateways;
  if (!available.length) throw new Error('No permitted gateway is online and idle.');
  if (mode === 'fixed') return { line: available[0], rate: lookupRate(available[0], e164), reason: 'fixed' };
  if (mode === 'any') {
    const line = available.find(candidate=>candidate.id === fixed) ?? available[0];
    return { line,rate:lookupRate(line,e164),reason:'any_available' };
  }

  const priced = available.flatMap(line => {
    const rate = lookupRate(line, e164);
    return rate ? [{ line, rate }] : [];
  });
  if (priced.length) {
    if (new Set(priced.map(p=>gatewayCurrency(p.line,gateways))).size > 1) {
      const preferred = priced.find(p=>p.line.id===fixed);
      if (!preferred) throw new Error('Available prices use different currencies. Choose a preferred gateway or allow any free gateway.');
      return { ...preferred,reason:'preferred_currency' };
    }
    const lowest = Math.min(...priced.map(p => p.rate.perMinute));
    const best = priced.filter(p => p.rate.perMinute === lowest);
    const choice = best.find(p => p.line.id === fixed) ?? best[0];
    return { ...choice, reason: best.length > 1 ? 'primary_tie' : 'lowest_rate' };
  }
  const line = available.find(line => line.id === fallback);
  if (!line) throw new Error('No available gateway has a matching price or an eligible fallback.');
  return { line, reason: 'unpriced_fallback' };
}
