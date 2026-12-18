// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { authError, dueFindings, openQuestion, stalled, unownedBlockingAudits } from '../../scripts/box-watch-checks.mjs';

// scripts/box-watch-checks.mjs: what box-watch reads off a box's screen
// besides usage limits, and when a finding is worth telling the watcher.

const question = [
  '────────────────────────────────────────────────────────────────────────────────',
  '←  ☐ Plan gate  ☐ Delivery  ✔ Submit  →',
  '',
  "│ Who can customise a show's podcast (title, description, uploaded album art)?",
  '│ Today only Pro can publish episodes into a feed, though any host can flip the',
  '│ feed toggle on.',
  '',
  '❯ 1. Pro only (Recommended)',
  '     Editing the podcast title/description and uploading art needs Pro.',
  '  2. Any host with the feed on',
  '     Any host can set art and text; only publishing episodes stays Pro.',
  '  3. Text free, art Pro',
  '  4. Type something.',
  '────────────────────────────────────────────────────────────────────────────────',
  '  5. Chat about this',
  '',
  'Enter to select · Tab/Arrow keys to navigate · Esc to cancel',
].join('\n');

const revoked = [
  '● Checking PR #841 CI.                                                              │  issue 569 · PR 841',
  '  ⎿  OAuth token revoked · Please run /login                                         │6. Logs (prod): oauth.authorize.fa',
  '✻ Crunched for 55s · done 6:38 PM                                                    │',
  '──────────────────────────────────────────────────────────────────────────────────────────',
  '❯ ',
  '──────────────────────────────────────────────────────────────────────────────────────────',
  '  ⏵⏵ bypass permissions on · 1 monitor · ↓ to manage',
].join('\n');

describe('authError', () => {
  it('sees a revoked token at the bottom of an idle box', () => {
    expect(authError(revoked)).toBe(true);
  });

  it('is false while the box is working, and for login words in the side pane only', () => {
    expect(authError(revoked.replace('↓ to manage', 'esc to interrupt · ↓ to manage'))).toBe(false);
    expect(authError('● Done.                │6. Logs (prod): oauth.authorize.failed\n❯ ')).toBe(false);
  });
});

describe('openQuestion', () => {
  it('reads the question and its options from the picker', () => {
    expect(openQuestion(question)).toEqual({
      question:
        "Who can customise a show's podcast (title, description, uploaded album art)? Today only Pro can publish episodes into a feed, though any host can flip the feed toggle on.",
      options: ['Pro only (Recommended)', 'Any host with the feed on', 'Text free, art Pro'],
    });
  });

  it('keeps only the left pane of the manager screen', () => {
    const managerQuestion = question
      .split('\n')
      .map((l, i) => `${l.padEnd(90)}│${i === 3 ? '7. Trim issue numbers' : ''}`)
      .join('\n');
    expect(openQuestion(managerQuestion)?.question).not.toContain('Trim issue numbers');
  });

  it('is null at an ordinary prompt', () => {
    expect(openQuestion('● Done.\n❯ \n  ⏵⏵ bypass permissions on')).toBeNull();
    expect(openQuestion('')).toBeNull();
  });
});

describe('dueFindings', () => {
  it('reports a finding once, forgets it when it clears, and reports it again if it returns', () => {
    const memo = {};
    expect(dueFindings(memo, [{ key: 'auth:a' }, { key: 'disk' }], 1)).toEqual(['auth:a', 'disk']);
    expect(dueFindings(memo, [{ key: 'auth:a' }, { key: 'disk' }], 2)).toEqual([]);
    expect(dueFindings(memo, [{ key: 'disk' }], 3)).toEqual([]);
    expect(dueFindings(memo, [{ key: 'auth:a' }, { key: 'disk' }], 4)).toEqual(['auth:a']);
  });

  it('waits out a finding\'s delay before reporting it', () => {
    const memo = {};
    const q = [{ key: 'question:b', delayMs: 10 }];
    expect(dueFindings(memo, q, 100)).toEqual([]);
    expect(dueFindings(memo, q, 105)).toEqual([]);
    expect(dueFindings(memo, q, 110)).toEqual(['question:b']);
    expect(dueFindings(memo, q, 200)).toEqual([]);
  });

  it('starts the wait again for a question answered and asked anew', () => {
    const memo = {};
    dueFindings(memo, [{ key: 'question:b', delayMs: 10 }], 0);
    dueFindings(memo, [], 5);
    expect(dueFindings(memo, [{ key: 'question:b', delayMs: 10 }], 12)).toEqual([]);
  });
});

describe('stalled', () => {
  const hour = 3600000;
  const now = 10 * hour;

  it('is true after two quiet hours with ready work and fewer than two workers', () => {
    expect(stalled({ lastActivityAt: now - 3 * hour, readyIssues: 2, workingWorkers: 1, now })).toBe(true);
  });

  it('is false with recent activity, no ready work, enough workers or no data', () => {
    expect(stalled({ lastActivityAt: now - hour, readyIssues: 2, workingWorkers: 0, now })).toBe(false);
    expect(stalled({ lastActivityAt: now - 3 * hour, readyIssues: 0, workingWorkers: 0, now })).toBe(false);
    expect(stalled({ lastActivityAt: now - 3 * hour, readyIssues: 2, workingWorkers: 2, now })).toBe(false);
    expect(stalled({ lastActivityAt: null, readyIssues: 2, workingWorkers: 0, now })).toBe(false);
  });
});

describe('unownedBlockingAudits', () => {
  const blocking = (sha: string, n = 1) => ({ body: `**Security audit:** findings · ${sha} · ${n} blocking\n\n**Blocking**` });
  const pass = (sha: string) => ({ body: `**Security audit:** pass · ${sha}\n\nAll clean.` });
  const pr = (over: object) => ({
    number: 1086,
    title: 'fix(labels): guard',
    headRefName: 'watcher/issue-1083',
    headRefOid: '0bba2295aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    comments: [{ body: 'Watcher: hold this PR' }, blocking('0bba229')],
    ...over,
  });

  it('reports a blocking audit of the current head on a watcher PR', () => {
    expect(unownedBlockingAudits([pr({})])).toEqual([
      { number: 1086, title: 'fix(labels): guard', sha: '0bba229', blocking: 1 },
    ]);
  });

  it('leaves worker PRs to their boxes', () => {
    expect(unownedBlockingAudits([pr({ headRefName: 'discobox/issue-1083' })])).toEqual([]);
  });

  it('ignores an audit of an older head', () => {
    expect(unownedBlockingAudits([pr({ headRefOid: 'c42e32fabbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' })])).toEqual([]);
  });

  it('goes by the latest audit only', () => {
    expect(unownedBlockingAudits([pr({ comments: [blocking('0bba229'), pass('0bba229')] })])).toEqual([]);
  });

  it('ignores findings with nothing blocking', () => {
    expect(unownedBlockingAudits([pr({ comments: [blocking('0bba229', 0)] })])).toEqual([]);
  });
});
