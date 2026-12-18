-- The per-show PDS-copy decision is computed server-side (showSavesToPds in
-- src/lib/spaces.ts), so this column is unused; drop it.
ALTER TABLE "Space" DROP COLUMN "saveToPds";
