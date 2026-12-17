import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MeetingSound } from '../server/meetingSound.ts';
import { bandsOf, findSpeech } from '../server/soundMatch.ts';

const RATE = 16_000;
let seed = 11;
const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;

/** Something shaped like speech: syllables of 80–200 ms with changing pitch and tone colour. */
function speech(seconds: number) {
  const out = new Int16Array(seconds * RATE);
  for (let at = 0; at < out.length;) {
    const length = Math.round(RATE * (0.08 + random() * 0.12));
    const pitch = 90 + random() * 150;
    const tones = Array.from({ length: 3 }, (_, i) => 300 + i * 900 + random() * 900);
    const loud = random() < 0.15 ? 0 : 1500 + random() * 5000;
    for (let i = 0; i < length && at + i < out.length; i++) {
      const t = i / RATE;
      out[at + i] = loud * Math.sin((Math.PI * i) / length) * (0.5 * Math.sin(2 * Math.PI * pitch * t) + tones.reduce((s, f) => s + 0.25 * Math.sin(2 * Math.PI * f * t), 0)) + (random() - 0.5) * 60;
    }
    at += length;
  }
  return out;
}
const mix = (seconds: number, ...parts: Array<[Int16Array, number, number?]>) => {
  const out = new Int16Array(seconds * RATE);
  for (const [pcm, at, gain = 1] of parts) pcm.forEach((v, i) => { const j = Math.round(at * RATE) + i; if (j < out.length) out[j] = Math.max(-32_768, Math.min(32_767, out[j] + v * gain)); });
  return out;
};
const noisy = (pcm: Int16Array) => pcm.map((v) => v * 0.4 + (random() - 0.5) * 200);

/** The meeting's sound has fully arrived; second 0 of it is at 1,000,000 on the server's clock. */
const T0 = 1_000_000;
function sound(pcm: Int16Array) {
  const s = new MeetingSound();
  for (let i = 0; i * 1024 < pcm.length * 3; i++) s.frame(50_000 + (i * 1024) / 48, 48_000, T0);
  for (let i = 0; i < pcm.length; i += 5000) s.push(pcm.slice(i, i + 5000));
  return s;
}
const still = { clock: () => T0 + 10_000_000, wait: async () => undefined };

test('a sentence is found where it was said, through noise and other volume', () => {
  const said = speech(3);
  const { score, row } = findSpeech(bandsOf(noisy(said)), bandsOf(mix(10, [said, 4])));
  assert.ok(score > 0.6, `score ${score}`);
  assert.ok(Math.abs(row * 20 - 4000) <= 40);
});

test('heard sentences pass, also while somebody else talks; muted ones do not', async () => {
  const [first, second, muted, word, other] = [speech(3), speech(3), speech(3), speech(0.8), speech(20)];
  const s = sound(mix(40, [first, 3], [other, 10], [second, 12], [word, 35]));
  const at = (seconds: number) => T0 + (seconds - 2.4) * 1000;
  const a = await s.check(noisy(first), at(3), 'ayse', still);
  assert.equal(a.heard, true);
  assert.ok(Math.abs(a.lagMs! - 2400) < 60, `delay ${a.lagMs}`);
  assert.equal((await s.check(noisy(second), at(12), 'ayse', still)).heard, true, 'over another speaker');
  assert.equal((await s.check(noisy(muted), at(20), 'ayse', still)).heard, false, 'muted over another speaker');
  assert.equal((await s.check(noisy(muted), at(32), 'ayse', still)).heard, false, 'muted in silence');
  assert.equal((await s.check(noisy(word), at(35), 'ayse', still)).heard, true, 'a single word');
});

test('the first sentence is judged without knowing the delay yet', async () => {
  const s = sound(mix(20, [speech(18), 0]));
  assert.equal((await s.check(noisy(speech(3)), T0 + 3000, 'mert', still)).heard, false);
});

test('what was said after muting, or before unmuting, is cut off', async () => {
  const [first, said] = [speech(3), speech(8)];
  const s = sound(mix(60, [first, 1], [said.slice(0, 4 * RATE), 6], [speech(16), 10], [speech(14), 26], [said.slice(4 * RATE), 44]));
  assert.equal((await s.check(noisy(first), T0 - 1400, 'ayse', still)).heard, true);
  const muted = await s.check(noisy(said), T0 + 3600, 'ayse', still);
  assert.equal(muted.heard, true);
  assert.ok(muted.pcm!.length >= 3.5 * RATE && muted.pcm!.length <= 5 * RATE, `${muted.pcm!.length / RATE} s kept`);
  assert.equal(muted.fromMs, 0);
  const unmuted = await s.check(noisy(said), T0 + 37_600, 'ayse', still);
  assert.equal(unmuted.heard, true);
  assert.ok(unmuted.fromMs! >= 3000 && unmuted.fromMs! <= 4000, `starts at ${unmuted.fromMs}`);
});

test('waits until the sound has arrived, and gives up when Teams stops sending', async () => {
  const said = speech(3);
  const pcm = mix(12, [said, 4]);
  const s = new MeetingSound();
  let now = T0 + 4600;
  let sent = 0;
  const wait = async (ms: number) => {
    now += ms;
    for (; sent < pcm.length && T0 + (sent / RATE) * 1000 < now; sent += 1600) { for (let i = 0; i < 5; i++) s.frame(((sent + i * 320) / RATE) * 1000, 51_200, T0); s.push(pcm.slice(sent, sent + 1600)); }
  };
  assert.equal((await s.check(noisy(said), T0 + 1600, 'ayse', { clock: () => now, wait })).heard, true);
  assert.ok(now < T0 + 9500, 'decided as soon as it was there');
  const dead = new MeetingSound();
  assert.equal((await dead.check(noisy(said), now, 'ayse', { clock: () => now, wait: async (ms) => { now += ms; } })).heard, false);
});

test('long meetings keep only the last minutes', async () => {
  const said = speech(3);
  const s = sound(mix(400, [speech(60), 0], [said, 390]));
  assert.equal((await s.check(noisy(said), T0 + 387_600, 'ayse', still)).heard, true);
});
