import assert from 'node:assert/strict';
import test from 'node:test';
import { createListener } from '../server/listener.ts';
import { meetingSentenceOffset, newSession, controlSession } from '../server/notesCore.ts';

const RATE = 16_000;
/** Stands in for the speech detector: anything loud is speech. */
const vad = { prob: async (frame: Float32Array) => (Math.max(...frame) > 0.1 ? 0.9 : 0), close: async () => undefined };
const sound = (seconds: number, level: number) => new Int16Array(Math.round(seconds * RATE)).fill(level);

async function hear(script: (feed: (seconds: number, level: number) => void, listener: ReturnType<typeof createListener>, now: () => number) => void, open = true) {
  const said: Array<{ seconds: number; from: number; to: number }> = [];
  const listener = createListener(Promise.resolve(vad), open, (pcm, endedAt) => said.push({ seconds: pcm.length / RATE, from: endedAt - (pcm.length / RATE) * 1000, to: endedAt }));
  let at = 1_000_000;
  script((seconds, level) => { for (let left = seconds; left > 1e-6; left -= 0.1) { at += 100; listener.push(sound(0.1, level), at); } }, listener, () => at);
  await listener.close();
  return said;
}

test('speech becomes sentences at pauses, and silence is never passed on', async () => {
  const said = await hear((feed) => { feed(5, 0); feed(2, 8000); feed(2, 0); feed(3, 8000); feed(30, 0); });
  assert.equal(said.length, 2);
  // Spoken about 2.4 s before it arrived: from 5 s to 7 s, with a little around it.
  assert.ok(Math.abs(said[0].from - (1_000_000 + 5000 - 2400)) < 500, String(said[0].from));
  assert.ok(Math.abs(said[0].to - (1_000_000 + 7000 - 2400)) < 1000, String(said[0].to));
});

test('a long talk without pauses is cut, and each part keeps its own time', async () => {
  const said = await hear((feed) => { feed(45, 8000); feed(1, 0); });
  assert.equal(said.length, 3);
  for (const [i, s] of said.entries()) {
    assert.ok(s.seconds <= 20);
    if (i) assert.ok(Math.abs(s.from - said[i - 1].to) < 300, `${s.from} follows ${said[i - 1].to}`);
  }
});

test('what is said during a pause is not heard, although it arrives late', async () => {
  // Paused from 5 s to 15 s. Sound arrives 2.4 s after it was spoken.
  const said = await hear((feed, listener, now) => {
    feed(2.4, 0); feed(2.6, 8000); listener.setOpen(false, now());
    feed(10, 8000); listener.setOpen(true, now());
    feed(5, 8000); feed(1, 0);
  });
  assert.equal(said.length, 2);
  assert.ok(said[0].to <= 1_000_000 + 5000, 'the end of the sentence before the pause is kept, nothing after it');
  assert.ok(said[0].seconds > 4);
  assert.ok(said[1].from >= 1_000_000 + 15_000);
});

test('nothing is heard when the stream starts during a pause', async () => {
  assert.deepEqual(await hear((feed) => { feed(5, 8000); feed(1, 0); }, false), []);
});

test('a detector that cannot load passes nothing on', async () => {
  const said: unknown[] = [];
  let failed = 0;
  const listener = createListener(Promise.reject(new Error('no model')), true, () => said.push(1), () => { failed++; });
  listener.push(sound(3, 8000), 0);
  await listener.close();
  assert.deepEqual([said.length, failed], [0, 1]);
});

const T0 = Date.parse('2026-12-17T10:00:00Z');
const at = (s: number) => new Date(T0 + s * 1000);
const meeting = () => newSession({ meetingKey: 'meeting-key-1', userKey: 'starter-key-1', noticeConfirmed: true, teamsSound: true }, at(0), 'id');

test('a sentence from the meeting gets its place in the recording', () => {
  const s = meeting();
  assert.equal(meetingSentenceOffset(s, T0 + 10_000, 4000, at(13)), 6000);
  controlSession(s, 'pause', 'starter-key-1', at(20));
  assert.equal(meetingSentenceOffset(s, T0 + 19_000, 4000, at(22)), 15_000, 'said before the pause');
  assert.equal(meetingSentenceOffset(s, T0 + 25_000, 4000, at(28)), undefined, 'said during it');
  controlSession(s, 'resume', 'starter-key-1', at(50));
  assert.equal(meetingSentenceOffset(s, T0 + 60_000, 4000, at(63)), 26_000);
  controlSession(s, 'stop', 'starter-key-1', at(70));
  assert.equal(meetingSentenceOffset(s, T0 + 69_000, 4000, at(73)), 35_000);
  assert.equal(meetingSentenceOffset(s, T0 + 75_000, 4000, at(78)), undefined, 'said after the end');
  assert.equal(meetingSentenceOffset(s, T0 + 69_000, 4000, at(90)), undefined, 'the recording has been closed');
});
