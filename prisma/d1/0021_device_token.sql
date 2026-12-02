-- FCM device tokens for native push (issue #374): the Android/iOS
-- counterpart of PushSubscription, sent through the same sendPushToUser
-- fan-out.
CREATE TABLE "DeviceToken" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "did" TEXT NOT NULL,
  "token" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "appVersion" TEXT,
  "failures" INTEGER NOT NULL DEFAULT 0,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "lastUsedAt" DATETIME
);

CREATE UNIQUE INDEX "DeviceToken_token_key" ON "DeviceToken"("token");
CREATE INDEX "DeviceToken_did_idx" ON "DeviceToken"("did");
