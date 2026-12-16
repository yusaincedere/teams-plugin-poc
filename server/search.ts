// Text search helpers shared by the notes API and the tab (src/notes). No I/O.
// fold() must match the SQL function tr_fold in migrations/002_library.sql.

const FROM = 'İIıŞşÇçĞğÜüÖöÂâÎîÛû';
const TO = 'iiissccgguuooaaiiuu';

/** Lower case without Turkish marks, so "odeme" finds "Ödeme". Same length as the input, so positions carry over. */
export const fold = (text: string) => text.replace(/[İIıŞşÇçĞğÜüÖöÂâÎîÛû]/g, (c) => TO[FROM.indexOf(c)]).toLowerCase();

export const searchTerms = (query: string) => fold(query.slice(0, 200)).split(/\s+/).filter(Boolean).slice(0, 8);

/** Splits text into [part, isMatch] pairs for highlighting. */
export function marks(text: string, terms: string[]): Array<[string, boolean]> {
  const folded = fold(text);
  const hit = new Array<boolean>(text.length).fill(false);
  for (const term of terms) for (let i = folded.indexOf(term); i >= 0; i = folded.indexOf(term, i + 1)) hit.fill(true, i, i + term.length);
  const parts: Array<[string, boolean]> = [];
  for (let i = 0, from = 0; i < text.length; i++) if (i + 1 === text.length || hit[i + 1] !== hit[i]) { parts.push([text.slice(from, i + 1), hit[i]]); from = i + 1; }
  return parts;
}

/** Up to about 150 characters around the first match, or from the start. */
export function snippet(text: string, terms: string[], length = 150) {
  const folded = fold(text);
  const first = Math.min(...terms.map((t) => folded.indexOf(t)).filter((i) => i >= 0), text.length);
  let start = first === text.length || first < 50 ? 0 : first - 40;
  if (start) start = text.indexOf(' ', start) + 1;
  let end = Math.min(text.length, start + length);
  if (end < text.length) end = Math.max(text.lastIndexOf(' ', end), start + length / 2);
  return `${start ? '…' : ''}${text.slice(start, end).trim()}${end < text.length ? '…' : ''}`;
}

/** Who spoke most in each equal slice of the recording: a speaker number, or -1 for silence. */
export function ribbon(segments: Array<{ speaker: number; offsetMs: number; durationMs: number }>, totalMs: number, slices: number) {
  const slice = totalMs / slices;
  const spoken = Array.from({ length: slices }, () => new Map<number, number>());
  if (slice > 0) for (const s of segments) {
    const end = Math.min(totalMs, s.offsetMs + s.durationMs);
    for (let i = Math.floor(s.offsetMs / slice); i < slices && i * slice < end; i++) {
      const ms = Math.min(end, (i + 1) * slice) - Math.max(s.offsetMs, i * slice);
      spoken[i].set(s.speaker, (spoken[i].get(s.speaker) ?? 0) + ms);
    }
  }
  return spoken.map((by) => [...by].reduce((best, next) => (next[1] > best[1] ? next : best), [-1, 0])[0]);
}
