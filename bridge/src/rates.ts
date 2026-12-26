import type { CallRecord } from './call-types.ts';
import type { Gateway } from './gateways.ts';

export interface Rate {
  prefix: string;
  perMinute: number;
}

export function readRates(value: string | undefined, key: string): Rate[] {
  if (!value) return [];
  const seen = new Set<string>();
  const rates = value.split(',').map(entry => {
    const match = /^\+?([1-9]\d{0,14}):([0-9]+(?:\.[0-9]+)?)$/.exec(entry.trim());
    if (!match || !Number.isFinite(Number(match[2]))) throw new Error(`Invalid prefix or price in ${key}`);
    const prefix = '+' + match[1];
    if (seen.has(prefix)) throw new Error(`Duplicate prefix in ${key}`);
    seen.add(prefix);
    return { prefix, perMinute: Number(match[2]) };
  });
  return rates.sort((a, b) => b.prefix.length - a.prefix.length);
}

export function lookupRate(line: Gateway, e164: string): Rate | undefined {
  return line.rates.find(rate => e164.startsWith(rate.prefix));
}

export function carrierEstimate(call: Pick<CallRecord, 'carrierRate' | 'answeredAt' | 'endedAt'>) {
  if (!call.carrierRate) return undefined;
  const { currency, prefix, perMinute } = call.carrierRate;
  const end = call.endedAt ? Date.parse(call.endedAt) : Date.now();
  const seconds = call.answeredAt ? Math.max(0, end - Date.parse(call.answeredAt)) / 1000 : 0;
  return {
    currency, prefix, per_minute: perMinute, connected_seconds: seconds,
    estimated_cost: perMinute === null ? null : Number((perMinute * seconds / 60).toFixed(4)),
  };
}
