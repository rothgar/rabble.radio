-- ModerationAction: a ban, unban or kick, written before the effect it
-- records is applied (issue #459). Every actor is recorded, admin or
-- moderator; rows are kept indefinitely.
CREATE TABLE "ModerationAction" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "actorDid" TEXT NOT NULL,
  "actorHandle" TEXT,
  "action" TEXT NOT NULL,
  "targetDid" TEXT NOT NULL,
  "targetHandle" TEXT,
  "reason" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "ModerationAction_createdAt_idx" ON "ModerationAction"("createdAt");
CREATE INDEX "ModerationAction_targetDid_idx" ON "ModerationAction"("targetDid");
CREATE INDEX "ModerationAction_actorDid_idx" ON "ModerationAction"("actorDid");
