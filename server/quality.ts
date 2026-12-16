// Transcript quality: filters Whisper's made-up lines and builds the context prompt.

// Whisper invents these on near-silence ("Altyazı M.K.", "İzlediğiniz için teşekkürler").
const HALLUCINATIONS = [/^altyaz[ıi]/i, /izledi[ğg]iniz i[çc]in te[şs]ekk/i, /abone ol/i, /^\[.*\]$/, /^\(.*\)$/, /^[.…\s-]*$/];

export function cleanTranscript(text: string) {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  const lower = trimmed.toLocaleLowerCase('tr'); // JS /i does not fold Turkish İ to i
  return HALLUCINATIONS.some((pattern) => pattern.test(lower)) ? '' : trimmed;
}

export interface EngineResult { text: string; avgLogprob?: number; noSpeechProb?: number; compressionRatio?: number }

/** Uses the engine's own confidence numbers, when it returns them, to spot invented text. */
export function isLikelyHallucination({ noSpeechProb, avgLogprob, compressionRatio }: EngineResult) {
  if (noSpeechProb !== undefined && avgLogprob !== undefined && noSpeechProb > 0.6 && avgLogprob < -1) return true;
  if (compressionRatio !== undefined && compressionRatio > 2.4) return true;
  return false;
}

/** Collapses a phrase of 1–6 words repeated three or more times in a row (Whisper's loop failure). */
export function collapseRepeats(text: string) {
  const words = text.split(' ').filter(Boolean);
  const out: string[] = [];
  let i = 0;
  while (i < words.length) {
    let skipped = false;
    for (let n = 6; n >= 1 && !skipped; n--) {
      const phrase = words.slice(i, i + n).join(' ').toLocaleLowerCase('tr');
      if (words.length - i < n * 3) continue;
      let repeats = 1;
      while (words.slice(i + repeats * n, i + (repeats + 1) * n).join(' ').toLocaleLowerCase('tr') === phrase) repeats++;
      if (repeats >= 3) {
        out.push(...words.slice(i, i + n));
        i += repeats * n;
        skipped = true;
      }
    }
    if (!skipped) out.push(words[i++]);
  }
  return out.join(' ');
}

const PROMPT_MAX = 600;
const RECENT_MAX = 200;

/** Session terms first, then the company glossary, then the tail of the transcript so far. */
export function buildPrompt({ terms, glossary, recent }: { terms: string[]; glossary: string[]; recent: string }, maxChars = PROMPT_MAX) {
  const tail = recent.trim().slice(-RECENT_MAX).replace(/^\S*\s/, (m) => (recent.trim().length > RECENT_MAX ? '' : m));
  const budget = maxChars - (tail ? tail.length + 1 : 0);
  const chosen: string[] = [];
  let header = '';
  for (const term of [...new Set([...terms, ...glossary])]) {
    const next = `Terimler: ${[...chosen, term].join(', ')}.`;
    if (next.length > budget) break;
    chosen.push(term);
    header = next;
  }
  return [header, tail].filter(Boolean).join(' ');
}
