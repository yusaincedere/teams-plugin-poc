-- Who had the meeting panel open while it was being recorded. Lets them read the meeting later; it is not consent.
CREATE TABLE attendees (
  session_id uuid NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  user_key text NOT NULL,
  seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, user_key)
);
CREATE INDEX attendees_user ON attendees (user_key);
