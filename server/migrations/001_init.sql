CREATE TABLE sessions (
  id uuid PRIMARY KEY,
  meeting_key text NOT NULL,
  title text NOT NULL,
  category text NOT NULL,
  terms text[] NOT NULL DEFAULT '{}',
  starter_key text NOT NULL,
  starter_name text NOT NULL,
  notice_confirmed_at timestamptz NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz,
  status text NOT NULL CHECK (status IN ('recording', 'paused', 'processing', 'done')),
  paused_ms bigint NOT NULL DEFAULT 0,
  paused_at timestamptz,
  pending_chunks integer NOT NULL DEFAULT 0,
  failed_chunks integer NOT NULL DEFAULT 0
);
CREATE INDEX sessions_meeting ON sessions (meeting_key, started_at DESC);
-- At most one unfinished session per meeting, enforced even when two hosts start at once.
CREATE UNIQUE INDEX sessions_one_active ON sessions (meeting_key) WHERE status <> 'done';

CREATE TABLE participants (
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  user_key text NOT NULL,
  name text NOT NULL,
  consented_at timestamptz NOT NULL,
  left_at timestamptz,
  PRIMARY KEY (session_id, user_key)
);

CREATE TABLE segments (
  id bigserial PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  speaker_key text NOT NULL,
  speaker text NOT NULL,
  offset_ms integer NOT NULL,
  duration_ms integer NOT NULL,
  text text NOT NULL,
  rms real NOT NULL,
  dropped boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX segments_session ON segments (session_id, offset_ms);

CREATE TABLE glossary (
  term text PRIMARY KEY,
  added_by text NOT NULL,
  added_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  user_key text,
  action text NOT NULL,
  session_id uuid,
  meeting_key text,
  detail jsonb
);
CREATE INDEX audit_log_at ON audit_log (at);
