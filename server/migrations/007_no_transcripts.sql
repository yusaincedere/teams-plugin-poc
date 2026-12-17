-- What is said in a meeting is personal data (KVKK), so it is never stored: it waits in Redis memory until the
-- summary is written (words.ts). Summaries hold outcomes only, and names go when a recording ends.
DROP TABLE segments;

ALTER TABLE sessions
  ADD COLUMN heard_at timestamptz,                  -- when something was last written down
  ADD COLUMN heard_chars integer NOT NULL DEFAULT 0; -- how much, to know whether a summary is worth it

-- Earlier summaries say who said what. They are written again from themselves, and not shown until then.
UPDATE summaries SET status = 'queued', tries = 0, waiting = NULL, next_try_at = now(), search_text = '',
  content = jsonb_set(content - 'conversation', '{actions}', COALESCE((SELECT jsonb_agg(a - 'owner') FROM jsonb_array_elements(content->'actions') a), '[]'))
WHERE content IS NOT NULL;

UPDATE sessions SET starter_name = '' WHERE status = 'done';
UPDATE participants SET name = '' WHERE session_id IN (SELECT id FROM sessions WHERE status = 'done');
