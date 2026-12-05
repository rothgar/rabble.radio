-- Preferred locale for server-written text sent outside a page — push
-- notifications and the Bluesky live status (issue #500). Defaults to the
-- fallback locale (src/lib/locale.ts's DEFAULT_LOCALE) for every existing row.
ALTER TABLE "User" ADD COLUMN "locale" TEXT NOT NULL DEFAULT 'en';
