import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { JobQueue, type NewJob } from '../../server/queue.ts';

const url = process.env.REDIS_URL;
const redis = url ? new Redis(url) : undefined;
const prefix = `test:${process.pid}:`;
after(async () => {
  if (!redis) return;
  const keys = await redis.keys(`${prefix}*`);
  if (keys.length) await redis.del(...keys);
  redis.disconnect();
});
beforeEach(async () => {
  if (!redis) return;
  const keys = await redis.keys(`${prefix}*`);
  if (keys.length) await redis.del(...keys);
});

const job = (sessionId: string, n = 0): NewJob => ({
  sessionId, meetingKey: `m-${sessionId}`, speakerKey: 'spk', speaker: 'Ece', offsetMs: n * 1000, durationMs: 900, rms: 0.1, audio: Buffer.from([n, 1, 2, 3]),
});

test('claims rotate between sessions so a busy meeting cannot starve another', { skip: !redis }, async () => {
  const q = new JobQueue(redis!, { prefix });
  for (let i = 0; i < 5; i++) await q.enqueue(job('A', i), 1000);
  await q.enqueue(job('B'), 1001);
  const order: string[] = [];
  for (let i = 0; i < 4; i++) { const c = await q.claim(2000); assert.ok(c?.kind === 'job'); order.push(c.job.sessionId); }
  assert.deepEqual(order, ['A', 'B', 'A', 'A']);
});

test('claimed job carries its audio and metadata; ack removes it', { skip: !redis }, async () => {
  const q = new JobQueue(redis!, { prefix });
  await q.enqueue(job('A', 7), 1000);
  const c = await q.claim(2000);
  assert.ok(c?.kind === 'job');
  assert.deepEqual([...c.job.audio], [7, 1, 2, 3]);
  assert.equal(c.job.speaker, 'Ece');
  assert.equal(c.job.enqueuedAt, 1000);
  await q.ack(c.job.id);
  assert.equal(await q.claim(3000), null);
  assert.deepEqual((await q.stats(3000)).depth, 0);
});

test('a job whose worker died is re-queued after the visibility timeout, then reported failed', { skip: !redis }, async () => {
  const q = new JobQueue(redis!, { prefix, visibilityMs: 100, maxTries: 2 });
  await q.enqueue(job('A'), 0);
  const first = await q.claim(0);
  assert.ok(first?.kind === 'job');
  assert.deepEqual(await q.reclaimExpired(50), [], 'not expired yet');
  assert.deepEqual(await q.reclaimExpired(200), [], 'first expiry re-queues');
  const second = await q.claim(300);
  assert.ok(second?.kind === 'job' && second.job.id === first.job.id);
  const failed = await q.reclaimExpired(500);
  assert.equal(failed.length, 1);
  assert.equal(failed[0].sessionId, 'A');
  assert.equal(await q.claim(600), null);
});

test('retry re-queues at the front until tries run out', { skip: !redis }, async () => {
  const q = new JobQueue(redis!, { prefix, maxTries: 2 });
  await q.enqueue(job('A', 1), 0);
  await q.enqueue(job('A', 2), 0);
  const c1 = await q.claim(0);
  assert.ok(c1?.kind === 'job');
  assert.equal(await q.retry(c1.job.id), 'requeued');
  const c2 = await q.claim(0);
  assert.ok(c2?.kind === 'job' && c2.job.id === c1.job.id, 'retried job goes first');
  assert.equal(await q.retry(c2.job.id), 'failed');
});

test('a job whose audio expired before being claimed is reported as expired, not lost', { skip: !redis }, async () => {
  const q = new JobQueue(redis!, { prefix, ttlMs: 30 });
  await q.enqueue(job('A'), 0);
  await sleep(80);
  const c = await q.claim(0);
  assert.equal(c?.kind, 'expired');
  assert.equal(c?.job.sessionId, 'A');
  assert.equal(await q.claim(0), null);
});

test('stats report depth and the oldest waiting job per session', { skip: !redis }, async () => {
  const q = new JobQueue(redis!, { prefix });
  await q.enqueue(job('A'), 1000);
  await q.enqueue(job('A'), 3000);
  await q.enqueue(job('B'), 4000);
  const s = await q.stats(10_000);
  assert.equal(s.depth, 3);
  assert.equal(s.oldestMs, 9000);
  assert.equal(s.perSession.get('A'), 9000);
  assert.equal(s.perSession.get('B'), 6000);
});
