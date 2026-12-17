// notes-api: HTTP API for the Teams tab. Stateless apart from short caches, so any number
// of instances can run behind a load balancer. State lives in Postgres; audio jobs and
// live events go through Redis.
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Redis } from 'ioredis';
import { createAuth, type Authenticate, type Identity } from './auth.ts';
import { openDb, type Repo } from './db.ts';
import {
  checkUtterance, clean, controlSession, joinSession, leaveSession, MAX_UTTERANCE_SECONDS, meetingSentenceOffset, newSession, NotesError, rms, SAMPLE_RATE,
  utteranceOffsetMs, type Session,
} from './notesCore.ts';
import { JobQueue, type QueueStats } from './queue.ts';
import { searchTerms } from './search.ts';
import { claudeWriter } from './claude.ts';
import { createStreams, type Decode, type Streams } from './streams.ts';
import { draftFile } from './mail.ts';
import { summaryPdf } from './pdf.ts';
import { startSummarizer } from './summarizer.ts';
import { createWords } from './words.ts';
import { MIN_SUMMARY_CHARS } from './summaryCore.ts';
import { others, parseReport, VOICE_WINDOW_MS, type StoredVoice } from './voices.ts';
import type { Vad } from './vad.ts';
import { channel, countWorkers, DEFAULT_PREFIX, publish, renderMetrics } from './runtime.ts';

/** Utterances quieter than this are silence (only reachable without the tab's speech detector). */
const SILENCE_RMS = 0.003;
/** Open panels check in every 15 seconds, or once a minute while Teams is hidden. */
const ABANDONED_MS = 120_000;
/** Panels wait a moment before sending a sentence (see micMap.ts) and say how long; more than this is not believed. */
const MAX_WAIT_MS = 30_000;

export interface ApiOptions {
  repo: Repo; redis: Redis; sub: Redis; queue: JobQueue; auth: Authenticate;
  keyPrefix?: string; model: string; language: string; retentionDays?: number; metricsToken?: string;
  /** Dev sign-in is on: the Teams tab may identify users from the Teams context instead of SSO. */
  testSignIn?: boolean;
  /** Set when finished recordings get a summary (see summarizer.ts). */
  summaries?: { model: string; capUsd: number };
  /** How long a recording goes on without anyone who accepted having the panel open. */
  abandonedMs?: number;
  /** Set when a recording can be written from the meeting's own sound, which Teams streams to `url` (see streams.ts). */
  teamsSound?: { url: string; tls?: { cert: string; key: string }; decode?: Decode; detect?: () => Promise<Vad> };
}

function send(res: ServerResponse, status: number, body?: unknown, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store' });
  res.end(body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : String(body));
}

async function readBody(req: IncomingMessage, limit: number) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new NotesError(413, 'Body too large.');
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}
const readJson = async (req: IncomingMessage) => {
  try { return JSON.parse((await readBody(req, 64_000)).toString('utf8') || '{}') as Record<string, unknown>; } catch (e) {
    if (e instanceof NotesError) throw e;
    throw new NotesError(400, 'Invalid JSON.');
  }
};

export function createNotesServer({ repo, redis, sub, queue, auth, keyPrefix = DEFAULT_PREFIX, model, language, retentionDays = 90, metricsToken, testSignIn = false, summaries, abandonedMs = ABANDONED_MS, teamsSound }: ApiOptions) {
  const words = createWords(redis, { prefix: keyPrefix });
  // Queue stats and worker count are read at most once a second per instance.
  let stats: { at: number; queue: QueueStats; workers: number } | undefined;
  async function freshStats() {
    if (!stats || Date.now() - stats.at > 1000) stats = { at: Date.now(), queue: await queue.stats(), workers: await countWorkers(redis, keyPrefix) };
    return stats;
  }

  /** There is something to write a (missing or failed) summary from. */
  const canSummarize = async (s: Session) => (s.heardChars >= MIN_SUMMARY_CHARS && await words.held(s.id)) || Boolean(await repo.oldSummary(s.id));

  // Hashed user keys stay on the server; each caller only learns its own role.
  async function view(session: Session, me: Identity, whole: boolean) {
    const { queue: q } = await freshStats();
    return {
      ...session, starterKey: undefined,
      teamsSound: !session.teamsSound ? 'off' : streams?.live(session.id) ? 'live' : 'waiting',
      youStarted: session.starterKey === me.userKey,
      youJoined: session.participants.some((p) => p.userKey === me.userKey && !p.leftAt),
      participants: session.participants.map(({ name, consentedAt, leftAt }) => ({ name, consentedAt, leftAt })),
      lagMs: q.perSession.get(session.id) ?? 0,
      ...(whole ? {
        canSummarize: await canSummarize(session),
        summary: await repo.summary(session.id),
        emails: await repo.attendeeEmails(session.id, me.userKey),
      } : {}),
    };
  }

  // Live events: one Redis subscription per instance, fanned out to open SSE connections.
  const listeners = new Map<string, Set<ServerResponse>>();
  void sub.psubscribe(`${keyPrefix}meeting:*`);
  sub.on('pmessage', (_pattern, ch, message) => {
    const meetingKey = ch.slice(`${keyPrefix}meeting:`.length);
    for (const res of listeners.get(meetingKey) ?? []) res.write(`data: ${message}\n\n`);
  });
  const changed = (s: Session) => publish(redis, keyPrefix, s.meetingKey, s.id).catch(() => undefined);

  /** Per recording: sentences from Teams' sound that are still being queued. */
  const writing = new Map<string, Promise<void>>();
  const streams: Streams | undefined = teamsSound && createStreams({
    redis, keyPrefix, ...teamsSound,
    wanted: async (id) => {
      const s = await repo.getSession(id).catch((e: unknown) => { if (e instanceof NotesError) return undefined; throw e; });
      return { wanted: Boolean(s?.teamsSound) && s?.status !== 'done', paused: s?.status === 'paused', endedAt: s?.endedAt ? Date.parse(s.endedAt) : undefined };
    },
    onSentence: (id, pcm, endedAt) => {
      // One after another, so a sentence can't overtake the one said before it.
      const done = (writing.get(id) ?? Promise.resolve()).then(() => writeDown(id, pcm, endedAt)).catch((error: Error) => console.error('A sentence was lost:', error.message))
        .finally(() => { if (writing.get(id) === done) writing.delete(id); });
      writing.set(id, done);
    },
    onChange: (id) => { void repo.getSession(id).then(changed).catch(() => undefined); },
  });

  /** Queues something said in the meeting. Nobody knows who said it, so it has no name. */
  async function writeDown(id: string, pcm: Int16Array, endedAt: number) {
    const session = await repo.getSession(id);
    const durationMs = Math.round((pcm.length / SAMPLE_RATE) * 1000);
    const offsetMs = meetingSentenceOffset(session, endedAt, durationMs, new Date());
    if (offsetMs === undefined) return;
    await repo.addPending(id);
    try {
      await queue.enqueue({ sessionId: id, meetingKey: session.meetingKey, speakerKey: 'meeting', offsetMs, durationMs, rms: rms(pcm), audio: Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength) });
    } catch (error) {
      await repo.chunkDone(id, true);
      throw error;
    }
  }

  const announce = (keys: string[]) => Promise.all(keys.map((k) => redis.publish(channel(keyPrefix, k), JSON.stringify({ type: 'session', sessionId: '' }))));
  const settle = setInterval(() => {
    void repo.settleDue({ summaries: Boolean(summaries) }).then(async (ended) => {
      // Where no summary will be written, nobody needs the words any more.
      await Promise.all(ended.filter((s) => !s.summarizing).map((s) => words.forget(s.id)));
      await announce(ended.map((s) => s.meetingKey));
    }).catch(() => undefined);
  }, 1000);
  // While the server was down nobody could check in, so it first gives open panels time to do so.
  const upSince = Date.now();
  const abandoned = setInterval(() => {
    if (Date.now() - upSince >= abandonedMs) void repo.closeAbandoned(abandonedMs).then(announce).catch(() => undefined);
  }, Math.min(10_000, abandonedMs / 4));
  const sweep = setInterval(() => { void repo.sweep(retentionDays).catch(() => undefined); }, 3_600_000);
  const ping = setInterval(() => { for (const set of listeners.values()) for (const res of set) res.write(': ping\n\n'); }, 20_000);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const parts = url.pathname.split('/').filter(Boolean);
    try {
      if (url.pathname === '/metrics' && req.method === 'GET') {
        if (metricsToken && req.headers.authorization !== `Bearer ${metricsToken}`) throw new NotesError(401, 'Metrics token required.');
        const s = await freshStats();
        return send(res, 200, renderMetrics(await redis.hgetall(`${keyPrefix}metrics`), s.queue, s.workers), 'text/plain; version=0.0.4');
      }
      if (parts[0] !== 'api') throw new NotesError(404, 'Not found.');
      if (parts[1] === 'health') {
        const [db, rd] = await Promise.all([repo.pool.query('SELECT 1').then(() => 'ok', () => 'down'), redis.ping().then(() => 'ok', () => 'down')]);
        const s = rd === 'ok' ? await freshStats().catch(() => undefined) : undefined;
        return send(res, db === 'ok' && rd === 'ok' ? 200 : 503, { db, redis: rd, workers: s?.workers ?? 0, queueDepth: s?.queue.depth ?? 0, oldestMs: s?.queue.oldestMs ?? 0, model, language, testSignIn });
      }

      const me = await auth(req);
      if (parts[1] === 'me') {
        const budget = summaries && (me.admin || testSignIn) ? { summaryBudget: { ...summaries, spentUsd: await repo.summarySpend() } } : {};
        return send(res, 200, { name: me.name, admin: me.admin, summaries: Boolean(summaries), teamsSound: Boolean(streams), ...budget });
      }

      if (parts[1] === 'glossary') {
        if (req.method === 'GET') return send(res, 200, { terms: await repo.glossary() });
        if (req.method === 'PUT') {
          if (!me.admin) throw new NotesError(403, 'Only admins can change the glossary.');
          const body = await readJson(req);
          const terms = await repo.setGlossary(Array.isArray(body.terms) ? body.terms : [], me.userKey);
          await repo.audit({ userKey: me.userKey, action: 'glossary', detail: { count: terms.length } });
          return send(res, 200, { terms });
        }
      }

      if (parts[1] === 'events' && req.method === 'GET') {
        const meetingKey = url.searchParams.get('meeting') ?? '';
        if (!/^[\w-]{8,128}$/.test(meetingKey)) throw new NotesError(400, 'Invalid meeting.');
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(': connected\n\n');
        const set = listeners.get(meetingKey) ?? new Set();
        set.add(res);
        listeners.set(meetingKey, set);
        req.on('close', () => { set.delete(res); if (!set.size) listeners.delete(meetingKey); });
        return;
      }

      if (parts[1] === 'library' && req.method === 'GET') {
        const before = url.searchParams.get('before') ?? undefined;
        if (before && Number.isNaN(Date.parse(before))) throw new NotesError(400, 'Invalid date.');
        const list = await repo.library({ userKey: me.userKey, meetingKey: url.searchParams.get('meeting') ?? undefined, terms: searchTerms(url.searchParams.get('q') ?? ''), before });
        return send(res, 200, await Promise.all(list.map(async ({ session, ...rest }) => ({ ...(await view(session, me, false)), ...rest }))));
      }

      if (parts[1] !== 'sessions') throw new NotesError(404, 'Not found.');
      const id = parts[2];
      const action = parts[3];
      const now = () => new Date();

      if (!id && req.method === 'GET') {
        const list = await repo.listForMeeting(url.searchParams.get('meeting') ?? '');
        return send(res, 200, await Promise.all(list.map((s) => view(s, me, false))));
      }
      if (!id && req.method === 'POST') {
        const body = await readJson(req);
        const session = await repo.createSession(newSession({ ...body, teamsSound: body.teamsSound === true && Boolean(streams), userKey: me.userKey, name: me.name }, now(), randomUUID()));
        await repo.attend(session.id, me.userKey, now(), me.email);
        await repo.audit({ userKey: me.userKey, action: 'start', sessionId: session.id, meetingKey: session.meetingKey });
        void changed(session);
        return send(res, 201, await view(session, me, true));
      }
      if (id && !action && req.method === 'GET') return send(res, 200, await view(await repo.getSession(id), me, true));
      if (id && !action && req.method === 'PATCH') {
        const title = clean((await readJson(req)).title, 120);
        if (!title) throw new NotesError(400, 'A title is required.');
        const session = await repo.getSession(id);
        if (session.starterKey !== me.userKey) throw new NotesError(403, 'Only the person who started documenting can rename it.');
        await repo.rename(id, title);
        await repo.audit({ userKey: me.userKey, action: 'rename', sessionId: id, meetingKey: session.meetingKey });
        void changed(session);
        return send(res, 200, await view({ ...session, title }, me, true));
      }
      if (id && !action && req.method === 'DELETE') {
        const session = await repo.getSession(id);
        if (session.starterKey !== me.userKey) throw new NotesError(403, 'Only the person who started documenting can delete it.');
        if (session.status !== 'done') throw new NotesError(409, 'Stop the session before deleting it.');
        await repo.remove(id);
        await words.forget(id);
        await repo.audit({ userKey: me.userKey, action: 'delete', sessionId: id, meetingKey: session.meetingKey });
        void changed(session);
        return send(res, 204);
      }
      if (action === 'participants' && req.method === 'POST') {
        const body = await readJson(req);
        const { session } = await repo.withSession(id, (s) => joinSession(s, { consent: body.consent, userKey: me.userKey, name: me.name }, now()));
        await repo.attend(id, me.userKey, now(), me.email);
        await repo.audit({ userKey: me.userKey, action: 'join', sessionId: id, meetingKey: session.meetingKey });
        void changed(session);
        return send(res, 200, await view(session, me, true));
      }
      // Where Teams should send the meeting's sound. Only the starter's panel asks Teams for it.
      if (action === 'stream' && req.method === 'POST') {
        const session = await repo.getSession(id);
        if (session.starterKey !== me.userKey) throw new NotesError(403, 'Only the person who started documenting can do this.');
        if (!streams || !session.teamsSound) throw new NotesError(409, "This recording doesn't use the meeting's sound.");
        if (session.status !== 'recording' && session.status !== 'paused') throw new NotesError(409, 'Session has ended.');
        await repo.audit({ userKey: me.userKey, action: 'stream', sessionId: id, meetingKey: session.meetingKey });
        return send(res, 200, await streams.credentials(id));
      }
      if (action === 'attendance' && req.method === 'POST') {
        const session = await repo.getSession(id);
        if (session.status !== 'recording' && session.status !== 'paused') throw new NotesError(409, 'Session has ended.');
        await repo.attend(id, me.userKey, now(), me.email);
        return send(res, 204);
      }
      if (action === 'leave' && req.method === 'POST') {
        const { session } = await repo.withSession(id, (s) => leaveSession(s, me.userKey, now()));
        await repo.audit({ userKey: me.userKey, action: 'leave', sessionId: id, meetingKey: session.meetingKey });
        void changed(session);
        return send(res, 200, await view(session, me, true));
      }
      if (action === 'control' && req.method === 'POST') {
        const body = await readJson(req);
        const { session } = await repo.withSession(id, (s) => controlSession(s, body.action, me.userKey, now()));
        streams?.setOpen(id, session.status === 'recording');
        await repo.audit({ userKey: me.userKey, action: `control:${String(body.action)}`, sessionId: id, meetingKey: session.meetingKey });
        void changed(session);
        return send(res, 200, await view(session, me, true));
      }
      if (action === 'summary' && req.method === 'POST') {
        const session = await repo.getSession(id);
        if (session.starterKey !== me.userKey) throw new NotesError(403, 'Only the person who started documenting can ask for a summary.');
        if (!summaries) throw new NotesError(409, 'Summaries are switched off.');
        if (session.status !== 'done') throw new NotesError(409, 'Stop the session before summarizing it.');
        if (!await canSummarize(session) || !await repo.requestSummary(id)) throw new NotesError(409, 'There is already a summary, or nothing left to write it from.');
        await repo.audit({ userKey: me.userKey, action: 'summarize', sessionId: id, meetingKey: session.meetingKey });
        void changed(session);
        return send(res, 200, await view(session, me, true));
      }
      if ((action === 'summary.pdf' || action === 'summary.eml') && req.method === 'GET') {
        const session = await repo.getSession(id);
        const content = (await repo.summary(id))?.content;
        if (!content) throw new NotesError(409, 'There is no summary yet.');
        const minutes = Math.round((Date.parse(session.endedAt!) - Date.parse(session.startedAt) - session.pausedMs) / 60_000);
        const pdf = await summaryPdf({ title: session.title, startedAt: session.startedAt, minutes }, content);
        await repo.audit({ userKey: me.userKey, action: 'download', sessionId: id, meetingKey: session.meetingKey });
        const [type, body] = action === 'summary.pdf' ? ['application/pdf', pdf] : ['message/rfc822', draftFile({ to: await repo.attendeeEmails(id, me.userKey) ?? [], title: session.title, pdf })];
        res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
        res.end(body);
        return;
      }
      // The mic map: this person's row in, everyone else's out. Only for people who accepted, and gone a minute after the last report.
      if (action === 'voices' && req.method === 'POST') {
        const body = await readJson(req);
        const session = await repo.getSession(id);
        const joined = session.participants.filter((p) => !p.leftAt);
        if (!joined.some((p) => p.userKey === me.userKey)) throw new NotesError(403, 'No consent recorded for this participant.');
        if (session.status === 'done') throw new NotesError(409, 'Session has ended.');
        const key = `${keyPrefix}voices:${id}`;
        const at = now().getTime();
        await redis.multi().hset(key, me.userKey, JSON.stringify(parseReport(body, at))).pexpire(key, VOICE_WINDOW_MS).exec();
        const rows = await redis.hgetall(key);
        return send(res, 200, { others: others(joined.filter((p) => p.userKey !== me.userKey && rows[p.userKey]).map((p) => ({ name: p.name, voice: JSON.parse(rows[p.userKey]) as StoredVoice })), at) });
      }
      if (action === 'utterances' && req.method === 'POST') {
        const body = await readBody(req, SAMPLE_RATE * 2 * MAX_UTTERANCE_SECONDS + 1024);
        const pcm = new Int16Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.length - (body.length % 2)));
        const at = now();
        const session = await repo.getSession(id);
        const participant = checkUtterance(session, me.userKey, pcm.length, at);
        const level = rms(pcm);
        const waited = Math.min(MAX_WAIT_MS, Math.max(0, Number(url.searchParams.get('waited')) || 0));
        if (level < SILENCE_RMS) return send(res, 202, { queued: false });
        const durationMs = Math.round((pcm.length / SAMPLE_RATE) * 1000);
        await repo.addPending(id);
        try {
          await queue.enqueue({
            sessionId: id, meetingKey: session.meetingKey, speakerKey: participant.userKey,
            offsetMs: utteranceOffsetMs(session, new Date(at.getTime() - waited), durationMs), durationMs, rms: level, audio: Buffer.from(pcm.buffer),
          });
        } catch (error) {
          await repo.chunkDone(id, true);
          throw error;
        }
        return send(res, 202, { queued: true });
      }
      throw new NotesError(404, 'Not found.');
    } catch (error) {
      if (res.headersSent) return;
      if (error instanceof NotesError) return send(res, error.status, { error: error.message });
      console.error(error);
      return send(res, 500, { error: 'Server error.' });
    }
  });
  server.on('close', () => { clearInterval(settle); clearInterval(abandoned); clearInterval(sweep); clearInterval(ping); streams?.close(); });
  return Object.assign(server, { streams });
}

if (import.meta.main) {
  const env = (name: string, fallback?: string) => process.env[name] ?? fallback;
  const required = (name: string) => { const v = env(name); if (!v) throw new Error(`Set ${name}.`); return v; };
  const clientId = env('ENTRA_CLIENT_ID');
  const auth = createAuth({
    tenantId: env('ENTRA_TENANT_ID'),
    audiences: [clientId, env('ENTRA_APP_URI')].filter((v): v is string => Boolean(v)),
    admins: (env('NOTES_ADMINS', '') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    devAuth: env('NOTES_DEV_AUTH') === '1',
    production: env('NODE_ENV') === 'production',
  });
  const redis = new Redis(required('REDIS_URL'));
  const sub = new Redis(required('REDIS_URL'));
  const repo = await openDb(required('DATABASE_URL'));
  const port = Number(env('NOTES_PORT', '5180'));
  const host = env('NOTES_HOST', '127.0.0.1')!;
  // Without a key there are no summaries, and the tab says so.
  const apiKey = env('ANTHROPIC_API_KEY')?.trim();
  const capUsd = Number(env('SUMMARY_MONTHLY_USD', '5'));
  if (!(capUsd >= 0)) throw new Error('SUMMARY_MONTHLY_USD must be a number.');
  const writer = apiKey ? claudeWriter({ apiKey, model: env('SUMMARY_MODEL') || 'claude-sonnet-5-5', baseURL: env('SUMMARY_API_URL') || undefined }) : undefined;
  const summarizer = writer && startSummarizer({ repo, words: createWords(redis), writer, capUsd, onChange: (meetingKey, id) => publish(redis, DEFAULT_PREFIX, meetingKey, id) });
  console.log(writer ? `Summaries: ${writer.model}, at most $${capUsd} a month` : 'Summaries: off (no ANTHROPIC_API_KEY)');
  // Without an address for Teams to stream to, recordings use the microphone alone.
  const streamUrl = env('STREAM_URL')?.trim();
  const [cert, key] = [env('STREAM_TLS_CERT'), env('STREAM_TLS_KEY')];
  const server = createNotesServer({
    repo, redis, sub, queue: new JobQueue(redis), auth, model: env('ENGINE_MODEL', 'large-v3')!, language: env('NOTES_LANGUAGE', 'tr')!,
    retentionDays: Number(env('RETENTION_DAYS', '90')), metricsToken: env('METRICS_TOKEN'), testSignIn: env('NOTES_DEV_AUTH') === '1',
    summaries: writer && { model: writer.model, capUsd }, teamsSound: streamUrl ? { url: streamUrl, tls: cert && key ? { cert, key } : undefined } : undefined,
  });
  if (streamUrl) server.streams!.server.listen(Number(env('STREAM_PORT', '1935')), host, () => console.log('Teams sound: on'));
  server.listen(port, host, () => console.log(`notes-api on http://${host}:${port}${env('NOTES_DEV_AUTH') === '1' ? ' (DEV AUTH)' : ''}`));
  const shutdown = async () => { server.closeAllConnections(); server.close(); await summarizer?.stop(); redis.disconnect(); sub.disconnect(); void repo.close().finally(() => process.exit(0)); };
  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
}
