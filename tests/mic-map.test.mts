// Plays short meetings through the real gate and sentence splitter, with a stand-in for Teams' "someone is speaking" signal.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judgeWith, MicMap, SETTLE_MS } from '../src/notes/micMap.ts';
import { FRAME, Segmenter } from '../src/notes/segmenter.ts';
import { SpeakingGate } from '../src/notes/speaking.ts';
import { others, parseReport, type StoredVoice } from '../server/voices.ts';

type Span = [from: number, to: number];
interface Person { talks: Span[]; muted?: Span[]; panel?: boolean }
const STEP = 32;
const inside = (spans: Span[] = [], t: number) => spans.some(([from, to]) => t >= from && t < to);

/** Returns who had what written, as times in seconds. Teams notices speech 0.4 s late and forgets it 1.3 s late. */
function meeting(people: Record<string, Person>, seconds: number, { serverDown = false } = {}) {
  const heard = (t: number) => Object.values(people).some((p) => inside(p.talks, t) && !inside(p.muted, t));
  const written: Record<string, Span[]> = {};
  const store = new Map<string, StoredVoice>();
  let teams = false;
  let lastHeard = -Infinity;
  let heardSince = Infinity;
  const panels = Object.entries(people).filter(([, p]) => p.panel !== false).map(([name, person], i) => {
    const map = new MicMap();
    const skew = 1000 * (i + 1); // every computer has its own clock
    const waiting: Array<{ start: number; end: number }> = [];
    let at = 0;
    const segmenter = new Segmenter((pcm) => waiting.push({ start: at - (pcm.length / 16_000) * 1000, end: at }));
    const gate = new SpeakingGate<{ prob: number; at: number }>((f, open) => { at = f.at; segmenter.push(new Float32Array(FRAME), open ? f.prob : 0); });
    written[name] = [];
    const exchange = (now: number) => {
      if (serverDown) { map.lost(); return; }
      store.set(name, parseReport(map.report(now + skew), now));
      map.merge(others([...store].filter(([k]) => k !== name).map(([k, v]) => ({ name: k, voice: v })), now), now + skew);
    };
    return { step(now: number, on: boolean) {
      const t = now + skew;
      map.signal(on, t);
      gate.signal(on, t);
      const talking = inside(person.talks, now);
      map.hear(talking, t);
      gate.push({ prob: talking ? 0.9 : 0, at: t }, t);
      if (map.due(t)) exchange(now);
      while (waiting.length && t >= waiting[0].end + SETTLE_MS) {
        exchange(now);
        const u = waiting.shift()!;
        if (map.judge(u)) written[name].push([(u.start - skew) / 1000, (u.end - skew) / 1000]);
      }
    } };
  });
  for (let now = 0; now < (seconds + 5) * 1000; now += STEP) {
    if (heard(now)) { lastHeard = now; if (heardSince === Infinity) heardSince = now; } else if (now - lastHeard > 200) heardSince = Infinity;
    teams = heardSince <= now - 400 || (teams && now - lastHeard < 1300);
    for (const p of panels) p.step(now, teams);
  }
  return written;
}
const s = (from: number, to: number): Span => [from * 1000, to * 1000];
const covers = (spans: Span[], second: number) => spans.some(([from, to]) => second >= from && second <= to);
/** Talking with a breath now and then, like a real speaker. */
const flowing = (from: number, to: number, every = 8): Span[] => {
  const out: Span[] = [];
  for (let t = from; t < to; t += every) out.push(s(t, Math.min(to, t + every - 2)));
  return out;
};

test('one person alone is written while the mic is on and not while muted', () => {
  const { Ali } = meeting({ Ali: { talks: [s(2, 5), s(10, 13), s(20, 23)], muted: [s(8, 16)] } }, 25);
  assert.ok(covers(Ali, 3) && covers(Ali, 21), JSON.stringify(Ali));
  assert.ok(!covers(Ali, 11.5));
});

test('a muted person who talks while someone else is speaking is not written, and the speaker is', () => {
  const { Ali, Ece } = meeting({
    Ali: { talks: flowing(2, 40) },
    Ece: { talks: [s(12, 15), s(21, 24)], muted: [s(0, 60)] },
  }, 42);
  assert.deepEqual(Ece, []);
  for (const t of [4, 12.5, 15, 21, 23, 36]) assert.ok(covers(Ali, t), `Ali at ${t}: ${JSON.stringify(Ali)}`);
});

test('someone seen muted earlier stays unwritten when they later talk over another person', () => {
  const { Ece } = meeting({
    Ali: { talks: [s(12, 20)] },
    Ece: { talks: [s(2, 5), s(13, 17)], muted: [s(0, 60)] },
  }, 24);
  assert.deepEqual(Ece, []);
});

test('two people with their mics on are both written when they talk at once', () => {
  const { Ali, Ece } = meeting({ Ali: { talks: [s(2, 5), s(14, 22)] }, Ece: { talks: [s(8, 11), s(16, 19)] } }, 25);
  assert.ok(covers(Ali, 18) && covers(Ece, 17.5), JSON.stringify({ Ali, Ece }));
});

test('a quick answer right after someone else is written, even from a person quiet for minutes', () => {
  const { Ece } = meeting({ Ali: { talks: [...flowing(6, 150)] }, Ece: { talks: [s(1, 4), s(150.3, 151.8)] } }, 155);
  assert.ok(covers(Ece, 151), JSON.stringify(Ece));
});

test('someone who muted long after last speaking is not written when they talk over the speaker', () => {
  const { Ali, Ece } = meeting({
    Ali: { talks: flowing(6, 120) },
    Ece: { talks: [s(1, 4), s(95, 98)], muted: [s(10, 200)] },
  }, 122);
  assert.ok(!covers(Ece, 96.5), JSON.stringify(Ece));
  assert.ok(covers(Ali, 96));
});

test('a muted person is not written when the speaker has no panel', () => {
  const { Ece } = meeting({
    Ali: { talks: flowing(2, 60), panel: false },
    Ece: { talks: [s(20, 23), s(36, 39), s(53, 58)], muted: [s(0, 90)] },
  }, 62);
  assert.deepEqual(Ece, []);
});

test('a mic seen muted is not trusted again just because someone without a panel starts talking', () => { // Teams, 2026-12-17 10:17
  const { Ece } = meeting({
    Ali: { talks: [s(10, 17)], panel: false },
    Ece: { talks: [s(4, 7), s(11, 13), s(14.5, 16)], muted: [s(0, 60)] },
  }, 22);
  assert.deepEqual(Ece, []);
});

test('unmuting is noticed with the next sentence', () => {
  const { Ece } = meeting({ Ece: { talks: [s(2, 5), s(10, 13)], muted: [s(0, 8)] } }, 16);
  assert.ok(covers(Ece, 11) && !covers(Ece, 4), JSON.stringify(Ece));
});

test('a person with the mic on is still written when someone without a panel also talks', () => {
  const { Ece } = meeting({ Ali: { talks: [s(2, 10), s(30, 36)], panel: false }, Ece: { talks: [s(15, 20), s(22, 26)] } }, 40);
  assert.ok(covers(Ece, 18) && covers(Ece, 25), JSON.stringify(Ece));
});

test('a long speech without a pause is written to its end', () => {
  const { Ali } = meeting({ Ali: { talks: [s(2, 150)] }, Ece: { talks: [s(60, 63), s(110, 112)], muted: [s(0, 200)] } }, 152);
  for (let t = 5; t < 149; t += 6) assert.ok(covers(Ali, t), `${t}: ${JSON.stringify(Ali)}`);
});

test('when the server cannot be asked, a muted person is still not written over another speaker', () => {
  const { Ece } = meeting({ Ali: { talks: flowing(2, 40) }, Ece: { talks: [s(12, 15)], muted: [s(0, 60)] } }, 42, { serverDown: true });
  assert.deepEqual(Ece, []);
});

test('reports are checked: odd values never reach other panels', () => {
  const now = 1_000_000;
  const bad = parseReport({ mic: 'maybe', onAgo: -5, spans: [[5, 'x'], [100, 200], [3000, 1000], [9e9, 0], 'no'] }, now);
  assert.deepEqual(bad, { at: now, mic: 'unknown', spans: [[now - 3000, now - 1000]] });
  assert.deepEqual(parseReport(null, now), { at: now, mic: 'unknown', spans: [] });
  assert.deepEqual(others([{ name: 'Ali', voice: bad }], now + 500), [{ name: 'Ali', mic: 'unknown', spans: [[3500, 1500]] }]);
  assert.deepEqual(others([{ name: 'Ali', voice: bad }], now + 600_000), [], 'a panel that went away is off the map');
});

test('a sentence waits for the others, asks the server, and a failed request counts as not knowing', async () => {
  let now = 10_000;
  const waits: number[] = [];
  const wait = (ms: number) => { waits.push(ms); now += ms; return Promise.resolve(); };
  const talk = (map: MicMap) => { map.signal(true, 6000); for (let t = 5600; t <= 9000; t += 32) map.hear(true, t); };
  const map = new MicMap();
  map.signal(true, 1000); // Teams was already hearing someone, so this speech proves nothing by itself
  for (let t = 5600; t <= 9000; t += 32) map.hear(true, t);
  const rival = { name: 'Ali', mic: 'on' as const, onAgo: 500, spans: [[8000, 0] as [number, number]] };
  assert.equal(await judgeWith(map, () => Promise.resolve([rival]), () => now, wait).allows({ start: 5600, end: 9000 }), false);
  assert.deepEqual(waits, [500], 'asked 1.5 s after the sentence ended');
  now = 10_500;
  const alone = new MicMap(); talk(alone);
  assert.equal(await judgeWith(alone, () => Promise.resolve([]), () => now, wait).allows({ start: 5600, end: 9000 }), true);
  const unsure = new MicMap(); unsure.signal(true, 1000); for (let t = 5600; t <= 9000; t += 32) unsure.hear(true, t);
  assert.equal(await judgeWith(unsure, () => Promise.reject(new Error('offline')), () => now, wait).allows({ start: 5600, end: 9000 }), false);
});
