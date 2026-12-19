// The labeler's subject/value validation constants, kept in a module that is
// NOT the Worker entrypoint. The Worker (index.ts) imports them for its own
// validation, and the app's drift test (tests/labeler/labeler-drift.test.ts)
// imports them to pin the app's own copies (src/lib/show-labels.ts) in step.
//
// They live here rather than in index.ts on purpose: a Worker's named exports
// are treated as route handlers, so exporting a plain value (a number, a
// RegExp) from the entrypoint would make workerd reject the Worker at startup.
// A sibling module has no such constraint.

// Real AT URIs (at://<did>/<collection>/<rkey>) are well under this; the cap
// stops a mistyped or maliciously long src from persisting a row no consumer
// will ever accept, which the store cannot later delete.
export const MAX_SRC_LENGTH = 256;

// The only label values this labeler may issue: the slugs of
// YOUTUBE_CATEGORIES in src/lib/tags.ts (categoryToSlug in
// src/lib/show-topics.ts), which scripts/labeler-publish-service.mjs publishes
// as the labeler's labelValues. atproto label values are lowercase ASCII with
// hyphens. tests/labeler/admin-labels.test.ts fails CI if the lists drift.
export const ALLOWED_LABEL_VALUES: readonly string[] = [
  'autos-vehicles',
  'comedy',
  'education',
  'entertainment',
  'film-animation',
  'gaming',
  'howto-style',
  'music',
  'news-politics',
  'nonprofits-activism',
  'people-blogs',
  'pets-animals',
  'science-technology',
  'sports',
  'travel-events',
];

// AT URIs look like `at://did:plc:…/app.bsky.feed.post/3abc`. The DID part
// contains colons, so the WHATWG URL parser cannot parse them; this check
// keeps the Worker free of the full @atproto/api client.
export const AT_URI_RE = /^at:\/\/[A-Za-z0-9._~:-]+(?:\/[A-Za-z0-9._~-]+)*\/?$/;

// A DID (did:<method>:<method-specific-id>), e.g. the host's own `did:plc:…`
// account, which is the subject of the account-level rollup label.
export const DID_RE = /^did:[a-z][a-z0-9+.-]*:[A-Za-z0-9._~:-]+$/;
