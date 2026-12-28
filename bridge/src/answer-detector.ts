import { goertzel, rms } from './audio.ts';

export const ANSWER_KINDS = ['unknown', 'human', 'menu', 'queue', 'voicemail', 'mailbox_full'] as const;
export type AnswerKind = typeof ANSWER_KINDS[number];

const FRAME = 320; // 40 ms of 8 kHz PCMU
const QUIET_FRAMES = 4;
const MIN_TONE_FRAMES = 3;
const MAX_TONE_FRAMES = 20;
const CUE_MAX_AGE_MS = 3000;
const DTMF_ROWS = [697, 770, 852, 941];
const DTMF_COLUMNS = [1209, 1336, 1477, 1633];

export function classifyAnswerTranscript(text: string): AnswerKind {
  const words = text.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ').trim();
  if (/\b(?:mailbox|voice ?mail|message box)\b.{0,60}\b(?:full|cannot accept|can't accept|not accepting)\b/.test(words) ||
      /\b(?:cannot|can't|unable to) (?:leave|record|accept) (?:a|any|new) message/.test(words)) return 'mailbox_full';
  if (/\b(?:leave|record) (?:me |us |your |a |the )?message\b|\bafter (?:the )?(?:tone|beep)\b|\b(?:(?:you've|you have|you) reached (?:the )?(?:voice ?mail|mailbox)|at the tone)\b/.test(words)) return 'voicemail';
  if (/\b(?:press|dial|select) (?:the |option )?(?:[0-9]|one|two|three|four|five|six|seven|eight|nine|zero|star|pound)\b|\b(?:main menu|make (?:a|your) selection)\b/.test(words)) return 'menu';
  if (/\b(?:your call is important|remain on the line|next available|estimated wait|all (?:our )?(?:agents|operators) are busy|your place in (?:the )?queue)\b/.test(words)) return 'queue';
  if (/^(?:(?:hello|hi|hey|good (?:morning|afternoon|evening))[ !?,.]*){1,2}(?:how (?:can|may) i help(?: you)?[?.!]*)?$/.test(words) ||
      /^(?:how (?:can|may) i help(?: you)?|this is .{1,35} speaking)[?.!]*$/.test(words)) return 'human';
  return 'unknown';
}

const DIGITS: Record<string, string> = {
  zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6',
  seven: '7', eight: '8', nine: '9', star: '*', pound: '#',
};
const PRESS = /\b(?:press|dial|select) (?:the |option )?([0-9*#]|zero|one|two|three|four|five|six|seven|eight|nine|star|pound)(?![a-z0-9])/g;
const HUMAN_ROUTE = /^(?:(?:(?:speak|talk|connect) (?:to|with)|reach) )?(?:an? |the )?(?:live (?:person|agent)|representative|operator|reception(?:ist)?|human|customer service)\b/;
export const MENU_LABEL = /^[a-z][a-z '-]{0,63}$/i;

export function operatorMenuKey(transcript: string, label?: string): string | undefined {
  if (label !== undefined && !MENU_LABEL.test(label)) return;
  const words = transcript.toLowerCase().replace(/\s+/g, ' ');
  const matches = (option?: string) => option && (label ? option.trim() === label.toLowerCase() : HUMAN_ROUTE.test(option));
  const choices = new Set<string>();
  for (const match of words.matchAll(PRESS)) {
    const before = words.slice(Math.max(0, match.index - 100), match.index);
    if (/\b(?:do not|don't|never) $/.test(before)) continue;
    const after = words.slice(match.index + match[0].length, match.index + 110);
    const first = before.match(/\b(?:for|to) ([a-z '-]{1,85})[, ]*$/);
    const last = after.match(/^[ ,]+(?:for|to) ([a-z '-]{1,85})/);
    if (matches(first?.[1]) || matches(last?.[1])) choices.add(DIGITS[match[1]] ?? match[1]);
  }
  return choices.size === 1 ? [...choices][0] : undefined;
}

function toneFrequency(frame: Buffer, level: number): number {
  let best = 0;
  let frequency = 0;
  for (let f = 700; f <= 1700; f += 12.5) {
    const magnitude = goertzel(frame, f);
    if (magnitude > best) { best = magnitude; frequency = f; }
  }
  if (best / level < 0.62) return 0;
  const strong = (f: number) => goertzel(frame, f) / level >= 0.22;
  return DTMF_ROWS.some(strong) && DTMF_COLUMNS.some(strong) ? 0 : frequency;
}

export class AnswerDetector {
  kind: AnswerKind = 'unknown';
  private lastTranscript = '';
  private modelHint?: AnswerKind;
  private remainder = Buffer.alloc(0);
  private frequency = 0;
  private toneFrames = 0;
  private toneEnded = false;
  private quietFrames = 0;
  private loudFrames = 0;
  private cueAt?: number;

  get recordingReady(): boolean {
    return this.kind === 'voicemail' && this.cueAt !== undefined && this.quietFrames >= QUIET_FRAMES &&
      Date.now() - this.cueAt <= CUE_MAX_AGE_MS;
  }

  get remoteActive(): boolean { return this.loudFrames >= 3; }
  get remoteQuiet(): boolean { return this.quietFrames >= QUIET_FRAMES; }

  speechStarted(): void {
    this.lastTranscript = '';
    this.modelHint = undefined;
    if (this.kind === 'human') this.kind = 'unknown';
  }

  observeTranscript(text: string): AnswerKind {
    this.lastTranscript = text.trim();
    const hint = this.modelHint;
    this.modelHint = undefined;
    const kind = classifyAnswerTranscript(text);
    if (this.kind === 'human' && kind === 'unknown') this.kind = 'unknown';
    return kind === 'unknown' && hint ? this.observeModel(hint) : this.classify(kind);
  }

  observeModel(kind: unknown): AnswerKind {
    if (!ANSWER_KINDS.some(value => value === kind)) return this.kind;
    const result = kind as AnswerKind;
    if (!this.lastTranscript) { this.modelHint = result; return this.kind; }
    // Prefer explicit recording, menu and queue wording to a model's guess at a human.
    if (result === 'human' && (this.lastTranscript.length > 90 ||
        !['unknown', 'human'].includes(classifyAnswerTranscript(this.lastTranscript)))) return this.kind;
    return this.classify(result);
  }

  private classify(kind: AnswerKind): AnswerKind {
    if (this.kind === 'mailbox_full' || kind === 'unknown') return this.kind;
    if (this.kind === 'voicemail' && kind !== 'mailbox_full') return this.kind;
    this.kind = kind;
    return kind;
  }

  observeAudio(chunk: Buffer): void {
    const data = this.remainder.length ? Buffer.concat([this.remainder, chunk]) : chunk;
    let offset = 0;
    for (; offset + FRAME <= data.length; offset += FRAME) this.observeFrame(data.subarray(offset, offset + FRAME));
    this.remainder = Buffer.from(data.subarray(offset));
  }

  private observeFrame(frame: Buffer): void {
    const level = rms(frame);
    if (level < 400) {
      this.loudFrames = 0;
      this.quietFrames++;
      if (this.quietFrames === 1) {
        this.toneEnded = this.toneFrames >= MIN_TONE_FRAMES && this.toneFrames <= MAX_TONE_FRAMES;
        this.toneFrames = 0;
        this.frequency = 0;
      }
      if (this.quietFrames === QUIET_FRAMES && this.toneEnded) this.cueAt = Date.now();
      return;
    }
    this.quietFrames = 0;
    this.loudFrames++;
    this.cueAt = undefined;
    this.toneEnded = false;
    const frequency = toneFrequency(frame, level);
    if (!frequency) { this.toneFrames = 0; this.frequency = 0; return; }
    this.toneFrames = Math.abs(this.frequency - frequency) <= 25 ? this.toneFrames + 1 : 1;
    this.frequency = frequency;
  }
}

export const answerTool = {
  name: 'classify_answer',
  description: 'Classify the latest remote audio as an interactive human, keypad menu, queue announcement, voicemail greeting, full mailbox, or unknown. Use unknown for ambiguous recordings. Never claim that a mailbox is ready to record.',
  parameters: { type: 'object', properties: { kind: { type: 'string', enum: ANSWER_KINDS } }, required: ['kind'] },
};
