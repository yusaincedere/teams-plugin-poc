// Splits a live 16 kHz mono stream into chunks at natural pauses, so words are
// not cut in half. Pure logic; the microphone code feeds it Float32 frames.
export const RATE = 16_000;

export interface ChunkerOptions { minSeconds: number; maxSeconds: number; quietMs: number; quietRms: number }
const defaults: ChunkerOptions = { minSeconds: 4, maxSeconds: 15, quietMs: 400, quietRms: 0.01 };

export function toPcm16(frames: Float32Array[]) {
  const total = frames.reduce((n, f) => n + f.length, 0);
  const out = new Int16Array(total);
  let i = 0;
  for (const frame of frames) for (const v of frame) out[i++] = Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  return out;
}

export function rmsOf(frame: Float32Array) {
  let sum = 0;
  for (const v of frame) sum += v * v;
  return frame.length ? Math.sqrt(sum / frame.length) : 0;
}

export class Chunker {
  private frames: Float32Array[] = [];
  private samples = 0;
  private quietSamples = 0;
  private startSample = 0;
  private totalSamples = 0;
  private options: ChunkerOptions;
  private emit: (pcm: Int16Array, offsetMs: number) => void;

  constructor(emit: (pcm: Int16Array, offsetMs: number) => void, options: Partial<ChunkerOptions> = {}) {
    this.emit = emit;
    this.options = { ...defaults, ...options };
  }

  push(frame: Float32Array) {
    if (this.samples === 0) this.startSample = this.totalSamples;
    this.frames.push(frame);
    this.samples += frame.length;
    this.totalSamples += frame.length;
    this.quietSamples = rmsOf(frame) < this.options.quietRms ? this.quietSamples + frame.length : 0;
    const seconds = this.samples / RATE;
    const pause = this.quietSamples >= (this.options.quietMs / 1000) * RATE;
    if ((seconds >= this.options.minSeconds && pause) || seconds >= this.options.maxSeconds) this.flush();
  }

  /** Skips time without audio (e.g. while paused) so later offsets stay aligned with the meeting clock. */
  skip(ms: number) {
    this.flush();
    this.totalSamples += Math.round((ms / 1000) * RATE);
  }

  flush() {
    if (this.samples === 0) return;
    this.emit(toPcm16(this.frames), Math.round((this.startSample / RATE) * 1000));
    this.frames = [];
    this.samples = 0;
    this.quietSamples = 0;
  }
}
