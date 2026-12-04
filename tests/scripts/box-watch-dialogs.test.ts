// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { dialogAnswer } from '../../scripts/box-watch-dialogs.mjs';

// scripts/box-watch-dialogs.mjs: which confirmation box-watch answers after
// typing `/model` or `/effort`, so a box isn't left stuck in a dialog.

const effortDialog = [
  '❯ /model claude-sonnet-5',
  '  ⎿  Set model to Sonnet 5 and saved as your default for new sessions',
  '▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔',
  '  Change effort level?',
  '  Your next response will be slower and use more tokens',
  '  ❯ 1. Yes, switch to auto',
  '    2. No, go back',
  '  Enter to confirm · Esc to cancel',
].join('\n');

describe('dialogAnswer', () => {
  it('answers the effort-level confirmation with option 1', () => {
    expect(dialogAnswer(effortDialog)).toEqual({ name: 'change-effort', key: '1' });
  });

  it('is null at an ordinary prompt', () => {
    expect(dialogAnswer('● Done.\n❯ \n  ⏵⏵ bypass permissions on')).toBeNull();
    expect(dialogAnswer('')).toBeNull();
  });

  it('ignores the words far above the bottom of the screen (a transcript mentioning them)', () => {
    const screen = ['Change effort level? was discussed earlier', ...Array(40).fill('● working…'), '❯ '].join('\n');
    expect(dialogAnswer(screen)).toBeNull();
  });

  it('leaves other dialogs to a person', () => {
    expect(dialogAnswer('  Do you want to proceed?\n  ❯ 1. Yes\n    2. No')).toBeNull();
  });
});
