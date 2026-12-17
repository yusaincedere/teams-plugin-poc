// notes-worker: claims utterances from the fair queue, sends them to a Whisper engine,
// filters the result, and keeps the words in memory for the summary. Audio is dropped after each job.
// Run several per GPU (or raise WORKER_CONCURRENCY) to keep faster-whisper's batches full.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { Redis } from 'ioredis';
import { openDb, type Repo } from './db.ts';
import { transcribe } from './engine.ts';
import { SAMPLE_RATE } from './notesCore.ts';
import { buildPrompt, cleanTranscript, collapseRepeats, isLikelyHallucination } from './quality.ts';
import { JobQueue, type ClaimedJob, type JobMeta } from './queue.ts';
import { DEFAULT_PREFIX, publish, recordJob } from './runtime.ts';
import { createWords } from './words.ts';

export interface WorkerOptions {
  repo: Repo; redis: Redis; queue: JobQueue; keyPrefix?: string;
  engineUrl: string; model: string; language: string; concurrency?: number; idleMs?: number;
}

export function startWorker({ repo, redis, queue, keyPrefix = DEFAULT_PREFIX, engineUrl, model, language, concurrency = 1, idleMs = 200 }: WorkerOptions) {
  const id = randomUUID();
  const words = createWords(redis, { prefix: keyPrefix });
  let running = true;
  let glossary: { terms: string[]; at: number } = { terms: [], at: 0 };

  const terms = async () => {
    if (Date.now() - glossary.at > 30_000) glossary = { terms: await repo.glossary(), at: Date.now() };
    return glossary.terms;
  };

  async function failed(job: JobMeta) {
    await repo.chunkDone(job.sessionId, true);
    await recordJob(redis, keyPrefix, 'failed');
    await publish(redis, keyPrefix, job.meetingKey, job.sessionId);
  }

  async function process(job: ClaimedJob) {
    const session = await repo.getSession(job.sessionId).catch(() => undefined);
    if (!session) { await queue.ack(job.id); return; } // deleted while queued
    const prompt = buildPrompt({ terms: session.terms, glossary: await terms(), recent: await words.recent(job.sessionId) });
    const bytes = job.audio;
    const pcm = new Int16Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length - (bytes.length % 2)));
    const started = performance.now();
    const result = await transcribe(engineUrl, { pcm, prompt, language, model });
    const latency = performance.now() - started;
    const text = isLikelyHallucination(result) ? '' : collapseRepeats(cleanTranscript(result.text));
    if (text) {
      await words.add(job.sessionId, { speakerKey: job.speakerKey, offsetMs: job.offsetMs, durationMs: job.durationMs, text, rms: job.rms });
      await repo.heard(job.sessionId, text.length);
    }
    await queue.ack(job.id);
    await repo.chunkDone(job.sessionId, false);
    await recordJob(redis, keyPrefix, 'done', latency, (pcm.length / SAMPLE_RATE) * 1000);
    await publish(redis, keyPrefix, job.meetingKey, job.sessionId);
  }

  async function loop() {
    while (running) {
      let claim;
      try { claim = await queue.claim(); } catch (error) { console.error('claim failed:', (error as Error).message); await sleep(1000); continue; }
      if (!claim) { await sleep(idleMs); continue; }
      if (claim.kind === 'expired') { await failed(claim.job).catch(() => undefined); continue; }
      try {
        await process(claim.job);
      } catch (error) {
        console.error('Transcription failed:', (error as Error).message);
        const state = await queue.retry(claim.job.id).catch(() => 'failed' as const);
        if (state === 'failed') await failed(claim.job).catch(() => undefined);
      }
    }
  }

  const beat = () => redis.set(`${keyPrefix}worker:${id}`, JSON.stringify({ model, engineUrl, at: Date.now() }), 'EX', 15);
  void beat();
  const heartbeat = setInterval(() => { void beat().catch(() => undefined); }, 5_000);
  const reclaim = setInterval(() => {
    void queue.reclaimExpired().then((jobs) => Promise.all(jobs.map(failed))).catch(() => undefined);
  }, 10_000);
  const loops = Array.from({ length: concurrency }, () => loop());

  return {
    id,
    async stop() {
      running = false;
      clearInterval(heartbeat);
      clearInterval(reclaim);
      await Promise.allSettled(loops);
      await redis.del(`${keyPrefix}worker:${id}`).catch(() => undefined);
    },
  };
}

if (import.meta.main) {
  const env = (name: string, fallback?: string) => {
    const value = process.env[name] ?? fallback;
    if (value === undefined) throw new Error(`Set ${name}.`);
    return value;
  };
  const redis = new Redis(env('REDIS_URL'));
  const repo = await openDb(env('DATABASE_URL'));
  const worker = startWorker({
    repo, redis, queue: new JobQueue(redis), engineUrl: env('ENGINE_URL', 'http://127.0.0.1:8178'), model: env('ENGINE_MODEL', 'large-v3'),
    language: env('NOTES_LANGUAGE', 'tr'), concurrency: Number(env('WORKER_CONCURRENCY', '1')),
  });
  console.log(`notes-worker ${worker.id} → ${env('ENGINE_URL', 'http://127.0.0.1:8178')} (${env('ENGINE_MODEL', 'large-v3')})`);
  const shutdown = async () => { await worker.stop(); redis.disconnect(); await repo.close(); process.exit(0); };
  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
}
