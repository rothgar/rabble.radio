-- App Store account-token-to-did mapping (issue #483): the UUID the iOS app
-- sets as a StoreKit 2 purchase's appAccountToken, so src/lib/app-store.ts
-- can resolve Apple's signed transactions and Server Notifications V2
-- payloads (which carry the token but never a did) back to a user.
CREATE TABLE "AppStoreAccountToken" (
  "token" TEXT NOT NULL PRIMARY KEY,
  "did" TEXT NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "AppStoreAccountToken_did_idx" ON "AppStoreAccountToken"("did");
