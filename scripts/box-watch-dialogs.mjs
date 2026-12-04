// scripts/box-watch-dialogs.mjs — confirmations Claude Code shows after a
// slash command that box-watch types, and the answer that carries the
// command through.
//
// Since Claude Code 2.1.33x, `/model X` (and `/effort Y`) can open
// "Change effort level?  1. Yes, switch to … / 2. No, go back" when the
// switch changes the effort the cached conversation was run at. box-watch
// typed `/model <primary>` into the factory manager on 2026-12-04 and left it
// sitting in that dialog, unable to act, until someone pressed Escape.
//
// Only dialogs listed here are answered, and always with the option that does
// what box-watch asked for; anything else on screen is left to a person.

/** @type {{ name: string, match: RegExp, key: string }[]} */
export const DIALOGS = [
  // "Yes" is option 1: go ahead with the model or effort change just typed.
  { name: 'change-effort', match: /Change effort level\?/, key: '1' },
];

/**
 * The key to press for a known confirmation dialog on the screen, or null.
 * Looks only at the last lines, where an open dialog sits above the prompt.
 * @param {string} screenText
 * @param {number} [tail]
 * @returns {{ name: string, key: string } | null}
 */
export function dialogAnswer(screenText, tail = 25) {
  const lines = String(screenText ?? '').split('\n');
  const bottom = lines.slice(-tail).join('\n');
  for (const d of DIALOGS) {
    if (d.match.test(bottom)) return { name: d.name, key: d.key };
  }
  return null;
}
