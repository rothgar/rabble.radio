-- Show card metrics (issue #458): a running share count, batched the same
-- way as reactionCount (src/lib/share-buffer.ts), fed by a tap of Share on
-- Bluesky or Copy link. No identity column: every tap counts, no dedupe, so
-- an anonymous listener's share counts the same as a signed-in one.
ALTER TABLE "Space" ADD COLUMN "shareCount" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ShowShare" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "spaceId" TEXT NOT NULL,
  "sessionId" TEXT,
  "kind" TEXT NOT NULL DEFAULT 'share',
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ShowShare_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "ShowShare_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ShowSession" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "ShowShare_spaceId_createdAt_idx" ON "ShowShare"("spaceId", "createdAt");
CREATE INDEX "ShowShare_sessionId_idx" ON "ShowShare"("sessionId");
