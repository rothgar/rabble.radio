-- Issue #924: a PDS copy now writes two records -- the shared
-- `community.lexicon.media.audio.recording` record and the rabble
-- `radio.rabble.show.recording` sidecar. `pdsRecordUri` already holds the
-- sidecar's URI; this column stores the shared record's URI alongside it.
ALTER TABLE "Recording" ADD COLUMN "pdsSharedRecordUri" TEXT;
