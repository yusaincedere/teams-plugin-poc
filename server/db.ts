// Postgres repository. Session rules live in notesCore.ts; this file loads a session
// under a row lock, applies a rule, and writes it back, so several API instances and
// workers can share one database safely.
import { readdirSync, readFileSync } from 'node:fs';
import pg from 'pg';
import { findDuplicate } from './dedup.ts';
import { ribbon, snippet } from './search.ts';
import { MIN_SUMMARY_CHARS, searchText, type SummaryContent } from './summaryCore.ts';
import { clean, NotesError, STOP_GRACE_MS, type Participant, type Session } from './notesCore.ts';

export interface NewSegment { sessionId: string; speakerKey: string; speaker: string; offsetMs: number; durationMs: number; text: string; rms: number }
export interface Segment { id: number; speakerKey: string; speaker: string; offsetMs: number; durationMs: number; text: string; rms: number }
export interface Summary { status: 'queued' | 'writing' | 'ready' | 'failed'; waiting?: 'budget'; content?: SummaryContent }
export interface AuditEntry { userKey?: string; action: string; sessionId?: string; meetingKey?: string; detail?: unknown }

type Row = Record<string, unknown>;
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : undefined);

function toSession(row: Row, participants: Row[]): Session {
  return {
    id: String(row.id), meetingKey: String(row.meeting_key), title: String(row.title), category: String(row.category), terms: row.terms as string[],
    starterKey: String(row.starter_key), starterName: String(row.starter_name), noticeConfirmedAt: iso(row.notice_confirmed_at)!,
    startedAt: iso(row.started_at)!, endedAt: iso(row.ended_at), status: row.status as Session['status'], pausedMs: Number(row.paused_ms),
    pausedAt: iso(row.paused_at), pendingChunks: Number(row.pending_chunks), failedChunks: Number(row.failed_chunks), teamsSound: row.teams_sound === true,
    participants: participants.map((p): Participant => ({ userKey: String(p.user_key), name: String(p.name), consentedAt: iso(p.consented_at)!, leftAt: iso(p.left_at) })),
  };
}

const toSegment = (r: Row): Segment => ({
  id: Number(r.id), speakerKey: String(r.speaker_key), speaker: String(r.speaker), offsetMs: Number(r.offset_ms), durationMs: Number(r.duration_ms), text: String(r.text), rms: Number(r.rms),
});

/** A server that takes longer than this for one summary has stopped. */
const SUMMARY_TIMEOUT = '15 minutes';
const THIS_MONTH = `at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'`;
const ENOUGH_TEXT = `(SELECT COALESCE(sum(length(text)), 0) FROM segments g WHERE g.session_id = s.id AND NOT g.dropped) >= ${MIN_SUMMARY_CHARS}`;

const pgCode = (error: unknown) => (error as { code?: string }).code;

export async function openDb(url: string) {
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.DB_POOL_SIZE ?? 10) });
  await migrate(pool);
  return createRepo(pool);
}

async function migrate(pool: pg.Pool) {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(727001)'); // one instance migrates at a time
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const dir = new URL('./migrations/', import.meta.url);
    const done = new Set((await client.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name as string));
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await client.query('BEGIN');
      await client.query(readFileSync(new URL(name, dir), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      await client.query('COMMIT');
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.query('SELECT pg_advisory_unlock(727001)').catch(() => undefined);
    client.release();
  }
}

async function tx<T>(pool: pg.Pool, fn: (c: pg.PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function load(c: pg.PoolClient | pg.Pool, id: string, lock = false) {
  try {
    const { rows } = await c.query(`SELECT * FROM sessions WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
    if (!rows[0]) throw new NotesError(404, 'Session not found.');
    const people = await c.query('SELECT * FROM participants WHERE session_id = $1 ORDER BY consented_at, user_key', [id]);
    return toSession(rows[0], people.rows);
  } catch (error) {
    if (pgCode(error) === '22P02') throw new NotesError(404, 'Session not found.'); // not a uuid
    throw error;
  }
}

async function saveParticipants(c: pg.PoolClient, s: Session) {
  for (const p of s.participants) {
    await c.query(
      `INSERT INTO participants (session_id, user_key, name, consented_at, left_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (session_id, user_key) DO UPDATE SET name = EXCLUDED.name, left_at = EXCLUDED.left_at`,
      [s.id, p.userKey, p.name, p.consentedAt, p.leftAt ?? null],
    );
  }
}

export function createRepo(pool: pg.Pool) {
  return {
    pool,
    close: () => pool.end(),

    async createSession(s: Session) {
      try {
        await tx(pool, async (c) => {
          await c.query(
            `INSERT INTO sessions (id, meeting_key, title, category, terms, starter_key, starter_name, notice_confirmed_at, started_at, ended_at, status, paused_ms, paused_at, teams_sound)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
            [s.id, s.meetingKey, s.title, s.category, s.terms, s.starterKey, s.starterName, s.noticeConfirmedAt, s.startedAt, s.endedAt ?? null, s.status, s.pausedMs, s.pausedAt ?? null, s.teamsSound],
          );
          await saveParticipants(c, s);
        });
      } catch (error) {
        if (pgCode(error) === '23505') throw new NotesError(409, 'This meeting is already being documented.');
        throw error;
      }
      return s;
    },

    getSession: (id: string) => load(pool, id),

    /** Loads the session under a row lock, applies a rule, and writes the result back. */
    async withSession<T>(id: string, fn: (s: Session) => T) {
      return tx(pool, async (c) => {
        const s = await load(c, id, true);
        const result = fn(s);
        await c.query('UPDATE sessions SET status = $2, ended_at = $3, paused_ms = $4, paused_at = $5 WHERE id = $1', [s.id, s.status, s.endedAt ?? null, s.pausedMs, s.pausedAt ?? null]);
        await saveParticipants(c, s);
        return { session: s, result };
      });
    },

    async listForMeeting(meetingKey: string) {
      const { rows } = await pool.query(
        `SELECT s.*, (SELECT count(*) FROM segments g WHERE g.session_id = s.id AND NOT g.dropped)::int AS segment_count
         FROM sessions s WHERE meeting_key = $1 ORDER BY started_at DESC LIMIT 50`, [meetingKey]);
      const people = rows.length ? (await pool.query('SELECT * FROM participants WHERE session_id = ANY($1) ORDER BY consented_at, user_key', [rows.map((r) => r.id)])).rows : [];
      return rows.map((r) => ({ ...toSession(r, people.filter((p) => p.session_id === r.id)), segmentCount: Number(r.segment_count) }));
    },

    /**
     * One page of recordings, newest first: a meeting's, or every one this person attended, whether or not they were recorded.
     * Every search word must appear in the title, the summary or the text.
     */
    async library({ userKey, meetingKey, terms = [], before, limit = 50 }: { userKey: string; meetingKey?: string; terms?: string[]; before?: string; limit?: number }) {
      const { rows } = await pool.query(
        `SELECT s.* FROM sessions s
         WHERE ${meetingKey ? 's.meeting_key = $1' : 's.id IN (SELECT session_id FROM participants WHERE user_key = $1 UNION SELECT session_id FROM attendees WHERE user_key = $1)'}
           AND ($3::timestamptz IS NULL OR s.started_at < $3)
           AND NOT EXISTS (SELECT 1 FROM unnest($2::text[]) term WHERE strpos(tr_fold(s.title), term) = 0
             AND NOT EXISTS (SELECT 1 FROM summaries m WHERE m.session_id = s.id AND strpos(tr_fold(m.search_text), term) > 0)
             AND NOT EXISTS (SELECT 1 FROM segments g WHERE g.session_id = s.id AND NOT g.dropped AND strpos(tr_fold(g.text), term) > 0))
         ORDER BY s.started_at DESC LIMIT $4`, [meetingKey ?? userKey, terms, before ?? null, limit]);
      const ids = rows.map((r) => r.id as string);
      if (!ids.length) return [];
      const [people, spoken, texts, summaries] = await Promise.all([
        pool.query('SELECT * FROM participants WHERE session_id = ANY($1) ORDER BY consented_at, user_key', [ids]),
        pool.query('SELECT session_id, speaker, offset_ms, duration_ms FROM segments WHERE session_id = ANY($1) AND NOT dropped ORDER BY offset_ms, id', [ids]),
        // The best matching lines first, or simply the opening lines.
        pool.query(
          `SELECT * FROM (SELECT session_id, text, hits, row_number() OVER (PARTITION BY session_id ORDER BY hits DESC, offset_ms, id) AS n
             FROM (SELECT g.*, (SELECT count(*) FROM unnest($2::text[]) term WHERE strpos(tr_fold(g.text), term) > 0)::int AS hits
                   FROM segments g WHERE session_id = ANY($1) AND NOT dropped) g) ranked
           WHERE n <= 4 ORDER BY session_id, n`, [ids, terms]),
        pool.query(
          `SELECT session_id, content->>'overview' AS overview, search_text, EXISTS (SELECT 1 FROM unnest($2::text[]) term WHERE strpos(tr_fold(search_text), term) > 0) AS hit
           FROM summaries WHERE session_id = ANY($1) AND status = 'ready'`, [ids, terms]),
      ]);
      return rows.map((r) => {
        const session = toSession(r, people.rows.filter((p) => p.session_id === r.id));
        const speakers = session.teamsSound ? [] : [...new Set(session.participants.map((p) => p.name))];
        const segments = spoken.rows.filter((g) => g.session_id === r.id).map((g) => {
          if (!speakers.includes(g.speaker as string)) speakers.push(g.speaker as string);
          return { speaker: speakers.indexOf(g.speaker as string), offsetMs: Number(g.offset_ms), durationMs: Number(g.duration_ms) };
        });
        const lines = texts.rows.filter((t) => t.session_id === r.id);
        const summary = summaries.rows.find((m) => m.session_id === r.id);
        const spokenText = lines[0]?.hits ? lines[0].text as string : lines.map((t) => t.text as string).join(' ');
        const length = session.endedAt ? Date.parse(session.endedAt) - Date.parse(session.startedAt) - session.pausedMs : 0;
        return {
          session, speakers,
          // The summary, unless the search only matched what was said.
          preview: snippet(summary && (summary.hit || !lines[0]?.hits) ? (summary.hit ? summary.search_text : summary.overview) as string : spokenText, terms),
          ribbon: ribbon(segments, Math.max(length, ...segments.map((g) => g.offsetMs + g.durationMs)), 48),
        };
      });
    },

    /** This person has the panel open right now. */
    async attend(id: string, userKey: string, at = new Date(), email?: string) {
      await pool.query(
        `INSERT INTO attendees (session_id, user_key, seen_at, email) VALUES ($1, $2, $3, $4)
         ON CONFLICT (session_id, user_key) DO UPDATE SET seen_at = GREATEST(attendees.seen_at, EXCLUDED.seen_at), email = COALESCE(EXCLUDED.email, attendees.email)`, [id, userKey, at, email ?? null]);
    },

    /** The attendees' addresses, for someone who attended too. */
    async attendeeEmails(id: string, userKey: string) {
      const { rows } = await pool.query(
        `SELECT DISTINCT email FROM attendees WHERE session_id = $1 AND email IS NOT NULL
           AND EXISTS (SELECT 1 FROM attendees WHERE session_id = $1 AND user_key = $2) ORDER BY email`, [id, userKey]);
      return rows.length ? rows.map((r) => r.email as string) : undefined;
    },

    async rename(id: string, title: string) {
      await pool.query('UPDATE sessions SET title = $2 WHERE id = $1', [id, title]);
    },

    async segments(sessionId: string) {
      const { rows } = await pool.query('SELECT * FROM segments WHERE session_id = $1 AND NOT dropped ORDER BY offset_ms, id', [sessionId]);
      return rows.map(toSegment);
    },

    async recentText(sessionId: string, chars = 200) {
      const { rows } = await pool.query('SELECT text FROM segments WHERE session_id = $1 AND NOT dropped ORDER BY offset_ms DESC, id DESC LIMIT 8', [sessionId]);
      return rows.reverse().map((r) => r.text as string).join(' ').slice(-chars);
    },

    /** Stores a transcribed segment; if another participant's laptop already sent the same speech, keeps only the louder copy. */
    async insertSegment(seg: NewSegment) {
      return tx(pool, async (c) => {
        await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [seg.sessionId]);
        const { rows } = await c.query(
          `SELECT * FROM segments WHERE session_id = $1 AND NOT dropped AND speaker_key <> $2
           AND offset_ms < $3::int + $4::int + 1500 AND offset_ms + duration_ms > $3::int - 1500`,
          [seg.sessionId, seg.speakerKey, seg.offsetMs, seg.durationMs]);
        const dup = findDuplicate(seg, rows.map(toSegment));
        const droppedIds: number[] = [];
        if (dup?.keep === 'candidate') {
          await c.query('UPDATE segments SET dropped = true WHERE id = $1', [dup.existing.id]);
          droppedIds.push(dup.existing.id!);
        }
        const inserted = await c.query(
          `INSERT INTO segments (session_id, speaker_key, speaker, offset_ms, duration_ms, text, rms, dropped)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [seg.sessionId, seg.speakerKey, seg.speaker, seg.offsetMs, seg.durationMs, seg.text, seg.rms, dup?.keep === 'existing']);
        const id = Number(inserted.rows[0].id);
        if (dup?.keep === 'existing') droppedIds.push(id);
        return { id, droppedIds };
      });
    },

    async addPending(sessionId: string) {
      await pool.query('UPDATE sessions SET pending_chunks = pending_chunks + 1 WHERE id = $1', [sessionId]);
    },

    async chunkDone(sessionId: string, failed = false) {
      await pool.query('UPDATE sessions SET pending_chunks = GREATEST(0, pending_chunks - 1), failed_chunks = failed_chunks + $2 WHERE id = $1', [sessionId, failed ? 1 : 0]);
    },

    /** Marks stopped sessions done and, when summaries are on, queues theirs; returns the meeting keys that changed. */
    async settleDue({ now = new Date(), summaries = false }: { now?: Date; summaries?: boolean } = {}) {
      const { rows } = await pool.query(
        `WITH s AS (UPDATE sessions SET status = 'done' WHERE status = 'processing' AND pending_chunks = 0 AND ended_at <= $1 RETURNING id, meeting_key),
           queued AS (INSERT INTO summaries (session_id) SELECT id FROM s WHERE $2 AND ${ENOUGH_TEXT} ON CONFLICT DO NOTHING)
         SELECT meeting_key FROM s`,
        [new Date(now.getTime() - STOP_GRACE_MS), summaries]);
      return rows.map((r) => r.meeting_key as string);
    },

    /**
     * Ends recordings that nobody who accepted has had open for `idleMs`, as of the last sign of them; returns the meeting keys that changed.
     * People only looking on do not count, as nothing is recorded for them, unless the meeting's own sound is being written.
     */
    async closeAbandoned(idleMs: number, now = new Date()) {
      const { rows } = await pool.query(
        `UPDATE sessions s SET status = 'processing', ended_at = COALESCE(s.paused_at, a.last_at), paused_at = NULL
         FROM (SELECT id, GREATEST(started_at, paused_at,
             (SELECT max(created_at) FROM segments g WHERE g.session_id = sessions.id),
             (SELECT max(GREATEST(consented_at, left_at)) FROM participants p WHERE p.session_id = sessions.id),
             (SELECT max(a.seen_at) FROM attendees a LEFT JOIN participants p ON p.session_id = a.session_id AND p.user_key = a.user_key
               WHERE a.session_id = sessions.id AND (sessions.teams_sound OR (p.user_key IS NOT NULL AND p.left_at IS NULL)))) AS last_at
           FROM sessions WHERE status IN ('recording', 'paused')) a
         WHERE a.id = s.id AND a.last_at < $1 RETURNING s.meeting_key`, [new Date(now.getTime() - idleMs)]);
      return rows.map((r) => r.meeting_key as string);
    },

    async summary(sessionId: string): Promise<Summary | undefined> {
      const { rows: [row] } = await pool.query('SELECT status, waiting, content FROM summaries WHERE session_id = $1', [sessionId]);
      return row && { status: row.status, waiting: row.status === 'queued' && row.waiting ? row.waiting : undefined, content: row.content ?? undefined };
    },

    /** Queues a summary that is missing or failed; false if there is one already or too little was said. */
    async requestSummary(sessionId: string) {
      const { rowCount } = await pool.query(
        `INSERT INTO summaries (session_id) SELECT id FROM sessions s WHERE id = $1 AND ${ENOUGH_TEXT}
         ON CONFLICT (session_id) DO UPDATE SET status = 'queued', tries = 0, waiting = NULL, requested_at = now(), next_try_at = now() WHERE summaries.status = 'failed'`, [sessionId]);
      return Boolean(rowCount);
    },

    /** Takes the oldest waiting summary, so no other server works on it. */
    async claimSummary() {
      const { rows: [row] } = await pool.query(
        `UPDATE summaries SET status = 'writing', tries = tries + 1, claimed_at = now() WHERE session_id = (
           SELECT session_id FROM summaries WHERE (status = 'queued' AND next_try_at <= now()) OR (status = 'writing' AND claimed_at < now() - interval '${SUMMARY_TIMEOUT}')
           ORDER BY requested_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING session_id, tries`);
      return row ? { session: await load(pool, row.session_id as string), tries: Number(row.tries) } : undefined;
    },

    /** Back to the queue for a while. Waiting for budget doesn't use up a try. */
    async postponeSummary(sessionId: string, ms: number, waiting?: 'budget') {
      await pool.query(
        `UPDATE summaries SET status = 'queued', waiting = $3, tries = tries - $4, next_try_at = now() + $2 * interval '1 millisecond' WHERE session_id = $1`,
        [sessionId, ms, waiting ?? null, waiting ? 1 : 0]);
    },

    async finishSummary(sessionId: string, model: string, content: SummaryContent) {
      await pool.query(`UPDATE summaries SET status = 'ready', waiting = NULL, model = $2, content = $3, search_text = $4 WHERE session_id = $1`, [sessionId, model, JSON.stringify(content), searchText(content)]);
    },

    async failSummary(sessionId: string) {
      await pool.query(`UPDATE summaries SET status = 'failed', waiting = NULL WHERE session_id = $1`, [sessionId]);
    },

    /** Sets aside the most a summary can cost, or returns nothing when this month's cap has no room for it. */
    async reserveSpend({ sessionId, model, usd, capUsd }: { sessionId: string; model: string; usd: number; capUsd: number }) {
      return tx(pool, async (c) => {
        await c.query('SELECT pg_advisory_xact_lock(727002)'); // servers check the cap one after another
        const { rows } = await c.query(
          `INSERT INTO summary_spend (session_id, model, usd) SELECT $1, $2, $3::numeric
           WHERE (SELECT COALESCE(sum(usd), 0) FROM summary_spend WHERE ${THIS_MONTH}) + $3::numeric <= $4::numeric RETURNING id`, [sessionId, model, usd, capUsd]);
        return rows[0]?.id as string | undefined;
      });
    },

    async settleSpend(id: string, { usd, inputTokens, outputTokens }: { usd: number; inputTokens?: number; outputTokens?: number }) {
      await pool.query('UPDATE summary_spend SET usd = $2, input_tokens = $3, output_tokens = $4 WHERE id = $1', [id, usd, inputTokens ?? null, outputTokens ?? null]);
    },

    /** This calendar month (UTC), like the limit in the Claude Console. */
    async summarySpend() {
      const { rows } = await pool.query(`SELECT COALESCE(sum(usd), 0) AS usd FROM summary_spend WHERE ${THIS_MONTH}`);
      return Number(rows[0].usd);
    },

    async remove(id: string) {
      await pool.query('DELETE FROM sessions WHERE id = $1', [id]);
    },

    async glossary() {
      const { rows } = await pool.query('SELECT term FROM glossary ORDER BY term');
      return rows.map((r) => r.term as string);
    },

    async setGlossary(terms: unknown[], by: string) {
      const list = [...new Set(terms.map((t) => clean(t, 60)).filter(Boolean))].slice(0, 500);
      await tx(pool, async (c) => {
        await c.query('DELETE FROM glossary');
        if (list.length) await c.query('INSERT INTO glossary (term, added_by) SELECT unnest($1::text[]), $2', [list, by]);
      });
      return list;
    },

    async audit(e: AuditEntry) {
      await pool.query('INSERT INTO audit_log (user_key, action, session_id, meeting_key, detail) VALUES ($1, $2, $3, $4, $5)',
        [e.userKey ?? null, e.action, e.sessionId ?? null, e.meetingKey ?? null, e.detail === undefined ? null : JSON.stringify(e.detail)]);
    },

    /** Deletes finished sessions (and their segments) older than the retention period. */
    async sweep(retentionDays: number, now = new Date()) {
      const { rowCount } = await pool.query(`DELETE FROM sessions WHERE status = 'done' AND started_at < $1`, [new Date(now.getTime() - retentionDays * 86_400_000)]);
      return rowCount ?? 0;
    },
  };
}
export type Repo = ReturnType<typeof createRepo>;
