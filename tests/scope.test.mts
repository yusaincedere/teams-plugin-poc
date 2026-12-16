import assert from 'node:assert/strict';
import { test } from 'node:test';
import { notesScope, opensNotes } from '../src/notes/scope.ts';

const user = (id: string, tenant = 'tenant-1') => ({ user: { id, tenant: { id: tenant } } });

test('inside a meeting everyone shares the meeting scope', () => {
  const a = notesScope({ ...user('ece'), chat: { id: '19:meeting_x@thread.v2' }, meeting: { id: 'm1' } });
  const b = notesScope({ ...user('can'), chat: { id: '19:meeting_x@thread.v2' }, meeting: { id: 'm1' } });
  assert.deepEqual(a, { kind: 'meeting', key: 'tenant-1:19:meeting_x@thread.v2' });
  assert.deepEqual(b, a);
  assert.equal(notesScope({ ...user('ece'), meeting: { id: 'm1' } }).key, 'tenant-1:m1');
});

test('opened from the Teams sidebar, each person gets their own private scope', () => {
  const ece = notesScope({ ...user('ece'), page: { frameContext: 'content' } });
  assert.deepEqual(ece, { kind: 'personal', key: 'tenant-1:personal:ece' });
  assert.notEqual(notesScope(user('can')).key, ece.key);
  assert.notEqual(notesScope(user('ece', 'tenant-2')).key, ece.key);
});

test('without a meeting or a user id there is no scope to fall back to', () => {
  assert.throws(() => notesScope({ user: { tenant: { id: 'tenant-1' } } }), /user id/);
});

test('a cached pre-1.2.0 install whose sidebar still points at the old media page gets the notes panel', () => {
  assert.equal(opensNotes('/teams/notes', '', true), true);
  assert.equal(opensNotes('/teams/personal', '?variant=media', true), true);
  assert.equal(opensNotes('/teams/personal', '?variant=media', false), false, 'diagnostics stay reachable in a browser');
  assert.equal(opensNotes('/teams/personal', '', true), false, 'the baseline app keeps its diagnostics tab');
  assert.equal(opensNotes('/teams/configure', '?variant=media', true), false);
});
