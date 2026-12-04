-- Cached Bluesky follower/follows counts for the host eligibility check (issue #475).
CREATE TABLE "ProfileCountCache" (
  "did" TEXT NOT NULL PRIMARY KEY,
  "followersCount" INTEGER NOT NULL DEFAULT 0,
  "followsCount" INTEGER NOT NULL DEFAULT 0,
  "fetchedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
