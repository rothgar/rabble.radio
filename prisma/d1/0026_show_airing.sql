-- Weekly show allowance integrity fix (issue #479): counting ShowSession
-- rows let a host bypass the weekly cap by deleting an aired show (its
-- ShowSession cascade-deletes with the Space) and recreating it. ShowAiring
-- is written once per fresh show start and has no foreign key to Space or
-- ShowSession, so it survives either being deleted.
CREATE TABLE "ShowAiring" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "hostDid" TEXT NOT NULL,
  "spaceId" TEXT NOT NULL,
  "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "ShowAiring_hostDid_startedAt_idx" ON "ShowAiring"("hostDid", "startedAt");
