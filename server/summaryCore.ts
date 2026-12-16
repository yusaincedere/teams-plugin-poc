// The shape of a meeting summary, shared by the notes API and the tab (src/notes). No I/O.

export interface SummaryAction { task: string; owner: string; due: string }
export interface SummaryContent {
  overview: string;
  decisions: string[];
  /** owner and due are empty when nobody said them. */
  actions: SummaryAction[];
  topics: Array<{ title: string; points: string[] }>;
  questions: string[];
}

/** Recordings with less text than this have nothing to summarize. */
export const MIN_SUMMARY_CHARS = 120;

const text = { type: 'string' };
const list = (items: object) => ({ type: 'array', items });
const object = (properties: Record<string, object>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const SUMMARY_SCHEMA = object({
  overview: text,
  decisions: list(text),
  actions: list(object({ task: text, owner: text, due: text })),
  topics: list(object({ title: text, points: list(text) })),
  questions: list(text),
});

/** The model's answer, or undefined when it isn't a usable summary. */
export function parseSummary(json: string): SummaryContent | undefined {
  const str = (v: unknown): string => { if (typeof v !== 'string') throw new TypeError('text expected'); return v.trim(); };
  const arr = <T>(v: unknown, item: (x: Record<string, unknown>) => T): T[] => { if (!Array.isArray(v)) throw new TypeError('list expected'); return v.map(item); };
  const strings = (v: unknown) => arr(v, str).filter(Boolean);
  try {
    const raw = JSON.parse(json) as Record<string, unknown>;
    const summary = {
      overview: str(raw.overview),
      decisions: strings(raw.decisions),
      actions: arr(raw.actions, (a) => ({ task: str(a.task), owner: str(a.owner), due: str(a.due) })).filter((a) => a.task),
      topics: arr(raw.topics, (t) => ({ title: str(t.title), points: strings(t.points) })).filter((t) => t.title || t.points.length),
      questions: strings(raw.questions),
    };
    return summary.overview ? summary : undefined;
  } catch { return undefined; }
}

const bullets = (title: string, lines: string[]) => (lines.length ? [`${title}\n${lines.map((l) => `- ${l}`).join('\n')}`] : []);

/** For the download and the e-mail draft. */
export function summaryText(title: string, s: SummaryContent) {
  return [
    title,
    s.overview,
    ...bullets('Kararlar', s.decisions),
    ...bullets('Yapılacaklar', s.actions.map((a) => { const who = [a.owner, a.due].filter(Boolean).join(', '); return who ? `${a.task} (${who})` : a.task; })),
    ...s.topics.flatMap((t) => bullets(t.title, t.points)),
    ...bullets('Açık sorular', s.questions),
  ].join('\n\n') + '\n';
}

/** Everything in the summary as one line, for search and the preview in the list. */
export const searchText = (s: SummaryContent) => [s.overview, ...s.decisions, ...s.actions.flatMap((a) => [a.task, a.owner, a.due]), ...s.topics.flatMap((t) => [t.title, ...t.points]), ...s.questions].filter(Boolean).join(' ');

/** A mail draft; mail programs refuse very long links, so the end is cut. */
export function mailto(subject: string, body: string, max = 1900) {
  const link = (b: string) => `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(b)}`;
  if (link(body).length <= max) return link(body);
  const letters = [...body];
  let low = 0;
  let high = letters.length;
  while (low < high) { const mid = Math.ceil((low + high) / 2); if (link(`${letters.slice(0, mid).join('')}…`).length <= max) low = mid; else high = mid - 1; }
  return link(`${letters.slice(0, low).join('')}…`);
}
