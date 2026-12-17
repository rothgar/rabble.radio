-- Issue #980: order the follow-resync queue by last attempt so a user whose
-- resync keeps failing (or whose PDS hangs) rotates to the back of the queue
-- instead of holding the head slot — and the tick's time budget — of every
-- tick. NULL (never attempted) sorts first in the queue's ASC order.
ALTER TABLE "User" ADD COLUMN "followsResyncAttemptedAt" DATETIME;
