// The shape of a meeting summary, shared by the notes API and the tab (src/notes). No I/O.

/** Outcomes only: no names, no "who said what", no personal data (KVKK). */
export interface SummaryContent {
  overview: string;
  decisions: string[];
  /** due is empty when nobody said it. */
  actions: Array<{ task: string; due: string }>;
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
  actions: list(object({ task: text, due: text })),
  topics: list(object({ title: text, points: list(text) })),
  questions: list(text),
});

// Contact details and identity numbers. The model is told to leave them out; this makes sure.
const PERSONAL = [
  /[\w.+-]+@[\w-]+(\.[\w-]+)+/g, // e-mail
  /\bTR\d{2}(\s?\d{4}){5}\s?\d{2}\b/gi, // IBAN
  /(?<![\d.,])(\+?90[\s-]?)?\(?0?5\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)/g, // mobile number
  /(?<![\d.,])(\+?90[\s-]?|0)\(?[2-4]\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}(?!\d)/g, // landline
  /(?<![\d.,])[1-9]\d{10}(?!\d)/g, // national identity number
];
const withoutPersonal = (value: string) => PERSONAL.reduce((t, pattern) => t.replace(pattern, '[…]'), value);

/** The model's answer, or undefined when it isn't a usable summary. */
export function parseSummary(json: string): SummaryContent | undefined {
  const str = (v: unknown): string => { if (typeof v !== 'string') throw new TypeError('text expected'); return withoutPersonal(v.trim()); };
  const arr = <T>(v: unknown, item: (x: Record<string, unknown>) => T): T[] => { if (!Array.isArray(v)) throw new TypeError('list expected'); return v.map(item); };
  const strings = (v: unknown) => arr(v, str).filter(Boolean);
  try {
    const raw = JSON.parse(json) as Record<string, unknown>;
    const summary = {
      overview: str(raw.overview),
      decisions: strings(raw.decisions),
      actions: arr(raw.actions, (a) => ({ task: str(a.task), due: str(a.due) })).filter((a) => a.task),
      topics: arr(raw.topics, (t) => ({ title: str(t.title), points: strings(t.points) })).filter((t) => t.title || t.points.length),
      questions: strings(raw.questions),
    };
    return summary.overview ? summary : undefined;
  } catch { return undefined; }
}

const bullets = (title: string, lines: string[]) => (lines.length ? [`${title}\n${lines.map((l) => `- ${l}`).join('\n')}`] : []);

/** As plain text, for writing an old summary again. */
export function summaryText(title: string, s: SummaryContent) {
  return [
    title,
    s.overview,
    ...bullets('Kararlar', s.decisions),
    ...bullets('Yapılacaklar', s.actions.map((a) => (a.due ? `${a.task} (${a.due})` : a.task))),
    ...s.topics.flatMap((t) => bullets(t.title, t.points)),
    ...bullets('Açık sorular', s.questions),
  ].join('\n\n') + '\n';
}

/** Everything in the summary as one line, for search and the preview in the list. */
export const searchText = (s: SummaryContent) => [s.overview, ...s.decisions, ...s.actions.flatMap((a) => [a.task, a.due]), ...s.topics.flatMap((t) => [t.title, ...t.points]), ...s.questions].filter(Boolean).join(' ');
