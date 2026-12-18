// tests/scripts/deploy-changes.test.ts
//
// pickDiffBase() and classifyChanges() from scripts/lib/deploy-changes.mjs:
// deploy.yml's "What changed" step. pickDiffBase is the fix for #349 — a
// push's own parent is cancelled-run-blind, so the last successful run
// wins when it's known and is actually an ancestor of this push.

import { describe, expect, it } from 'vitest';
import { classifyChanges, pickDiffBase } from '../../scripts/lib/deploy-changes.mjs';

describe('pickDiffBase', () => {
  it('prefers the last successful run over the push\'s own parent', () => {
    // #331's merge (3ca0c6a) deployed changes; its own run got cancelled by
    // #344 (ab22b04) landing right after, so ab22b04's `before` is 3ca0c6a —
    // skipping 3ca0c6a's changes entirely would reproduce #349.
    const base = pickDiffBase({
      lastSuccessfulSha: '01ef4ab', // last run that actually deployed
      before: '3ca0c6a', // ab22b04's own parent: the cancelled run's commit
      isAncestor: () => true,
    });
    expect(base).toBe('01ef4ab');
  });

  it('falls back to `before` when the last successful run is unknown', () => {
    const base = pickDiffBase({ lastSuccessfulSha: null, before: 'abc123', isAncestor: () => true });
    expect(base).toBe('abc123');
  });

  it('falls back to `before` when the last successful commit is not in local history', () => {
    const base = pickDiffBase({
      lastSuccessfulSha: 'shallow-missing',
      before: 'abc123',
      isAncestor: (ref: string) => ref !== 'shallow-missing',
    });
    expect(base).toBe('abc123');
  });

  it('falls back to `before` when the last successful run is on another branch entirely', () => {
    // A workflow_dispatch run on a feature branch can succeed more recently
    // than the last real deploy of main; its sha exists locally
    // (fetch-depth: 0 pulls every branch) but isn't an ancestor of this push,
    // so treating it as the baseline would silently skip main's own changes
    // — the same failure #349 reports, reached a different way.
    const base = pickDiffBase({
      lastSuccessfulSha: 'feature-branch-sha',
      before: 'abc123',
      isAncestor: (ref: string) => ref !== 'feature-branch-sha',
    });
    expect(base).toBe('abc123');
  });

  it('returns null (do everything) with no usable base at all', () => {
    const base = pickDiffBase({ lastSuccessfulSha: null, before: '', isAncestor: () => true });
    expect(base).toBeNull();
  });
});

describe('classifyChanges', () => {
  it('flags only the tracks whose files changed', () => {
    expect(classifyChanges(['android/app/src/Main.kt'])).toEqual({
      web: false,
      android: true,
      ios: false,
      labeler: false,
    });
    expect(classifyChanges(['ios/Rabble/ShowModel.swift'])).toEqual({
      web: false,
      android: false,
      ios: true,
      labeler: false,
    });
    expect(classifyChanges(['src/app/page.tsx'])).toEqual({
      web: true,
      android: false,
      ios: false,
      labeler: false,
    });
  });

  it('flags only the labeler track for labeler files', () => {
    expect(classifyChanges(['labeler/src/index.ts'])).toEqual({
      web: false,
      android: false,
      ios: false,
      labeler: true,
    });
    expect(classifyChanges(['scripts/labeler-publish-service.mjs'])).toEqual({
      web: false,
      android: false,
      ios: false,
      labeler: true,
    });
  });

  it('flags every track when the workflow itself changed', () => {
    expect(classifyChanges(['.github/workflows/deploy.yml'])).toEqual({
      web: true,
      android: true,
      ios: true,
      labeler: true,
    });
  });

  it('ignores docs-only changes', () => {
    expect(classifyChanges(['docs/DEPLOY.md', 'README.md', 'kanban/board.md'])).toEqual({
      web: false,
      android: false,
      ios: false,
      labeler: false,
    });
  });
});
