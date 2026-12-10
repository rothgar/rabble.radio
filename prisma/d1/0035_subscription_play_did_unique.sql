-- Caps a did at one live Google Play subscription row (issue #484 security
-- audit): Subscription's own unique index is on (provider, externalId),
-- which two different purchase tokens never collide on, so two concurrent
-- first purchases for the same did (two devices, a duplicate tap) could
-- both find no existing row and both create one. syncPlaySubscription
-- (src/lib/subscriptions.ts) re-reads and reconciles against whichever row
-- won when its own create loses this race. Not representable in
-- prisma/schema.prisma -- Prisma's schema language has no partial-index
-- syntax.
CREATE UNIQUE INDEX "Subscription_did_play_key" ON "Subscription"("did") WHERE "provider" = 'play';
