# Meeting notes: production transcription design

Date: 2026-12-13 · Status: awaiting approval

## Intent

Toplantı Notları turns the speech of consenting participants in Teams meetings into a Turkish transcript and report. The prototype works for one meeting on one Mac. The goal is a version ready for a company with many teams and many concurrent meetings, with the best transcript quality we can get while self-hosting.

## Constraints (decided)

- Teams' built-in transcription is not allowed, and audio must not go to a cloud speech service. Transcription is self-hosted.
- Production runs on Linux servers chosen to fit the design. Assume NVIDIA GPUs (24 GB class, for example an L4 or A10).
- This Mac is the development machine: whisper.cpp with Metal, plus Docker for Postgres and Redis.
- Turkish is the main language. The model is Whisper.

## Goals

1. Serve many concurrent meetings, scaling by adding transcription workers and GPUs.
2. Best self-hosted transcript quality for Turkish meetings.
3. Text appears in the panel soon after someone finishes a sentence.
4. Real identity: Teams single sign-on, verified by the server.
5. Several API instances can run at once (shared state, no local files).
6. Operable: health, metrics, retention, audit log, Docker deployment.

## Non-goals (for now)

- Word-by-word text while someone is still speaking. Text appears per utterance, about 1–3 s after the speaker pauses.
- AI summaries or action items.
- Proving through Microsoft Graph that a caller is really in the meeting; see Residual risks.

## Anti-goals

- Storing meeting audio anywhere, including disk, database, Redis persistence or logs.
- Transcribing anyone who has not consented.
- Running Whisper on participants' laptops.

## Approaches considered

| Approach | Trade-off | Verdict |
|---|---|---|
| A. Transcribe in the plugin (each laptop) | Free scaling, but uneven quality, slows Teams calls, and failures can't be seen | Rejected |
| B. One API process sends work to a pool of engines | Simple, but fairness and limits apply only per API instance, so it can't scale the API horizontally | Rejected |
| **C. API instances push utterances onto a shared queue; workers pull them and call engines** | Adds Redis, but scales each tier independently and is fair across meetings | **Chosen** |

## Architecture

```
Teams tab (per participant)                         Linux servers
┌───────────────────────────┐   HTTPS + SSO token   ┌──────────────┐      ┌───────────┐
│ mic → worklet → Silero VAD │ ───── utterance ────▶ │ notes-api ×N │─────▶│ Postgres  │
│  (speech only, ~2 MB model)│ ◀──── live events ─── │  (Node)      │◀─┐   └───────────┘
└───────────────────────────┘     (SSE stream)      └──────┬───────┘  │
                                                    jobs  │ events    │ segments
                                                  ┌───────▼───────┐   │
                                                  │ Redis (RAM    │   │
                                                  │ only, no disk)│   │
                                                  └───────┬───────┘   │
                                                  ┌───────▼───────┐   │
                                                  │ notes-worker×M│───┘
                                                  └───────┬───────┘
                                                  ┌───────▼───────────────────────┐
                                                  │ Whisper engines (OpenAI-style │
                                                  │ /v1/audio/transcriptions):     │
                                                  │ Linux: faster-whisper (GPU)    │
                                                  │ Mac dev: whisper.cpp server    │
                                                  └────────────────────────────────┘
```

### 1. Speech detection in the tab

- Silero VAD v5 (ONNX, about 2 MB, served from our own origin) runs in the tab through onnxruntime-web, single-threaded WASM, on 512-sample frames at 16 kHz. It is cheap: under 1 ms per frame.
- A pure, unit-tested segmenter turns VAD probabilities into utterances:
  - A frame counts as speech above 0.5. An utterance ends after 500 ms below 0.35.
  - 300 ms of audio before speech starts is included, and utterances shorter than 250 ms are dropped.
  - Utterances are cut at 20 s.
- Each utterance is uploaded as PCM16 with its loudness (RMS), which is used for duplicate removal. Silence is never sent.
- If VAD fails to load, the tab falls back to the existing loudness-based chunker and reports this in the panel.

### 2. Utterance upload and live events

- `POST /api/sessions/:id/utterances` carries a binary body and returns 202. HTTP is used rather than a WebSocket: each upload stands alone, it works through any proxy and load balancer, and with per-utterance text a WebSocket gives no extra benefit.
- The server stamps the utterance's offset on arrival using the shared meeting clock, as today.
- `GET /api/meetings/:key/events` is a Server-Sent Events stream. It is read with `fetch` streaming, because `EventSource` cannot send the token header. Every API instance subscribes to Redis pub/sub and pushes session changes. The panel falls back to polling every 5 s if the stream drops.

### 3. Queue and workers (fair across meetings)

- Redis runs with persistence turned off (no RDB or AOF), so audio exists only in memory.
- Each job holds the utterance audio with a 10-minute time-to-live. Jobs go into a per-session list, and a ring of active sessions decides whose turn is next, round-robin. A large meeting can't starve the others.
- Workers claim jobs atomically (a Lua script). Each worker runs one engine call at a time and is configured with one engine URL. Run several workers per GPU to fill batching on faster-whisper.
- Jobs that crash a worker are re-claimed after a visibility timeout. After 2 tries a job is marked failed and counted in `failedChunks`.
- The worker writes the segment to Postgres inside a per-session advisory lock, applies duplicate removal, then publishes the event.

### 4. Quality

- **Model.** Full `large-v3` runs live on GPU, with no second pass after the meeting. A second pass would need the meeting audio kept until the meeting ends, which breaks the "audio is never stored" rule. Full large-v3 on GPU is fast enough live, so we get its accuracy without keeping audio. The model name is configuration, for example turbo on the Mac.
- **Context prompt.** Each request carries:
  - the company glossary
  - the session's own terms
  - the last ~200 characters of that session's transcript
- **Glossary.** A company glossary is kept in Postgres and edited by admins in the panel. Admins are a configured list of user IDs. Each session can add its own terms at start.
- **Made-up lines.** The existing filter for Whisper's made-up lines stays and gains: low average log-probability segments, repeated n-gram loops, and the no-speech probability, wherever the engine returns them.
- **Duplicate removal.** A segment from participant B duplicates one from participant A when their time ranges overlap (within 1.5 s) and their text is at least 0.6 similar (character trigrams). The copy with the higher loudness is kept and the other is marked dropped. This is pure logic with unit tests.

### 5. Identity

- The tab gets a Teams SSO token (`authentication.getAuthToken`). The API verifies it with `jose` against the Microsoft Entra ID keys: issuer is your tenant, audience is the app, and it has not expired.
- The user key is a hash of tenant ID plus the user's object ID, and the display name comes from the token. The client can no longer send a `?user=` key.
- The manifest gains `webApplicationInfo`, which needs an Entra app registration. Its settings come from environment variables.
- Dev mode (`NOTES_DEV_AUTH=1`, refused when `NODE_ENV=production`) accepts an `X-Dev-User` header, so the browser test identities keep working.

### 6. Storage and operations

- **Postgres tables:** `sessions`, `participants`, `segments` (with a `dropped` flag), `glossary`, `audit_log`. Migrations are plain SQL files applied at startup.
- **Audit log:** start, join, leave, pause/resume/stop, delete and transcript download, each with user key and time.
- **Retention:** `RETENTION_DAYS` (default 90); a daily sweeper deletes sessions older than that, with their segments.
- **Health:** `/api/health` reports database, Redis, number of live workers (from heartbeats) and the engine model. `/metrics` reports queue depth, oldest job age, jobs done and failed, and transcription latency and real-time factor.
- **Panel:** when the session's oldest job is older than 20 s, the panel shows "Transkript gerisinde (~N sn)".
- **Deployment:**
  - Dockerfiles for the API and the worker.
  - `deploy/docker-compose.yml` with Postgres, Redis (no persistence), API, worker, a faster-whisper engine with GPU, and nginx serving the web build with the strict CSP.
  - `docker-compose.dev.yml` with only Postgres and Redis, for this Mac.
  - A deployment doc.
- **CSP:** adds `'wasm-unsafe-eval'` to `script-src` for the VAD.
- **Port:** the default API port moves to 5180, because 5174 collides with the browser test server.

## What stays

Consent rules (host notice, per-participant consent, starter-only control, 15 s stop grace period), the panel's tabs and report, transcript download, and the Turkish UI. The session rules in `notesCore.ts` are kept as pure functions and persisted through Postgres.

## Residual risks

- The meeting key still comes from the tab's Teams context. Any signed-in user in the tenant who knows a meeting's key could read its sessions. Closing this needs a Graph check of chat membership (`Chat.ReadBasic`) and is a follow-up.
- SSO needs an Entra app registration and admin consent, which only the tenant's admins can do.
- VAD and engine quality on real Turkish meetings needs a check on recorded test meetings with consenting colleagues.

## Left to the builder

Exact table columns, Redis key names, Lua script, metric names, panel styling of the new states, and the speech thresholds (the values above are starting points).
