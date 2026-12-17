import assert from 'node:assert/strict';
import { type Server } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { createNotesServer } from '../../server/api.ts';
import { createAuth } from '../../server/auth.ts';
import { SummaryError, type SummaryInput, type SummaryWriter } from '../../server/claude.ts';
import { openDb, type Repo } from '../../server/db.ts';
import { JobQueue } from '../../server/queue.ts';
import { startSummarizer } from '../../server/summarizer.ts';
import { createWords, type Words } from '../../server/words.ts';

const ready = Boolean(process.env.DATABASE_URL && process.env.REDIS_URL);
const skip = !ready;
const prefix = `sum:${process.pid}:`;
const content = { overview: 'Göç planı netleşti.', decisions: ['Yirmisinden sonra'], actions: [{ task: 'Haber vermek', due: '' }], topics: [], questions: [] };
let words: Words;
let repo: Repo, redis: Redis, sub: Redis, withSummaries: Server, without: Server;

// The stand-in for Claude; each test sets what it does.
let calls: SummaryInput[] = [];
let answer: () => Promise<Awaited<ReturnType<SummaryWriter['write']>>>;
const good = async () => ({ content, usd: 0.1, inputTokens: 10, outputTokens: 5 });
const writer: SummaryWriter = { model: 'stub-model', worstCaseUsd: () => 0.4, write: (input) => { calls.push(input); return answer(); } };
const running: Array<{ stop: () => Promise<void> }> = [];
const start = (capUsd = 5, changed: string[] = []) => { const s = startSummarizer({ repo, words, writer, capUsd, idleMs: 10, retryMs: 20, onChange: async (k) => { changed.push(k); } }); running.push(s); return s; };

const listen = async (s: Server) => { await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)); };
before(async () => {
  if (skip) return;
  repo = await openDb(process.env.DATABASE_URL!);
  redis = new Redis(process.env.REDIS_URL!);
  sub = new Redis(process.env.REDIS_URL!);
  words = createWords(redis, { prefix });
  const common = { repo, redis, sub, queue: new JobQueue(redis, { prefix: `${prefix}q:` }), auth: createAuth({ audiences: [], devAuth: true, admins: ['admin-user-0001'] }), keyPrefix: prefix, model: 'stub', language: 'tr' };
  withSummaries = createNotesServer({ ...common, summaries: { model: 'stub-model', capUsd: 5 } });
  without = createNotesServer(common);
  await listen(withSummaries); await listen(without);
});
beforeEach(async () => { if (skip) return; await Promise.all(running.splice(0).map((s) => s.stop())); await repo.pool.query('TRUNCATE sessions, summary_spend, audit_log CASCADE'); calls = []; answer = good; });
after(async () => {
  if (skip) return;
  await Promise.all(running.map((s) => s.stop()));
  for (const s of [withSummaries, without]) { s.closeAllConnections(); await new Promise((r) => s.close(r)); }
  const keys = await redis.keys(`${prefix}*`); if (keys.length) await redis.del(...keys);
  redis.disconnect(); sub.disconnect(); await repo.close();
});

const as = (user: string) => ({ 'x-dev-user': user, 'x-dev-name': user, 'content-type': 'application/json' });
const ada = as('ada-user-00001');
const can = as('can-user-00001');
const call = (path: string, who = ada, method = 'GET', body?: unknown, server = withSummaries) =>
  fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/${path}`, { method, headers: who, body: body === undefined ? undefined : JSON.stringify(body) });
const get = async (id: string, server = withSummaries) => (await call(`sessions/${id}`, ada, 'GET', undefined, server)).json();

const long = 'Ödeme servisinin göçünü ayın yirmisinden sonraya alıyoruz, çünkü kampanya haftasında kesinti istemiyoruz. Destek ekibine Ece haber verecek.';
let n = 0;
/** A recording that has already ended and been settled. */
async function meeting({ text = long, summaries = true } = {}) {
  const s = await (await call('sessions', ada, 'POST', { meetingKey: `summary-meeting-${++n}`, title: 'Göç', terms: ['Kafka'], noticeConfirmed: true })).json();
  if (text) { await words.add(s.id, { speakerKey: 'k', offsetMs: 0, durationMs: 4000, text, rms: 0.1 }); await repo.heard(s.id, text.length); }
  await repo.pool.query(`UPDATE sessions SET status = 'processing', ended_at = now() - interval '1 minute' WHERE id = $1`, [s.id]);
  await repo.settleDue({ summaries });
  return s.id as string;
}
async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
  for (let i = 0; i < 200; i++) { const v = await read(); if (ok(v)) return v; await sleep(10); }
  throw new Error(`timed out: ${JSON.stringify(await read())}`);
}
const status = (want: string) => (s: { summary?: { status: string } }) => s.summary?.status === want;

test('a finished recording gets its summary by itself, for everyone who can read it', { skip }, async () => {
  const id = await meeting();
  assert.equal((await get(id)).summary.status, 'queued');
  const changed: string[] = [];
  start(5, changed);
  const s = await until(() => get(id), status('ready'));
  assert.deepEqual(s.summary.content, content);
  assert.deepEqual([calls.length, calls[0].title, calls[0].source, calls[0].text], [1, 'Göç', 'speech', long]);
  assert.doesNotMatch(JSON.stringify({ ...calls[0], text: '' }), /ada-user/, 'no names are sent along');
  assert.equal(await words.held(id), false, 'the words are gone once the summary is there');
  assert.ok(calls[0].terms.includes('Kafka'));
  assert.ok(changed.includes(s.meetingKey), 'open panels hear about it');
  const row = (await (await call('library')).json())[0];
  assert.equal(row.preview, 'Göç planı netleşti.', 'the list shows the summary');
  assert.equal((await (await call('library?q=netlesti')).json()).length, 1, 'and search finds it');
  assert.match((await (await call('library?q=netlesti')).json())[0].preview, /netleşti/);
  assert.equal((await (await call('library?q=kampanya')).json()).length, 0, 'what was said is nowhere to be found');
});

test('nothing is sent when there is too little speech, or when summaries are off', { skip }, async () => {
  const quiet = await meeting({ text: 'Merhaba' });
  const off = await meeting({ summaries: false });
  start();
  await sleep(80);
  assert.equal(calls.length, 0);
  assert.equal((await get(quiet)).summary, undefined);
  assert.equal((await get(off, without)).summary, undefined);
  assert.equal((await (await call('me')).json()).summaries, true);
  assert.equal((await (await call('me', ada, 'GET', undefined, without)).json()).summaries, false);
});

test('an older recording can be summarized once, by the person who started it', { skip }, async () => {
  const id = await meeting({ summaries: false });
  assert.equal((await call(`sessions/${id}/summary`, can, 'POST', {})).status, 403);
  assert.equal((await call(`sessions/${id}/summary`, ada, 'POST', {}, without)).status, 409, 'summaries are off');
  assert.equal((await call(`sessions/${id}/summary`, ada, 'POST', {})).status, 200);
  assert.equal((await call(`sessions/${id}/summary`, ada, 'POST', {})).status, 409, 'already on its way');
  start();
  await until(() => get(id), status('ready'));
  assert.equal((await call(`sessions/${id}/summary`, ada, 'POST', {})).status, 409, 'already there');
  assert.equal(calls.length, 1);
  const quiet = await meeting({ text: 'Merhaba' });
  assert.equal((await call(`sessions/${quiet}/summary`, ada, 'POST', {})).status, 409, 'too little speech');
});

test('the monthly cap holds even with several servers, and waiting summaries continue when there is room', { skip }, async () => {
  const ids = [await meeting(), await meeting(), await meeting()];
  // Each may cost up to 0.40 and really costs 0.10. With a cap of 0.55 the third has no room: 0.20 + 0.40.
  start(0.55); start(0.55); start(0.55);
  const states = async () => (await Promise.all(ids.map((id) => get(id)))).map((s) => s.summary);
  const s = await until(states, (all) => all.filter((x) => x.status === 'ready').length === 2 && all.some((x) => x.waiting === 'budget'));
  assert.equal(calls.length, 2);
  assert.equal(s.filter((x) => x.status === 'queued').length, 1);
  assert.equal(await repo.summarySpend(), 0.2);
  await repo.pool.query(`UPDATE summary_spend SET at = at - interval '32 days'`);
  await until(states, (all) => all.every((x) => x.status === 'ready'));
  assert.equal(await repo.summarySpend(), 0.1, 'only this month counts');
});

test('deleting a meeting does not give its money back', { skip }, async () => {
  const id = await meeting();
  start();
  await until(() => get(id), status('ready'));
  assert.equal((await call(`sessions/${id}`, ada, 'DELETE')).status, 204);
  assert.equal(await repo.summarySpend(), 0.1);
});

test('passing trouble is retried a few times, then shown as failed, and can be asked for again', { skip }, async () => {
  const id = await meeting();
  answer = async () => { throw new SummaryError('busy', { usd: 0, retry: true }); };
  start();
  await until(() => get(id), status('failed'));
  assert.equal(calls.length, 3);
  assert.equal(await repo.summarySpend(), 0, 'rejected requests cost nothing');
  answer = good;
  assert.equal((await call(`sessions/${id}/summary`, ada, 'POST', {})).status, 200);
  await until(() => get(id), status('ready'));
});

test('a failure that will not pass is not repeated; a billed or unknown cost still counts', { skip }, async () => {
  const one = await meeting();
  answer = async () => { throw new SummaryError('refusal', { usd: 0.05, retry: false }); };
  start();
  await until(() => get(one), status('failed'));
  assert.equal(calls.length, 1);
  assert.equal(await repo.summarySpend(), 0.05);
  answer = async () => { throw new SummaryError('cut off', { retry: false }); };
  const two = await meeting();
  await until(() => get(two), status('failed'));
  assert.ok(Math.abs(await repo.summarySpend() - 0.45) < 1e-9, 'the whole set-aside amount stays counted');
});

test('a summary whose server died is picked up again', { skip }, async () => {
  const id = await meeting();
  await repo.claimSummary();
  assert.equal(await repo.claimSummary(), undefined, 'one server at a time');
  await repo.pool.query(`UPDATE summaries SET claimed_at = now() - interval '1 hour'`);
  start();
  await until(() => get(id), status('ready'));
  const cursed = await meeting();
  await repo.pool.query(`UPDATE summaries SET status = 'writing', tries = 3, claimed_at = now() - interval '1 hour' WHERE session_id = $1`, [cursed]);
  await until(() => get(cursed), status('failed'));
  assert.equal(calls.length, 1, 'but not forever');
});

test('words that are gone cannot be summarized later, and nothing is sent', { skip }, async () => {
  const id = await meeting();
  await words.forget(id);
  start();
  const s = await until(() => get(id), status('failed'));
  assert.equal(calls.length, 0);
  assert.equal(s.canSummarize, false);
  assert.equal((await call(`sessions/${id}/summary`, ada, 'POST', {})).status, 409);
});

test('an old summary is written again from itself, and not shown until then', { skip }, async () => {
  const id = await meeting();
  await words.forget(id);
  await repo.pool.query(`UPDATE summaries SET content = $2 WHERE session_id = $1`, [id, JSON.stringify({ ...content, overview: 'Ayşe göçü anlattı.' })]);
  assert.doesNotMatch(JSON.stringify(await get(id)), /Ayşe/);
  assert.equal((await call(`sessions/${id}/summary.pdf`)).status, 409, 'no file either');
  answer = async () => { throw new SummaryError('refusal', { usd: 0, retry: false }); };
  start();
  const failed = await until(() => get(id), status('failed'));
  assert.doesNotMatch(JSON.stringify(failed), /Ayşe/);
  assert.equal(failed.canSummarize, true, 'and can be tried again');
  answer = good;
  assert.equal((await call(`sessions/${id}/summary`, ada, 'POST', {})).status, 200);
  assert.deepEqual((await until(() => get(id), status('ready'))).summary.content, content);
  assert.deepEqual([calls[1].source, /Ayşe göçü/.test(calls[1].text)], ['summary', true]);
});

test('the summary can be had as a PDF and as a mail draft to the attendees', { skip }, async () => {
  const id = await meeting();
  assert.equal((await call(`sessions/${id}/summary.pdf`)).status, 409, 'not written yet');
  start();
  await until(() => get(id), status('ready'));
  await repo.attend(id, 'ada-user-00001', new Date(), 'ada@example.test');
  const pdf = await call(`sessions/${id}/summary.pdf`);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal((await pdf.text()).slice(0, 5), '%PDF-');
  const draft = await call(`sessions/${id}/summary.eml`);
  assert.equal(draft.headers.get('content-type'), 'message/rfc822');
  assert.match(await draft.text(), /^To: ada@example\.test\r$/m);
  assert.doesNotMatch(await (await call(`sessions/${id}/summary.eml`, as('out-user-00001'))).text(), /@example/, 'strangers get no addresses');
});

test('spending is shown to admins only', { skip }, async () => {
  assert.deepEqual((await (await call('me', as('admin-user-0001'))).json()).summaryBudget, { model: 'stub-model', spentUsd: 0, capUsd: 5 });
  assert.equal((await (await call('me')).json()).summaryBudget, undefined);
});

test('attendees see each other\'s addresses for the mail draft, nobody else does', { skip }, async () => {
  const mail = (who: typeof ada, address: string) => ({ ...who, 'x-dev-email': address });
  const ece = as('ece-user-00001');
  const s = await (await call('sessions', mail(ada, 'ada@example.test'), 'POST', { meetingKey: 'mail-meeting-01', title: 'Göç', noticeConfirmed: true })).json();
  assert.deepEqual(s.emails, ['ada@example.test']);
  await call(`sessions/${s.id}/participants`, mail(can, 'can@example.test'), 'POST', { consent: true });
  await call(`sessions/${s.id}/attendance`, mail(ece, 'ece@example.test'), 'POST', {}); // only looking on
  await call(`sessions/${s.id}/attendance`, ada, 'POST', {}); // a sign-in without an address doesn't erase it
  assert.deepEqual((await get(s.id)).emails, ['ada@example.test', 'can@example.test', 'ece@example.test']);
  assert.equal((await (await call(`sessions/${s.id}`, as('out-user-00001'))).json()).emails, undefined);
  assert.ok(!JSON.stringify(await (await call('library')).json()).includes('@'), 'lists carry no addresses');
});
