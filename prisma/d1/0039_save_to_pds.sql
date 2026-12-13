-- Per-show opt-in to also save each recording to the host's own PDS as a
-- blob (issue #923). The copy is public to anyone with the host's DID and
-- the blob's CID, so the host is expected to tell the people on stage
-- before it happens.
ALTER TABLE "Space" ADD COLUMN "saveToPds" BOOLEAN NOT NULL DEFAULT false;
