-- One AI summary per recording. A row with status 'queued' is the job itself.
CREATE TABLE summaries (
  session_id uuid PRIMARY KEY REFERENCES sessions (id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'writing', 'ready', 'failed')),
  content jsonb,
  search_text text NOT NULL DEFAULT '',
  model text,
  tries integer NOT NULL DEFAULT 0,
  waiting text, -- 'budget' while the monthly cap leaves no room
  requested_at timestamptz NOT NULL DEFAULT now(),
  next_try_at timestamptz NOT NULL DEFAULT now(),
  claimed_at timestamptz
);
CREATE INDEX summaries_open ON summaries (next_try_at) WHERE status IN ('queued', 'writing');

-- What summaries cost. Not tied to the session, so deleting a meeting never frees up budget.
CREATE TABLE summary_spend (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT now(),
  session_id uuid NOT NULL,
  model text NOT NULL,
  usd numeric(12, 6) NOT NULL, -- the most it can cost until the real amount is known
  input_tokens integer,
  output_tokens integer
);
CREATE INDEX summary_spend_at ON summary_spend (at);
