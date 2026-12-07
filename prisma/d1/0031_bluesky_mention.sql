-- BlueskyMention: a post that mentioned, replied to or quoted the
-- rabble.radio account, captured by the mentions watcher (issue #670) every
-- cron tick. Deduped on the unique "uri", like Space.announcedAt dedups the
-- popular-show watcher, so a missed tick never double-inserts a mention.
CREATE TABLE "BlueskyMention" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "uri" TEXT NOT NULL,
  "authorDid" TEXT NOT NULL,
  "authorHandle" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "text" TEXT,
  "indexedAt" DATETIME NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE UNIQUE INDEX "BlueskyMention_uri_key" ON "BlueskyMention"("uri");
CREATE INDEX "BlueskyMention_indexedAt_idx" ON "BlueskyMention"("indexedAt");
