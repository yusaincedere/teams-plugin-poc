export interface Turn { speaker: string; startMs?: number; text: string }

const CUE = /^(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})\s+-->/;
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', nbsp: ' ', quot: '"', lrm: '', rlm: '' };
const clean = (text: string) => text.replace(/<[^>]*>/g, '').replace(/&(\w+);/g, (all, name: string) => ENTITIES[name] ?? all).replace(/\s+/g, ' ').trim();

/** Reads the WebVTT text Graph returns and joins consecutive lines of the same speaker. */
export function parseTranscript(source: string): Turn[] {
  const turns: Turn[] = [];
  for (const block of source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split(/\n{2,}/)) {
    const lines = block.split('\n');
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/.test(lines[0])) continue;
    const at = lines.findIndex((line) => CUE.test(line));
    const body = lines.slice(at + 1).join(' ');
    const text = clean(body);
    if (!text) continue;
    const [, h = '0', m, s, ms] = at < 0 ? [] : CUE.exec(lines[at])!;
    const startMs = at < 0 ? undefined : ((+h * 60 + +m) * 60 + +s) * 1000 + +ms;
    const speaker = clean(/<v(?:\.\S+)?\s+([^>]+)>/.exec(body)?.[1] ?? '');
    const last = turns.at(-1);
    if (last && speaker && last.speaker === speaker) last.text += ` ${text}`;
    else turns.push({ speaker, startMs, text });
  }
  return turns;
}
