-- Issue #1004: shows belong to one language. New rows take their language
-- from the creator (src/app/api/spaces/route.ts); the column defaults to
-- 'en' for any row created before this migration's backfill ran.
ALTER TABLE "Space" ADD COLUMN "language" TEXT NOT NULL DEFAULT 'en';

-- Backfill from the title: any kana or kanji means Japanese, otherwise
-- English. The GLOB ranges cover hiragana/katakana (incl. halfwidth) and
-- CJK ideographs (base block and extension A); the CJK compatibility
-- ideographs (U+F900-F9FF) are a rare legacy set and are left out.
-- This title rule is the backfill's only use; new rows get their language
-- from the creator's locale.
UPDATE "Space"
SET "language" = 'ja'
WHERE "title" GLOB '*[*あ-ヿｦ-ﾝ一-鿿㐀-䶿]*';
