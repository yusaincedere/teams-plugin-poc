import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FRAME, Segmenter } from '../src/notes/segmenter.ts';

const frame = (value = 0.2) => new Float32Array(FRAME).fill(value);
function run(probs: number[]) {
  const out: Array<{ samples: number; rms: number }> = [];
  const s = new Segmenter((pcm, rms) => out.push({ samples: pcm.length, rms }));
  for (const p of probs) s.push(frame(p >= 0.5 ? 0.2 : 0.001), p);
  return { out, s };
}
const repeat = (p: number, n: number) => Array<number>(n).fill(p);

test('an utterance includes ~300 ms before speech starts and ends after ~500 ms below 0.35', () => {
  const { out } = run([...repeat(0, 20), ...repeat(0.9, 10), ...repeat(0, 16)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].samples, (10 + 10 + 16) * FRAME, '10 pre-speech frames, 10 speech, 16 silence');
  assert.ok(out[0].rms > 0.1);
});

test('15 quiet frames are not enough to end; uncertain frames (0.35–0.5) do not count as quiet', () => {
  assert.equal(run([...repeat(0.9, 10), ...repeat(0, 15)]).out.length, 0);
  assert.equal(run([...repeat(0.9, 10), ...repeat(0.4, 30)]).out.length, 0);
  assert.equal(run([...repeat(0.9, 10), ...repeat(0.4, 30), ...repeat(0, 16)]).out.length, 1);
});

test('speech shorter than 250 ms is dropped', () => {
  assert.equal(run([...repeat(0.9, 7), ...repeat(0, 16)]).out.length, 0);
  assert.equal(run([...repeat(0.9, 8), ...repeat(0, 16)]).out.length, 1);
});

test('continuous speech is cut at 20 s and the rest continues as a new utterance', () => {
  const { out, s } = run(repeat(0.9, 700));
  assert.equal(out.length, 1);
  assert.equal(out[0].samples, 625 * FRAME, '20 s = 625 frames of 32 ms');
  s.flush();
  assert.equal(out.length, 2);
  assert.equal(out[1].samples, 75 * FRAME);
});

test('flush emits only when there is enough speech, and resets', () => {
  const { out, s } = run(repeat(0.9, 5));
  s.flush();
  assert.equal(out.length, 0);
  for (let i = 0; i < 9; i++) s.push(frame(), 0.9);
  s.flush();
  assert.equal(out.length, 1);
  s.flush();
  assert.equal(out.length, 1);
});

test('long speech is cut at the quietest recent moment, not mid-word, and no audio is lost', () => {
  const { out, s } = run([...repeat(0.9, 560), ...repeat(0.1, 5), ...repeat(0.9, 100)]);
  assert.equal(out.length, 1);
  assert.equal(out[0].samples, 565 * FRAME, 'ends at the short pause before the 20 s limit');
  s.flush();
  assert.equal(out[1].samples, 100 * FRAME, 'the rest starts the next utterance');
});

test('a pause far before the limit is ignored, so pieces stay long enough to give context', () => {
  const { out } = run([...repeat(0.9, 100), ...repeat(0.1, 5), ...repeat(0.9, 560)]);
  assert.equal(out[0].samples, 625 * FRAME);
});
