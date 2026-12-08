-- App Store: remember which transaction a Subscription row currently
-- reflects (issue #784). Apple reuses one `originalTransactionId` across a
-- lapse-and-resubscribe, minting a new, higher `transactionId` for each
-- renewal/resubscribe. Recording the newest one lets a later, different
-- transaction move a `revoked` row back to `active` (a resubscribe) while a
-- replayed or late-arriving refund of an *earlier* period can't clobber a
-- newer one. NULL on rows written before this column existed.
ALTER TABLE "Subscription" ADD COLUMN "lastTransactionId" TEXT;
