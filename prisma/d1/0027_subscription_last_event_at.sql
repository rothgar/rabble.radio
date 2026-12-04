-- A late/retried Stripe webhook event can arrive after a newer one; guard
-- against it resurrecting a row syncSubscription already moved on from
-- (issue #482 security review) by recording the timestamp of whichever
-- event (or direct API mutation) last actually wrote the row.
ALTER TABLE "Subscription" ADD COLUMN "lastEventAt" DATETIME;
