import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Redis } from 'ioredis';
import { createWords, type Words } from '../../server/words.ts';

const skip = !process.env.REDIS_URL;
const prefix = `words:${process.pid}:`;
let redis: Redis, words: Words;
before(() => { if (skip) return; redis = new Redis(process.env.REDIS_URL!); words = createWords(redis, { prefix, ttlMs: 60_000 }); });
after(async () => { if (skip) return; const keys = await redis.keys(`${prefix}*`); if (keys.length) await redis.del(...keys); redis.disconnect(); });
const said = (speakerKey: string, offsetMs: number, text: string, rms = 0.1) => ({ speakerKey, offsetMs, durationMs: 3000, text, rms });

test('words come back in the order they were said, and expire by themselves', { skip }, async () => {
  await words.add('a', said('one', 8000, 'ikinci'));
  await words.add('a', said('one', 1000, 'birinci'));
  assert.equal(await words.text('a'), 'birinci\nikinci');
  assert.equal(await words.held('a'), true);
  const ttl = await redis.pttl(`${prefix}words:a`);
  assert.ok(ttl > 0 && ttl <= 60_000);
});

test('the same sentence from two microphones is kept once, the louder copy', { skip }, async () => {
  await words.add('b', said('two', 10_000, 'ödeme servisini cumaya kadar taşıyoruz', 0.02));
  await words.add('b', said('one', 10_300, 'ödeme servisini cumaya kadar taşıyoruz.', 0.1));
  await words.add('b', said('two', 10_100, 'ödeme servisini cumaya kadar taşıyoruz', 0.01));
  assert.equal(await words.text('b'), 'ödeme servisini cumaya kadar taşıyoruz.');
});

test('the engine gets the last words as context', { skip }, async () => {
  for (let i = 0; i < 30; i++) await words.add('c', said('one', i * 5000, `cümle ${i}`));
  const recent = await words.recent('c', 20);
  assert.equal(recent.length, 20);
  assert.match(recent, /cümle 29$/);
});

test('forgotten words are gone', { skip }, async () => {
  await words.add('d', said('one', 0, 'gizli'));
  await words.forget('d');
  assert.equal(await words.held('d'), false);
  assert.equal(await words.text('d'), '');
});
