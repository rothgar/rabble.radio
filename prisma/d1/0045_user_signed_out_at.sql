-- Issue #997: track whether a user has signed out so the follow-resync cron
-- can skip them. Set on sign-out (src/app/api/auth/logout), cleared on the
-- next sign-in (src/app/api/auth/bluesky/callback). Non-null means the user
-- has signed out and not returned, so the cron leaves their Bluesky grant
-- alone instead of making an authenticated read on their behalf.
ALTER TABLE "User" ADD COLUMN "signedOutAt" DATETIME;
