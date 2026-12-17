// The meeting's mic map: who is on it, when each was talking and whether their mic looked on. No audio, no text.
// Panels send times as "milliseconds ago", so their clocks don't have to agree. Records live in Redis for a minute.
export type MicState = 'on' | 'off' | 'unknown';
export interface StoredVoice { at: number; mic: MicState; onAt?: number; spans: Array<[from: number, to: number]> }
/** What panels exchange. Spans are [started, ended], both in milliseconds ago. */
export interface VoiceReport { mic: MicState; onAgo?: number; spans: Array<[from: number, to: number]> }
export interface OtherVoice extends VoiceReport { name: string }

export const VOICE_WINDOW_MS = 60_000;
const MAX_SPANS = 80;
const ago = (v: unknown, max: number): v is number => typeof v === 'number' && v >= 0 && v <= max;

export function parseReport(body: unknown, now: number): StoredVoice {
  const { mic, onAgo, spans } = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return {
    at: now,
    mic: mic === 'on' || mic === 'off' ? mic : 'unknown',
    ...(ago(onAgo, 86_400_000) ? { onAt: now - onAgo } : {}),
    spans: (Array.isArray(spans) ? spans.slice(-MAX_SPANS) as unknown[] : [])
      .filter((s): s is [number, number] => Array.isArray(s) && s.length === 2 && ago(s[0], VOICE_WINDOW_MS) && ago(s[1], VOICE_WINDOW_MS) && s[0] > s[1])
      .map(([from, to]) => [now - from, now - to]),
  };
}

/** The other people's rows, as the asking panel gets them. Someone whose panel went away drops off. */
export function others(rows: Array<{ name: string; voice: StoredVoice }>, now: number): OtherVoice[] {
  return rows.filter(({ voice }) => now - voice.at < VOICE_WINDOW_MS).map(({ name, voice }) => ({
    name, mic: voice.mic, ...(voice.onAt !== undefined ? { onAgo: now - voice.onAt } : {}),
    spans: voice.spans.map(([from, to]) => [now - from, now - to]),
  }));
}
