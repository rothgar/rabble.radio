-- Stripe subscriptions for Plus and Pro (issue #482): a Subscription table
-- shared by every store (Stripe here; App Store and Google Play add rows in
-- their own issues), and the Stripe customer id the Checkout session and
-- Customer Portal reuse so a subscriber never gets a second Stripe customer.
ALTER TABLE "User" ADD COLUMN "stripeCustomerId" TEXT;

CREATE TABLE "Subscription" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "did" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "externalId" TEXT NOT NULL,
  "plan" TEXT NOT NULL,
  "status" TEXT NOT NULL,
  "currentPeriodEnd" DATETIME,
  "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "User_stripeCustomerId_key" ON "User"("stripeCustomerId");
CREATE UNIQUE INDEX "Subscription_provider_externalId_key" ON "Subscription"("provider", "externalId");
CREATE INDEX "Subscription_did_idx" ON "Subscription"("did");
CREATE INDEX "Subscription_status_idx" ON "Subscription"("status");
