-- Per-user hosting and listening stats and leaderboards (issue #477): a
-- ShowParticipation row covers a whole session, but recordJoin resets leftAt
-- without moving joinedAt on a rejoin, so `leftAt - joinedAt` would count a
-- leave-and-rejoin's away gap as listening. listenSeconds accumulates actual
-- listening time instead, the same way stageSeconds already accumulates
-- stage time, each time the participant steps onto the stage or leaves the
-- room.
ALTER TABLE "ShowParticipation" ADD COLUMN "listenSeconds" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ShowParticipation" ADD COLUMN "listenSince" DATETIME;
