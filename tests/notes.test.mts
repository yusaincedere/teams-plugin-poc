import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  checkUtterance, controlSession, encodeWav, isSettled, joinSession, leaveSession, newSession, NotesError, rms,
  STOP_GRACE_MS, transcriptText, utteranceOffsetMs, type Session,
} from '../server/notesCore.ts';
import { toPcm16 } from '../server/segmenter.ts';
import { Chunker, RATE } from '../src/notes/chunker.ts';

const host = 'host-key-0001';
const guest = 'guest-key-0002';
const at = (ms: number) => new Date(ms);
const begin = (t = 0): Session => newSession({ meetingKey: 'meeting-key-1', userKey: host, name: 'Host', title: 'Plan', noticeConfirmed: true }, at(t), 'session-1');

test('starting requires the host notice confirmation', () => {
  assert.throws(() => newSession({ meetingKey: 'meeting-key-1', userKey: host }, at(0), 's'), /notified/);
  const s = begin();
  assert.equal(s.status, 'recording');
  assert.equal(s.participants[0].userKey, host);
});

test('session terms are trimmed, capped at 30 terms of 60 chars', () => {
  const terms = [' Kafka ', '', 'x'.repeat(80), ...Array.from({ length: 40 }, (_, i) => `t${i}`)];
  const s = newSession({ meetingKey: 'meeting-key-1', userKey: host, noticeConfirmed: true, terms }, at(0), 's');
  assert.equal(s.terms.length, 30);
  assert.equal(s.terms[0], 'Kafka');
  assert.equal(s.terms[1].length, 60);
});

test('only consenting participants can send audio, and only while recording', () => {
  const s = begin();
  assert.throws(() => checkUtterance(s, guest, 100, at(1)), (e: NotesError) => e.status === 403);
  assert.throws(() => joinSession(s, { userKey: guest, name: 'Ece' }, at(1)), /Consent/);
  joinSession(s, { userKey: guest, name: 'Ece', consent: true }, at(1));
  assert.equal(checkUtterance(s, guest, 100, at(2)).name, 'Ece');
  leaveSession(s, guest, at(3));
  assert.throws(() => checkUtterance(s, guest, 100, at(4)), (e: NotesError) => e.status === 403);
  controlSession(s, 'pause', host, at(5));
  assert.throws(() => checkUtterance(s, host, 100, at(6)), (e: NotesError) => e.status === 409);
});

test('utterances longer than 20 s are rejected', () => {
  const s = begin();
  assert.throws(() => checkUtterance(s, host, 16_000 * 21, at(1)), (e: NotesError) => e.status === 413);
});

test('only the starter controls the session; pause time is excluded from offsets', () => {
  const s = begin();
  assert.throws(() => controlSession(s, 'stop', guest, at(1)), (e: NotesError) => e.status === 403);
  controlSession(s, 'pause', host, at(1_000));
  controlSession(s, 'resume', host, at(6_000));
  assert.equal(s.pausedMs, 5_000);
  assert.equal(utteranceOffsetMs(s, at(10_000), 2_000), 3_000);
});

test('stop accepts late utterances during the grace period, then settles once nothing is pending', () => {
  const s = begin();
  controlSession(s, 'stop', host, at(1_000));
  assert.equal(s.status, 'processing');
  checkUtterance(s, host, 100, at(2_000));
  s.pendingChunks = 1;
  assert.equal(isSettled(s, at(1_000 + STOP_GRACE_MS)), false, 'still waiting for the pending chunk');
  s.pendingChunks = 0;
  assert.equal(isSettled(s, at(1_000 + STOP_GRACE_MS - 1)), false, 'grace period not over');
  assert.equal(isSettled(s, at(1_000 + STOP_GRACE_MS)), true);
  s.status = 'done';
  assert.throws(() => checkUtterance(s, host, 100, at(1_000 + STOP_GRACE_MS)), (e: NotesError) => e.status === 409);
});

test('transcript text lists only kept segments', () => {
  const s = begin();
  const text = transcriptText(s, [{ speaker: 'Host', offsetMs: 1000, text: 'Merhaba' }]);
  assert.match(text, /\[00:01\] Host: Merhaba/);
});

test('WAV header and loudness helpers', () => {
  const wav = encodeWav(new Int16Array(16_000));
  assert.equal(wav.length, 44 + 32_000);
  assert.equal(new TextDecoder().decode(wav.slice(0, 4)), 'RIFF');
  assert.equal(new DataView(wav.buffer).getUint32(24, true), 16_000);
  assert.equal(rms(new Int16Array(10)), 0);
});

test('fallback chunker cuts at pauses after the minimum length, or at the maximum', () => {
  const chunks: Array<[number, number]> = [];
  const c = new Chunker((pcm, offset) => chunks.push([pcm.length, offset]), { minSeconds: 1, maxSeconds: 3, quietMs: 200, quietRms: 0.01 });
  const loud = () => new Float32Array(RATE / 10).fill(0.5);
  const quiet = () => new Float32Array(RATE / 10);
  for (let i = 0; i < 10; i++) c.push(loud());
  assert.equal(chunks.length, 0);
  c.push(quiet()); c.push(quiet());
  assert.deepEqual(chunks, [[RATE * 1.2, 0]]);
  for (let i = 0; i < 30; i++) c.push(loud());
  assert.deepEqual(chunks[1], [RATE * 3, 1200]);
  assert.deepEqual([...toPcm16([new Float32Array([1, -1, 2])])], [32767, -32767, 32767]);
});
