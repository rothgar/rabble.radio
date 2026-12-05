// tests/scripts/release-version.test.ts
//
// releaseVersion() and its parts from scripts/lib/release-version.mjs: a
// tag push takes the tag's own version, a main-branch build takes the next
// patch after the newest release tag, a pre-release tag is never "the
// newest", and no tags yet still produces a version.

import { describe, expect, it } from 'vitest';
import { isReleaseTag, newestReleaseTag, nextPatch, releaseVersion } from '../../scripts/lib/release-version.mjs';

describe('isReleaseTag', () => {
  it('accepts a plain vX.Y.Z tag', () => {
    expect(isReleaseTag('v0.3.0')).toBe(true);
  });

  it('rejects a pre-release tag', () => {
    expect(isReleaseTag('v0.3.0-rc1')).toBe(false);
    expect(isReleaseTag('v0.3.0-beta.2')).toBe(false);
  });

  it('rejects anything that is not a tag at all', () => {
    expect(isReleaseTag('main')).toBe(false);
    expect(isReleaseTag('v1')).toBe(false);
  });
});

describe('newestReleaseTag', () => {
  it('picks the highest semver, not the lexically last', () => {
    expect(newestReleaseTag(['v0.9.0', 'v0.10.0', 'v0.2.0'])).toBe('v0.10.0');
  });

  it('ignores pre-release tags', () => {
    expect(newestReleaseTag(['v0.2.0', 'v0.3.0-rc1'])).toBe('v0.2.0');
  });

  it('is null with no tags yet', () => {
    expect(newestReleaseTag([])).toBeNull();
    expect(newestReleaseTag(['v0.3.0-rc1'])).toBeNull();
  });
});

describe('nextPatch', () => {
  it('increases the patch component', () => {
    expect(nextPatch('v0.3.0')).toBe('0.3.1');
  });

  it('is 0.0.1 with no tag yet', () => {
    expect(nextPatch(null)).toBe('0.0.1');
  });
});

describe('releaseVersion', () => {
  it('is the tag itself on a tag push', () => {
    expect(releaseVersion({ refType: 'tag', refName: 'v0.3.0', tags: ['v0.2.0'] })).toBe('0.3.0');
  });

  it('is the next patch after the newest tag on a branch push', () => {
    expect(releaseVersion({ refType: 'branch', refName: 'main', tags: ['v0.2.0', 'v0.3.0'] })).toBe('0.3.1');
  });

  it('is 0.0.1 on a branch push with no tags yet', () => {
    expect(releaseVersion({ refType: 'branch', refName: 'main', tags: [] })).toBe('0.0.1');
  });

  it('falls back to the next patch for a non-release tag (e.g. a manual run off a branch)', () => {
    expect(releaseVersion({ refType: 'branch', refName: 'some-feature', tags: ['v0.3.0'] })).toBe('0.3.1');
  });
});
