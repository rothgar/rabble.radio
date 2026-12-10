-- Per-show podcast customization (issue #857, stage 1). A host can give a
-- show's own feed a title/description of its own and upload square album art;
-- every column is nullable so a show with nothing customised keeps deriving
-- its feed exactly as before, and a lapsed Pro host keeps whatever they
-- already set (only *editing* is plan-gated, not serving).
ALTER TABLE "Space" ADD COLUMN "podcastTitle" TEXT;
ALTER TABLE "Space" ADD COLUMN "podcastDescription" TEXT;
ALTER TABLE "Space" ADD COLUMN "podcastArtKey" TEXT;
ALTER TABLE "Space" ADD COLUMN "podcastArtWidth" INTEGER;
ALTER TABLE "Space" ADD COLUMN "podcastArtHeight" INTEGER;
