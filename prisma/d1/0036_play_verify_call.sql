-- One row per POST /api/subscriptions/play/verify attempt, written before
-- the call to Google so the route can count an account's attempts in the
-- last minute and refuse (429) the ones past the limit.
CREATE TABLE "PlayVerifyCall" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "did" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "PlayVerifyCall_did_createdAt_idx" ON "PlayVerifyCall"("did", "createdAt");
