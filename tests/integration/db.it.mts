import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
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

test('settleDue finishes a stopped session only after the grace period and with nothing pending', { skip: !url }, async () => {
  await repo.createSession(mk(id1));
  await repo.addPending(id1);
  await repo.withSession(id1, (s) => controlSession(s, 'stop', host, new Date(1_000)));
  assert.deepEqual(await repo.settleDue({ now: new Date(1_000 + STOP_GRACE_MS) }), [], 'one utterance still pending');
  await repo.chunkDone(id1, true);
  assert.deepEqual(await repo.settleDue({ now: new Date(1_000 + STOP_GRACE_MS - 1) }), [], 'grace period not over');
  assert.deepEqual(await repo.settleDue({ now: new Date(1_000 + STOP_GRACE_MS) }), [{ id: id1, meetingKey: 'meeting-key-1', summarizing: false }]);
  const s = await repo.getSession(id1);
  assert.equal(s.status, 'done');
  assert.equal(s.failedChunks, 1);
});

test('names are only kept while the recording runs; consent stays on record', { skip: !url }, async () => {
  await repo.createSession(mk(id1));
  await repo.withSession(id1, (s) => joinSession(s, { userKey: guest, name: 'Ece', consent: true }, new Date(500)));
  await repo.withSession(id1, (s) => controlSession(s, 'stop', host, new Date(1_000)));
  await repo.settleDue({ now: new Date(1_000 + STOP_GRACE_MS) });
  const s = await repo.getSession(id1);
  assert.equal(s.starterName, '');
  assert.deepEqual(s.participants.map((p) => [p.userKey, p.name, p.consentedAt]), [[host, '', new Date(0).toISOString()], [guest, '', new Date(500).toISOString()]]);
});

test('the database has nowhere to put what was said', { skip: !url }, async () => {
  const { rows } = await repo.pool.query(`SELECT table_name FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('text', 'speaker')`);
  assert.deepEqual(rows, []);
});

test('updating removes old transcripts and names, and has the old summaries written again', { skip: !url }, async () => {
  const name = `notes_migration_${process.pid}`;
  await repo.pool.query(`CREATE DATABASE ${name}`);
  const old = new pg.Client({ connectionString: Object.assign(new URL(url!), { pathname: `/${name}` }).href });
  try {
    await old.connect();
    const dir = new URL('../../server/migrations/', import.meta.url);
    const files = readdirSync(dir).sort();
    for (const f of files.filter((x) => x < '007')) await old.query(readFileSync(new URL(f, dir), 'utf8'));
    await old.query(`INSERT INTO sessions (id, meeting_key, title, category, starter_key, starter_name, notice_confirmed_at, started_at, ended_at, status) VALUES ('${id1}', 'meeting-key-1', 'Plan', 'Genel', '${host}', 'Ayşe', now(), now(), now(), 'done')`);
    await old.query(`INSERT INTO participants VALUES ('${id1}', '${host}', 'Ayşe', now())`);
    await old.query(`INSERT INTO segments (session_id, speaker_key, speaker, offset_ms, duration_ms, text, rms) VALUES ('${id1}', '${host}', 'Ayşe', 0, 1, 'gizli söz', 0)`);
    await old.query(`INSERT INTO summaries (session_id, status, content, search_text) VALUES ($1, 'ready', $2, 'Ayşe')`, [id1, JSON.stringify({ overview: 'Plan', decisions: [], actions: [{ task: 'Yazmak', owner: 'Ayşe', due: '' }], topics: [], questions: [], conversation: [{ speaker: 'Ayşe', offsetMs: 0, text: 'gizli söz' }] })]);
    for (const f of files.filter((x) => x >= '007')) await old.query(readFileSync(new URL(f, dir), 'utf8'));
    const { rows: [m] } = await old.query('SELECT status, content, search_text FROM summaries');
    assert.deepEqual(m, { status: 'queued', content: { overview: 'Plan', decisions: [], actions: [{ task: 'Yazmak', due: '' }], topics: [], questions: [] }, search_text: '' });
    assert.equal((await old.query(`SELECT to_regclass('segments') AS t`)).rows[0].t, null);
    assert.equal((await old.query('SELECT s.starter_name || p.name AS names FROM sessions s JOIN participants p ON p.session_id = s.id')).rows[0].names, '');
  } finally { await old.end(); await repo.pool.query(`DROP DATABASE ${name}`); }
});

test('glossary is replaced as a whole, audit entries are written, and old sessions are swept', { skip: !url }, async () => {
  await repo.setGlossary(['Ödeme Servisi', 'Kafka', 'Kafka', ''], host);
  assert.deepEqual(await repo.glossary(), ['Kafka', 'Ödeme Servisi']);
  await repo.audit({ userKey: host, action: 'start', sessionId: id1, meetingKey: 'meeting-key-1' });
  assert.equal((await repo.pool.query('SELECT count(*)::int AS n FROM audit_log')).rows[0].n, 1);
  const old = mk(id1, Date.parse('2020-01-01'));
  old.status = 'done';
  await repo.createSession(old);
  assert.equal(await repo.sweep(90, new Date('2026-12-13')), 1);
});

test('a recording nobody ended closes itself at its last sign of life', { skip: !url }, async () => {
  const hour = 3_600_000;
  const now = new Date();
  const start = new Date(now.getTime() - 5 * hour);
  await repo.createSession(newSession({ meetingKey: 'meeting-key-1', userKey: host, noticeConfirmed: true }, start, id1));
  await repo.createSession(newSession({ meetingKey: 'meeting-key-2', userKey: host, noticeConfirmed: true }, start, id2));
  await repo.heard(id2, 17);
  assert.deepEqual(await repo.closeAbandoned(2 * hour, now), ['meeting-key-1']);
  const closed = await repo.getSession(id1);
  assert.equal(closed.status, 'processing');
  assert.equal(closed.endedAt, start.toISOString());
  assert.equal((await repo.getSession(id2)).status, 'recording', 'speech arrived recently');
  assert.deepEqual((await repo.settleDue({ now })).map((x) => x.meetingKey), ['meeting-key-1']);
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
