-- Capability-URL podcast feed of every host a listener follows (issue #241).
ALTER TABLE "User" ADD COLUMN "followingFeedToken" TEXT;
CREATE UNIQUE INDEX "User_followingFeedToken_key" ON "User"("followingFeedToken");
