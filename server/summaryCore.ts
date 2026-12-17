// The shape of a meeting summary, shared by the notes API and the tab (src/notes). No I/O.

export interface SummaryAction { task: string; owner: string; due: string }
/** What someone said, corrected and tidied up. Who and when come from the recording; `speaker` is empty when it doesn't know. */
export interface SpokenTurn { speaker: string; offsetMs: number; text: string }
export interface SummaryContent {
  overview: string;
  decisions: string[];
  /** owner and due are empty when nobody said them. */
  actions: SummaryAction[];
  topics: Array<{ title: string; points: string[] }>;
  questions: string[];
  /** Missing in older summaries and for very long meetings. */
  conversation?: SpokenTurn[];
}

/** Recordings with less text than this have nothing to summarize. */
export const MIN_SUMMARY_CHARS = 120;

const text = { type: 'string' };
const list = (items: object) => ({ type: 'array', items });
const object = (properties: Record<string, object>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const SUMMARY_FIELDS = {
  overview: text,
  decisions: list(text),
  actions: list(object({ task: text, owner: text, due: text })),
  topics: list(object({ title: text, points: list(text) })),
  questions: list(text),
};
export const SUMMARY_SCHEMA = object(SUMMARY_FIELDS);
/** The corrected conversation comes first, so the summary is written from it. */
export const CONVERSATION_SCHEMA = object({ conversation: list(object({ turn: { type: 'integer' }, text })), ...SUMMARY_FIELDS });

/** Without names, only lines this close together, up to this long, read as one paragraph: the next may be someone else. */
const NAMELESS = { gapMs: 1500, maxMs: 30_000 };

/** Lines by one person without a long pause in between read as one turn. */
export function turnsOf<T extends { speaker: string; offsetMs: number; durationMs: number }>(segments: T[]) {
  const turns: T[][] = [];
  for (const s of segments) {
    const last = turns.at(-1)?.at(-1);
    const gap = last ? s.offsetMs - last.offsetMs - last.durationMs : Infinity;
    const goesOn = s.speaker ? last?.speaker === s.speaker && gap < 20_000 : gap < NAMELESS.gapMs && s.offsetMs + s.durationMs - turns.at(-1)![0].offsetMs <= NAMELESS.maxMs;
    if (goesOn) turns.at(-1)!.push(s);
    else turns.push([s]);
  }
  return turns;
}

/** The model's answer, or undefined when it isn't a usable summary. */
export function parseSummary(json: string, turns?: Array<Omit<SpokenTurn, 'text'>>): SummaryContent | undefined {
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
    if (!summary.overview) return undefined;
    if (!turns) return summary;
    const said = new Map<number, string>();
    for (const { turn, line } of arr(raw.conversation, (c) => ({ turn: Number(c.turn), line: str(c.text) }))) if (line && !said.has(turn)) said.set(turn, line);
    return { ...summary, conversation: turns.flatMap(({ speaker, offsetMs }, i) => (said.has(i + 1) ? [{ speaker, offsetMs, text: said.get(i + 1)! }] : [])) };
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
    ...(s.conversation?.length ? [`Konuşma\n${s.conversation.map((c) => (c.speaker ? `${c.speaker}: ${c.text}` : c.text)).join('\n')}`] : []),
  ].join('\n\n') + '\n';
}

/** Everything in the summary as one line, for search and the preview in the list. */
export const searchText = (s: SummaryContent) => [s.overview, ...s.decisions, ...s.actions.flatMap((a) => [a.task, a.owner, a.due]), ...s.topics.flatMap((t) => [t.title, ...t.points]), ...s.questions, ...(s.conversation ?? []).map((c) => c.text)].filter(Boolean).join(' ');

/** A mail draft; mail programs refuse very long links, so the body is cut to fit, keeping `ending`. */
export function mailto(to: string[], subject: string, body: string, { ending = '', max = 1900 } = {}) {
  const link = (b: string) => `mailto:${to.map((a) => encodeURIComponent(a).replace('%40', '@')).join(',')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(b + ending)}`;
  if (link(body).length <= max) return link(body);
  const letters = [...body];
  let low = 0;
  let high = letters.length;
  while (low < high) { const mid = Math.ceil((low + high) / 2); if (link(`${letters.slice(0, mid).join('')}…`).length <= max) low = mid; else high = mid - 1; }
  return link(`${letters.slice(0, low).join('')}…`);
}

/** The summary as a mail draft. What doesn't fit is left out, the conversation first; `whole` says whether everything is there. */
export function summaryMail(to: string[], title: string, s: SummaryContent) {
  const subject = `Toplantı özeti: ${title}`;
  const everything = mailto(to, subject, summaryText(title, s), { max: Infinity });
  if (everything.length <= 1900) return { href: everything, whole: true };
  // More addresses than a link can hold would leave no room for the summary.
  const people = to.join(',').length > 900 ? [] : to;
  return { href: mailto(people, subject, summaryText(title, { ...s, conversation: undefined }).trimEnd(), { ending: '\n\nTamamı Toplantı Notları uygulamasında.' }), whole: false };
}
