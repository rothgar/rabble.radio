-- Issue #1025: timestamped transcripts of recorded shows (Workers AI Whisper).
-- `transcriptUrl` holds the stable URL of the transcript file stored next to
-- the audio in the recordings bucket, once the transcription has succeeded.
-- `transcriptError` holds the last failure message when it has not.
ALTER TABLE "Recording" ADD COLUMN "transcriptUrl" TEXT;
ALTER TABLE "Recording" ADD COLUMN "transcriptError" TEXT;
