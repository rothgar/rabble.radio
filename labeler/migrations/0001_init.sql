-- Rabble atproto labeler: label store.
--
-- One row per emitted label. `seq` is a monotonic sequence that serves both as
-- the pagination cursor for queryLabels and the sequence number for the
-- subscribeLabels stream, so a single table backs both the pull and push paths.

CREATE TABLE IF NOT EXISTS labels (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  src TEXT NOT NULL,          -- AT URI the label applies to
  val TEXT NOT NULL,          -- the label value
  cts TEXT NOT NULL,          -- creation time, RFC 3339 / ISO-8601
  sig TEXT NOT NULL           -- base64url secp256k1 signature over the DRISL encoding
);

-- queryLabels matches on the AT URI (exact or prefix).
CREATE INDEX IF NOT EXISTS idx_labels_src ON labels (src);
