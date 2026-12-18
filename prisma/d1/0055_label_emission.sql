-- Issue #1067: track, per (subject, value), the state of a show topic label so
-- retractions are issued only for labels that are actually outstanding, are
-- retried when the labeler rejects or times out on them, and are never re-issued
-- for a label that is not currently outstanding.
--
-- `subject` is a record AT-URI or the host's DID rollup; `value` is a topic
-- slug. One row per (subject, value), updated in place as the label's lifecycle
-- changes. `outstanding` is true while a positive label is live (emitted and
-- accepted, not yet retracted); `pendingRetraction` is true while a retraction
-- has been issued but not yet accepted by the labeler.
CREATE TABLE "LabelEmission" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "subject" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "outstanding" BOOLEAN NOT NULL DEFAULT false,
  "pendingRetraction" BOOLEAN NOT NULL DEFAULT false,
  "updatedAt" DATETIME NOT NULL
);

CREATE UNIQUE INDEX "LabelEmission_subject_value_unique" ON "LabelEmission"("subject", "value");
