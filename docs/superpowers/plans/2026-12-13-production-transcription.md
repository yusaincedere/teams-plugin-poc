# Production Transcription Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the single-process prototype with a multi-instance notes API, a fair Redis job queue, Whisper workers, in-tab Silero VAD, duplicate removal, glossary prompting, Teams SSO and Postgres.

**Architecture:** The tab cuts speech into utterances with Silero VAD and posts them to `notes-api`. The API records each utterance against the session in Postgres and enqueues the audio in Redis. A round-robin ring over sessions keeps the queue fair between meetings. `notes-worker` processes claim jobs, call an OpenAI-style transcription engine (faster-whisper on Linux, whisper.cpp on the Mac), apply quality filters and duplicate removal, store segments and publish events. The API relays those events to the panels over SSE.

**Tech Stack:** Node 24 (type-stripped TS), pg, ioredis, jose, onnxruntime-web + Silero VAD v5 (model from @ricky0123/vad-web), React 19, Vite, node:test, Docker Compose.

**Spec:** `docs/superpowers/specs/2026-12-13-production-transcription-design.md`

## Global Constraints

- Audio is never written to disk, Postgres, logs or persistent Redis. Redis runs with `--save "" --appendonly no`, and each audio job has a 10-minute time-to-live.
- Speech thresholds: speech above 0.5, end below 0.35, 500 ms of silence to end, 300 ms included before speech, 250 ms minimum, 20 s maximum utterance.
- Duplicate removal: time ranges overlap within 1.5 s, trigram similarity ≥ 0.6, keep the higher RMS.
- Context prompt ≤ 600 chars: session terms, then glossary, then the last ~200 chars of the transcript.
- Jobs: visibility timeout 120 s, at most 2 tries, then counted in `failedChunks`.
- The lag banner shows when a session's oldest queued job is older than 20 s.
- `NOTES_DEV_AUTH=1` is refused when `NODE_ENV=production`.
- Default ports: API 5180, dev engine 8178. Retention `RETENTION_DAYS` defaults to 90.
- Existing consent rules, the 15 s stop grace period and the Turkish UI copy are kept.
- Server TS must run under Node type stripping: `.ts` import extensions, no enums, no parameter properties.

## Review Focus

1. A worker crashing mid-job → the job is re-queued after the visibility timeout, and the session still reaches `done`. Test: queue reclaim test in Task 3.
2. Two meetings, one flooding the queue → the other meeting's job is claimed within one rotation. Test: fairness test in Task 3.
3. The same sentence heard on two laptops, quieter copy transcribed first → the quieter copy ends up dropped and the louder one is kept. Test: dedup order test in Task 2.
4. A token from another tenant, or with the wrong audience → 401. Test: auth tests in Task 4.
5. Two hosts starting a session in the same meeting at the same moment → exactly one succeeds (the unique partial index), the other gets 409. Test: repo race test in Task 5.

---

### Task 1: Pure session rules (refactor notesCore)

**Files:** Modify `server/notesCore.ts` · Test `tests/notes.test.mts`

**Interfaces:** Produces `newSession(input, at: Date, id: string): Session`, `joinSession(s, input, at)`, `leaveSession(s, userKey, at)`, `controlSession(s, action, userKey, at)`, `checkUtterance(s, userKey, samples, at): Participant`, `isSettled(s, at): boolean`, `utteranceOffsetMs(s, at, durationMs)`, the `Session` type plus `terms: string[]`, and `NotesError`, `rms`, `encodeWav`, `transcriptText`, `SAMPLE_RATE`, `STOP_GRACE_MS`. `MAX_UTTERANCE_SECONDS = 20`.

- [ ] Port the existing SessionStore tests to the pure functions. Same assertions, plus `terms` is trimmed, capped at 30 terms, each up to 60 chars.
- [ ] Implement, and drop the `SessionStore` class.
- [ ] `npm test` passes.

### Task 2: Quality and dedup logic

**Files:** Create `server/quality.ts`, `server/dedup.ts` · Test `tests/quality.test.mts`

**Interfaces:**
- `cleanTranscript(text): string` (moved here)
- `isLikelyHallucination({ text, avgLogprob?, noSpeechProb?, compressionRatio? }): boolean`
- `collapseRepeats(text): string`
- `buildPrompt({ terms, glossary, recent }, maxChars = 600): string`
- `similarity(a, b): number` (Dice over character trigrams of normalized text)
- `findDuplicate(candidate: SegmentLike, others: SegmentLike[]): { keep: 'candidate' | 'existing', existing: SegmentLike } | undefined`, where `SegmentLike = { id?, speakerKey, offsetMs, durationMs, text, rms }`

- [ ] Tests:
  - noSpeech 0.8 with avgLogprob −1.2 is a hallucination.
  - compressionRatio 2.6 is a hallucination.
  - `"tamam tamam tamam tamam"` collapses to `"tamam"`.
  - The prompt puts session terms first, never exceeds 600, and trims old transcript text first.
  - A same-speaker segment is never a duplicate.
  - The louder copy wins whichever arrives first.
  - Overlap beyond 1.5 s is not a duplicate.
- [ ] Implement, then `npm test`.

### Task 3: Fair Redis queue

**Files:** Create `server/queue.ts`, `deploy/docker-compose.dev.yml` · Test `tests/integration/queue.it.mts`

**Interfaces:**
- `class JobQueue(redis, { visibilityMs = 120_000, maxTries = 2, ttlMs = 600_000 })`
- `enqueue(job: { sessionId, meetingKey, speakerKey, speaker, offsetMs, durationMs, rms, audio: Buffer }, now): Promise<string>`
- `claim(now): Promise<ClaimedJob | null>`
- `ack(id)`
- `retry(id, now)`, which returns `'requeued' | 'failed'`
- `reclaimExpired(now): Promise<ClaimedJob[]>`, which returns the jobs that ran out of tries
- `stats(now): { depth, oldestMs, perSession: Map<sessionId, oldestMs> }`
- The claim and requeue steps are Lua scripts registered with `defineCommand`.

- [ ] Dev compose: `postgres:17` on 5433 and `redis:7` with persistence off on 6380.
- [ ] Tests (run when `REDIS_URL` is set):
  - Fairness: A has 5 jobs, B has 1. The claim order starts A, B, A.
  - Expired visibility gets re-queued, and the second expiry is reported as failed.
  - A job whose time-to-live has expired is skipped.
  - `stats.oldestMs` is correct.
- [ ] Implement, then `npm run test:it`.

### Task 4: Auth

**Files:** Create `server/auth.ts` · Test `tests/auth.test.mts`

**Interfaces:** `createAuth({ tenantId, audiences, devAuth, jwks?, admins }) → (req) => Promise<{ userKey, name, admin }>`, which throws `NotesError(401)`. The user key is sha256(`tid:oid`), the first 16 bytes as hex. Dev mode uses the `X-Dev-User` and `X-Dev-Name` headers (URI-encoded).

- [ ] Tests with a local keypair:
  - A valid token passes.
  - A wrong tenant, wrong audience, expired token or missing header gives 401.
  - The dev header is accepted only when devAuth is on.
  - Creating auth with devAuth in production throws.
- [ ] Implement with `jose` (`createRemoteJWKSet` on `https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys`). Accept issuers v2 `https://login.microsoftonline.com/{tid}/v2.0` and v1 `https://sts.windows.net/{tid}/`.

### Task 5: Postgres repository

**Files:** Create `server/db.ts`, `server/migrations/001_init.sql` · Test `tests/integration/db.it.mts`

**Interfaces:**
- `openDb(url)`, which runs the migrations
- `repo.createSession(session)`, which maps a unique-index violation to 409
- `repo.withSession(id, fn)`, which does `SELECT … FOR UPDATE` and writes back the session and participants
- `repo.listForMeeting(key)`
- `repo.segments(id)`
- `repo.insertSegment(seg)`, which handles dedup inside a per-session advisory lock and returns the changed ids
- `repo.chunkDone(id, failed)`
- `repo.settleDue(now)`
- `repo.remove(id)`
- `repo.glossary()` and `repo.setGlossary(terms, by)`
- `repo.audit(entry)`
- `repo.sweep(retentionDays)`

- [ ] Tests (run when `DATABASE_URL` is set):
  - A start race gives one success and one 409.
  - Duplicate removal through `insertSegment` marks the quieter copy dropped.
  - settleDue moves a session to done only after the grace period and with 0 pending chunks.
  - sweep deletes old sessions together with their segments.
- [ ] Implement.

### Task 6: Engine client and worker

**Files:** Create `server/engine.ts`, `server/worker.ts` · Test `tests/engine.test.mts`

**Interfaces:**
- `transcribe(engineUrl, { pcm, prompt, language, model }): Promise<{ text, avgLogprob?, noSpeechProb?, compressionRatio? }>`. It sends multipart with `file`, `model`, `language`, `prompt`, `response_format=verbose_json`, `temperature=0` to `${ENGINE_URL}/v1/audio/transcriptions`, and averages the segment metrics.
- The worker env is `ENGINE_URL`, `ENGINE_MODEL`, `NOTES_LANGUAGE`, `WORKER_CONCURRENCY`.
- The worker writes a heartbeat key `notes:worker:<id>` (EX 15), runs metrics counters in Redis, and publishes `notes:meeting:<key>`.

- [ ] Test against a stub HTTP engine: the request has the expected fields, the verbose metrics are averaged, and a non-200 response throws.
- [ ] Implement the worker loop: claim → transcribe → quality filter → insertSegment → chunkDone → publish; on error retry; reclaim every 10 s.

### Task 7: API server

**Files:** Create `server/api.ts`, `server/metrics.ts`; delete `server/notes-server.ts` · Test `tests/integration/api.it.mts`

**Routes:**
- `GET /api/health`
- `GET /api/me`
- `GET /api/sessions?meeting=`
- `POST /api/sessions`
- `GET|DELETE /api/sessions/:id`
- `POST /api/sessions/:id/{participants,leave,control}`
- `POST /api/sessions/:id/utterances`, with an `X-Rms` header and a binary body of at most 640 KB plus slack; it returns 202
- `GET /api/sessions/:id/transcript.txt`
- `GET /api/events?meeting=` (SSE)
- `GET|PUT /api/glossary`, admin only for PUT
- `GET /metrics`

The session view adds `lagMs` and `terms`, and segments exclude dropped ones. Audit entries are written on every state change and every download. A settle timer runs every 1 s, and the retention sweeper runs hourly under an advisory lock.

- [ ] Integration test, with a stub engine, an in-process worker and dev auth:
  - Start, join, upload an utterance, a segment appears, stop.
  - After the grace period the session reaches done.
  - An SSE event is received.
  - A non-participant upload gives 403.
- [ ] Implement. Scripts: `notes:api`, `notes:worker`, `engine:dev`, `test:it`.

### Task 8: Tab — VAD, auth and live UI

**Files:** Create `src/notes/segmenter.ts`, `src/notes/vad.ts`, `src/notes/auth.ts`; modify `src/notes/mic.ts`, `src/notes/api.ts`, `src/notes/NotesApp.tsx`, `src/notes/notes.css`, `vite.config.ts` (CSP `'wasm-unsafe-eval'`, copy the VAD and ORT assets, proxy to 5180) · Test `tests/segmenter.test.mts`

**Interfaces:**
- `class Segmenter(emit: (pcm: Int16Array, rms: number) => void, opts?)` with `push(frame: Float32Array /*512*/, prob: number)` and `flush()`
- `createVad(): Promise<{ prob(frame): Promise<number> }>`
- `getToken(): Promise<AuthHeaders>`

- [ ] Segmenter tests:
  - 300 ms of audio before speech is included.
  - Speech under 250 ms is dropped.
  - The utterance ends after 500 ms below 0.35.
  - It is cut at 20 s.
  - flush emits only when there is at least the minimum speech.
- [ ] Implement VAD with `onnxruntime-web/wasm`, single thread, model `/vad/silero_vad_v5.onnx`. Fall back to the old Chunker and show a notice.
- [ ] UI:
  - Terms field on start.
  - Glossary tab for admins.
  - Lag banner.
  - Engine badge from health.
  - Live updates through SSE, falling back to polling.
  - Transcript download through an authorized fetch.

### Task 9: Teams SSO manifest, deployment, docs

**Files:** Modify `scripts/package-teams.mjs`, `tests/package.test.mts`, `README.md`; create `deploy/Dockerfile.server`, `deploy/Dockerfile.web`, `deploy/nginx.conf`, `deploy/docker-compose.yml`, `deploy/.env.example`, `docs/deployment.md`

- [ ] `--entra-client-id=<guid>` adds `webApplicationInfo { id, resource: api://<host>/<id> }`. A package test checks this.
- [ ] The compose file has postgres, redis (no persistence), api, worker, engine (`ghcr.io/speaches-ai/speaches` CUDA, `Systran/faster-whisper-large-v3`) and web (nginx, the same CSP as Vite, `/api` proxy with buffering off).
- [ ] `docker compose config` validates.

### Task 10: End-to-end on this Mac

- [ ] Dev compose up, `engine:dev`, `notes:api`, `notes:worker`, `npm run dev`.
- [ ] Use a Playwright Chrome with fake mic audio from a `say -v Yelda` Turkish sentence, in two participant tabs. The Turkish text appears and only one copy survives duplicate removal.
- [ ] Run lint, typecheck, test, test:it and build.
