import assert from 'node:assert/strict';
import { test } from 'node:test';
import { describeContext, describePlace } from '../src/notes/scope.ts';
import { measurePhase } from '../src/notes/signalStats.ts';

test('the panel tells a live meeting, a meeting chat tab and the sidebar apart', () => {
  const meeting = { meeting: { id: 'm' }, chat: { id: 'c' } };
  assert.equal(describePlace({ ...meeting, page: { frameContext: 'sidePanel' } }), 'live');
  assert.equal(describePlace({ ...meeting, page: { frameContext: 'meetingStage' } }), 'live');
  assert.equal(describePlace({ ...meeting, page: { frameContext: 'content' } }), 'meeting-tab');
  assert.equal(describePlace({ page: { frameContext: 'content' }, user: { id: 'u' } }), 'sidebar');
  assert.equal(describePlace({ chat: { id: 'c' }, page: { frameContext: 'content' } }), 'chat');
});

test('the context dump lists every field with its real value', () => {
  const lines = describeContext({ app: { theme: 'dark', host: { clientType: 'desktop' } }, page: { frameContext: 'sidePanel', isFullScreen: false }, user: { id: 'abc', loginHint: 'a@b.c', tenant: { id: 't' } }, meeting: { id: 'm' }, chat: undefined });
  assert.deepEqual(lines, {
    'app.theme': '"dark"', 'app.host.clientType': '"desktop"', 'page.frameContext': '"sidePanel"', 'page.isFullScreen': 'false',
    'user.id': '"abc"', 'user.loginHint': '"a@b.c"', 'user.tenant.id': '"t"', 'meeting.id': '"m"', chat: 'undefined',
  });
});

const samples = (pattern: string) => [...pattern].map((c) => ({ voice: c === 'v' || c === 'B', teams: c === 't' || c === 'B' }));

test('a mute check measures how much of the own speech Teams reported, how late, and the longest report', () => {
  // 2 quiet, 2 speech before Teams reacts, 4 both, 2 speech Teams missed, 1 Teams only
  assert.deepEqual(measurePhase(samples('..vvBBBBvvt'), 50), { voiceMs: 400, coverage: 0.5, delayMs: 100, longestMs: 200 });
  assert.deepEqual(measurePhase(samples('..vvvv'), 50), { voiceMs: 200, coverage: 0, delayMs: undefined, longestMs: 0 });
  assert.deepEqual(measurePhase([], 50), { voiceMs: 0, coverage: 0, delayMs: undefined, longestMs: 0 });
});
