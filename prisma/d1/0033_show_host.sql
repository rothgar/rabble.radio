-- Co-hosts of record (issue #682): a show's extra hosts, from invite
-- through accept. The owner stays Space.hostId and never has a row here;
-- one copy of ownership, so nothing can drift and existing shows need no
-- backfill. `status` is "pending", "accepted" or "declined"; a pending
-- invite older than 14 days is treated as expired on read (no cron), and
-- expired rows are tidied opportunistically on the next write.
CREATE TABLE "ShowHost" (
  "spaceId" TEXT NOT NULL,
  "did" TEXT NOT NULL,
  "handle" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "invitedBy" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "respondedAt" DATETIME,
  PRIMARY KEY ("spaceId", "did"),
  CONSTRAINT "ShowHost_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ShowHost_did_status_idx" ON "ShowHost"("did", "status");

-- Who published a session's Bluesky live status (issue #682): with
-- co-hosts, the person who ends a show may not be the one who went on
-- air, and endLiveShow must delete the publisher's status record, not
-- the ending caller's. NULL until/unless the status was published.
ALTER TABLE "ShowSession" ADD COLUMN "liveStatusDid" TEXT;
