// Duplicate removal: when one person's voice reaches another participant's microphone
// (speakers, same room), both laptops send the same sentence. Keep the louder copy,
// which almost always comes from the speaker's own microphone.

export interface SegmentLike { id?: number; speakerKey: string; offsetMs: number; durationMs: number; text: string; rms: number }

export const DEDUP_WINDOW_MS = 1_500;
export const DEDUP_SIMILARITY = 0.6;

const normalize = (text: string) => text.toLocaleLowerCase('tr').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

function trigrams(text: string) {
  const padded = `  ${normalize(text)} `;
  const counts = new Map<string, number>();
  for (let i = 0; i + 3 <= padded.length; i++) {
    const gram = padded.slice(i, i + 3);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  return counts;
}

/** Dice coefficient over character trigrams, 0..1. */
export function similarity(a: string, b: string) {
  const x = trigrams(a);
  const y = trigrams(b);
  let shared = 0;
  let total = 0;
  for (const [gram, n] of x) { shared += Math.min(n, y.get(gram) ?? 0); total += n; }
  for (const n of y.values()) total += n;
  return total ? (2 * shared) / total : 0;
}

const gap = (a: SegmentLike, b: SegmentLike) =>
  Math.max(0, Math.max(a.offsetMs, b.offsetMs) - Math.min(a.offsetMs + a.durationMs, b.offsetMs + b.durationMs));

/** Finds an existing segment from another speaker that is the same speech; says which copy to keep. */
export function findDuplicate(candidate: SegmentLike, others: SegmentLike[]) {
  let best: { existing: SegmentLike; score: number } | undefined;
  for (const existing of others) {
    if (existing.speakerKey === candidate.speakerKey || gap(existing, candidate) > DEDUP_WINDOW_MS) continue;
    const score = similarity(existing.text, candidate.text);
    if (score >= DEDUP_SIMILARITY && (!best || score > best.score)) best = { existing, score };
  }
  if (!best) return undefined;
  return { keep: candidate.rms > best.existing.rms ? 'candidate' as const : 'existing' as const, existing: best.existing };
}
