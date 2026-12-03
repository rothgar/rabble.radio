// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { findBlockers, planBlocked } from '../../scripts/box-watch-blocked.mjs';

// scripts/box-watch-blocked.mjs: box-watch's rule for taking `status/blocked`
// off an issue once the issues it waits on are closed.

describe('findBlockers', () => {
  it.each([
    ['Blocked by #418 (one gate in join()).', [418]],
    ['Android parity: raised hands (follow-up to #429)', [429]],
    ['This depends on #418 and waits for #429.', [418, 429]],
    ['blocked on #12, then blocked on #12 again', [12]],
    ['Needs #77 merged first.', [77]],
    ['Follow up of #5', [5]],
    ['Blocking on #418 landing (the web side).', [418]],
    ['Blocked until #9 ships', [9]],
  ])('reads %j', (text, want) => {
    expect(findBlockers(text)).toEqual(want);
  });

  it('ignores plain mentions and the issue itself', () => {
    expect(findBlockers('See #418 for context. Closes #440.')).toEqual([]);
    expect(findBlockers('Blocked by #440, blocked by #418', 440)).toEqual([418]);
  });

  it('tolerates empty text', () => {
    expect(findBlockers(undefined)).toEqual([]);
  });
});

describe('planBlocked', () => {
  it('asks the owner when nothing is named', () => {
    expect(planBlocked([], {}).action).toBe('owner');
  });

  it('waits while a blocker is open or unknown', () => {
    const plan = planBlocked([418, 429], { 418: { state: 'CLOSED', stateReason: 'COMPLETED' }, 429: { state: 'OPEN' } });
    expect(plan).toEqual({ action: 'wait', reason: 'waiting on #429' });
    expect(planBlocked([1], { 1: { state: 'UNKNOWN' } }).action).toBe('wait');
    expect(planBlocked([1], {}).action).toBe('wait');
  });

  it('asks the owner when a blocker was closed as not planned', () => {
    const plan = planBlocked([418], { 418: { state: 'CLOSED', stateReason: 'NOT_PLANNED' } });
    expect(plan).toEqual({ action: 'owner', reason: '#418 closed as not planned' });
  });

  it('unblocks once every blocker is closed as completed', () => {
    const plan = planBlocked([418, 429], {
      418: { state: 'CLOSED', stateReason: 'COMPLETED' },
      429: { state: 'CLOSED', stateReason: null },
    });
    expect(plan).toEqual({ action: 'unblock', reason: '#418, #429 closed' });
  });
});
