-- Issue #1029: let a host remove an auto-applied topic label from their show.
-- A JSON array of topic slugs (e.g. '["gaming"]') the host dismissed; the
-- labels are suppressed in stations/search and on the host's own show card.
-- NULL when nothing has been removed.
ALTER TABLE "Space" ADD COLUMN "excludedTopics" TEXT;
