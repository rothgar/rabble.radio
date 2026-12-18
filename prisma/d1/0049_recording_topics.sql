-- Issue #1026: store the 0-3 auto-classified topic slugs on each recording.
-- A JSON array of slugs drawn from the fixed YouTube-category list in
-- src/lib/tags.ts (e.g. '["music","gaming"]'), produced by a small LLM call
-- over the show's transcript. NULL until a recording has been classified.
ALTER TABLE "Recording" ADD COLUMN "topics" TEXT;
