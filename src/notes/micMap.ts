// Works out whether this person's Teams mic is on, because Teams doesn't say. Teams only reports that someone in the
// meeting is speaking, so each panel shares when its own person talks (times only) and compares:
//   talking alone and Teams reports speech   → this mic is on
//   talking and Teams reports nothing        → this mic is off
//   talking while others talk                → whatever was last seen
// What Teams may have heard from somebody else is only let through when this mic was seen on.
// Limits: someone who mutes and at once talks over another person can get through until Teams' report goes quiet;
// a speaker without an open panel isn't on the map, so then only speech that itself switched the report on counts.
import type { MicState, OtherVoice, VoiceReport } from '../../server/voices.ts';

/** How long after a sentence the other panels' times are complete enough to judge it. */
export const SETTLE_MS = 1500;
const STEP_MS = 100;
/** Breaths shorter than this don't split a stretch of talking. */
const JOIN_MS = 400;
/** Teams reports speech 0.2–0.6 s late and keeps reporting it for about 1.5 s. */
const RISE_MS = 1000;
const TAIL_MS = 2000;
/** Talking this long without a report means the mic is off. */
const OFF_MS = 1000;
const ALONE_MS = 500;
/**
 * When people really talk at once, "on" must be at least this recent, unless nobody else's is more recent. In simulated
 * meetings 10 s let through 10–15% of muted speech over a speaker (60 s: 34%, without the map: all) and lost 1–4% of the rest.
 */
const FRESH_MS = 10_000;
/** With someone off the map talking, 10 s would lose about 30% of what is really said. */
const STRANGER_FRESH_MS = 60_000;
/** Teams reporting speech this long while nobody on the map talks means someone without a panel is talking. */
const STRANGER_MS = 3000;
const STRANGER_FOR_MS = 300_000;
const KEEP_MS = 60_000;
const SHARE_MS = 1000;
const LISTEN_MS = 5000;

type Span = { from: number; to: number };
interface Mic { mic: MicState; seenAt: number; /** This person's own speech switched Teams' report on. */ sure: boolean }
interface Other { name: string; mic: MicState; onAt: number; spans: Span[] }

const at = (spans: Span[], t: number) => spans.find((s) => t >= s.from && t <= s.to);
const near = (spans: Span[], from: number, to: number) => spans.some((s) => s.to >= from && s.from <= to);
const overlap = (spans: Span[], from: number, to: number) => spans.reduce((ms, s) => ms + Math.max(0, Math.min(s.to, to) - Math.max(s.from, from)), 0);

export class MicMap {
  private voice: Span[] = [];
  private reports: Span[] = []; // when Teams reported speech
  private people: Other[] = [];
  private history: Array<{ from: number; state: Mic }> = [{ from: -Infinity, state: { mic: 'unknown', seenAt: -Infinity, sure: false } }];
  private cursor?: number;
  private now = 0;
  private sentAt = -Infinity;
  private strangerUntil = -Infinity;
  private offline = false;

  private get mine() { return this.history.at(-1)!.state; }

  /** This person's microphone: is there speech in it right now? Called for every frame, whatever Teams says. */
  hear(talking: boolean, now: number) {
    this.now = now;
    this.cursor ??= now;
    if (!talking) return;
    const last = this.voice.at(-1);
    if (last && now - last.to <= JOIN_MS) last.to = now;
    else this.voice.push({ from: now, to: now });
  }

  signal(speaking: boolean, now: number) {
    const last = this.reports.at(-1);
    const on = last?.to === Infinity;
    if (speaking && !on) this.reports.push({ from: now, to: Infinity });
    if (!speaking && on) last.to = now;
  }

  /** Whether it's time to exchange rows: often while this person talks, seldom while only others do. */
  due(now: number) {
    const lastVoice = this.voice.at(-1)?.to ?? -Infinity;
    if (lastVoice > this.sentAt) return now - this.sentAt >= SHARE_MS;
    return this.reports.at(-1)?.to === Infinity && now - this.sentAt >= LISTEN_MS;
  }

  /** This person's row. */
  report(now: number): VoiceReport {
    this.sentAt = now;
    const { mic, seenAt } = this.mine;
    return {
      mic, ...(mic === 'on' ? { onAgo: Math.max(0, now - seenAt) } : {}),
      spans: this.voice.filter((s) => now - s.from < KEEP_MS && s.to > s.from).map((s) => [now - s.from, Math.max(0, now - s.to)]),
    };
  }

  /** The other rows, as of `now`. */
  merge(rows: OtherVoice[], now: number) {
    this.offline = false;
    this.people = rows.map((r) => ({ name: r.name, mic: r.mic, onAt: r.onAgo === undefined ? -Infinity : now - r.onAgo, spans: r.spans.map(([from, to]) => ({ from: now - from, to: now - to })) }));
    this.advance(now - SETTLE_MS);
  }

  /** The others' rows couldn't be fetched, so anyone could be talking. */
  lost() { this.offline = true; }

  /** Whether a finished sentence may be sent. Ask SETTLE_MS after its end, with fresh rows. */
  judge({ start, end }: { start: number; end: number }) {
    this.advance(end);
    const { mic, seenAt, sure } = (this.history.findLast((h) => h.from <= end) ?? this.history[0]).state;
    if (this.offline || this.strangerUntil > start) return mic === 'on' && sure && end - seenAt <= STRANGER_FRESH_MS;
    const rivals = this.people.filter((p) => p.mic !== 'off' && near(p.spans, start - TAIL_MS, end));
    // Nobody else on the map talked, so the report was about this person, or about someone without a panel if this mic was seen off.
    if (!rivals.length) return mic !== 'off' || this.trusting;
    if (mic !== 'on') return false;
    const together = rivals.filter((p) => overlap(p.spans, start, end) > (end - start) / 2);
    return end - seenAt <= FRESH_MS || together.every((p) => p.onAt <= seenAt);
  }

  /** Someone who isn't on the map has been talking in the last minutes. */
  get stranger() { return this.strangerUntil > this.now; }

  /** Others have their panels open too and nobody has been heard without one, so the map is probably complete. */
  private get trusting() { return this.people.length > 0 && !this.stranger; }

  /** The map as this panel sees it, for the developer tools. */
  view() {
    return {
      sen: this.mine.mic, konuşuyor: this.now - (this.voice.at(-1)?.to ?? -Infinity) < JOIN_MS,
      diğerleri: this.people.map((p) => ({ ad: p.name, mikrofon: p.mic, konuşuyor: this.now - (p.spans.at(-1)?.to ?? -Infinity) < TAIL_MS })),
      paneliOlmayanKonuşan: this.stranger, sunucu: this.offline ? 'ulaşılamıyor' : 'tamam',
    };
  }

  private set(t: number, state: Mic) { this.history.push({ from: t, state }); }

  private advance(limit: number) {
    if (this.cursor === undefined) return;
    while (this.cursor + STEP_MS <= limit) {
      this.cursor += STEP_MS;
      this.look(this.cursor);
    }
    const old = this.cursor - KEEP_MS;
    while (this.voice.length && this.voice[0].to < old) this.voice.shift();
    while (this.reports.length && this.reports[0].to < old) this.reports.shift();
    while (this.history.length > 1 && this.history[1].from < old) this.history.shift();
  }

  private look(t: number) {
    const own = at(this.voice, t);
    const report = at(this.reports, t);
    const rivals = this.people.filter((p) => p.mic !== 'off' && near(p.spans, t - TAIL_MS, t + ALONE_MS));
    const state = this.mine;

    if (!own) {
      // Nobody on the map is talking, yet Teams keeps hearing someone. Muted people's rows count here: the guess about them may be wrong.
      const quiet = (spans: Span[]) => !near(spans, t - STRANGER_MS - TAIL_MS, t);
      if (!this.offline && report && t - report.from >= STRANGER_MS && quiet(this.voice) && this.people.every((p) => quiet(p.spans))) {
        this.strangerUntil = t + STRANGER_FOR_MS;
        if (state.mic === 'on' && !state.sure) this.set(t, { mic: 'unknown', seenAt: -Infinity, sure: false });
      }
      return;
    }
    if (!report) {
      const silentFrom = Math.max(own.from, this.reports.findLast((s) => s.to < t)?.to ?? -Infinity);
      if (t - silentFrom >= OFF_MS && state.mic !== 'off') this.set(t, { mic: 'off', seenAt: t, sure: false });
      return;
    }
    const switchedOn = report.from >= own.from && report.from - own.from <= RISE_MS;
    if (switchedOn && !this.offline && !this.people.some((p) => p.mic !== 'off' && near(p.spans, report.from - TAIL_MS, report.from))) {
      // Still the same breath of speech that switched the report on, so it stays proven however long it lasts.
      if (state.mic !== 'on' || !state.sure || t - state.seenAt >= ALONE_MS) this.set(t, { mic: 'on', seenAt: t, sure: true });
      return;
    }
    // Once seen off, the only panel in the call trusts just its own person's speech switching the report on.
    const alone = (state.mic !== 'off' || this.trusting) && !rivals.length && !this.offline && this.strangerUntil <= t && t - own.from >= ALONE_MS && t - report.from >= ALONE_MS;
    if (alone && (state.mic !== 'on' || t - state.seenAt >= ALONE_MS)) this.set(t, { mic: 'on', seenAt: t, sure: state.mic === 'on' && state.sure });
  }
}

export type Exchange = (report: VoiceReport) => Promise<OtherVoice[]>;

/** Keeps the map up to date through the server, one request at a time, and checks finished sentences against it. */
export function judgeWith(map: MicMap, exchange: Exchange, clock = () => performance.now(), wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); })) {
  let running: Promise<void> | undefined;
  const refresh = async () => {
    const now = clock();
    try { map.merge(await exchange(map.report(now)), now); } catch { map.lost(); }
  };
  const next = () => {
    const run = (running ?? Promise.resolve()).then(refresh);
    running = run;
    return run.finally(() => { if (running === run) running = undefined; });
  };
  return {
    share: (now: number) => (running || !map.due(now) ? undefined : next()),
    async allows(sentence: { start: number; end: number }) {
      await wait(Math.max(0, sentence.end + SETTLE_MS - clock()));
      await next();
      return map.judge(sentence);
    },
  };
}
