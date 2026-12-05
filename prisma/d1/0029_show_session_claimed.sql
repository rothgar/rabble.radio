-- Ties a ShowSession to its weekly show slot (issue #555): a session a
-- refused claim's rollback failed to delete must not be reusable for free
-- by the next start just because it's still open. Existing open rows
-- predate this column and are assumed legitimately claimed (the race this
-- closes is rare), so they default to true; everything else defaults to
-- false until `markSessionClaimed` runs.
ALTER TABLE "ShowSession" ADD COLUMN "claimed" BOOLEAN NOT NULL DEFAULT false;
UPDATE "ShowSession" SET "claimed" = true WHERE "endedAt" IS NULL;
