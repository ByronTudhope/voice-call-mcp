// G.711 mu-law helpers plus tiny DSP used by the mock server and the tests.

export function linearToMulaw(sample: number): number {
  const BIAS = 0x84;
  const CLIP = 32635;
  let s = Math.max(-32768, Math.min(32767, Math.round(sample)));
  const sign = s < 0 ? 0x80 : 0;
  if (s < 0) s = -s;
  if (s > CLIP) s = CLIP;
  s += BIAS;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; exponent--, mask >>= 1) { /* find segment */ }
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

const DECODE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  const u = ~i & 0xff;
  const sign = u & 0x80;
  const exponent = (u >> 4) & 0x07;
  const mantissa = u & 0x0f;
  let s = ((mantissa << 3) + 0x84) << exponent;
  s -= 0x84;
  DECODE[i] = sign ? -s : s;
}

export function mulawToLinear(u: number): number {
  return DECODE[u & 0xff];
}

export function decode(buf: Uint8Array): Int16Array {
  const out = new Int16Array(buf.length);
  for (let i = 0; i < buf.length; i++) out[i] = DECODE[buf[i]];
  return out;
}

export function encode(samples: ArrayLike<number>): Buffer {
  const out = Buffer.alloc(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = linearToMulaw(samples[i]);
  return out;
}

/** mu-law tone at 8 kHz. */
export function tone(freq: number, ms: number, amp = 9000, phase0 = 0): Buffer {
  const n = Math.round((ms / 1000) * 8000);
  const s = new Array<number>(n);
  for (let i = 0; i < n; i++) s[i] = amp * Math.sin(phase0 + (2 * Math.PI * freq * i) / 8000);
  return encode(s);
}

export function silence(ms: number): Buffer {
  return Buffer.alloc(Math.round((ms / 1000) * 8000), 0xff);
}

export function rms(buf: Uint8Array): number {
  if (buf.length === 0) return 0;
  let acc = 0;
  for (let i = 0; i < buf.length; i++) {
    const v = DECODE[buf[i]];
    acc += v * v;
  }
  return Math.sqrt(acc / buf.length);
}

/** Goertzel power of one frequency, normalised by length. */
export function goertzel(buf: Uint8Array, freq: number): number {
  const n = buf.length;
  if (n === 0) return 0;
  const k = (2 * Math.PI * freq) / 8000;
  const coeff = 2 * Math.cos(k);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = DECODE[buf[i]] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return Math.sqrt(s1 * s1 + s2 * s2 - coeff * s1 * s2) / n;
}

/** Which of the candidate frequencies dominates the buffer (or null if quiet). */
export function dominant(buf: Uint8Array, candidates: number[], minRms = 400): number | null {
  if (rms(buf) < minRms) return null;
  let best: number | null = null;
  let bestP = 0;
  for (const f of candidates) {
    const p = goertzel(buf, f);
    if (p > bestP) { bestP = p; best = f; }
  }
  return best;
}
