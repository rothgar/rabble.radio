// tests/design/primitives.test.ts
//
// Ratchet for the shared design primitives (#921). These tests only ever get
// stricter: they freeze the current set of hand-rolled equivalents so the code
// can only move toward the shared primitives in src/components/ui/, never
// away from them. Fix an offender, then delete its line from FROZEN.

import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const SRC = join(ROOT, 'src');

function* walk(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) yield* walk(p);
    else yield p;
  }
}

const rel = (f: string) => relative(ROOT, f).split('\\').join('/');

// A line is a 44px-floor + horizontal-padding offender when it carries both a
// minimum-height floor (min-h-touch / h-11) and horizontal padding (px-/pl-/
// pr-). That combination means an element is sizing itself like a button
// instead of delegating to ui/Button.
function isOffenderLine(line: string): boolean {
  const floor = /\bmin-h-touch\b/.test(line) || /\bh-11\b/.test(line);
  const hPad = /(^|\s)(px|pl|pr)-[a-zA-Z0-9.]+/.test(line);
  return floor && hPad;
}

describe('primitive ratchet (#921)', () => {
  it('rule 1: no file outside src/components/ui imports PlanRing', () => {
    const offenders: string[] = [];
    for (const f of walk(SRC)) {
      const r = rel(f);
      if (r.startsWith('src/components/ui/')) continue;
      const src = readFileSync(f, 'utf8');
      // An import statement (single- or multi-line) that pulls in PlanRing.
      if (/import\b[^;]*\bPlanRing\b/.test(src)) offenders.push(r);
    }
    expect(
      offenders,
      `these files import PlanRing outside src/components/ui/: ${offenders.join(', ')}`
    ).toEqual([]);
  });

  it('rule 2: no --color-neutral- token outside globals.css', () => {
    const offenders: string[] = [];
    for (const f of walk(SRC)) {
      const r = rel(f);
      if (r === 'src/app/globals.css') continue;
      if (readFileSync(f, 'utf8').includes('--color-neutral-')) offenders.push(r);
    }
    expect(
      offenders,
      `--color-neutral- must only live in globals.css, found in: ${offenders.join(', ')}`
    ).toEqual([]);
  });

  it('rule 3: no new 44px-floor + horizontal-padding offenders', () => {
    // FROZEN is the frozen set of offenders that predate this ratchet. The
    // ratchet only allows the set to shrink: convert one to ui/Button and drop
    // its line here. A NEW offender is a failure until it is either converted
    // or (deliberately) added to FROZEN.
    const FROZEN = new Set([
      'src/app/admin/page.tsx::className="h-11 min-h-touch rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 text-body text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"',
      'src/app/admin/page.tsx::className="h-11 min-h-touch w-full max-w-sm rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 text-body text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"',
      'src/app/admin/usage/page.tsx::className="h-11 min-h-touch rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 text-body text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"',
      'src/app/hosts/[handle]/page.tsx::className="inline-flex min-h-touch items-center rounded-md border border-[var(--color-border)] px-3 text-sm font-medium text-[var(--color-accent-2-700)] hover:bg-[var(--color-ink-muted)]"',
      'src/app/page.tsx::className="inline-flex min-h-touch items-center rounded-full border border-[var(--color-border-strong)] px-3 text-label text-[var(--color-text)] hover:bg-[var(--color-surface-raised)]"',
      'src/app/podcast/[handle]/show/[id]/page.tsx::className="inline-flex min-h-touch items-center rounded-md border border-[var(--color-border)] px-3 text-sm font-medium text-[var(--color-accent-2-700)] hover:bg-[var(--color-ink-muted)]"',
      'src/components/AddToCalendar.tsx::className="inline-flex min-h-touch min-w-touch items-center gap-1.5 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-raised)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]"',
      "src/components/AdminUserActions.tsx::'min-h-touch w-24 rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-2 py-1 text-body text-[var(--color-text)] focus:border-[var(--color-accent)] focus:outline-none';",
      'src/components/AndroidBetaSignup.tsx::className="min-h-touch w-full rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 text-body text-[var(--color-text)] placeholder:text-[var(--color-text-tertiary)] focus:border-[var(--color-accent)] focus:outline-none"',
      'src/components/AppInstallBanner.tsx::className="inline-flex min-h-touch shrink-0 items-center rounded-sm border border-[var(--color-border)] bg-[var(--color-accent)] px-3 text-label font-semibold text-white"',
      "src/components/AudiencePicker.tsx::'flex min-h-touch min-w-touch flex-col items-start rounded-md border px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:opacity-40 ' +",
      'src/components/AudienceRows.tsx::className="inline-flex min-h-touch min-w-touch shrink-0 items-center justify-center gap-1 rounded-full bg-[var(--color-accent)] px-3 py-1 text-xs font-medium text-white transition-colors hover:bg-[var(--color-accent-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-200)]"',
      "src/components/BottomControlBar.tsx::'inline-flex min-h-touch min-w-0 flex-1 items-center justify-center gap-2 rounded-full px-3 py-2 text-sm font-semibold pressable focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]';",
      "src/components/CreateSpaceForm.tsx::'flex min-h-touch min-w-touch flex-col items-start rounded-md border px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:opacity-40 ' +",
      "src/components/CreateSpaceForm.tsx::'min-h-touch rounded-full border px-3 py-1.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ' +",
      'src/components/CreateSpaceForm.tsx::className="inline-flex min-h-touch items-center gap-1.5 rounded-md bg-[var(--color-accent)] px-4 text-sm font-medium text-white pressable hover:bg-[var(--color-accent-hover)] disabled:opacity-50"',
      'src/components/CreateSpaceForm.tsx::className="inline-flex min-h-touch items-center rounded-md border border-[var(--color-border)] px-4 text-sm hover:bg-[var(--color-ink-muted)]"',
      'src/components/FeedbackButton.tsx::className="h-11 rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 text-body text-[var(--color-text)]"',
      'src/components/LanguageSwitcher.tsx::className={`inline-flex min-h-touch items-center rounded-sm px-2 text-caption transition-colors hover:bg-[var(--color-ink-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-2)] ${',
      'src/components/NocturneShell.tsx::className="sticky top-0 z-30 flex min-h-touch items-center justify-between border-b border-[var(--color-divider)] bg-[var(--color-bg-translucent)] px-4 py-3 backdrop-blur sm:px-6"',
      'src/components/SearchBox.tsx::className="h-11 w-full rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] py-2 pl-10 pr-11 text-body text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"',
      "src/components/ShowDetailsForm.tsx::'inline-flex min-h-touch min-w-touch items-center rounded-full border px-3 text-label font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ' +",
      'src/components/ShowDetailsForm.tsx::className="inline-flex min-h-touch items-center justify-center rounded-sm bg-[var(--color-accent)] px-4 text-label font-semibold text-white transition-colors hover:bg-[var(--color-accent-hover)] disabled:pointer-events-none disabled:opacity-40"',
      'src/components/StageInviteEntry.tsx::className="flex min-h-touch w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]"',
      'src/components/StageInviteEntry.tsx::className="h-11 w-full rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] py-2 pl-10 pr-3 text-body text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent)] focus:outline-none focus:ring-1 focus:ring-[var(--color-accent)]"',
      'src/components/TipHostButton.tsx::className="h-11 rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 text-body text-[var(--color-text)]"',
      'src/components/TipHostButton.tsx::className={`min-h-touch rounded-[var(--radius-md)] border px-4 text-sm font-semibold ${',
      'src/components/UserMenu.tsx::className="flex min-h-touch w-full items-center rounded-md px-2 text-left text-[var(--color-error-text)] hover:bg-[var(--color-ink-muted)]"',
      'src/components/UserMenu.tsx::className="flex min-h-touch w-full items-center rounded-md px-2 text-left text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]"',
    ]);

    const offenders: string[] = [];
    for (const f of walk(SRC)) {
      const r = rel(f);
      if (r.startsWith('src/components/ui/')) continue;
      if (!/\.(ts|tsx)$/.test(f)) continue;
      for (const line of readFileSync(f, 'utf8').split('\n')) {
        if (!isOffenderLine(line)) continue;
        const sig = `${r}::${line.trim().replace(/\s+/g, ' ')}`;
        if (!FROZEN.has(sig)) offenders.push(sig);
      }
    }
    expect(
      offenders,
      'New 44px-floor + horizontal-padding offenders (convert to ui/Button, or add to FROZEN deliberately):\n' +
        offenders.join('\n')
    ).toEqual([]);
  });
});
