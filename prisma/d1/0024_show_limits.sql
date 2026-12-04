-- Per-host overrides of the default show limits (issue #476): a platform
-- admin can gift a host a bigger audience and/or a longer show, with an
-- optional expiry. Null fields mean "use the defaults"
-- (src/lib/show-limits.ts#showLimitsFor); an expired limitsUntil is treated
-- the same as no override.
ALTER TABLE "User" ADD COLUMN "maxListeners" INTEGER;
ALTER TABLE "User" ADD COLUMN "maxShowMinutes" INTEGER;
ALTER TABLE "User" ADD COLUMN "limitsUntil" DATETIME;
