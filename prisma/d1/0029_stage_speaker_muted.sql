-- A host mute recorded against the seat (issue #554), so the LiveKit
-- webhook's reconnect restore can tell a host-muted speaker apart from the
-- normal seated-speaker case it otherwise restores the mic for.
ALTER TABLE "StageSpeaker" ADD COLUMN "muted" BOOLEAN NOT NULL DEFAULT false;
