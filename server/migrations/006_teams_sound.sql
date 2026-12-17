-- Recordings written from the meeting's own sound, streamed by Teams, instead of from microphones.
ALTER TABLE sessions ADD COLUMN teams_sound boolean NOT NULL DEFAULT false;
