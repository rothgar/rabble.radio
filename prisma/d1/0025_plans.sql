-- Admin-gifted plan tier (issue #478): a platform admin can gift a host or
-- listener Plus or Pro (src/lib/plans.ts's `Plan`), with an optional expiry.
-- Null giftPlan means no gift (the user is on Free unless a future
-- Subscription table or platform-admin status says otherwise).
ALTER TABLE "User" ADD COLUMN "giftPlan" TEXT;
ALTER TABLE "User" ADD COLUMN "giftPlanUntil" DATETIME;
