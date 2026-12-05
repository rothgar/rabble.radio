-- Google Play subscriptions for Plus and Pro (issue #484): the opaque id
-- sent to Play as `obfuscatedAccountId` on purchase, mapped back to a did
-- when verifying a purchase token or handling a Real-time Developer
-- Notification. The Subscription table itself (issue #482) already has a
-- generic "provider" column; "play" rows land in it with no schema change.
ALTER TABLE "User" ADD COLUMN "playAccountId" TEXT;

CREATE UNIQUE INDEX "User_playAccountId_key" ON "User"("playAccountId");
