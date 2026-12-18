-- Issue #1035: bound how many times a failed transcription is retried.
-- `transcriptAttempts` counts how many times the transcription-retry backstop
-- has re-enqueued this recording. The sweep (src/lib/transcription.ts) stops
-- re-driving a row once it reaches its cap, so a permanently broken recording
-- is not retried forever.
ALTER TABLE "Recording" ADD COLUMN "transcriptAttempts" INTEGER NOT NULL DEFAULT 0;
