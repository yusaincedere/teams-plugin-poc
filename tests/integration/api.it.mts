import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { createAuth } from '../../server/auth.ts';
import { openDb, type Repo } from '../../server/db.ts';
import { createNotesServer } from '../../server/api.ts';
import { JobQueue } from '../../server/queue.ts';
import { startWorker } from '../../server/worker.ts';
import { createWords, type Words } from '../../server/words.ts';

const ready = Boolean(process.env.DATABASE_URL && process.env.REDIS_URL);
let repo: Repo;
let redis: Redis;
let sub: Redis;
let words: Words;
let api: Server;
let engine: Server;
let worker: { stop: () => Promise<void> };
let base = '';
const prefix = `it:${process.pid}:`;
const engineCalls: string[] = [];

before(async () => {
  if (!ready) return;
  repo = await openDb(process.env.DATABASE_URL!);
  await repo.pool.query('TRUNCATE sessions, glossary, audit_log CASCADE');
  redis = new Redis(process.env.REDIS_URL!);
  sub = new Redis(process.env.REDIS_URL!);
  engine = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const form = await new Request('http://x', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(chunks) }).formData();
    engineCalls.push(String(form.get('prompt') ?? ''));
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ text: 'Merhaba dünya', segments: [{ avg_logprob: -0.2, no_speech_prob: 0.05 }] }));
  });
  await new Promise<void>((r) => engine.listen(0, '127.0.0.1', r));
  words = createWords(redis, { prefix });
  const queue = new JobQueue(redis, { prefix: `${prefix}q:` });
  const auth = createAuth({ audiences: [], devAuth: true, admins: ['admin-user-0001'] });
  api = createNotesServer({ repo, redis, sub, queue, auth, keyPrefix: prefix, model: 'stub', language: 'tr', testSignIn: true });
  await new Promise<void>((r) => api.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(api.address() as { port: number }).port}`;
  worker = startWorker({ repo, redis, queue, keyPrefix: prefix, engineUrl: `http://127.0.0.1:${(engine.address() as { port: number }).port}`, model: 'stub', language: 'tr', concurrency: 1, idleMs: 20 });
});

after(async () => {
  if (!ready) return;
  await worker.stop();
  api.closeAllConnections();
  await new Promise((r) => api.close(r));
  engine.close();
  const keys = await redis.keys(`${prefix}*`);
  if (keys.length) await redis.del(...keys);
  redis.disconnect();
  sub.disconnect();
  await repo.close();
});

const as = (user: string, name = user) => ({ 'x-dev-user': user, 'x-dev-name': encodeURIComponent(name) });
const host = as('host-user-0001', 'Host');
const guest = as('guest-user-0002', 'Ece');
const meeting = 'meeting-key-it-1';
async function call(path: string, headers: Record<string, string>, init: RequestInit = {}) {
  return fetch(`${base}${path}`, { ...init, headers: { 'content-type': 'application/json', ...headers, ...(init.headers as Record<string, string>) } });
}
const json = (path: string, headers: Record<string, string>, body?: unknown, method = body ? 'POST' : 'GET') =>
  call(path, headers, { method, body: body === undefined ? undefined : JSON.stringify(body) });

function speech(seconds: number) {
  const pcm = new Int16Array(16_000 * seconds);
  for (let i = 0; i < pcm.length; i++) pcm[i] = Math.round(Math.sin(i / 8) * 8000);
  return Buffer.from(pcm.buffer);
}

test('full flow: start, consent, utterance, live event, stop, and the words stay out of every answer', { skip: !ready }, async () => {
  assert.equal((await fetch(`${base}/api/sessions?meeting=${meeting}`)).status, 401, 'sign-in is required');
  const me = await (await json('/api/me', host)).json();
  assert.equal(me.name, 'Host');

  const startRes = await json('/api/sessions', host, { meetingKey: meeting, title: 'Plan', noticeConfirmed: true, terms: ['Kafka'] });
  assert.equal(startRes.status, 201);
  const session = await startRes.json();
  assert.equal(session.youStarted, true);
  assert.equal(session.starterName, 'Host', 'name comes from the identity, not the body');

  const events = await call(`/api/events?meeting=${meeting}`, guest);
  assert.equal(events.headers.get('content-type'), 'text/event-stream');
  const reader = events.body!.getReader();
  const received: string[] = [];
  void (async () => { for (;;) { const { value, done } = await reader.read(); if (done) break; received.push(new TextDecoder().decode(value)); } })().catch(() => undefined);

  assert.equal((await call(`/api/sessions/${session.id}/utterances`, guest, { method: 'POST', body: speech(1), headers: { 'content-type': 'application/octet-stream' } })).status, 403, 'no consent yet');
  const joined = await (await json(`/api/sessions/${session.id}/participants`, guest, { consent: true })).json();
  assert.equal(joined.youJoined, true);
  assert.equal(joined.participants.length, 2);
  assert.equal(joined.participants[0].userKey, undefined, 'user keys never leave the server');

  const up = await call(`/api/sessions/${session.id}/utterances`, guest, { method: 'POST', body: speech(1), headers: { 'content-type': 'application/octet-stream' } });
  assert.equal(up.status, 202);
  let detail;
  for (let i = 0; i < 100; i++) {
    detail = await (await json(`/api/sessions/${session.id}`, host)).json();
    if (detail.heardAt && detail.pendingChunks === 0) break;
    await sleep(50);
  }
  assert.equal(await words.text(session.id), 'Merhaba dünya', 'in memory until the summary is written');
  assert.doesNotMatch(JSON.stringify(detail), /Merhaba/);
  for (const path of ['', 'transcript.txt']) assert.doesNotMatch(await (await json(`/api/sessions/${session.id}/${path}`, host)).text(), /Merhaba/);
  assert.equal(detail.pendingChunks, 0);
  assert.match(engineCalls[0], /Kafka/, 'session terms reach the engine prompt');
  await sleep(100);
  assert.ok(received.join('').includes(session.id), 'a live event names the session');

  const silent = await call(`/api/sessions/${session.id}/utterances`, guest, { method: 'POST', body: Buffer.alloc(32_000), headers: { 'content-type': 'application/octet-stream' } });
  assert.equal(silent.status, 202);
  assert.equal(engineCalls.length, 1, 'silence is not sent to the engine');

  assert.equal((await json(`/api/sessions/${session.id}/control`, guest, { action: 'stop' })).status, 403);
  const stopped = await (await json(`/api/sessions/${session.id}/control`, host, { action: 'stop' })).json();
  assert.equal(stopped.status, 'processing');
  await repo.pool.query(`UPDATE sessions SET ended_at = now() - interval '1 minute' WHERE id = $1`, [session.id]);
  for (let i = 0; i < 100 && await words.held(session.id); i++) await sleep(50);
  assert.equal(await words.held(session.id), false, 'without a summary to write, the words are dropped right away');
  const after = await (await json(`/api/sessions/${session.id}`, guest)).json();
  assert.equal(after.status, 'done');
  assert.doesNotMatch(JSON.stringify(after), /Ece/, 'no names once it is over');
  const audit = await repo.pool.query('SELECT action FROM audit_log ORDER BY id');
  assert.deepEqual(audit.rows.map((r) => r.action), ['start', 'join', 'control:stop']);
  await reader.cancel();
});

test('library: own recordings from every meeting, searchable by title and summary, hidden from others', { skip: !ready }, async () => {
  const ada = as('ada-user-00001', 'Ada');
  const can = as('can-user-00001', 'Can');
  const stranger = as('str-user-00001', 'Yabancı');
  const make = async (meetingKey: string, title: string, overview: string) => {
    const s = await (await json('/api/sessions', ada, { meetingKey, title, noticeConfirmed: true })).json();
    await repo.pool.query('INSERT INTO summaries (session_id) VALUES ($1)', [s.id]);
    await repo.finishSummary(s.id, 'stub', { overview, decisions: [], actions: [], topics: [], questions: [] });
    return s.id as string;
  };
  const one = await make('library-meeting-1', 'Ödeme planı', 'Kafka geçişi konuşuldu');
  const two = await make('library-meeting-2', 'Haftalık', 'İstanbul ofisi %50 doldu');
  await json(`/api/sessions/${two}/participants`, can, { consent: true });
  const find = async (who: Record<string, string>, query = '') => (await (await json(`/api/library?${query}`, who)).json()) as Array<{ id: string; preview: string; starterKey?: string }>;

  assert.deepEqual((await find(ada)).map((s) => s.id), [two, one], 'newest first');
  assert.deepEqual((await find(can)).map((s) => s.id), [two], 'only where this person took part');
  assert.deepEqual(await find(stranger), []);
  assert.deepEqual((await find(ada, 'q=odeme')).map((s) => s.id), [one], 'title');
  const hit = await find(ada, `q=${encodeURIComponent('ISTANBUL')}`);
  assert.deepEqual(hit.map((s) => s.id), [two], 'summary');
  assert.match(hit[0].preview, /İstanbul ofisi/);
  assert.deepEqual((await find(ada, `q=${encodeURIComponent('odeme kafka')}`)).map((s) => s.id), [one], 'one word in the title, one in the summary');
  assert.deepEqual((await find(ada, `q=${encodeURIComponent('%')}`)).map((s) => s.id), [two], 'a percent sign is just a character');
  assert.deepEqual(await find(ada, 'q=yokboyle'), []);
  assert.deepEqual((await find(ada, 'meeting=library-meeting-1')).map((s) => s.id), [one]);
  assert.equal(hit[0].starterKey, undefined);

  assert.equal((await json(`/api/sessions/${two}`, can, { title: 'X' }, 'PATCH')).status, 403, 'only the starter renames');
  assert.equal((await json(`/api/sessions/${two}`, ada, { title: '  ' }, 'PATCH')).status, 400);
  assert.equal((await (await json(`/api/sessions/${two}`, ada, { title: 'Ofis  taşınması' }, 'PATCH')).json()).title, 'Ofis taşınması');
  assert.deepEqual((await find(ada, 'q=tasinma')).map((s) => s.id), [two]);
});

test('someone who attended without accepting gets the meeting in their list, but is not recorded', { skip: !ready }, async () => {
  const ada = as('ada-user-00002', 'Ada');
  const ece = as('ece-user-00002', 'Ece');
  const late = as('late-user-0002', 'Geç');
  const s = await (await json('/api/sessions', ada, { meetingKey: 'attend-meeting-1', noticeConfirmed: true })).json();
  const titles = async (who: Record<string, string>) => (await (await json('/api/library', who)).json() as Array<{ id: string }>).map((x) => x.id);
  assert.deepEqual(await titles(ece), []);
  assert.equal((await json(`/api/sessions/${s.id}/attendance`, ece, {})).status, 204);
  assert.equal((await json(`/api/sessions/${s.id}/attendance`, ece, {})).status, 204, 'reopening the panel is fine');
  assert.deepEqual(await titles(ece), [s.id]);
  const seen = await (await json(`/api/sessions/${s.id}`, ece)).json();
  assert.equal(seen.youJoined, false);
  assert.deepEqual(seen.participants.map((p: { name: string }) => p.name), ['Ada'], 'attending is not consent');
  assert.equal((await call(`/api/sessions/${s.id}/utterances`, ece, { method: 'POST', body: speech(1) })).status, 403);

  await json(`/api/sessions/${s.id}/control`, ada, { action: 'stop' });
  assert.equal((await json(`/api/sessions/${s.id}/attendance`, late, {})).status, 409, 'opening the panel afterwards is not attending');
  assert.deepEqual(await titles(late), []);
});

test('glossary can be read by anyone signed in and changed only by admins', { skip: !ready }, async () => {
  assert.equal((await json('/api/glossary', host, { terms: ['X'] }, 'PUT')).status, 403);
  const admin = as('admin-user-0001', 'Admin');
  assert.equal((await json('/api/glossary', admin, { terms: ['Ödeme Servisi', 'Kafka'] }, 'PUT')).status, 200);
  assert.deepEqual((await (await json('/api/glossary', host)).json()).terms, ['Kafka', 'Ödeme Servisi']);
});

test('health and metrics are reachable and report a live worker', { skip: !ready }, async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.db, 'ok');
  assert.equal(health.redis, 'ok');
  assert.ok(health.workers >= 1);
  assert.equal(health.testSignIn, true, 'the tab may fall back to Teams-context identity');
  const metrics = await (await fetch(`${base}/metrics`)).text();
  assert.match(metrics, /notes_jobs_done_total \d+/);
  assert.match(metrics, /notes_queue_depth \d+/);
});

test('the server ends a recording once its panels stop checking in, but not right after it started itself', { skip: !ready }, async () => {
  const ada = as('ada-user-00009', 'Ada');
  const start = async (meetingKey: string) => (await (await json('/api/sessions', ada, { meetingKey, noticeConfirmed: true })).json()).id as string;
  const left = await start('left-meeting-01');
  const open = await start('open-meeting-01');
  const status = async (id: string) => (await repo.getSession(id)).status;
  await repo.pool.query("UPDATE sessions SET started_at = now() - interval '1 hour' WHERE id = $1", [left]);
  await repo.pool.query("UPDATE participants SET consented_at = now() - interval '1 hour' WHERE session_id = $1", [left]);
  const beat = setInterval(() => { void json(`/api/sessions/${open}/attendance`, ada, {}); }, 200);
  const otherSub = new Redis(process.env.REDIS_URL!);
  const other = createNotesServer({ repo, redis, sub: otherSub, queue: new JobQueue(redis, { prefix: `${prefix}q:` }), auth: createAuth({ audiences: [], devAuth: true, admins: [] }), keyPrefix: prefix, model: 'stub', language: 'tr', abandonedMs: 1500 });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  try {
    await sleep(900);
    assert.equal(await status(left), 'recording', 'after a restart, panels get time to check in again');
    await sleep(2200);
    assert.notEqual(await status(left), 'recording');
    assert.equal(await status(open), 'recording');
  } finally { clearInterval(beat); otherSub.disconnect(); await new Promise((r) => other.close(r)); }
});

test('the mic map passes talking times between people who accepted, and to nobody else', { skip: !ready }, async () => {
  const s = await (await json('/api/sessions', host, { meetingKey: 'meeting-key-voices', title: 'Harita', noticeConfirmed: true })).json();
  const voices = (who: Record<string, string>, body: unknown) => json(`/api/sessions/${s.id}/voices`, who, body);
  assert.equal((await voices(guest, { mic: 'on', spans: [] })).status, 403, 'has not accepted');
  assert.deepEqual(await (await voices(host, { mic: 'on', onAgo: 100, spans: [[3000, 1000]] })).json(), { others: [] });
  await json(`/api/sessions/${s.id}/participants`, guest, { consent: true });
  const { others } = await (await voices(guest, { mic: 'off', spans: [] })).json();
  assert.equal(others.length, 1);
  assert.deepEqual([others[0].name, others[0].mic, Object.keys(others[0]).sort()], ['Host', 'on', ['mic', 'name', 'onAgo', 'spans']]);
  const [from, to] = others[0].spans[0];
  assert.equal(from - to, 2000);
  assert.ok(to >= 1000 && to < 4000, String(to));
  await json(`/api/sessions/${s.id}/leave`, host, {});
  assert.deepEqual(await (await voices(guest, { mic: 'off', spans: [] })).json(), { others: [] }, 'someone who withdrew is off the map');
  await json(`/api/sessions/${s.id}/control`, host, { action: 'stop' });
});

test('a sentence that waited for the mic map keeps its own time', { skip: !ready }, async () => {
  const s = await (await json('/api/sessions', host, { meetingKey: 'meeting-key-waited', title: 'Zaman', noticeConfirmed: true })).json();
  await sleep(2500);
  await call(`/api/sessions/${s.id}/utterances?waited=1000`, host, { method: 'POST', body: speech(1), headers: { 'content-type': 'application/octet-stream' } });
  for (let i = 0; i < 100 && !await words.held(s.id); i++) await sleep(50);
  const { offsetMs } = JSON.parse((await redis.lrange(`${prefix}words:${s.id}`, 0, -1))[0]) as { offsetMs: number };
  assert.ok(offsetMs >= 400 && offsetMs < 1200, String(offsetMs));
  await json(`/api/sessions/${s.id}/control`, host, { action: 'stop' });
});
