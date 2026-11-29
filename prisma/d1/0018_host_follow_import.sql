-- Silent Bluesky-follow import + daily resync (issue #240).
ALTER TABLE "HostFollow" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE "User" ADD COLUMN "followsImportedAt" DATETIME;
