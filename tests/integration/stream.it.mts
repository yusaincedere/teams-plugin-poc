// A recording that checks sentences against the meeting's sound, with this test playing Teams' part.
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
const listening = async (s: Server | NonNullable<typeof api.streams>['server']) => { await new Promise<void>((r) => { s.listen(0, '127.0.0.1', r); }); return (s.address() as { port: number }).port; };

before(async () => {
  if (!ready) return;
  repo = await openDb(process.env.DATABASE_URL!);
  redis = new Redis(process.env.REDIS_URL!);
  sub = new Redis(process.env.REDIS_URL!);
  queue = new JobQueue(redis, { prefix: `${prefix}q:` });
  api = createNotesServer({ repo, redis, sub, queue, auth: createAuth({ audiences: [], devAuth: true, admins: [] }), keyPrefix: prefix, model: 'stub', language: 'tr', teamsSound: { url: 'rtmps://notes.test:1935/live', decode } });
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
})).json()) as { queued: boolean; reason?: string };
const start = async (meetingKey: string, teamsSound: boolean) => (await (await json('/api/sessions', host, { meetingKey, title: 'Plan', noticeConfirmed: true, teamsSound })).json()) as { id: string; teamsSound: string };
const soundOf = async (id: string) => ((await (await json(`/api/sessions/${id}`, guest)).json()) as { teamsSound: string }).teamsSound;

let seed = 5;
const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
function speech(seconds: number) {
  const out = new Int16Array(seconds * RATE);
  for (let at = 0; at < out.length;) {
    const length = Math.round(RATE * (0.08 + random() * 0.12));
    const tones = [300 + random() * 900, 1200 + random() * 900, 2100 + random() * 900];
    const loud = 1500 + random() * 5000;
    for (let i = 0; i < length && at + i < out.length; i++) out[at + i] = loud * Math.sin((Math.PI * i) / length) * tones.reduce((s, f) => s + 0.33 * Math.sin((2 * Math.PI * f * i) / RATE), 0);
    at += length;
  }
  return out;
}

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

test('without the choice nothing changes, and there is no address for Teams', { skip: !ready }, async () => {
  const s = await start('meeting-key-st-1', false);
  assert.equal(s.teamsSound, 'off');
  assert.equal((await json(`/api/sessions/${s.id}/stream`, host, {})).status, 409);
  assert.deepEqual(await say(s.id, speech(1), 'waited=0'), { queued: true });
});

test('sentences are written only if Teams sent them too', { skip: !ready, timeout: 60_000 }, async () => {
  const s = await start('meeting-key-st-2', true);
  assert.equal(s.teamsSound, 'waiting');
  assert.equal((await json(`/api/sessions/${s.id}/stream`, guest, {})).status, 403, 'only the starter gets the key');
  const target = (await (await json(`/api/sessions/${s.id}/stream`, host, {})).json()) as { url: string; key: string };
  assert.equal(target.url, 'rtmps://notes.test:1935/live');
  assert.deepEqual(await (await json(`/api/sessions/${s.id}/stream`, host, {})).json(), target, 'asking again gives the same key');

  assert.deepEqual(await say(s.id, speech(1), 'waited=0&check=server'), { queued: false, reason: 'no-sound' });
  assert.equal((await say(s.id, speech(1), 'waited=0')).queued, true, 'until then the panel checks');

  const stranger = await teams('x'.repeat(32));
  assert.equal(stranger.closed, true, 'a wrong key is refused');

  const sound = await teams(target.key);
  const [said, muted] = [speech(3), speech(3)];
  // All of it arrives at once, so the sentence that ends now is about 5 seconds ahead of the panel's: within what is allowed.
  sound.send(new Int16Array(2 * RATE));
  sound.send(said);
  sound.send(new Int16Array(20 * RATE));
  for (let i = 0; i < 100 && await soundOf(s.id) !== 'live'; i++) await sleep(20);
  assert.equal(await soundOf(s.id), 'live');
  assert.deepEqual(await say(s.id, said, 'waited=0&check=server'), { queued: true });
  assert.deepEqual(await say(s.id, muted, 'waited=0&check=server'), { queued: false, reason: 'not-heard' });
  const pending = (await (await json(`/api/sessions/${s.id}`, host)).json()) as { pendingChunks: number; failedChunks: number };
  assert.deepEqual([pending.pendingChunks, pending.failedChunks], [2, 0], 'what was not heard is neither waiting nor failed');

  sound.leave();
  for (let i = 0; i < 100 && await soundOf(s.id) !== 'waiting'; i++) await sleep(20);
  assert.equal(await soundOf(s.id), 'waiting');

  assert.equal((await json(`/api/sessions/${s.id}/control`, host, { action: 'stop' })).status, 200);
  assert.equal((await teams(target.key)).closed, true, 'the key stops working with the recording');
});

test('the server hangs up when the recording is over', { skip: !ready, timeout: 60_000 }, async () => {
  const s = await start('meeting-key-st-3', true);
  const { key } = (await (await json(`/api/sessions/${s.id}/stream`, host, {})).json()) as { key: string };
  const sound = await teams(key);
  sound.send(new Int16Array(RATE));
  await json(`/api/sessions/${s.id}/control`, host, { action: 'stop' });
  for (let i = 0; i < 300 && !sound.closed; i++) await sleep(100);
  assert.equal(sound.closed, true);
});
