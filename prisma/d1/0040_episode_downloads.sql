-- Episode download counting. Two tables:
--
-- EpisodeDownloadDedup is an ephemeral marker, one row per (episode, client)
-- per 24-hour window. `key` is a salted SHA-256 of the recording id, client
-- IP and user agent, so no raw IP is ever stored. Rows are pruned once they
-- fall out of the 24-hour window, after which the same client counts again.
--
-- EpisodeDownloadDaily holds the only long-lived statistic: per-episode,
-- per-UTC-day totals. `source` is "feed" (a podcatcher fetched the feed's
-- enclosure) or "app" (an in-app play or direct fetch), so feed downloads
-- are counted apart from in-app replays.
CREATE TABLE "EpisodeDownloadDedup" (
  "key" TEXT NOT NULL PRIMARY KEY,
  "recordingId" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "EpisodeDownloadDedup_recordingId_idx" ON "EpisodeDownloadDedup"("recordingId");
CREATE INDEX "EpisodeDownloadDedup_createdAt_idx" ON "EpisodeDownloadDedup"("createdAt");

CREATE TABLE "EpisodeDownloadDaily" (
  "recordingId" TEXT NOT NULL,
  "day" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "count" INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY ("recordingId", "day", "source")
);

CREATE INDEX "EpisodeDownloadDaily_recordingId_idx" ON "EpisodeDownloadDaily"("recordingId");
