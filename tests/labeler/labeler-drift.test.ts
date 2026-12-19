// @vitest-environment node
//
// The app keeps its own copies of the labeler's subject-validation constants
// (src/lib/show-labels.ts) so it can tell a 400 that is the labeler's own
// validation refusal from one that is not (issue #1089). Those copies must stay
// in lockstep with the labeler's, or the app will misclassify a 400 and either
// drop a live label's tracking row or keep retrying a label that can never be
// issued. This test fails CI if the two copies drift apart.
//
// The value list (ALLOWED_LABEL_VALUES) is pinned both here and by the
// slug-list drift test in admin-labels.test.ts.

import { describe, it, expect } from 'vitest';
import {
  ALLOWED_LABEL_VALUES,
  AT_URI_RE as LABELER_AT_URI_RE,
  DID_RE as LABELER_DID_RE,
  MAX_SRC_LENGTH,
} from '../../labeler/src/validation.js';
import {
  AT_URI_RE,
  DID_RE,
  MAX_SUBJECT_LENGTH,
} from '../../src/lib/show-labels.js';
import { TOPIC_SLUGS } from '../../src/lib/show-topics.js';

// Two regexes are behaviourally identical iff their source and flags match.
function expectSameRegex(app: RegExp, labeler: RegExp, what: string) {
  expect(app.source, `${what} source drifted from the labeler's`).toBe(
    labeler.source,
  );
  expect(app.flags, `${what} flags drifted from the labeler's`).toBe(
    labeler.flags,
  );
}

describe('app/labeler subject-validation drift (issue #1089)', () => {
  it('app AT_URI_RE matches the labeler\'s', () => {
    expectSameRegex(AT_URI_RE, LABELER_AT_URI_RE, 'AT_URI_RE');
  });

  it('app DID_RE matches the labeler\'s', () => {
    expectSameRegex(DID_RE, LABELER_DID_RE, 'DID_RE');
  });

  it('app MAX_SUBJECT_LENGTH matches the labeler\'s MAX_SRC_LENGTH', () => {
    expect(MAX_SUBJECT_LENGTH).toBe(MAX_SRC_LENGTH);
  });

  it('app value set (TOPIC_SLUGS) matches the labeler\'s ALLOWED_LABEL_VALUES', () => {
    // The app's value gate is VALID_LABEL_SLUGS = new Set(TOPIC_SLUGS); pin it
    // directly against the labeler's list so a change to how TOPIC_SLUGS is
    // derived can't silently desync the two (admin-labels.test.ts pins the
    // labeler's copy to YOUTUBE_CATEGORIES, not TOPIC_SLUGS).
    expect([...TOPIC_SLUGS].sort()).toEqual([...ALLOWED_LABEL_VALUES].sort());
  });
});
