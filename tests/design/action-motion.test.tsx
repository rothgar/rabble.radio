// @vitest-environment-options {"settings": {"device": {"prefersReducedMotion": "no-preference"}}}
//
// tests/design/action-motion.test.tsx
//
// The sibling of reduced-motion.test.tsx: without it, a typo in the
// `prefers-reduced-motion: no-preference` media query in globals.css would
// make the whole signal-arc vocabulary (issue #352) silently dead, and the
// reduced-motion suite — which only ever asserts `none` — would still pass.
// This asserts the real build output computes an actual animation when the
// OS has no reduced-motion preference.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, beforeAll } from 'vitest';
import { render } from '@testing-library/react';
import { SignalMark, SIGNAL_OFF_MS, SIGNAL_OUT_MS } from '@/components/ui/SignalMark';
import { Monogram } from '@/components/ui/Logo';

const root = join(__dirname, '..', '..');

let css = '';

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), 'tailwind-action-motion-'));
  const out = join(dir, 'out.css');
  try {
    execFileSync(
      'pnpm',
      ['exec', 'tailwindcss', '-i', 'src/app/globals.css', '-o', out, '--config', 'tailwind.config.ts'],
      { cwd: root, stdio: 'pipe' },
    );
    css = readFileSync(out, 'utf8');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
});

function computedAnimation(el: Element | null): string {
  if (!el) throw new Error('element not found');
  return window.getComputedStyle(el as HTMLElement).animation;
}

describe('prefers-reduced-motion: no-preference', () => {
  it('plays signal-out on the arcs, inner before outer', () => {
    render(<SignalMark motion="out" />);
    const inner = document.querySelector('[data-anim="out"][data-part="inner"]');
    const outer = document.querySelector('[data-anim="out"][data-part="outer"]');
    expect(computedAnimation(inner)).toContain('signal-out');
    expect(computedAnimation(outer)).toContain('signal-out');
    expect(window.getComputedStyle(outer as Element).animationDelay).toBe('90ms');
  });

  it('plays signal-in on repeat while connecting, outer before inner', () => {
    render(<SignalMark motion="in-repeat" />);
    const inner = document.querySelector('[data-anim="in-repeat"][data-part="inner"]');
    const outer = document.querySelector('[data-anim="in-repeat"][data-part="outer"]');
    expect(computedAnimation(inner)).toContain('signal-in');
    expect(window.getComputedStyle(inner as Element).animationIterationCount).toBe('infinite');
    expect(window.getComputedStyle(inner as Element).animationDelay).toBe('80ms');
    expect(window.getComputedStyle(outer as Element).animationDelay).not.toBe('80ms');
  });

  it('plays the reversed, faster signal-out going off air', () => {
    render(<SignalMark motion="off" />);
    const arc = document.querySelector('[data-anim="off"]');
    expect(computedAnimation(arc)).toContain('signal-out');
    expect(computedAnimation(arc)).toContain('reverse');
  });

  it('animates the header Monogram the same way, around the dot', () => {
    render(<Monogram motion="out" />);
    const arc = document.querySelector('[data-anim="out"]');
    expect(computedAnimation(arc)).toContain('signal-out');
  });

  // issue #424: SIGNAL_OUT_MS/SIGNAL_OFF_MS (ui/SignalMark.tsx) are JS
  // mirrors of --duration-signal-out/--duration-signal-off, read by a
  // deferred navigation that can't read a CSS custom property without
  // laying out an element first. Asserting against the real build output
  // (not the source numbers) catches either side drifting from the other.
  it("keeps SIGNAL_OUT_MS/SIGNAL_OFF_MS equal to the CSS durations they stand in for", () => {
    render(<SignalMark motion="out" />);
    const out = document.querySelector('[data-anim="out"][data-part="inner"]');
    expect(computedAnimation(out)).toContain(`${SIGNAL_OUT_MS}ms`);

    render(<SignalMark motion="off" />);
    const off = document.querySelector('[data-anim="off"]');
    expect(computedAnimation(off)).toContain(`${SIGNAL_OFF_MS}ms`);
  });
});
