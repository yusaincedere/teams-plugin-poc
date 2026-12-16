import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { openDb, type Repo } from '../../server/db.ts';
import { joinSession, leaveSession, newSession, NotesError, STOP_GRACE_MS, controlSession } from '../../server/notesCore.ts';

const url = process.env.DATABASE_URL;
let repo: Repo;
before(async () => { if (url) repo = await openDb(url); });
after(async () => { await repo?.close(); });
beforeEach(async () => { if (url) await repo.pool.query('TRUNCATE sessions, glossary, audit_log CASCADE'); });

const host = 'host-key-0001';
const guest = 'guest-key-0002';
const mk = (id: string, t = 0) => newSession({ meetingKey: 'meeting-key-1', userKey: host, name: 'Host', noticeConfirmed: true, terms: ['Kafka'] }, new Date(t), id);
const id1 = '00000000-0000-4000-8000-000000000001';
const id2 = '00000000-0000-4000-8000-000000000002';

test('two hosts starting at once: exactly one session, the other gets 409', { skip: !url }, async () => {
  const results = await Promise.allSettled([repo.createSession(mk(id1)), repo.createSession(mk(id2))]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
  assert.ok(rejected.reason instanceof NotesError && rejected.reason.status === 409);
});

test('withSession applies a rule and persists session and participants', { skip: !url }, async () => {
  await repo.createSession(mk(id1));
  await repo.withSession(id1, (s) => joinSession(s, { userKey: guest, name: 'Ece', consent: true }, new Date(1000)));
  const s = await repo.getSession(id1);
  assert.deepEqual(s.participants.map((p) => p.name), ['Host', 'Ece']);
  assert.deepEqual(s.terms, ['Kafka']);
  assert.equal((await repo.listForMeeting('meeting-key-1'))[0].id, id1);
  await assert.rejects(repo.getSession(id2), (e: NotesError) => e.status === 404);
});

test('a duplicate heard on another laptop is stored dropped; the louder copy wins', { skip: !url }, async () => {
  await repo.createSession(mk(id1));
  const base = { sessionId: id1, offsetMs: 10_000, durationMs: 3_000, text: 'ödeme servisini cumaya kadar taşıyoruz' };
  await repo.insertSegment({ ...base, speakerKey: guest, speaker: 'Ece', rms: 0.02 });
  const r = await repo.insertSegment({ ...base, speakerKey: host, speaker: 'Host', rms: 0.1, offsetMs: 10_300 });
  assert.equal(r.droppedIds.length, 1);
  const kept = await repo.segments(id1);
  assert.deepEqual(kept.map((s) => s.speaker), ['Host']);
  await repo.insertSegment({ ...base, speakerKey: guest, speaker: 'Ece', rms: 0.01, offsetMs: 10_100 });
  assert.deepEqual((await repo.segments(id1)).map((s) => s.speaker), ['Host'], 'a later quieter copy is dropped too');
  assert.match(await repo.recentText(id1), /taşıyoruz$/);
});

test('settleDue finishes a stopped session only after the grace period and with nothing pending', { skip: !url }, async () => {
  await repo.createSession(mk(id1));
  await repo.addPending(id1);
  await repo.withSession(id1, (s) => controlSession(s, 'stop', host, new Date(1_000)));
  assert.deepEqual(await repo.settleDue({ now: new Date(1_000 + STOP_GRACE_MS) }), [], 'one utterance still pending');
  await repo.chunkDone(id1, true);
  assert.deepEqual(await repo.settleDue({ now: new Date(1_000 + STOP_GRACE_MS - 1) }), [], 'grace period not over');
  assert.deepEqual(await repo.settleDue({ now: new Date(1_000 + STOP_GRACE_MS) }), ['meeting-key-1']);
  const s = await repo.getSession(id1);
  assert.equal(s.status, 'done');
  assert.equal(s.failedChunks, 1);
});

test('glossary is replaced as a whole, audit entries are written, and old sessions are swept', { skip: !url }, async () => {
  await repo.setGlossary(['Ödeme Servisi', 'Kafka', 'Kafka', ''], host);
  assert.deepEqual(await repo.glossary(), ['Kafka', 'Ödeme Servisi']);
  await repo.audit({ userKey: host, action: 'start', sessionId: id1, meetingKey: 'meeting-key-1' });
  assert.equal((await repo.pool.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n, 1);
  const old = mk(id1, Date.parse('2020-01-01'));
  old.status = 'done';
  await repo.createSession(old);
  await repo.insertSegment({ sessionId: id1, speakerKey: host, speaker: 'Host', offsetMs: 0, durationMs: 1000, text: 'eski', rms: 0.1 });
  assert.equal(await repo.sweep(90, new Date('2026-12-13')), 1);
  assert.equal((await repo.pool.query('SELECT count(*)::int AS n FROM segments')).rows[0].n, 0);
});

test('a recording nobody ended closes itself at its last sign of life', { skip: !url }, async () => {
  const hour = 3_600_000;
  const now = new Date();
  const start = new Date(now.getTime() - 5 * hour);
  await repo.createSession(newSession({ meetingKey: 'meeting-key-1', userKey: host, noticeConfirmed: true }, start, id1));
  await repo.createSession(newSession({ meetingKey: 'meeting-key-2', userKey: host, noticeConfirmed: true }, start, id2));
  await repo.insertSegment({ sessionId: id2, speakerKey: host, speaker: 'Host', offsetMs: 0, durationMs: 1000, text: 'hâlâ konuşuyoruz', rms: 0.1 });
  assert.deepEqual(await repo.closeAbandoned(2 * hour, now), ['meeting-key-1']);
  const closed = await repo.getSession(id1);
  assert.equal(closed.status, 'processing');
  assert.equal(closed.endedAt, start.toISOString());
  assert.equal((await repo.getSession(id2)).status, 'recording', 'speech arrived recently');
  assert.deepEqual(await repo.settleDue({ now: now }), ['meeting-key-1']);
});

test('a recording ends when nobody who accepted has the panel open, and only then', { skip: !url }, async () => {
  const minute = 60_000;
  const now = new Date();
  const ago = (m: number) => new Date(now.getTime() - m * minute);
  const start = (key: string, id: string) => repo.createSession(newSession({ meetingKey: key, userKey: host, noticeConfirmed: true }, ago(60), id));
  await start('meeting-key-1', id1);
  await start('meeting-key-2', id2);
  await repo.attend(id1, host, ago(50));
  await repo.attend(id1, host, ago(5));
  await repo.attend(id1, guest, ago(0)); // looking on, never accepted: nothing is recorded for them
  await repo.attend(id2, host, ago(1)); // silent for an hour, but still there
  assert.deepEqual(await repo.closeAbandoned(2 * minute, now), ['meeting-key-1']);
  assert.equal((await repo.getSession(id1)).endedAt, ago(5).toISOString(), 'ended when the last person left, not when it was noticed');
  assert.equal((await repo.getSession(id2)).status, 'recording');
});

test('the recording goes on after the starter leaves while someone else who accepted is there', { skip: !url }, async () => {
  const now = new Date();
  const old = new Date(now.getTime() - 600_000);
  await repo.createSession(newSession({ meetingKey: 'meeting-key-1', userKey: host, noticeConfirmed: true }, old, id1));
  await repo.withSession(id1, (s) => joinSession(s, { userKey: guest, name: 'Ece', consent: true }, old));
  await repo.attend(id1, host, old);
  await repo.attend(id1, guest, now);
  assert.deepEqual(await repo.closeAbandoned(120_000, now), []);
  await repo.withSession(id1, (s) => leaveSession(s, guest, now));
  const later = new Date(now.getTime() + 180_000);
  await repo.attend(id1, guest, later);
  assert.deepEqual(await repo.closeAbandoned(120_000, later), ['meeting-key-1'], 'withdrew consent, so nobody is being recorded');
  assert.equal((await repo.getSession(id1)).endedAt, now.toISOString());
});
