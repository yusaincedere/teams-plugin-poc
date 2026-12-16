// Fair job queue in Redis. Each session has its own list of utterance jobs; a ring of
// sessions with waiting work decides whose turn is next, so one busy meeting cannot
// starve the others. Audio lives in a separate key with a time-to-live and is deleted
// on ack. Run Redis without persistence so audio never reaches disk.
import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';

export interface JobMeta {
  sessionId: string; meetingKey: string; speakerKey: string; speaker: string;
  offsetMs: number; durationMs: number; rms: number;
}
export interface NewJob extends JobMeta { audio: Buffer }
export interface ClaimedJob extends NewJob { id: string; tries: number; enqueuedAt: number }
export type Claim = { kind: 'job'; job: ClaimedJob } | { kind: 'expired'; job: JobMeta & { id: string } };
export interface QueueStats { depth: number; oldestMs: number; perSession: Map<string, number> }

export interface QueueOptions { prefix?: string; visibilityMs?: number; maxTries?: number; ttlMs?: number }

// KEYS: ring, ringset. ARGV: prefix, id, sid, meta, audio, ttl, now
const ENQUEUE = `
local jkey = ARGV[1]..'job:'..ARGV[2]
redis.call('HSET', jkey, 'meta', ARGV[4], 'sid', ARGV[3], 'tries', 0, 'enq', ARGV[7])
redis.call('SET', ARGV[1]..'audio:'..ARGV[2], ARGV[5], 'PX', ARGV[6])
redis.call('RPUSH', ARGV[1]..'s:'..ARGV[3], ARGV[2])
if redis.call('SADD', KEYS[2], ARGV[3]) == 1 then redis.call('RPUSH', KEYS[1], ARGV[3]) end
return 1`;

// KEYS: ring, ringset, inflight, inflightmeta. ARGV: prefix, now, visibility
const CLAIM = `
local n = redis.call('LLEN', KEYS[1])
for i = 1, n do
  local sid = redis.call('LPOP', KEYS[1])
  if not sid then return nil end
  local qkey = ARGV[1]..'s:'..sid
  local id = redis.call('LPOP', qkey)
  if redis.call('LLEN', qkey) > 0 then redis.call('RPUSH', KEYS[1], sid) else redis.call('SREM', KEYS[2], sid) end
  if id then
    local jkey = ARGV[1]..'job:'..id
    local meta = redis.call('HGET', jkey, 'meta')
    if meta then
      local audio = redis.call('GET', ARGV[1]..'audio:'..id)
      if not audio then
        redis.call('DEL', jkey)
        return {'expired', id, meta}
      end
      local tries = redis.call('HINCRBY', jkey, 'tries', 1)
      redis.call('ZADD', KEYS[3], tonumber(ARGV[2]) + tonumber(ARGV[3]), id)
      redis.call('HSET', KEYS[4], id, meta)
      return {'job', id, meta, audio, tostring(tries), redis.call('HGET', jkey, 'enq')}
    end
  end
end
return nil`;

// KEYS: ring, ringset, inflight, inflightmeta. ARGV: prefix, id, maxTries
const REQUEUE = `
local jkey = ARGV[1]..'job:'..ARGV[2]
local meta = redis.call('HGET', KEYS[4], ARGV[2]) or redis.call('HGET', jkey, 'meta')
redis.call('ZREM', KEYS[3], ARGV[2])
redis.call('HDEL', KEYS[4], ARGV[2])
local tries = tonumber(redis.call('HGET', jkey, 'tries') or '0')
local hasAudio = redis.call('EXISTS', ARGV[1]..'audio:'..ARGV[2]) == 1
if tries >= tonumber(ARGV[3]) or not hasAudio or redis.call('EXISTS', jkey) == 0 then
  redis.call('DEL', jkey, ARGV[1]..'audio:'..ARGV[2])
  return {'failed', meta or ''}
end
local sid = redis.call('HGET', jkey, 'sid')
redis.call('LPUSH', ARGV[1]..'s:'..sid, ARGV[2])
if redis.call('SADD', KEYS[2], sid) == 1 then redis.call('LPUSH', KEYS[1], sid) end
return {'requeued', meta}`;

type Scripted = Redis & {
  notesEnqueue(...args: Array<string | Buffer | number>): Promise<number>;
  notesClaimBuffer(...args: Array<string | number>): Promise<Buffer[] | null>;
  notesRequeue(...args: Array<string | number>): Promise<string[]>;
};

export class JobQueue {
  readonly prefix: string;
  private redis: Scripted;
  private visibilityMs: number;
  private maxTries: number;
  private ttlMs: number;
  private keys: string[];

  constructor(redis: Redis, { prefix = 'notes:q:', visibilityMs = 120_000, maxTries = 2, ttlMs = 600_000 }: QueueOptions = {}) {
    this.prefix = prefix;
    this.visibilityMs = visibilityMs;
    this.maxTries = maxTries;
    this.ttlMs = ttlMs;
    this.keys = [`${prefix}ring`, `${prefix}ringset`, `${prefix}inflight`, `${prefix}inflightmeta`];
    if (!('notesClaim' in redis)) {
      redis.defineCommand('notesEnqueue', { numberOfKeys: 2, lua: ENQUEUE });
      redis.defineCommand('notesClaim', { numberOfKeys: 4, lua: CLAIM });
      redis.defineCommand('notesRequeue', { numberOfKeys: 4, lua: REQUEUE });
    }
    this.redis = redis as Scripted;
  }

  async enqueue(job: NewJob, now = Date.now()) {
    const id = randomUUID();
    const { audio, ...meta } = job;
    await this.redis.notesEnqueue(this.keys[0], this.keys[1], this.prefix, id, job.sessionId, JSON.stringify(meta), audio, this.ttlMs, now);
    return id;
  }

  async claim(now = Date.now()): Promise<Claim | null> {
    const r = await this.redis.notesClaimBuffer(...this.keys, this.prefix, now, this.visibilityMs);
    if (!r) return null;
    const id = r[1].toString();
    const meta = JSON.parse(r[2].toString()) as JobMeta;
    if (r[0].toString() === 'expired') return { kind: 'expired', job: { ...meta, id } };
    return { kind: 'job', job: { ...meta, id, audio: r[3], tries: Number(r[4].toString()), enqueuedAt: Number(r[5].toString()) } };
  }

  async ack(id: string) {
    await this.redis.multi()
      .zrem(this.keys[2], id).hdel(this.keys[3], id)
      .del(`${this.prefix}job:${id}`, `${this.prefix}audio:${id}`)
      .exec();
  }

  /** Puts a failed job back at the front of its session, or reports it failed once tries run out. */
  async retry(id: string): Promise<'requeued' | 'failed'> {
    const [state] = await this.redis.notesRequeue(...this.keys, this.prefix, id, this.maxTries);
    return state as 'requeued' | 'failed';
  }

  /** Re-queues jobs whose worker stopped answering; returns the ones that ran out of tries. */
  async reclaimExpired(now = Date.now()) {
    const ids = await this.redis.zrangebyscore(this.keys[2], '-inf', now);
    const failed: Array<JobMeta & { id: string }> = [];
    for (const id of ids) {
      const [state, meta] = await this.redis.notesRequeue(...this.keys, this.prefix, id, this.maxTries);
      if (state === 'failed' && meta) failed.push({ ...(JSON.parse(meta) as JobMeta), id });
    }
    return failed;
  }

  async stats(now = Date.now()): Promise<QueueStats> {
    const sessions = await this.redis.smembers(this.keys[1]);
    const perSession = new Map<string, number>();
    let depth = 0;
    let oldestMs = 0;
    for (const sid of sessions) {
      const list = `${this.prefix}s:${sid}`;
      const [len, head] = await Promise.all([this.redis.llen(list), this.redis.lindex(list, 0)]);
      depth += len;
      const enq = head ? Number(await this.redis.hget(`${this.prefix}job:${head}`, 'enq')) : NaN;
      if (Number.isFinite(enq)) {
        perSession.set(sid, now - enq);
        oldestMs = Math.max(oldestMs, now - enq);
      }
    }
    return { depth, oldestMs, perSession };
  }
}
