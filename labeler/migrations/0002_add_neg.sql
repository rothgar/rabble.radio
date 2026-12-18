-- Issue #1057: the labeler can now issue negation (retraction) labels.
--
-- `neg` records whether a label is a negation (retraction) of a previously
-- issued (src, val) label. It is part of the signed label payload, so it must
-- be persisted exactly as it was signed. Existing rows predate negation and are
-- all positive, hence the NOT NULL DEFAULT 0 backfill.

ALTER TABLE labels ADD COLUMN neg INTEGER NOT NULL DEFAULT 0;
