// Makes the notes follow the Teams mute button. Teams does not tell a tab whether the mic is muted, but
// it does report whether someone in the meeting is speaking, and it does not count a muted person.
// So speech Teams did not report is dropped here, in the tab, before anything is sent.
// Limit: the report covers every participant, so it cannot tell this person apart while another one speaks.

interface TeamsReport { isSpeakingDetected: boolean; error?: { errorCode: number; message?: string } }
export interface SpeakingState { status: 'waiting' | 'ok' | 'error'; speaking: boolean; error: string }

type Register = (handler: (report: TeamsReport) => void) => void;

/** Puts off asking Teams until `waitMs` is over. */
export const onceSettled = (register: Register, waitMs: () => number): Register => (handler) => {
  const wait = waitMs();
  if (wait <= 0) { register(handler); return; }
  setTimeout(() => {
    try { register(handler); } catch (e) { handler({ isSpeakingDetected: false, error: { errorCode: 0, message: e instanceof Error ? e.message : String(e) } }); }
  }, wait);
};

/** Teams allows one handler at a time, so everything in the panel shares this one. */
export class SpeakingSignal {
  state: SpeakingState = { status: 'waiting', speaking: false, error: '' };
  private listeners = new Set<() => void>();
  private register: Register;
  private registered = false;

  constructor(register: Register) { this.register = register; }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.registered) {
      this.registered = true;
      try { this.register(this.report); } catch (e) { this.set({ status: 'error', speaking: false, error: e instanceof Error ? e.message : String(e) }); }
    }
    return () => { this.listeners.delete(listener); };
  };

  snapshot = () => this.state;

  private report = ({ isSpeakingDetected, error }: TeamsReport) => {
    this.set(error
      ? { status: 'error', speaking: false, error: `${error.errorCode} ${error.message ?? ''}`.trim() }
      : { status: 'ok', speaking: isSpeakingDetected, error: '' });
  };

  private set(next: SpeakingState) {
    const { status, speaking, error } = this.state;
    if (status === next.status && speaking === next.speaking && error === next.error) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}

/** Teams reported the start of speech 0.2–0.6 s late when measured; waiting longer keeps the first words. */
const LEAD_MS = 1000;
const TAIL_MS = 200;

/** Holds audio briefly, then passes each frame on with whether Teams reported speech around it. */
export class SpeakingGate<T> {
  private queue: Array<{ item: T; at: number }> = [];
  private spans: Array<{ from: number; to: number }> = [];
  private release: (item: T, open: boolean) => void;

  constructor(release: (item: T, open: boolean) => void) { this.release = release; }

  signal(speaking: boolean, at: number) {
    const last = this.spans.at(-1);
    const on = last?.to === Infinity;
    if (speaking && !on) this.spans.push({ from: at, to: Infinity });
    if (!speaking && on) last.to = at;
  }

  push(item: T, at: number) {
    this.queue.push({ item, at });
    while (this.queue.length && this.queue[0].at <= at - LEAD_MS) this.next();
  }

  /** Decides everything still waiting on what is known now (pause, stop). */
  flush() { while (this.queue.length) this.next(); }

  private next() {
    const { item, at } = this.queue.shift()!;
    while (this.spans.length && this.spans[0].to < at - TAIL_MS) this.spans.shift();
    this.release(item, this.spans.some((s) => s.from <= at + LEAD_MS));
  }
}

/** What the voice meter shows: nothing while the sound would be dropped anyway. */
export const meterLevel = (level: number, paused: boolean, teams?: SpeakingState) => (paused || (teams && !teams.speaking) ? 0 : level);

/** Teams' code 1000 means the app was never granted its permissions in this meeting; only adding it again asks for them. */
export const signalErrorText = (error: string) => /^1000\b/.test(error)
  ? 'Uygulamanın bu toplantıda izni yok, bu yüzden konuşmanız yazılmıyor. Uygulamayı toplantıdan kaldırıp yeniden ekleyin ve izinleri onaylayın.'
  : 'Teams mikrofon durumunu bildirmiyor, bu yüzden konuşmanız yazılmıyor. Paneli kapatıp yeniden açın.';
