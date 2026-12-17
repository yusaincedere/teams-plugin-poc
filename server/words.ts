// What was said, for as long as it takes to write the summary. It lives in Redis only, which must run without
// persistence, so it never reaches a disk. Deleted once the summary is written, and otherwise when it expires.
import type { Redis } from 'ioredis';
import { findDuplicate, type SegmentLike } from './dedup.ts';
import { DEFAULT_PREFIX } from './runtime.ts';

export type Said = Omit<SegmentLike, 'id'>;
const DAY_MS = 86_400_000;

export function createWords(redis: Redis, { prefix = DEFAULT_PREFIX, ttlMs = DAY_MS }: { prefix?: string; ttlMs?: number } = {}) {
  const key = (sessionId: string) => `${prefix}words:${sessionId}`;
  /** In the order they were said. When two microphones heard the same sentence, only the louder copy. */
  async function read(sessionId: string, last = 0) {
    const kept: Said[] = [];
    for (const row of await redis.lrange(key(sessionId), -last, -1)) {
      const said = JSON.parse(row) as Said;
      const dup = findDuplicate(said, kept);
      if (!dup) kept.push(said);
      else if (dup.keep === 'candidate') kept[kept.indexOf(dup.existing)] = said;
    }
    return kept.sort((a, b) => a.offsetMs - b.offsetMs).map((s) => s.text);
  }
  return {
    async add(sessionId: string, { speakerKey, offsetMs, durationMs, text, rms }: Said) {
      await redis.multi().rpush(key(sessionId), JSON.stringify({ speakerKey, offsetMs, durationMs, text, rms })).pexpire(key(sessionId), ttlMs).exec();
    },
    text: async (sessionId: string) => (await read(sessionId)).join('\n'),
    /** The last words, so the speech engine knows what the meeting is about. */
    recent: async (sessionId: string, chars = 200) => (await read(sessionId, 12)).join(' ').slice(-chars),
    held: async (sessionId: string) => Boolean(await redis.exists(key(sessionId))),
    forget: async (sessionId: string) => { await redis.del(key(sessionId)); },
  };
}
export type Words = ReturnType<typeof createWords>;
