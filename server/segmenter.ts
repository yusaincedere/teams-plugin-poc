// Turns per-frame speech probabilities from Silero VAD into utterances. Pure logic:
// the microphone code (src/notes/mic.ts) and the meeting listener (listener.ts) feed it 512-sample frames
// (32 ms at 16 kHz) and their probability.

export const FRAME = 512;
const FRAME_MS = (FRAME / 16_000) * 1000;
/** How far back from the length limit to look for a pause to cut at. */
const CUT_SEARCH_FRAMES = Math.round(5_000 / FRAME_MS);

export function toPcm16(frames: Float32Array[]) {
  const total = frames.reduce((n, f) => n + f.length, 0);
  const out = new Int16Array(total);
  let i = 0;
  for (const frame of frames) for (const v of frame) out[i++] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  return out;
}

export interface SegmenterOptions { positive: number; negative: number; redemptionMs: number; preSpeechPadMs: number; minSpeechMs: number; maxMs: number }
const defaults: SegmenterOptions = { positive: 0.5, negative: 0.35, redemptionMs: 500, preSpeechPadMs: 300, minSpeechMs: 250, maxMs: 20_000 };

export class Segmenter {
  private emit: (pcm: Int16Array, rms: number, behindMs: number) => void;
  private redemptionFrames: number;
  private padFrames: number;
  private minFrames: number;
  private maxFrames: number;
  private positive: number;
  private negative: number;
  private pre: Float32Array[] = [];
  private frames: Float32Array[] = [];
  private probs: number[] = []; // speech probability of each entry in `frames`
  private speaking = false;
  private speechFrames = 0;
  private quietFrames = 0;

  /** `behindMs`: how long ago the utterance ended, counted in the sound given so far. */
  constructor(emit: (pcm: Int16Array, rms: number, behindMs: number) => void, options: Partial<SegmenterOptions> = {}) {
    const o = { ...defaults, ...options };
    this.emit = emit;
    this.positive = o.positive;
    this.negative = o.negative;
    this.redemptionFrames = Math.ceil(o.redemptionMs / FRAME_MS);
    this.padFrames = Math.ceil(o.preSpeechPadMs / FRAME_MS);
    this.minFrames = Math.ceil(o.minSpeechMs / FRAME_MS);
    this.maxFrames = Math.floor(o.maxMs / FRAME_MS);
  }

  push(frame: Float32Array, prob: number) {
    if (!this.speaking) {
      if (prob >= this.positive) {
        this.speaking = true;
        this.frames = [...this.pre, frame];
        this.probs = [...this.pre.map(() => 0), prob];
        this.pre = [];
        this.speechFrames = 1;
        this.quietFrames = 0;
      } else {
        this.pre.push(frame);
        if (this.pre.length > this.padFrames) this.pre.shift();
      }
      return;
    }
    this.frames.push(frame);
    this.probs.push(prob);
    if (prob >= this.positive) { this.speechFrames++; this.quietFrames = 0; }
    else if (prob < this.negative) this.quietFrames++;
    if (this.quietFrames >= this.redemptionFrames) this.end();
    else if (this.frames.length >= this.maxFrames) this.cut();
  }

  /** Splits speech that reached the length limit at its quietest recent frame, so words stay whole. */
  private cut() {
    let at = this.frames.length - 1;
    for (let i = at; i >= Math.max(0, this.frames.length - CUT_SEARCH_FRAMES); i--) if (this.probs[i] < this.probs[at]) at = i;
    const rest = this.frames.slice(at + 1);
    const restProbs = this.probs.slice(at + 1);
    this.frames = this.frames.slice(0, at + 1);
    this.send(rest.length * FRAME_MS);
    this.frames = rest;
    this.probs = restProbs;
    this.speechFrames = restProbs.filter((p) => p >= this.positive).length; // the next part counts its own speech
  }

  /** Ends any utterance in progress (pause, stop, leaving). */
  flush() {
    if (this.speaking) this.end();
    this.pre = [];
  }

  private end() {
    if (this.speechFrames >= this.minFrames) this.send();
    this.speaking = false;
    this.frames = [];
    this.probs = [];
    this.speechFrames = 0;
    this.quietFrames = 0;
  }

  private send(behindMs = 0) {
    if (!this.frames.length) return;
    let sum = 0;
    let count = 0;
    for (const f of this.frames) for (const v of f) { sum += v * v; count++; }
    this.emit(toPcm16(this.frames), Math.sqrt(sum / count), behindMs);
  }
}
