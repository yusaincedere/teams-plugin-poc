// Client for the notes API (same origin under /api).
import type { SummaryContent } from '../../server/summaryCore.ts';
import type { OtherVoice, VoiceReport } from '../../server/voices.ts';
import type { TokenSource } from './auth';

export type Status = 'recording' | 'paused' | 'processing' | 'done';
export interface Participant { name: string; consentedAt: string; leftAt?: string }
export interface Segment { speaker: string; offsetMs: number; durationMs: number; text: string }
/** 'budget': this month's spending cap is used up, so the summary waits. */
export interface Summary { status: 'queued' | 'writing' | 'ready' | 'failed'; waiting?: 'budget'; content?: SummaryContent }
export interface Session {
  id: string; meetingKey: string; title: string; starterName: string;
  noticeConfirmedAt: string; startedAt: string; endedAt?: string; status: Status; pausedMs: number; pausedAt?: string;
  participants: Participant[]; segments?: Segment[]; summary?: Summary; segmentCount?: number; pendingChunks: number; failedChunks: number;
  lagMs: number; youStarted: boolean; youJoined: boolean;
  /** Whether sentences are checked against the meeting's own sound, and whether Teams is sending it. */
  teamsSound: 'off' | 'waiting' | 'live';
  /** The attendees' addresses, only for people who attended. */
  emails?: string[];
}
/** One recording in the list: no full text, but a preview and who spoke when (see ribbon() in server/search.ts). */
export interface LibraryItem extends Session { speakers: string[]; preview: string; ribbon: number[] }
export interface Health { db: string; redis: string; workers: number; queueDepth: number; oldestMs: number; model: string; language: string; testSignIn?: boolean }
export interface Me { name: string; admin: boolean; summaries: boolean; teamsSound?: boolean; summaryBudget?: { model: string; spentUsd: number; capUsd: number } }

/** Why a sentence was not kept, if it wasn't. */
export interface Sent { queued: boolean; reason?: 'not-heard' | 'no-sound' }

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export function createApi(auth: TokenSource) {
  async function call<T>(path: string | (() => string), init: RequestInit = {}, parse: 'json' | 'text' = 'json'): Promise<T> {
    const binary = init.body instanceof ArrayBuffer;
    const signedIn = await auth();
    const response = await fetch(`/api/${typeof path === 'string' ? path : path()}`, {
      ...init,
      headers: { ...signedIn, 'Content-Type': binary ? 'application/octet-stream' : 'application/json' },
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({})) as { error?: string };
      throw new ApiError(response.status, body.error ?? `HTTP ${response.status}`);
    }
    if (response.status === 204) return undefined as T;
    return (parse === 'json' ? await response.json() : await response.text()) as T;
  }
  const post = <T>(path: string, body: unknown, method = 'POST') => call<T>(path, { method, body: JSON.stringify(body) });

  return {
    health: () => fetch('/api/health').then((r) => r.json() as Promise<Health>),
    me: () => call<Me>('me'),
    /** Newest first, 50 at a time: one meeting's recordings, or without a meeting every one this person attended. */
    library: ({ meeting, query, before }: { meeting?: string; query?: string; before?: string }) =>
      call<LibraryItem[]>(`library?${new URLSearchParams({ ...(meeting ? { meeting } : {}), ...(query ? { q: query } : {}), ...(before ? { before } : {}) }).toString()}`),
    get: (id: string) => call<Session>(`sessions/${id}`),
    start: (body: { meetingKey: string; title: string; noticeConfirmed: boolean; teamsSound: boolean }) => post<Session>('sessions', body),
    join: (id: string) => post<Session>(`sessions/${id}/participants`, { consent: true }),
    /** Says the panel is open. During a recording that counts as attending, so this person can read it later, and it keeps the recording going. */
    attend: (id: string) => post<void>(`sessions/${id}/attendance`, {}),
    /** Where Teams should send the meeting's sound. */
    stream: (id: string) => post<{ url: string; key: string }>(`sessions/${id}/stream`, {}),
    leave: (id: string) => post<Session>(`sessions/${id}/leave`, {}),
    control: (id: string, action: 'pause' | 'resume' | 'stop') => post<Session>(`sessions/${id}/control`, { action }),
    rename: (id: string, title: string) => post<Session>(`sessions/${id}`, { title }, 'PATCH'),
    /** Asks for a summary that is missing or failed. */
    summarize: (id: string) => post<Session>(`sessions/${id}/summary`, {}),
    remove: (id: string) => call<void>(`sessions/${id}`, { method: 'DELETE' }),
    /** Shares when this person talked and returns the same for the others who accepted (see micMap.ts). */
    voices: (id: string, report: VoiceReport) => post<{ others: OtherVoice[] }>(`sessions/${id}/voices`, report).then((r) => r.others),
    /**
     * `endedAt`: when the sentence ended (performance.now()). How long ago that was is worked out just before sending, after sign-in.
     * `serverChecks`: this panel didn't check it, so the server must find it in the meeting's sound.
     */
    utterance: (id: string, pcm: Int16Array, endedAt: number, serverChecks: boolean) => call<Sent>(
      () => `sessions/${id}/utterances?waited=${Math.max(0, Math.round(performance.now() - endedAt))}${serverChecks ? '&check=server' : ''}`, { method: 'POST', body: pcm.slice().buffer }),
    transcript: (id: string) => call<string>(`sessions/${id}/transcript.txt`, {}, 'text'),
    glossary: () => call<{ terms: string[] }>('glossary'),
    setGlossary: (terms: string[]) => post<{ terms: string[] }>('glossary', { terms }, 'PUT'),

    /** Live session events over SSE, read with fetch so the sign-in header can be sent. Resolves when the stream ends. */
    async events(meetingKey: string, onEvent: (sessionId: string) => void, onOpen: () => void, signal: AbortSignal) {
      const response = await fetch(`/api/events?meeting=${encodeURIComponent(meetingKey)}`, { headers: await auth(), signal });
      if (!response.ok || !response.body) throw new ApiError(response.status, 'events unavailable');
      onOpen();
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += value;
        let end;
        while ((end = buffer.indexOf('\n\n')) >= 0) {
          const block = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
          if (!data) continue;
          try { onEvent((JSON.parse(data) as { sessionId: string }).sessionId); } catch { /* ignore malformed */ }
        }
      }
    },
  };
}
export type Api = ReturnType<typeof createApi>;

export async function hashKey(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
}
