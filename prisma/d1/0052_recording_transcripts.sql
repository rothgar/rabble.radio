-- Issue #1047: a recording can carry several transcripts (one per language
-- and format), so the single-URL column becomes a JSON array column holding
-- the recording's transcript entries.
--
-- Convert any pre-existing single-URL value into the new single-entry array
-- shape before renaming, so a row written under the old schema keeps working
-- instead of being left as a bare URL that parseTranscripts cannot read.
-- (D1/SQLite ships the JSON1 functions.) No-op when no row has a value.
UPDATE "Recording"
SET "transcriptUrl" = json_array(json_object('lang', 'en', 'uri', "transcriptUrl", 'mimeType', 'application/json'))
WHERE "transcriptUrl" IS NOT NULL;

ALTER TABLE "Recording" RENAME COLUMN "transcriptUrl" TO "transcripts";
