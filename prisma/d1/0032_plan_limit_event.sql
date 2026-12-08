-- PlanLimitEvent (issue #727): one row per refusal or cap-hit caused by a
-- plan limit, written at the enforcement point itself so the admin usage
-- dashboard can show who hit or went over their limits after the week rolls
-- over, instead of recomputing it from ShowAiring/ShowParticipation.
CREATE TABLE "PlanLimitEvent" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "kind" TEXT NOT NULL,
  "subjectDid" TEXT NOT NULL,
  "plan" TEXT NOT NULL,
  "spaceId" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "PlanLimitEvent_subjectDid_createdAt_idx" ON "PlanLimitEvent"("subjectDid", "createdAt");
CREATE INDEX "PlanLimitEvent_kind_createdAt_idx" ON "PlanLimitEvent"("kind", "createdAt");
