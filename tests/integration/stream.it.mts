// A recording written from the meeting's own sound, with this test playing Teams' part.
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import { connect, type Socket } from 'node:net';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { createAuth } from '../../server/auth.ts';
import { openDb, type Repo } from '../../server/db.ts';
import { createNotesServer } from '../../server/api.ts';
import { JobQueue } from '../../server/queue.ts';
import { writeAmf, writeMessage } from '../../server/rtmp.ts';
import type { Decode } from '../../server/streams.ts';

const ready = Boolean(process.env.DATABASE_URL && process.env.REDIS_URL);
const RATE = 16_000;
const prefix = `it-stream:${process.pid}:`;
let repo: Repo;
let redis: Redis;
let sub: Redis;
let queue: JobQueue;
let api: ReturnType<typeof createNotesServer>;
let base = '';
let port = 0;

/** Stands in for ffmpeg: this test's "AAC" holds plain samples after the 7-byte header. */
const decode: Decode = (onPcm, onEnd) => ({
  write: (adts) => { const b = adts.subarray(7); onPcm(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length))); },
  end: onEnd,
});
/** Stands in for the speech detector: anything loud is speech. */
const detect = async () => ({ prob: async (frame: Float32Array) => (Math.max(...frame) > 0.1 ? 0.9 : 0), close: async () => undefined });
const listening = async (s: Server | NonNullable<typeof api.streams>['server']) => { await new Promise<void>((r) => { s.listen(0, '127.0.0.1', r); }); return (s.address() as { port: number }).port; };

before(async () => {
  if (!ready) return;
  repo = await openDb(process.env.DATABASE_URL!);
  redis = new Redis(process.env.REDIS_URL!);
  sub = new Redis(process.env.REDIS_URL!);
  queue = new JobQueue(redis, { prefix: `${prefix}q:` });
  api = createNotesServer({ repo, redis, sub, queue, auth: createAuth({ audiences: [], devAuth: true, admins: [] }), keyPrefix: prefix, model: 'stub', language: 'tr', teamsSound: { url: 'rtmps://notes.test:1935/live', decode, detect } });
  base = `http://127.0.0.1:${await listening(api)}`;
  port = await listening(api.streams!.server);
});
after(async () => {
  if (!ready) return;
  api.closeAllConnections();
  await new Promise((r) => { api.close(r); });
  const keys = await redis.keys(`${prefix}*`);
  if (keys.length) await redis.del(...keys);
  redis.disconnect();
  sub.disconnect();
  await repo.close();
});

const as = (user: string, name: string) => ({ 'x-dev-user': user, 'x-dev-name': name });
const host = as('stream-host-0001', 'Host');
const guest = as('stream-guest-0002', 'Ece');
const json = (path: string, who: Record<string, string>, body?: unknown) =>
  fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', ...who }, body: body ? JSON.stringify(body) : undefined });
const say = async (id: string, pcm: Int16Array, query: string) => (await (await fetch(`${base}/api/sessions/${id}/utterances?${query}`, {
  method: 'POST', headers: { 'content-type': 'application/octet-stream', ...host }, body: Buffer.from(pcm.buffer),
})).json()) as { queued: boolean };
const start = async (meetingKey: string, teamsSound: boolean) => (await (await json('/api/sessions', host, { meetingKey, title: 'Plan', noticeConfirmed: true, teamsSound })).json()) as { id: string; teamsSound: string };
const soundOf = async (id: string) => ((await (await json(`/api/sessions/${id}`, guest)).json()) as { teamsSound: string }).teamsSound;

const sound = (seconds: number, level: number) => new Int16Array(seconds * RATE).fill(level);
const LOUD = 8000;

/** Connects like Teams does and sends sound as fast as it is given. */
async function teams(key: string) {
  const socket: Socket = connect(port, '127.0.0.1');
  socket.on('error', () => undefined);
  let got = Buffer.alloc(0);
  socket.on('data', (b: Buffer) => { got = Buffer.concat([got, b]); });
  let closed = false;
  socket.on('close', () => { closed = true; });
  socket.write(Buffer.concat([Buffer.from([3]), Buffer.alloc(1536)]));
  while (got.length < 3073 && !closed) await sleep(5);
  socket.write(Buffer.alloc(1536));
  socket.write(writeMessage(3, 20, 0, writeAmf('connect', 1, { app: 'live' })));
  socket.write(writeMessage(3, 20, 0, writeAmf('createStream', 2, null)));
  socket.write(writeMessage(3, 20, 1, writeAmf('publish', 3, null, key, 'live')));
  while (!got.includes('NetStream.Publish.Start') && !closed) await sleep(5);
  socket.write(writeMessage(4, 8, 1, Buffer.from([0xaf, 0, 0x14, 0x08]))); // AAC, 16 kHz, one channel
  let ms = 0;
  return {
    get closed() { return closed; },
    send(pcm: Int16Array) {
      for (let i = 0; i + 1024 <= pcm.length; i += 1024, ms += 64) socket.write(writeMessage(4, 8, 1, Buffer.concat([Buffer.from([0xaf, 1]), Buffer.from(pcm.buffer, pcm.byteOffset + i * 2, 2048)]), ms));
    },
    leave: () => { socket.destroy(); },
  };
}

const jobs = async (sessionId: string) => {
  const found = [];
  for (let claim = await queue.claim(); claim; claim = await queue.claim()) {
    if (claim.kind !== 'job') continue;
    if (claim.job.sessionId === sessionId) found.push(claim.job);
    await queue.ack(claim.job.id);
  }
  return found;
};

test('a recording from microphones has nothing to do with the stream', { skip: !ready }, async () => {
  const s = await start('meeting-key-st-1', false);
  assert.equal(s.teamsSound, 'off');
  assert.equal((await json(`/api/sessions/${s.id}/stream`, host, {})).status, 409);
  assert.deepEqual(await say(s.id, sound(1, LOUD), 'waited=0'), { queued: true });
  const [job] = await jobs(s.id);
  assert.equal(job.speaker, 'Host');
});

test("the meeting's sound is written without names and without microphones", { skip: !ready, timeout: 60_000 }, async () => {
  const s = await start('meeting-key-st-2', true);
  assert.equal(s.teamsSound, 'waiting');
  assert.equal((await json(`/api/sessions/${s.id}/stream`, guest, {})).status, 403, 'only the starter gets the key');
  const target = (await (await json(`/api/sessions/${s.id}/stream`, host, {})).json()) as { url: string; key: string };
  assert.equal(target.url, 'rtmps://notes.test:1935/live');
  assert.deepEqual(await (await json(`/api/sessions/${s.id}/stream`, host, {})).json(), target, 'asking again gives the same key');

  assert.match(((await say(s.id, sound(1, LOUD), 'waited=0')) as unknown as { error: string }).error, /microphones/);
  assert.equal((await json(`/api/sessions/${s.id}/participants`, guest, { consent: true })).status, 409);

  const stranger = await teams('x'.repeat(32));
  assert.equal(stranger.closed, true, 'a wrong key is refused');

  // Saving the first sentence takes longer than saving the second; they must still be queued in order.
  const enqueue = queue.enqueue.bind(queue);
  queue.enqueue = async (job) => { if (job.durationMs < 3500) await sleep(150); return enqueue(job); };

  const stream = await teams(target.key);
  stream.send(sound(2, LOUD));
  stream.send(sound(5, 0));
  stream.send(sound(3, LOUD));
  stream.send(sound(2, 0));
  for (let i = 0; i < 100 && await soundOf(s.id) !== 'live'; i++) await sleep(20);
  assert.equal(await soundOf(s.id), 'live');
  await sleep(300);
  queue.enqueue = enqueue;
  const said = await jobs(s.id);
  assert.deepEqual(said.map((j) => [j.speaker, Math.round(j.durationMs / 1000)]), [['', 3], ['', 4]]);
  for (const j of said) await repo.insertSegment({ ...j, text: j.durationMs > 3000 ? 'ikinci cümle' : 'birinci cümle' });
  const text = await (await json(`/api/sessions/${s.id}/transcript.txt`, host)).text();
  assert.match(text, /adları yok/);
  assert.match(text, /^\[\d\d:\d\d\] birinci cümle$/m);
  const [listed] = await repo.library({ userKey: 'nobody', meetingKey: 'meeting-key-st-2' });
  assert.deepEqual(listed.speakers, ['']);

  // Sound from before the pause is still on its way for about two seconds.
  assert.equal((await json(`/api/sessions/${s.id}/control`, host, { action: 'pause' })).status, 200);
  await sleep(2500);
  stream.send(sound(2, LOUD));
  stream.send(sound(2, 0));
  await sleep(300);
  assert.deepEqual(await jobs(s.id), [], 'nothing is written while paused');
  await json(`/api/sessions/${s.id}/control`, host, { action: 'resume' });

  stream.leave();
  for (let i = 0; i < 100 && await soundOf(s.id) !== 'waiting'; i++) await sleep(20);
  assert.equal(await soundOf(s.id), 'waiting');
  assert.equal((await json(`/api/sessions/${s.id}/control`, host, { action: 'stop' })).status, 200);
  assert.equal((await teams(target.key)).closed, true, 'the key stops working with the recording');
});

test('the last words count, and the server hangs up when the recording is over', { skip: !ready, timeout: 60_000 }, async () => {
  const s = await start('meeting-key-st-3', true);
  const { key } = (await (await json(`/api/sessions/${s.id}/stream`, host, {})).json()) as { key: string };
  const stream = await teams(key);
  await sleep(3500);
  stream.send(sound(2, LOUD)); // still being said when the recording ends
  await json(`/api/sessions/${s.id}/control`, host, { action: 'stop' });
  for (let i = 0; i < 20; i++) { await sleep(200); stream.send(sound(1, LOUD).subarray(0, 3200)); }
  const said = await jobs(s.id);
  assert.equal(said.length, 1);
  for (let i = 0; i < 300 && !stream.closed; i++) await sleep(100);
  assert.equal(stream.closed, true);
});

test('anyone with the panel open keeps such a recording going', { skip: !ready }, async () => {
  const s = await start('meeting-key-st-4', true);
  const later = new Date(Date.now() + 600_000);
  await repo.attend(s.id, 'someone-else-0001', later);
  assert.ok(!(await repo.closeAbandoned(120_000, new Date(later.getTime() + 60_000))).includes('meeting-key-st-4'));
  assert.ok((await repo.closeAbandoned(120_000, new Date(later.getTime() + 180_000))).includes('meeting-key-st-4'));
});
