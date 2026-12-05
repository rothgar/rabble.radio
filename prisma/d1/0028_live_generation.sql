-- End/start race fix (issue #557): a per-Space generation bumped by every
-- isLive flip, so an "end" still working through its slow teardown can
-- guard its late close of the ShowSession against a concurrent "start"
-- that reused it, and back off instead of orphaning the live flag.
ALTER TABLE "Space" ADD COLUMN "liveGeneration" INTEGER NOT NULL DEFAULT 0;
