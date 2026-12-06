import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every token pairing actually rendered as text must clear WCAG 2.2 AA
 * (4.5:1 — nothing in this design system is large enough text to use the
 * 3:1 large-text allowance) in both the light and dark appearance. See
 * DESIGN.md's Colors > Contrast section for the record of these ratios.
 */

const root = join(__dirname, '..', '..');
const css = readFileSync(join(root, 'src', 'app', 'globals.css'), 'utf8');

function block(selector: string): Map<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no block for ${selector}`);
  const end = css.indexOf('\n}', start);
  const vars = new Map<string, string>();
  for (const m of css.slice(start, end).matchAll(/(--[a-z0-9-]+):\s*([^;]+);/g)) vars.set(m[1], m[2].trim());
  return vars;
}

const light = block(':root');
const dark = block(':root[data-theme="dark"]');

function resolve(name: string, scope: Map<string, string>): string {
  const v = scope.get(name) ?? light.get(name);
  if (v === undefined) throw new Error(`${name} is not defined in globals.css`);
  return v.replace(/var\((--[a-z0-9-]+)\)/g, (_, ref: string) => resolve(ref, scope));
}

type Color = [r: number, g: number, b: number, a: number];

function parseColor(c: string): Color {
  c = c.trim();
  if (c.startsWith('#')) {
    let hex = c.slice(1);
    if (hex.length === 3) hex = hex.split('').map((ch) => ch + ch).join('');
    const n = parseInt(hex, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const m = c.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const parts = m[1].split(',').map((s) => parseFloat(s.trim()));
    return [parts[0], parts[1], parts[2], parts[3] ?? 1];
  }
  throw new Error(`cannot parse colour: ${c}`);
}

/** Composite a (possibly translucent) colour onto an opaque base. */
function composite(color: string, base: string): Color {
  const [r, g, b, a] = parseColor(color);
  if (a === 1) return [r, g, b, 1];
  const [br, bg, bb] = parseColor(base);
  return [r * a + br * (1 - a), g * a + bg * (1 - a), b * a + bb * (1 - a), 1];
}

function relativeLuminance([r, g, b]: Color): number {
  const [rs, gs, bs] = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * rs + 0.7152 * gs + 0.0722 * bs;
}

/** WCAG contrast ratio between a (possibly translucent) foreground and background, both composited onto `base` (the opaque surface they sit on) when needed. */
function contrast(fg: string, bg: string, base?: string): number {
  const bgBase = base ?? bg;
  const fgRgb = composite(fg, bgBase);
  const bgRgb = composite(bg, bgBase);
  const L1 = relativeLuminance(fgRgb);
  const L2 = relativeLuminance(bgRgb);
  const lighter = Math.max(L1, L2);
  const darker = Math.min(L1, L2);
  return (lighter + 0.05) / (darker + 0.05);
}

const AA_TEXT = 4.5;

/**
 * Every pairing actually used for text, at the backgrounds it actually
 * renders on (see the components cited). A translucent background composites
 * onto `base`, the opaque surface it sits over in that component.
 */
const pairings: Array<[name: string, fg: string, bg: string, base: string | undefined]> = [
  ['button-primary: on-primary (white) / accent — Button.tsx', '#ffffff', '--color-accent', undefined],
  ['button-accent: on-secondary / secondary — Button.tsx', '--color-text-on-accent-2', '--color-accent-2', undefined],
  ['button-secondary: on-surface / surface — Button.tsx', '--color-text', '--color-surface', undefined],
  ['button-ghost: on-surface-secondary / surface — Button.tsx', '--color-text-secondary', '--color-surface', undefined],
  ['button-ghost: on-surface-secondary / background — Button.tsx', '--color-text-secondary', '--color-bg', undefined],
  ['button-danger: error-text / error-muted — Button.tsx', '--color-error-text', '--color-error-muted', '--color-surface'],
  ['on-surface / background', '--color-text', '--color-bg', undefined],
  ['on-surface / surface', '--color-text', '--color-surface', undefined],
  ['on-surface / surface-raised', '--color-text', '--color-surface-raised', undefined],
  ['on-surface / background-translucent — SiteHeader, NocturneShell sticky bars', '--color-text', '--color-bg-translucent', '--color-bg'],
  ['on-surface-secondary / background', '--color-text-secondary', '--color-bg', undefined],
  ['on-surface-secondary / surface', '--color-text-secondary', '--color-surface', undefined],
  ['on-surface-secondary / surface-raised', '--color-text-secondary', '--color-surface-raised', undefined],
  ['on-surface-secondary / surface-translucent — AudienceRows, SpaceRoom empty states', '--color-text-secondary', '--color-surface-translucent', '--color-bg'],
  ['on-surface-secondary / background-translucent — PersistentShowBar', '--color-text-secondary', '--color-bg-translucent', '--color-bg'],
  ['on-surface-tertiary / background (placeholder/disabled)', '--color-text-tertiary', '--color-bg', undefined],
  ['on-surface-tertiary / surface', '--color-text-tertiary', '--color-surface', undefined],
  ['on-surface-tertiary / surface-raised', '--color-text-tertiary', '--color-surface-raised', undefined],
  ['on-ink / ink', '--color-text-on-ink', '--color-ink', undefined],
  ['live-text / live-muted, base background — on-air badge', '--color-live-text', '--color-live-muted', '--color-bg'],
  ['live-text / live-muted, base surface — on-air badge', '--color-live-text', '--color-live-muted', '--color-surface'],
  ['live-text / live-muted, base surface-raised — on-air badge', '--color-live-text', '--color-live-muted', '--color-surface-raised'],
  ['success-text / success-muted — status badges', '--color-success-text', '--color-success-muted', '--color-surface'],
  ['warning-text / surface — MusicCard, SpeakerCard', '--color-warning-text', '--color-surface', undefined],
  ['warning-text / surface-raised — MusicCard, SpeakerCard', '--color-warning-text', '--color-surface-raised', undefined],
  ['error-text / error-muted — alerts, danger actions', '--color-error-text', '--color-error-muted', '--color-surface'],
  ['on-highlight / highlight — hand-raised badge', '--color-highlight-text', '--color-highlight', undefined],
  ['accent-2-700 link/badge text / surface — HostCard, nav links', '--color-accent-2-700', '--color-surface', undefined],
  ['accent-2-700 link/badge text / surface-raised', '--color-accent-2-700', '--color-surface-raised', undefined],
  ['accent-2-700 link/badge text / background', '--color-accent-2-700', '--color-bg', undefined],
  ['accent-2-700 badge text / accent-muted — HostedShowCard "Scheduled"', '--color-accent-2-700', '--color-accent-muted', '--color-surface'],
  ['accent-2-700 badge text / highlight-muted — ShowListCard "Replay"', '--color-accent-2-700', '--color-highlight-muted', '--color-surface'],
];

function resolveColor(token: string, scope: Map<string, string>): string {
  if (token.startsWith('--')) return resolve(token, scope);
  return token;
}

/**
 * WCAG 2.2 1.4.11 (3:1) for a non-text boundary that carries meaning: the
 * paid-plan avatar ring (issue #585, `.plan-ring` in globals.css).
 *
 * The ring is two concentric edges — a `--color-border` hairline inside the
 * tier's band — and which edge does the work swaps with the appearance.
 * Neither accent clears 3:1 against the light page, so there the teal
 * hairline against the band is what defines the ring; in dark the hairline
 * flips to cream and the band reads straight off the page instead. The
 * guarantee is therefore per appearance and per backdrop: at least one of
 * the ring's two edges clears 3:1. Asserting only the band, or only the
 * hairline, would stay green through a brand pass that broke the other one.
 */
const NON_TEXT = 3;

const ringBands: Array<[tier: string, band: string]> = [
  ['dj', '--color-highlight'],
  ['producer', '--color-accent-2'],
];
/** The backgrounds a ringed avatar actually sits on: page, card, raised sheet. */
const ringBackdrops = ['--color-bg', '--color-surface', '--color-surface-raised'];

describe('plan ring boundaries meet WCAG 2.2 1.4.11 (3:1)', () => {
  for (const mode of ['light', 'dark'] as const) {
    const scope = mode === 'light' ? light : dark;
    describe(mode, () => {
      for (const [tier, band] of ringBands) {
        for (const backdrop of ringBackdrops) {
          it(`${tier} ring is defined by one of its edges on ${backdrop}`, () => {
            const hairlineOnBand = contrast(resolve('--color-border', scope), resolve(band, scope));
            const bandOnBackdrop = contrast(resolve(band, scope), resolve(backdrop, scope));
            expect(Math.max(hairlineOnBand, bandOnBackdrop)).toBeGreaterThanOrEqual(NON_TEXT);
          });
        }
      }
    });
  }
});

describe('text/background token pairings meet WCAG 2.2 AA (4.5:1)', () => {
  for (const mode of ['light', 'dark'] as const) {
    const scope = mode === 'light' ? light : dark;
    describe(mode, () => {
      it.each(pairings)('%s', (_name, fg, bg, base) => {
        const fgColor = resolveColor(fg, scope);
        const bgColor = resolveColor(bg, scope);
        const baseColor = base ? resolveColor(base, scope) : undefined;
        const ratio = contrast(fgColor, bgColor, baseColor);
        expect(ratio).toBeGreaterThanOrEqual(AA_TEXT);
      });
    });
  }
});
