-- Marks whether a person ever deliberately chose their locale (the switcher,
-- or an explicit `locale` on POST /api/push/device), as opposed to it being
-- observed from an Accept-Language header (issue #562). Existing rows read
-- as "never chose": a person who picked a language before this ships
-- re-picks once.
ALTER TABLE "User" ADD COLUMN "localeSetAt" DATETIME;
