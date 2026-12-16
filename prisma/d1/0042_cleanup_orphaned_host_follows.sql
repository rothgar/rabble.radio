-- One-off cleanup (issue #973): drop imported HostFollow rows whose host has
-- no rabble account (no User row). Such rows can never fire a notification —
-- the host can't go on air here — and they were created before the import was
-- filtered to rabble accounts only. Manual follows are untouched. Idempotent:
-- a second run matches nothing.
DELETE FROM "HostFollow"
WHERE "source" = 'import'
  AND NOT EXISTS (SELECT 1 FROM "User" u WHERE u."did" = "HostFollow"."hostDid");
