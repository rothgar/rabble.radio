-- One row per POST /api/subscriptions/play/verify attempt whose token Google
-- rejected (issue #901). A token Google rejects is junk -- a real purchase
-- always verifies -- so this table is the deployment's record of junk traffic.
--
-- The route reads it two ways:
--   * an account that keeps failing is backed off, so a looping account stops
--     holding a slot in the per-account limit;
--   * the deployment-wide ceiling is applied only to these failed attempts, so
--     a fleet of looping accounts can fill it without locking an honest buyer
--     (whose own token verifies) out of verification.
CREATE TABLE "PlayVerifyFailure" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "did" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "PlayVerifyFailure_did_createdAt_idx" ON "PlayVerifyFailure"("did", "createdAt");
CREATE INDEX "PlayVerifyFailure_createdAt_idx" ON "PlayVerifyFailure"("createdAt");
