// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { hasLimitBanner } from '../../scripts/box-watch-limit.mjs';

// scripts/box-watch-limit.mjs: the check that has to agree before box-watch
// acts on the LLM judge's "usage_limit" verdict.

const prompt = ['', '─'.repeat(40), '❯ ', '─'.repeat(40), '  ⏵⏵ bypass permissions on · 1 monitor · ↓ to manage'];

describe('hasLimitBanner', () => {
  it.each([
    ["  ⎿  You've hit your 5-hour limit · resets 10:50pm (UTC) · out of usage credits"],
    ['  ⎿  Claude usage limit reached. Your limit will reset at 3pm (America/Los_Angeles).'],
    ['  5-hour limit reached ∙ resets 3am'],
  ])('sees a stopped box: %s', (banner) => {
    expect(hasLimitBanner(['● Checking PR #634.', banner, ...prompt].join('\n'))).toBe(true);
  });

  it('ignores a working box even if the banner wording is on screen', () => {
    const text = ["  ⎿  You've hit your 5-hour limit · resets 10:50pm", '✽ Cerebrating… (3m 35s)', '  ⏵⏵ bypass permissions on · esc to interrupt'].join('\n');
    expect(hasLimitBanner(text)).toBe(false);
  });

  it('ignores limit and reset on different lines (the #635 false positive)', () => {
    const text = [
      '● PR #620 adds the weekly listen limit by plan.',
      '  The counter resets on Monday; checks pass.',
      ...prompt,
    ].join('\n');
    expect(hasLimitBanner(text)).toBe(false);
  });

  it('only reads the bottom of the screen', () => {
    const text = ["You've hit your 5-hour limit · resets 10:50pm", ...Array(20).fill('● working on #629'), ...prompt].join('\n');
    expect(hasLimitBanner(text)).toBe(false);
  });
});
