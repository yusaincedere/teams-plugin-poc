// Redis key names and small helpers shared by notes-api and notes-worker.
import type { Redis } from 'ioredis';

export const DEFAULT_PREFIX = 'notes:';
export const channel = (prefix: string, meetingKey: string) => `${prefix}meeting:${meetingKey}`;

export interface MeetingEvent { type: 'session'; sessionId: string }

export async function publish(redis: Redis, prefix: string, meetingKey: string, sessionId: string) {
  const event: MeetingEvent = { type: 'session', sessionId };
  await redis.publish(channel(prefix, meetingKey), JSON.stringify(event));
}

export const LATENCY_BUCKETS_MS = [500, 1000, 2000, 5000, 10_000, 30_000];

export async function recordJob(redis: Redis, prefix: string, outcome: 'done' | 'failed', latencyMs?: number, audioMs?: number) {
  const m = redis.multi().hincrby(`${prefix}metrics`, `jobs_${outcome}`, 1);
  if (latencyMs !== undefined && audioMs !== undefined) {
    m.hincrby(`${prefix}metrics`, 'transcribe_ms_sum', Math.round(latencyMs)).hincrby(`${prefix}metrics`, 'audio_ms_sum', Math.round(audioMs));
    for (const le of LATENCY_BUCKETS_MS) if (latencyMs <= le) m.hincrby(`${prefix}metrics`, `latency_le_${le}`, 1);
  }
  await m.exec();
}

export function renderMetrics(counters: Record<string, string>, queue: { depth: number; oldestMs: number }, workers: number) {
  const n = (k: string) => Number(counters[k] ?? 0);
  const done = n('jobs_done');
  const lines = [
    '# HELP notes_jobs_done_total Utterances transcribed.', '# TYPE notes_jobs_done_total counter', `notes_jobs_done_total ${done}`,
    '# HELP notes_jobs_failed_total Utterances that could not be transcribed.', '# TYPE notes_jobs_failed_total counter', `notes_jobs_failed_total ${n('jobs_failed')}`,
    '# HELP notes_queue_depth Utterances waiting for a worker.', '# TYPE notes_queue_depth gauge', `notes_queue_depth ${queue.depth}`,
    '# HELP notes_queue_oldest_seconds Age of the oldest waiting utterance.', '# TYPE notes_queue_oldest_seconds gauge', `notes_queue_oldest_seconds ${(queue.oldestMs / 1000).toFixed(3)}`,
    '# HELP notes_workers Workers with a fresh heartbeat.', '# TYPE notes_workers gauge', `notes_workers ${workers}`,
    '# HELP notes_realtime_factor Transcription time divided by audio time (lower is faster).', '# TYPE notes_realtime_factor gauge',
    `notes_realtime_factor ${n('audio_ms_sum') ? (n('transcribe_ms_sum') / n('audio_ms_sum')).toFixed(4) : 0}`,
    '# HELP notes_transcribe_seconds Engine time per utterance.', '# TYPE notes_transcribe_seconds histogram',
    ...LATENCY_BUCKETS_MS.map((le) => `notes_transcribe_seconds_bucket{le="${le / 1000}"} ${n(`latency_le_${le}`)}`),
    `notes_transcribe_seconds_bucket{le="+Inf"} ${done}`,
    `notes_transcribe_seconds_sum ${(n('transcribe_ms_sum') / 1000).toFixed(3)}`,
    `notes_transcribe_seconds_count ${done}`,
  ];
  return `${lines.join('\n')}\n`;
}

export async function countWorkers(redis: Redis, prefix: string) {
  let cursor = '0';
  let count = 0;
  do {
    const [next, keys] = await redis.scan(cursor, 'MATCH', `${prefix}worker:*`, 'COUNT', 200);
    cursor = next;
    count += keys.length;
  } while (cursor !== '0');
  return count;
}
