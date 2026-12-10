-- One row per refused POST /api/subscriptions/play/verify attempt (issue
-- #901): a token Google rejected as not a purchase, or a refusal by the route
-- itself (account mismatch, unaccepted test purchase, unknown product). A real
-- purchase always verifies, so a row here is junk traffic.
--
-- The route reads it two ways:
--   * an account with enough recent refusals is backed off, so a looping
--     account stops holding a slot in the per-account limit;
--   * an account with a recent refusal is capped at a lower share of the
--     deployment-wide ceiling, reserving the top of it for accounts making
--     their first call in the window with no recent refusal (honest buyers),
--     so a fleet of looping accounts cannot starve a real buyer out of
--     verification.
CREATE TABLE "PlayVerifyFailure" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "did" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "PlayVerifyFailure_did_createdAt_idx" ON "PlayVerifyFailure"("did", "createdAt");
CREATE INDEX "PlayVerifyFailure_createdAt_idx" ON "PlayVerifyFailure"("createdAt");
