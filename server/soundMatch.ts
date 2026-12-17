// Is this sentence from a microphone also in the meeting's own sound? Compares how loud each pitch band is over time,
// which survives Teams' noise removal, volume changes and compression, and other people talking on top.
// Pure maths on 16 kHz sound; nothing here is stored or turned into text.

const RATE = 16_000;
const SIZE = 512;
/** One row of band levels every 20 ms. */
export const HOP = 320;
export const HOP_MS = (HOP / RATE) * 1000;
const BANDS = 20;
const LOW_HZ = 150;
const HIGH_HZ = 6000;
/** Rows this far below the sentence's loudest are pauses and don't count. */
const QUIET_DB = 30;

const window = Float64Array.from({ length: SIZE }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / SIZE));
const mel = (hz: number) => 2595 * Math.log10(1 + hz / 700);
const edges = Array.from({ length: BANDS + 1 }, (_, i) => {
  const m = mel(LOW_HZ) + ((mel(HIGH_HZ) - mel(LOW_HZ)) * i) / BANDS;
  return Math.round(((700 * (10 ** (m / 2595) - 1)) / RATE) * SIZE);
});
const reversed = Uint16Array.from({ length: SIZE }, (_, i) => { let r = 0; for (let b = 1, j = i; b < SIZE; b <<= 1, j >>= 1) r = (r << 1) | (j & 1); return r; });
const cos = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.cos((2 * Math.PI * i) / SIZE));
const sin = Float64Array.from({ length: SIZE / 2 }, (_, i) => Math.sin((2 * Math.PI * i) / SIZE));

/** Band levels in dB, BANDS numbers per 20 ms. */
export function bandsOf(pcm: Int16Array): Float32Array {
  const rows = Math.max(0, Math.floor((pcm.length - SIZE) / HOP) + 1);
  const out = new Float32Array(rows * BANDS);
  const re = new Float64Array(SIZE);
  const im = new Float64Array(SIZE);
  for (let row = 0; row < rows; row++) {
    for (let i = 0; i < SIZE; i++) { re[reversed[i]] = pcm[row * HOP + i] * window[i]; im[i] = 0; }
    for (let half = 1; half < SIZE; half <<= 1) {
      const step = SIZE / (half * 2);
      for (let start = 0; start < SIZE; start += half * 2) for (let k = 0; k < half; k++) {
        const a = start + k;
        const b = a + half;
        const wr = cos[k * step];
        const wi = -sin[k * step];
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
    for (let band = 0; band < BANDS; band++) {
      let sum = 0;
      const to = Math.max(edges[band] + 1, edges[band + 1]);
      for (let i = edges[band]; i < to; i++) sum += re[i] * re[i] + im[i] * im[i];
      out[row * BANDS + band] = 10 * Math.log10(sum / (to - edges[band]) + 1000);
    }
  }
  return out;
}

export interface Match {
  /** 0 = unrelated, 1 = identical. */
  score: number;
  /** Where in the meeting's sound the sentence starts. */
  row: number;
}

/** The best place for the sentence in the meeting's sound, starting between rows `from` and `to`. */
export function findSpeech(sentence: Float32Array, meeting: Float32Array, from = 0, to = Infinity): Match {
  const n = sentence.length / BANDS;
  const total = meeting.length / BANDS;
  const level = Float32Array.from({ length: n }, (_, r) => Math.max(...sentence.subarray(r * BANDS, r * BANDS + BANDS)));
  const loudest = level.reduce((a, b) => Math.max(a, b), 0);
  const rows = [...level.keys()].filter((r) => level[r] > loudest - QUIET_DB);
  if (!rows.length || total < n) return { score: 0, row: 0 };
  // Each band against its own average, so differences in volume and tone between the two don't matter.
  const mine = new Float32Array(rows.length * BANDS);
  const power = new Float64Array(BANDS);
  for (let b = 0; b < BANDS; b++) {
    const mean = rows.reduce((s, r) => s + sentence[r * BANDS + b], 0) / rows.length;
    rows.forEach((r, i) => { const v = sentence[r * BANDS + b] - mean; mine[i * BANDS + b] = v; power[b] += v * v; });
  }
  let best: Match = { score: 0, row: 0 };
  for (let start = Math.max(0, from); start + n <= total && start <= to; start++) {
    let score = 0;
    for (let b = 0; b < BANDS; b++) {
      let sum = 0, squares = 0, both = 0;
      for (let i = 0; i < rows.length; i++) {
        const v = meeting[(start + rows[i]) * BANDS + b];
        sum += v; squares += v * v; both += v * mine[i * BANDS + b];
      }
      const spread = squares - (sum * sum) / rows.length;
      if (spread > rows.length && power[b] > 0) score += both / Math.sqrt(spread * power[b]);
    }
    if (score / BANDS > best.score) best = { score: score / BANDS, row: start };
  }
  return best;
}

/** Cuts band levels to rows `from` up to `to`. */
export const rowsOf = (bands: Float32Array, from: number, to: number) => bands.subarray(from * BANDS, to * BANDS);
export const rowCount = (bands: Float32Array) => bands.length / BANDS;
