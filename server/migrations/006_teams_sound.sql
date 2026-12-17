-- Recordings that check each sentence against the meeting's own sound, streamed by Teams.
ALTER TABLE sessions ADD COLUMN teams_sound boolean NOT NULL DEFAULT false;
