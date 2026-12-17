// The meeting as Teams streams it, kept only as band levels (soundMatch.ts) for a minute and a half: enough to check
// whether a sentence from somebody's microphone was really heard, not enough to listen to or turn into text.
import { setTimeout as sleep } from 'node:timers/promises';
import { SAMPLE_RATE } from './notesCore.ts';
import { bandsOf, findSpeech, HOP, HOP_MS, rowCount, rowsOf } from './soundMatch.ts';

const KEEP_ROWS = 90_000 / HOP_MS;
const BANDS = 20;
const AAC_SAMPLES = 1024;
/** Teams' stream was 2.4 s behind the microphone when measured (2026-12-17). */
const MAX_LAG_MS = 8000;
/** How far one person's delay moves between sentences. */
const SLACK_MS = 300;
const PIECE_ROWS = 1000 / HOP_MS;
const SHORT_ROWS = 1300 / HOP_MS;
/**
 * Scores from simulated meetings (Teams-like compression, room noise, others talking on top). With the delay known, speech
 * that was heard scored 0.31 or more, muted speech over somebody else 0.27 or less; for a word or two it's 0.23 and 0.58.
 */
const HEARD = { known: 0.3, knownShort: 0.35, unknown: 0.45, unknownShort: 0.7, moved: 0.6, piece: 0.25, surePiece: 0.35 };

export interface Verdict { heard: boolean; score: number; lagMs?: number; /** The part that was heard, and where it starts in the sentence. */ pcm?: Int16Array; fromMs?: number }

export class MeetingSound {
  private bands = new Float32Array(KEEP_ROWS * 2 * BANDS);
  private times = new Float64Array(KEEP_ROWS * 2);
  private rows = 0;
  private carry = new Int16Array(0);
  private made = 0;
  private frames: number[] = [];
  private firstFrame = 0;
  private frameMs = 0;
  private base?: number;
  private lags = new Map<string, number>();

  /** One piece of sound arrived from Teams, with Teams' own clock. Call before its decoded samples are pushed. */
  frame(streamMs: number, sampleRate: number, now = Date.now()) {
    this.base ??= now - streamMs;
    this.frameMs = (AAC_SAMPLES / sampleRate) * 1000;
    this.frames.push(this.base + streamMs);
    if (this.frames.length > 10_000) { this.firstFrame += 5000; this.frames.splice(0, 5000); }
  }

  push(pcm: Int16Array) {
    const all = new Int16Array(this.carry.length + pcm.length);
    all.set(this.carry);
    all.set(pcm, this.carry.length);
    const fresh = bandsOf(all);
    const count = rowCount(fresh);
    this.carry = all.slice(count * HOP);
    if (this.rows + count > this.times.length) {
      const drop = Math.max(this.rows - KEEP_ROWS, this.rows + count - this.times.length);
      this.bands.copyWithin(0, drop * BANDS, this.rows * BANDS);
      this.times.copyWithin(0, drop, this.rows);
      this.rows -= drop;
    }
    this.bands.set(fresh, this.rows * BANDS);
    for (let i = 0; i < count; i++) {
      const ms = this.made++ * HOP_MS;
      const index = Math.max(0, Math.min(this.frames.length - 1, Math.floor(ms / this.frameMs) - this.firstFrame));
      this.times[this.rows++] = this.frames[index] + (ms % this.frameMs);
    }
  }

  /** When the newest sound arrived, on the server's clock; undefined before the first. */
  get latest() { return this.rows ? this.times[this.rows - 1] : undefined; }

  /** Was this sentence, which started at `start` on the server's clock, heard in the meeting? Waits for Teams' stream to catch up. */
  async check(pcm: Int16Array, start: number, speaker: string, { clock = Date.now, wait = (ms: number): Promise<unknown> => sleep(ms) } = {}): Promise<Verdict> {
    const mine = bandsOf(pcm);
    const n = rowCount(mine);
    const end = start + (pcm.length / SAMPLE_RATE) * 1000;
    const giveUp = Math.max(clock(), end) + MAX_LAG_MS + 2000;
    const caughtUp = (to: number) => (this.latest ?? -Infinity) >= to || clock() >= giveUp;
    const short = n < SHORT_ROWS;
    const lag = this.lags.get(speaker);
    if (lag !== undefined) {
      while (!caughtUp(end + lag + SLACK_MS)) await wait(200);
      const near = this.find(mine, start + lag - SLACK_MS, start + lag + SLACK_MS);
      const part = this.part(pcm, mine, near.row, near.score >= (short ? HEARD.knownShort : HEARD.known));
      if (part) {
        // Only clear matches move the delay, and only a little each time.
        if (near.score >= 0.5) this.lags.set(speaker, lag + (this.times[near.row] - start - lag) * 0.3);
        return { heard: true, score: near.score, lagMs: Math.round(lag), ...part };
      }
      const far = short ? undefined : this.find(mine, start, start + MAX_LAG_MS);
      if (!far || far.score < HEARD.moved) return { heard: false, score: near.score, lagMs: Math.round(lag) };
      this.lags.set(speaker, this.times[far.row] - start);
      return { heard: true, score: far.score, lagMs: Math.round(this.times[far.row] - start), pcm, fromMs: 0 };
    }
    for (;;) {
      const last = caughtUp(end + MAX_LAG_MS);
      const match = this.find(mine, start, start + MAX_LAG_MS);
      if (match.score >= (short ? HEARD.unknownShort : last ? HEARD.unknown : HEARD.moved)) {
        const found = this.times[match.row] - start;
        if (!short) this.lags.set(speaker, found);
        return { heard: true, score: match.score, lagMs: Math.round(found), ...(this.part(pcm, mine, match.row, true) ?? { pcm, fromMs: 0 }) };
      }
      if (last) return { heard: false, score: match.score };
      await wait(1000);
    }
  }

  private find(mine: Float32Array, from: number, to: number) {
    const first = this.rowAt(from);
    return findSpeech(mine, this.bands.subarray(0, this.rows * BANDS), first, Math.max(first, this.rowAt(to)));
  }

  private rowAt(time: number) {
    let low = 0;
    let high = this.rows;
    while (low < high) { const mid = (low + high) >> 1; if (this.times[mid] < time) low = mid + 1; else high = mid; }
    return low;
  }

  /** Checks the sentence second by second, so what was said after muting (or before unmuting) is cut off. */
  private part(pcm: Int16Array, mine: Float32Array, row: number, whole: boolean): { pcm: Int16Array; fromMs: number } | undefined {
    const n = rowCount(mine);
    if (n < PIECE_ROWS * 2) return whole ? { pcm, fromMs: 0 } : undefined;
    const meeting = this.bands.subarray(0, this.rows * BANDS);
    const count = Math.floor(n / PIECE_ROWS);
    const scores = Array.from({ length: count }, (_, i) => {
      const from = i * PIECE_ROWS;
      return findSpeech(rowsOf(mine, from, i === count - 1 ? n : from + PIECE_ROWS), meeting, row + from - 6, row + from + 6).score;
    });
    if (!whole && !scores.some((s, i) => s >= HEARD.surePiece && (scores[i + 1] ?? 0) >= HEARD.surePiece)) return undefined;
    const kept = scores.map((s) => s >= HEARD.piece);
    const first = kept.indexOf(true);
    const last = kept.lastIndexOf(true);
    if (first < 0) return undefined;
    const from = first * PIECE_ROWS * HOP;
    const out = pcm.slice(from, last === count - 1 ? undefined : (last + 1) * PIECE_ROWS * HOP);
    return { pcm: out, fromMs: (from / SAMPLE_RATE) * 1000 };
  }
}
