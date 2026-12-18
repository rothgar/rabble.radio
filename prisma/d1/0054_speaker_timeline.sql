-- Issue #1030: capture a per-show active-speaker timeline so transcript
-- segments can be attributed to the speaker who was on air when they were
-- spoken. One row per active-speaker report: the set of speaker DIDs that
-- were speaking at `timeMs` (epoch milliseconds, server clock). Appended to
-- while the show is live (POST /api/spaces/[id]/active-speakers) and read
-- once, after the show ends, to align the transcript segments to it.
CREATE TABLE "SpeakerTimelineEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "recordingId" TEXT NOT NULL,
  "timeMs" INTEGER NOT NULL,
  "speakers" TEXT NOT NULL,
  CONSTRAINT "SpeakerTimelineEvent_recordingId_fkey" FOREIGN KEY ("recordingId") REFERENCES "Recording" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "SpeakerTimelineEvent_recordingId_timeMs_idx" ON "SpeakerTimelineEvent"("recordingId", "timeMs");
