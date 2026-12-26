import type { Ari } from './ari.ts';
import { lookupRate, readRates, type Rate } from './rates.ts';

export type GatewayId = 'android' | 'landline';

export interface Gateway {
  id: GatewayId;
  enabled: boolean;
  endpoint: string;
  dialFormat: 'e164' | 'pstn';
  allow: string[];
  block: string[];
  rates: Rate[];
}

// ITU national numbering plans, excluding global networks. Shared codes occur once.
// https://www.itu.int/oth/T0202.aspx?parent=T0202
const countryCodes = new Set(`
1 7 20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54
55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98 211 212
213 216 218 220 221 222 223 224 225 226 227 228 229 230 231 232 233 234 235 236 237 238 239 240
241 242 243 244 245 246 247 248 249 250 251 252 253 254 255 256 257 258 260 261 262 263 264 265
266 267 268 269 290 291 297 298 299 350 351 352 353 354 355 356 357 358 359 370 371 372 373 374
375 376 377 378 380 381 382 383 385 386 387 389 420 421 423 500 501 502 503 504 505 506 507 508
509 590 591 592 593 594 595 596 597 598 599 670 672 673 674 675 676 677 678 679 680 681 682 683
685 686 687 688 689 690 691 692 850 852 853 855 856 880 886 960 961 962 963 964 965 966 967 968
970 971 972 973 974 975 976 977 992 993 994 995 996 998
`.trim().split(/\s+/));

function countries(value: string | undefined, key: string): string[] {
  if (!value) return [];
  return value.split(',').map(entry => {
    const code = entry.trim().replace(/^\+/, '');
    if (!countryCodes.has(code)) throw new Error(`Invalid country calling code in ${key}`);
    return '+' + code;
  });
}

interface GatewayConfig {
  mode: 'fixed' | 'auto';
  fixed: GatewayId;
  fallback?: GatewayId;
  currency: string;
  lines: Gateway[];
}

export function readGateways(env: NodeJS.ProcessEnv): GatewayConfig {
  const mode = env.MCP_GATEWAY_MODE || 'fixed';
  if (mode !== 'auto' && mode !== 'fixed') throw new Error('Invalid MCP_GATEWAY_MODE');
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

export function eligibleGateways(e164: string, policy: Policy): Gateway[] {
  if (!policy.androidGwEnabled || !policy.realWorldDialling) {
    throw new Error('Real-world dialling is disabled (needs ANDROID_GW_ENABLED=true and ENABLE_REAL_WORLD_DIALLING=true). Only local test extensions can be called.');
  }
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) throw new Error('Real-world numbers must be full E.164 with a leading + and 8-15 digits.');
  if (policy.deniedPrefixes.some(prefix => e164.startsWith(prefix))) throw new Error('Refused: premium-rate / short-code number range.');
  const matches = (code: string) => e164.startsWith(code);
  return policy.gateways.lines.filter(line => line.enabled && !line.block.some(matches)
    && (!line.allow.length || line.allow.some(matches)));
}

export function fixedGateway(e164: string, policy: Policy): Gateway {
  const line = eligibleGateways(e164, policy).find(line => line.id === policy.gateways.fixed);
  if (!line) throw new Error(`Refused: ${policy.gateways.fixed} gateway is disabled or does not permit this country.`);
  return line;
}

export interface GatewayChoice {
  line: Gateway;
  rate?: Rate;
  reason: 'fixed' | 'lowest_rate' | 'primary_tie' | 'unpriced_fallback';
}

export async function availableGateways(
  e164: string, policy: Policy, ari: Pick<Ari, 'connected' | 'endpoint'>,
): Promise<Gateway[]> {
  if (policy.gateways.mode === 'fixed') return [fixedGateway(e164, policy)];

  const permitted = eligibleGateways(e164, policy);
  if (!permitted.length) throw new Error('No enabled gateway permits this destination.');
  if (!ari.connected) throw new Error('Asterisk ARI is not connected.');
  const checks = await Promise.all(permitted.map(async line => {
    try {
      const endpoint = await ari.endpoint('PJSIP', line.endpoint);
      if (endpoint.state === 'online' && Array.isArray(endpoint.channel_ids) && endpoint.channel_ids.length === 0) return line;
    } catch { /* Unverified endpoints are unavailable. */ }
  }));
  if (!ari.connected) throw new Error('Asterisk ARI disconnected during gateway selection.');
  return checks.filter(line => line !== undefined);
}

export function chooseGateway(e164: string, gateways: GatewayConfig, available: Gateway[]): GatewayChoice {
  const { mode, fixed, fallback } = gateways;
  if (!available.length) throw new Error('No permitted gateway is online and idle.');
  if (mode === 'fixed') return { line: available[0], rate: lookupRate(available[0], e164), reason: 'fixed' };

  const priced = available.flatMap(line => {
    const rate = lookupRate(line, e164);
    return rate ? [{ line, rate }] : [];
  });
  if (priced.length) {
    const lowest = Math.min(...priced.map(p => p.rate.perMinute));
    const best = priced.filter(p => p.rate.perMinute === lowest);
    const choice = best.find(p => p.line.id === fixed) ?? best[0];
    return { ...choice, reason: best.length > 1 ? 'primary_tie' : 'lowest_rate' };
  }
  const line = available.find(line => line.id === fallback);
  if (!line) throw new Error('No available gateway has a matching price or an eligible fallback.');
  return { line, reason: 'unpriced_fallback' };
}
