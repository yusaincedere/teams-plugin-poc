// Pure session rules for the meeting-notes backend. No I/O: the repository loads a
// session, applies one of these functions, and writes it back in a transaction.
// Sessions keep text, never sound.

export const SAMPLE_RATE = 16_000;
export const MAX_UTTERANCE_SECONDS = 20;
/** After stop, participants' last in-flight utterances are still accepted for this long. */
export const STOP_GRACE_MS = 15_000;

export type SessionStatus = 'recording' | 'paused' | 'processing' | 'done';

export interface Participant { userKey: string; name: string; consentedAt: string; leftAt?: string }
export interface Session {
  id: string;
  meetingKey: string;
  title: string;
  category: string;
  terms: string[];
  starterKey: string;
  starterName: string;
  noticeConfirmedAt: string;
  startedAt: string;
  endedAt?: string;
  status: SessionStatus;
  pausedMs: number;
  pausedAt?: string;
  participants: Participant[];
  pendingChunks: number;
  failedChunks: number;
  /** Written from the meeting's own sound, which Teams streams here (streams.ts): everyone's words, no names, no microphones. */
  teamsSound: boolean;
}

export class NotesError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export const clean = (value: unknown, max: number) => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '');
export const key = (value: unknown) => {
  const text = clean(value, 128);
  if (!/^[\w-]{8,128}$/.test(text)) throw new NotesError(400, 'Invalid key.');
  return text;
};
export const cleanTerms = (value: unknown) =>
  (Array.isArray(value) ? value : []).map((t) => clean(t, 60)).filter(Boolean).slice(0, 30);

export function newSession(input: Record<string, unknown>, at: Date, id: string): Session {
  const meetingKey = key(input.meetingKey);
  const starterKey = key(input.userKey);
  if (input.noticeConfirmed !== true) throw new NotesError(400, 'The host must confirm participants were notified.');
  const now = at.toISOString();
  const starterName = clean(input.name, 80) || 'Sunucu';
  return {
    id, meetingKey, title: clean(input.title, 120) || 'Adsız toplantı', category: clean(input.category, 40) || 'Genel', terms: cleanTerms(input.terms),
    starterKey, starterName, noticeConfirmedAt: now, startedAt: now, status: 'recording', pausedMs: 0,
    participants: [{ userKey: starterKey, name: starterName, consentedAt: now }], pendingChunks: 0, failedChunks: 0, teamsSound: input.teamsSound === true,
  };
}

export function joinSession(session: Session, input: Record<string, unknown>, at: Date) {
  if (session.status === 'done' || session.status === 'processing') throw new NotesError(409, 'Session has ended.');
  if (session.teamsSound) throw new NotesError(409, "This recording doesn't use microphones.");
  if (input.consent !== true) throw new NotesError(400, 'Consent is required.');
  const userKey = key(input.userKey);
  const name = clean(input.name, 80) || 'Katılımcı';
  const existing = session.participants.find((p) => p.userKey === userKey);
  if (existing) Object.assign(existing, { name, leftAt: undefined });
  else session.participants.push({ userKey, name, consentedAt: at.toISOString() });
  return session;
}

export function leaveSession(session: Session, userKey: string, at: Date) {
  const participant = session.participants.find((p) => p.userKey === userKey);
  if (participant) participant.leftAt = at.toISOString();
  return session;
}

function resume(session: Session, at: Date) {
  session.pausedMs += at.getTime() - Date.parse(session.pausedAt ?? at.toISOString());
  Object.assign(session, { status: 'recording', pausedAt: undefined });
}

export function controlSession(session: Session, action: unknown, userKey: unknown, at: Date) {
  if (key(userKey) !== session.starterKey) throw new NotesError(403, 'Only the person who started documenting can do this.');
  if (action === 'pause' && session.status === 'recording') Object.assign(session, { status: 'paused', pausedAt: at.toISOString() });
  else if (action === 'resume' && session.status === 'paused') resume(session, at);
  else if (action === 'stop' && (session.status === 'recording' || session.status === 'paused')) {
    if (session.status === 'paused') resume(session, at);
    Object.assign(session, { status: 'processing', endedAt: at.toISOString() });
  } else throw new NotesError(409, `Cannot ${String(action)} while ${session.status}.`);
  return session;
}

/** Validates an utterance upload; returns the participant it belongs to. */
export function checkUtterance(session: Session, userKey: string, samples: number, at: Date) {
  if (session.teamsSound) throw new NotesError(409, "This recording doesn't use microphones.");
  const inGrace = session.status === 'processing' && at.getTime() - Date.parse(session.endedAt ?? '') < STOP_GRACE_MS;
  if (session.status !== 'recording' && !inGrace) throw new NotesError(409, 'Not recording.');
  const participant = session.participants.find((p) => p.userKey === userKey && !p.leftAt);
  if (!participant) throw new NotesError(403, 'No consent recorded for this participant.');
  if (samples === 0 || samples > SAMPLE_RATE * MAX_UTTERANCE_SECONDS) throw new NotesError(413, 'Utterance size out of range.');
  return participant;
}

/** Offset on the shared meeting clock: arrival time minus the utterance's own length and paused time. */
export function utteranceOffsetMs(session: Session, at: Date, durationMs: number) {
  return Math.max(0, at.getTime() - Date.parse(session.startedAt) - session.pausedMs - durationMs);
}

/** Where a sentence from the meeting's own sound belongs, or undefined if it was said while nothing was recorded. */
export function meetingSentenceOffset(session: Session, endedAt: number, durationMs: number, at: Date) {
  const stopped = session.pausedAt ?? session.endedAt;
  const until = stopped ? Date.parse(stopped) : Infinity;
  if (session.status === 'done' || endedAt - durationMs >= until) return undefined;
  if (session.status === 'processing' && at.getTime() - until >= STOP_GRACE_MS) return undefined;
  return utteranceOffsetMs(session, new Date(Math.min(endedAt, until)), durationMs);
}

/** A stopped session is done once the grace period passed and every utterance is transcribed. */
export function isSettled(session: Session, at: Date) {
  return session.status === 'processing' && session.pendingChunks === 0 && at.getTime() - Date.parse(session.endedAt ?? '') >= STOP_GRACE_MS;
}

export function rms(pcm: Int16Array) {
  if (pcm.length === 0) return 0;
  let sum = 0;
  for (const sample of pcm) sum += (sample / 32768) ** 2;
  return Math.sqrt(sum / pcm.length);
}

/** Wraps 16 kHz mono PCM16 in a WAV header, in memory. */
export function encodeWav(pcm: Int16Array, sampleRate = SAMPLE_RATE): Uint8Array<ArrayBuffer> {
  const data = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + data);
  const view = new DataView(buffer);
  const text = (offset: number, value: string) => [...value].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  text(0, 'RIFF'); view.setUint32(4, 36 + data, true); text(8, 'WAVE');
  text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  text(36, 'data'); view.setUint32(40, data, true);
  new Int16Array(buffer, 44).set(pcm);
  return new Uint8Array(buffer);
}

export function transcriptText(session: Session, segments: Array<{ speaker: string; offsetMs: number; text: string }>) {
  const stamp = (ms: number) => {
    const s = Math.floor(ms / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  return [
    session.title,
    `Başlangıç: ${session.startedAt}${session.endedAt ? ` · Bitiş: ${session.endedAt}` : ''}`,
    session.teamsSound ? 'Toplantının kendi sesinden yazıldı, konuşan adları yok.' : `Onay veren katılımcılar: ${session.participants.map((p) => p.name).join(', ')}`,
    '',
    ...segments.map((s) => `[${stamp(s.offsetMs)}] ${s.speaker ? `${s.speaker}: ` : ''}${s.text}`),
  ].join('\n');
}
