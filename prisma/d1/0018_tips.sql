-- Stripe Checkout tips (issue #260): a listener tips a host; the webhook
-- flips a Tip from "pending" to "paid" once Stripe confirms payment, and
-- stamps the host's first tip so the supporter badge can show beside their
-- name wherever a host is listed.
ALTER TABLE "User" ADD COLUMN "firstTipAt" DATETIME;

CREATE TABLE "Tip" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "hostDid" TEXT NOT NULL,
  "spaceId" TEXT,
  "amountCents" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'usd',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "stripeCheckoutSessionId" TEXT NOT NULL,
  "stripePaymentIntentId" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "paidAt" DATETIME
);

CREATE UNIQUE INDEX "Tip_stripeCheckoutSessionId_key" ON "Tip"("stripeCheckoutSessionId");
CREATE INDEX "Tip_hostDid_idx" ON "Tip"("hostDid");
CREATE INDEX "Tip_status_idx" ON "Tip"("status");
