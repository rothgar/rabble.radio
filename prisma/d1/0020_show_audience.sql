-- Invite-only shows (issue #331): a show's audience is "public" (default),
-- "followers" (only people who follow the host), "following" (only people
-- the host follows) or "invited" (only the DIDs in ShowInvite).
ALTER TABLE "Space" ADD COLUMN "audience" TEXT NOT NULL DEFAULT 'public';

CREATE TABLE "ShowInvite" (
  "spaceId" TEXT NOT NULL,
  "did" TEXT NOT NULL,
  "handle" TEXT,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("spaceId", "did"),
  CONSTRAINT "ShowInvite_spaceId_fkey" FOREIGN KEY ("spaceId") REFERENCES "Space" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "ShowInvite_did_idx" ON "ShowInvite"("did");
