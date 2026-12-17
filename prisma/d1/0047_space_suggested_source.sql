-- Issue #1006: mark the automatic suggested placeholders and record which
-- source produced them. Null for regular shows and for hostless
-- placeholders an admin created by hand; non-null only for the automatic
-- placeholders the cron creates (e.g. "bsky:<topicId>", "espn:<eventId>",
-- "evergreen:<topic>"). The cron reads this back to keep a topic or game
-- from being re-suggested within six hours.
ALTER TABLE "Space" ADD COLUMN "suggestedSource" TEXT;
