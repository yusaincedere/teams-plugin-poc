import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareContextIds, safeContext } from '../src/teams/context.ts';
import { bounded, initializeHost, selectMode } from '../src/teams/handshake.ts';
import { errorDetails, errorStatus, initialResults, resultForMode, sanitize, summaryMarkdown } from '../src/diagnostics/evidence.ts';
import { Capture, policyFor, stopTracks, type MediaSnapshot } from '../src/diagnostics/media.ts';

test('SDK adapter orders initialization before context and returns duration', async () => {
  const calls: string[] = [];
  const reply = await initializeHost(async () => { calls.push('initialize'); }, async () => {
    calls.push('context');
    return { meeting: { id: 'synthetic' } };
  });
  assert.deepEqual(calls, ['initialize', 'context']);
  assert.deepEqual(reply.context, { meeting: { id: 'synthetic' } });
  assert.ok(reply.durationMs >= 0);
});

test('SDK initialization is bounded and skips context after failure', async () => {
  let read = false;
  await assert.rejects(initializeHost(() => new Promise(() => {}), async () => { read = true; }, 20), { name: 'TimeoutError' });
  assert.equal(read, false);
  await assert.rejects(bounded(() => Promise.reject(new Error('synthetic'))), /synthetic/);
  await assert.rejects(initializeHost(async () => {}, () => new Promise(() => {}), 20), { name: 'TimeoutError' });
});

test('a preview must opt into mock and an embedded frame always uses the real handshake', () => {
  assert.equal(selectMode(false, false), 'preview');
  assert.equal(selectMode(false, true), 'mock');
  assert.equal(selectMode(true, true), 'connecting');
  assert.equal(resultForMode('preview', 'PASS'), 'INCONCLUSIVE');
  assert.equal(resultForMode('mock', 'PASS'), 'INCONCLUSIVE');
  assert.equal(resultForMode('unverified', 'PASS'), 'INCONCLUSIVE');
  assert.equal(resultForMode('teams', 'PASS'), 'PASS');
});

test('context projection keeps missing, null and returned distinct, and redacts identifiers', () => {
  const data = safeContext({
    meeting: { id: 'synthetic-id' }, user: { userPrincipalName: 'test@example.test' },
    team: { id: null }, app: { theme: 'dark', host: { name: 'unexpected@example.test' } },
    credentials: 'token', page: { frameContext: 'sidePanel' },
  });
  assert.deepEqual(data['meeting.id'], { state: 'returned', value: '[redacted]' });
  assert.deepEqual(data['team.id'], { state: 'null' });
  assert.deepEqual(data['chat.id'], { state: 'missing' });
  assert.equal(JSON.stringify(data).includes('example.test'), false);
  assert.equal(JSON.stringify(data).includes('synthetic-id'), false);
  assert.equal(JSON.stringify(data).includes('credentials'), false);
  assert.deepEqual(data['app.theme'], { state: 'returned', value: 'dark' });
});

test('comparison uses stable keyed fingerprints scoped to field and passphrase', async () => {
  const value = { chat: { id: 'same' }, meeting: { id: 'same' } };
  const first = await compareContextIds(value, 'first synthetic passphrase');
  assert.deepEqual(first, await compareContextIds(value, 'first synthetic passphrase'));
  assert.notEqual(first['chat.id'], first['meeting.id']);
  assert.notEqual(first['meeting.id'], (await compareContextIds(value, 'different passphrase'))['meeting.id']);
  assert.deepEqual(await compareContextIds({ meeting: { id: null } }, 'first synthetic passphrase'), {});
});

test('evidence records statuses, shields raw SDK errors and escapes exported observations', () => {
  const error = new DOMException('Denied for test@example.test on https://example.test/token', 'NotAllowedError');
  assert.equal(errorStatus(error), 'DENIED');
  assert.equal(errorStatus(new DOMException('', 'NotSupportedError')), 'UNSUPPORTED');
  assert.equal(errorStatus(new DOMException('', 'NotReadableError')), 'FAILED');
  assert.equal(errorStatus({ errorCode: 8000, message: 'User cancelled' }), 'CANCELLED');
  assert.equal(errorStatus({ errorCode: 500 }), 'FAILED');
  assert.equal(errorDetails(error, true).message, 'Denied for [redacted] on [redacted]');
  assert.equal(errorDetails({ errorCode: 100, message: 'arbitrary' }).name, 'SDK error 100');
  assert.equal(sanitize('token=secret'), '[redacted]');
  const report = summaryMarkdown({ mode: 'mock', environment: {}, generatedAt: '2026-12-10', results: {
    ...initialResults(), A01: { status: 'INCONCLUSIVE', observation: 'value | <tag>', time: '2026-12-10' },
  } });
  assert.match(report, /A01.*INCONCLUSIVE.*value\s+tag/);
  assert.match(report, /C01.*UNSUPPORTED/);
  assert.match(report, /B05.*NOT_RUN/);
});

test('unknown policy features are not classified as denied', () => {
  const featurePolicy = { features: () => ['microphone'], allowsFeature: () => false };
  const doc = { featurePolicy } as unknown as Document;
  assert.equal(policyFor('display-capture', doc), 'unknown');
  assert.equal(policyFor('microphone', doc), 'blocked');
});

test('track cleanup releases each track in the source stream', () => {
  const stopped: string[] = [];
  stopTracks({ getTracks: () => [{ stop: () => stopped.push('audio') }, { stop: () => stopped.push('video') }] } as unknown as MediaStream);
  assert.deepEqual(stopped, ['audio', 'video']);
});

test('capture refuses missing consent and immediately releases late picker results after stop', async (t) => {
  let calls = 0;
  let stopped = 0;
  let resolve!: (stream: MediaStream) => void;
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator')!;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    mediaDevices: { getDisplayMedia() { calls++; return new Promise((done) => { resolve = done; }); } },
  } });
  t.after(() => { Object.defineProperty(globalThis, 'navigator', original); });
  Object.defineProperty(globalThis, 'isSecureContext', { value: true, configurable: true });
  t.after(() => Reflect.deleteProperty(globalThis, 'isSecureContext'));
  let snapshot: MediaSnapshot | undefined;
  const capture = new Capture((current) => { snapshot = current; }, () => assert.fail('Late picker must not update the result'), () => {});
  await capture.start('display', false);
  assert.equal(calls, 0);
  const pending = capture.start('display', true);
  assert.equal(calls, 1);
  assert.equal(snapshot?.phase, 'requesting');
  capture.stop('Synthetic cancellation');
  resolve({ getTracks: () => [{ stop: () => stopped++ }, { stop: () => stopped++ }] } as unknown as MediaStream);
  await pending;
  assert.equal(stopped, 2);
  assert.equal(snapshot?.phase, 'idle');
});
