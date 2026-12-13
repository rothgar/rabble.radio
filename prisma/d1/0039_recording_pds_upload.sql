-- PDS upload tracking for recordings: a host can keep a durable copy of a
-- recording on their own PDS. `pdsUploadStatus` is NULL until an upload is
-- attempted, then one of "pending", "success", "failed" or "skipped"; the
-- other columns fill in as the upload progresses.
ALTER TABLE "Recording" ADD COLUMN "pdsUploadStatus" TEXT;
ALTER TABLE "Recording" ADD COLUMN "pdsBlobCid" TEXT;
ALTER TABLE "Recording" ADD COLUMN "pdsRecordUri" TEXT;
ALTER TABLE "Recording" ADD COLUMN "pdsUploadError" TEXT;
