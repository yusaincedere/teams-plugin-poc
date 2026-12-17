# Deploying Toplantı Notları

Design: [production transcription design](superpowers/specs/2026-12-13-production-transcription-design.md).

## What runs where

| Part | Where | Scales by |
|---|---|---|
| Teams tab (`web`, nginx) | Any Linux host behind HTTPS | More replicas |
| `notes-api` (`server/api.ts`) | Linux, stateless | More replicas behind the load balancer |
| `notes-worker` (`server/worker.ts`) | Next to each engine | `WORKER_CONCURRENCY`, more containers |
| Whisper engine (speaches / faster-whisper) | NVIDIA GPU hosts | More GPUs |
| Postgres | One primary | Normal Postgres operations |
| Redis | One instance, persistence **off** | Memory only; Sentinel for failover |

Inside the tab, Silero VAD finds speech, and only finished utterances (≤ 20 s, PCM16) are uploaded. The API checks consent and puts each utterance on a queue that takes turns between meetings. Workers send utterances to the engine with a prompt built from session terms, the company glossary and recent text. Workers also remove duplicates (the same sentence heard on two laptops) and publish live events. Audio exists only in Redis memory, for at most 10 minutes, and is deleted as soon as it is transcribed.

## 1. Entra app registration (Teams SSO), done by a tenant admin

1. **Microsoft Entra admin center → App registrations → New registration.** Use "Toplantı Notları" with single tenant.
2. **Expose an API.**
   - Set the Application ID URI to `api://<your-host>/<client-id>`, for example `api://notes.example.com/0000…`.
   - Add the scope `access_as_user`, consentable by admins and users.
   - Authorize these client applications for that scope:
     - `1fec8e78-bce4-4aaf-ab1b-5451cc387264` (Teams desktop/mobile)
     - `5e3ce6c0-2b1f-4285-8d4b-75ee78787346` (Teams web)
3. **Manifest.** Set `"requestedAccessTokenVersion": 2`, labelled `accessTokenAcceptedVersion` in older portals.
4. **Admin consent.** No Graph permissions are needed. The API only verifies the token Teams issues.
5. **Package the Teams app:**

   ```sh
   npm run package:teams:media -- --origin=https://notes.example.com --entra-client-id=<client-id>
   ```

   Upload `dist/teams-plugin-poc-media.zip` through Teams admin center. The media variant is the one that may use the microphone.

## 2. Configure and start

```sh
cp deploy/.env.example deploy/.env      # fill in tenant, client id, app URI, passwords, admins
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --scale api=2 --scale worker=2
```

- Put your TLS terminator (load balancer or ingress) in front of `web:8080`, and route `notes.example.com` to it.
- The engine downloads `ENGINE_MODEL` on first use. Send one warm-up request, or run `docker compose exec engine …` per the speaches documentation, before the first meeting. Check that the cache volume path matches the speaches image you deploy.
- Admins (`NOTES_ADMINS`) are Entra object IDs (`oid`). They can edit the company glossary under the settings button.

### AI summaries (optional)

Copy `deploy/summary.env.example` to `deploy/summary.env` and add an Anthropic API key. Without a key there are no summaries, and the tab says so.

- **What leaves the server:** when a recording ends, its text, title, date, special terms and speakers' names go to Anthropic's Claude API. Audio never does. Get the company's approval before using this with real meetings. The consent texts in the panel mention it whenever summaries are on.
- **Cost:** `SUMMARY_MONTHLY_USD` (default 5) is a hard cap per calendar month (UTC) across all API containers. Before each request the highest possible cost is set aside, and a summary that might not fit waits until there is room. Recording and transcripts are not affected. Set a spend limit in the Claude Console as well, and keep auto-reload off.
- **Corrected conversation:** Claude first corrects misheard words from the whole meeting and the special terms, then writes the summary from that. The Summary tab shows both; the Transcript tab keeps the text as it was heard. Speaker names and times always come from the recording. Above 100,000 characters (roughly two hours of talk) only the summary is written. With Sonnet, an hour of talk sets aside about $2 until the much lower real cost is known.
- **Mail draft:** it is addressed to the attendees whose Microsoft sign-in contains an address. Only people who attended get to see those addresses, and they are deleted with the meeting. Mail links hold about 1,900 characters, so for longer texts the button also copies everything, ready to paste.
- **Model:** `SUMMARY_MODEL`. The prices used for the cap are in `server/claude.ts`; update them if Anthropic changes its prices.
- **Failures:** rate limits and outages are tried three times. After that the person who started the recording can press "Yeniden dene".
- **Another provider or an own model:** implement `SummaryWriter` from `server/claude.ts`.

## 3. Sizing

- Load depends on **concurrent meetings**, not people: in a meeting usually one person speaks at a time, and silence is never sent.
- Measure the real-time factor at `/metrics` (`notes_realtime_factor`), which is engine time divided by audio time. Concurrent meetings per GPU ≈ `WORKER_CONCURRENCY / realtime_factor`, with headroom. Start with `WORKER_CONCURRENCY=4` per L4/A10-class GPU and raise it while `notes_queue_oldest_seconds` stays low at peak.
- The panel shows "Transkript gerisinde" when a meeting's oldest waiting utterance is older than 20 s. That is the signal to add GPU capacity.

## 4. Operations

- **Health:** `GET /api/health` returns db, redis, live workers (heartbeats), queue depth and oldest wait. It returns 503 if Postgres or Redis is down.
- **Metrics:** `GET /metrics` on each API container, with `Authorization: Bearer $METRICS_TOKEN`. It reports jobs done and failed, queue depth, oldest wait, workers, real-time factor and an engine latency histogram.
- **Retention:** finished sessions older than `RETENTION_DAYS` are deleted hourly, together with their transcript and summary.
- **Audit:** the `audit_log` table records start, join, leave, control, delete, download, summary requests and glossary changes, with the hashed user key.
- **Migrations:** they run automatically when the API or a worker starts (`server/migrations/*.sql`, under an advisory lock).
- **Redis:** keep `--save ""` and `--appendonly no`. Use `maxmemory-policy noeviction`, so a full Redis refuses new uploads rather than dropping queued audio.

## 5. Local development (this Mac)

```sh
docker compose -f deploy/docker-compose.dev.yml up -d
npm run engine:dev          # Bitig on whisper.cpp (Metal), :8178; engine:dev:turbo is the faster, less accurate fallback
DATABASE_URL=postgres://notes:notes-dev@127.0.0.1:5433/notes REDIS_URL=redis://127.0.0.1:6380 NOTES_DEV_AUTH=1 ENGINE_MODEL=bitig-large-v1.0 npm run notes:api
DATABASE_URL=postgres://notes:notes-dev@127.0.0.1:5433/notes REDIS_URL=redis://127.0.0.1:6380 ENGINE_MODEL=bitig-large-v1.0 npm run notes:worker
npm run dev
```

The engine reads its model from `.models/`. Download `ggml/ggml-bitig-large-v1.0-q8_0.bin` (1.66 GB) from [turkish-sa-asr/bitig-large-v1.0](https://huggingface.co/turkish-sa-asr/bitig-large-v1.0) into that folder.

Open `https://localhost:5173/teams/notes?meeting=demo&as=Ayşe` and `…&as=Mehmet` in two tabs to act as two participants. Add `&place=sidebar` or `&place=meeting-tab` to see the other two places.

To try summaries locally, put the same settings in `.env` in the project folder; `npm run notes:api` reads it at start.

Integration tests need the dev Postgres and Redis:

```sh
docker compose -f deploy/docker-compose.dev.yml exec postgres psql -U notes -c 'CREATE DATABASE notes_test'
DATABASE_URL=postgres://notes:notes-dev@127.0.0.1:5433/notes_test REDIS_URL=redis://127.0.0.1:6380 npm run test:it
```

## Known limits

- The meeting key comes from the tab's Teams context. A signed-in user in the tenant who obtains another meeting's key could read that meeting's notes. Closing this needs a Microsoft Graph check of chat membership (`Chat.ReadBasic` or RSC).
- The queue's Lua scripts need a single Redis, not Redis Cluster.
- If a worker crashes between saving a segment and acknowledging its job, that utterance is transcribed twice.

## Small server without a graphics card

`deploy/server` runs the web app, API, Postgres and Redis beside other apps on a server whose own web server handles HTTPS. Speech-to-text runs on another computer.

1. On the server: clone to `/opt/notes`, run `deploy/server/setup.sh <host> <tenant id> <client id>`, then `docker compose -f deploy/server/docker-compose.yml up -d --build`.
2. Pass the host name to `127.0.0.1:8090` (`deploy/server/notes.caddy` is the Caddy version).
3. On the computer with the speech engine: `SERVER_SSH="-p PORT root@HOST" npm run worker:server`. It must stay on and online; speech waits at most 10 minutes for it.
4. Automatic deployment: see the variables and secrets at the top of `.github/workflows/deploy.yml`. The server's entry for that key is `command="/opt/notes/deploy/server/remote-deploy.sh",restrict <public key>`.
