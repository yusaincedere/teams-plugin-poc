import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meterLevel, onceSettled, signalErrorText, SpeakingGate, SpeakingSignal } from '../src/notes/speaking.ts';

/** Feeds one frame every 100 ms and returns the capture times that were let through. */
function run(untilMs: number, signal: Record<number, boolean>, flush = true) {
  const kept: number[] = [];
  const seen: number[] = [];
  const gate = new SpeakingGate<number>((at, open) => { seen.push(at); if (open) kept.push(at); });
  for (let t = 0; t < untilMs; t += 100) {
    if (t in signal) gate.signal(signal[t], t);
    gate.push(t, t);
  }
  if (flush) gate.flush();
  return { kept, seen, gate };
}

test('muted speech, which Teams does not report, is never let through', () => {
  const { kept, seen } = run(5000, {});
  assert.deepEqual(kept, []);
  assert.equal(seen.length, 50, 'every frame is still accounted for, as silence');
});

test('the start of a sentence survives a Teams signal that comes up to 1 s late', () => {
  const { kept } = run(5000, { 2000: true });
  assert.equal(kept[0], 1000);
  assert.equal(kept.at(-1), 4900);
});

test('speech is dropped again right after the signal ends', () => {
  const { kept } = run(6000, { 2000: true, 3000: false });
  assert.equal(kept.at(-1), 3200);
});

test('a short dip in the signal does not tear a hole in a sentence', () => {
  const { kept } = run(5000, { 1000: true, 2000: false, 2600: true });
  assert.deepEqual(kept, Array.from({ length: 50 }, (_, i) => i * 100));
});

test('frames wait for the decision: nothing younger than 1 s is released before a flush', () => {
  const { seen, gate } = run(2000, { 0: true }, false);
  assert.equal(seen.at(-1), 900);
  gate.flush();
  assert.equal(seen.at(-1), 1900);
});

test('one Teams registration feeds every listener, and an error counts as not speaking', () => {
  let registrations = 0;
  let send: (s: { isSpeakingDetected: boolean; error?: { errorCode: number; message?: string } }) => void = () => undefined;
  const source = new SpeakingSignal((handler) => { registrations++; send = handler; });
  const heard: boolean[] = [];
  source.subscribe(() => heard.push(source.state.speaking));
  source.subscribe(() => undefined);
  assert.equal(registrations, 1);
  assert.equal(source.state.status, 'waiting');
  send({ isSpeakingDetected: true });
  send({ isSpeakingDetected: true });
  assert.deepEqual(heard, [true], 'repeated reports are not changes');
  send({ isSpeakingDetected: true, error: { errorCode: 1000, message: 'no permission' } });
  assert.deepEqual(source.state, { status: 'error', speaking: false, error: '1000 no permission' });
});

test('a Teams client that refuses the registration is an error, not a crash', () => {
  const source = new SpeakingSignal(() => { throw new Error('unsupported'); });
  source.subscribe(() => undefined);
  assert.deepEqual(source.state, { status: 'error', speaking: false, error: 'unsupported' });
});

test('the voice meter shows only sound that can reach the transcript', () => {
  const state = { status: 'ok' as const, speaking: false, error: '' };
  assert.equal(meterLevel(0.2, false, state), 0, 'muted in Teams');
  assert.equal(meterLevel(0.2, false, { ...state, speaking: true }), 0.2);
  assert.equal(meterLevel(0.2, true, { ...state, speaking: true }), 0, 'paused');
  assert.equal(meterLevel(0.2, false, undefined), 0.2, 'nothing to follow in the sidebar');
});

test('Teams is not asked to listen while the call is still being joined, and nothing passes until then', async () => {
  let asked = 0;
  const started = performance.now();
  const source = new SpeakingSignal(onceSettled((handler) => { asked = performance.now() - started; handler({ isSpeakingDetected: true }); }, () => 40 - (performance.now() - started)));
  source.subscribe(() => undefined);
  assert.deepEqual([asked, source.state.status, source.state.speaking], [0, 'waiting', false]);
  await new Promise((r) => setTimeout(r, 80));
  assert.ok(asked >= 38, String(asked));
  assert.equal(source.state.speaking, true);
});

test('a panel that has been open for a while asks at once, and a late refusal is still an error', async () => {
  let asked = false;
  new SpeakingSignal(onceSettled(() => { asked = true; }, () => -5)).subscribe(() => undefined);
  assert.equal(asked, true);
  const refused = new SpeakingSignal(onceSettled(() => { throw new Error('unsupported'); }, () => 5));
  refused.subscribe(() => undefined);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual([refused.state.status, refused.state.error], ['error', '0 unsupported']);
});

test('a missing Teams permission asks to add the app again, because reopening the panel cannot help', () => {
  const missing = signalErrorText("1000 App with ID: 'x' is missing required RSC permission.");
  assert.match(missing, /izni yok/);
  assert.doesNotMatch(missing, /yeniden açın/);
  assert.match(signalErrorText('500 internal'), /kapatıp yeniden açın/);
});
