// @vitest-environment-options {"settings": {"device": {"prefersReducedMotion": "reduce"}}}
//
// tests/design/reduced-motion.test.tsx
//
// The ambient animations DESIGN.md allows — the on-air pulse, the floating
// reaction and the loading skeleton — are decoration. With the OS asking for
// reduced motion they must not move, and the information they carry (that a
// show is on air, which emoji someone reacted with, that content is still
// loading) must stay on screen. The real build output is loaded into the
// document (the skeleton's `motion-reduce:` variant only exists once Tailwind
// generates it — it isn't in the hand-written source), so this asserts what a
// browser would compute, not what a component hardcodes.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi, beforeAll } from 'vitest';
import { render, screen } from '@testing-library/react';
import { RoomHeader } from '@/components/RoomHeader';
import { FloatingReaction } from '@/components/FloatingReaction';
import { BottomControlBar } from '@/components/BottomControlBar';
import { SignalMark } from '@/components/ui/SignalMark';

const root = join(__dirname, '..', '..');

let css = '';

beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), 'tailwind-reduced-motion-'));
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

/** The `animation` a browser computes for an element, media queries and all. */
function computedAnimation(el: Element | null): string {
  if (!el) throw new Error('element not found');
  return window.getComputedStyle(el as HTMLElement).animation;
}

const host = { handle: 'alice.bsky.social' };

describe('prefers-reduced-motion: reduce', () => {
  it('keeps the On air label and stops the live dot pulsing', () => {
    render(<RoomHeader title="Show" host={host} listenerCount={3} onAir />);
    expect(screen.getByTestId('live-tag')).toHaveTextContent('On air');
    const dot = screen.getByTestId('live-tag').querySelector('[aria-hidden]');
    expect(computedAnimation(dot)).toBe('none');
  });

  it('keeps the reaction readable and stops it floating', () => {
    render(<FloatingReaction id="r1" emoji="❤️" x={100} y={200} onDone={() => {}} />);
    expect(screen.getByTestId('floating-reaction-emoji').textContent).toBe('❤️');
    expect(computedAnimation(screen.getByTestId('floating-reaction-r1'))).toBe('none');
  });

  // issue #352: the signal-arc vocabulary (signal-out/signal-in) is an
  // action motion, not ambient, but follows the same rule — settled by
  // default, so a reduced-motion visitor still sees a complete, static mark.
  it("keeps the on-air toggle's label and stops its signal mark animating", () => {
    const { rerender } = render(
      <BottomControlBar
        role="host"
        micOn
        onMicToggle={() => {}}
        onLeave={() => {}}
        onReact={() => {}}
        onAir={false}
        onToggleOnAir={() => {}}
      />
    );
    rerender(
      <BottomControlBar
        role="host"
        micOn
        onMicToggle={() => {}}
        onLeave={() => {}}
        onReact={() => {}}
        onAir
        onToggleOnAir={() => {}}
      />
    );
    const button = screen.getByTestId('bottom-bar-on-air');
    expect(button).toHaveTextContent('Go off air');
    for (const arc of button.querySelectorAll('[data-anim]')) {
      expect(computedAnimation(arc)).toBe('none');
    }
  });

  it("keeps a join mark's dot and stops its arcs repeating", () => {
    render(<SignalMark motion="in-repeat" />);
    for (const arc of document.querySelectorAll('[data-anim]')) {
      expect(computedAnimation(arc)).toBe('none');
    }
  });

  it('keeps the loading skeleton visible and stops its shimmer', async () => {
    vi.resetModules();
    vi.doMock('@/lib/session', () => ({ getCurrentUser: vi.fn() }));
    vi.doMock('@/lib/spaces', () => ({ getSpacesForUser: vi.fn(), toPublicSpace: (s: unknown) => s }));
    vi.doMock('@/lib/space-extras', () => ({ decoratePublicSpaces: vi.fn() }));
    vi.doMock('@/lib/hosts', () => ({ getTopHosts: vi.fn() }));
    vi.doMock('@/lib/blocks', () => ({ getBlockedDids: vi.fn() }));
    vi.doMock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => null }));
    vi.doMock('@/components/StartShowMenu', () => ({ StartShowMenu: () => null }));
    vi.doMock('@/components/SearchBox', () => ({ SearchBox: () => null }));
    const { HomeSkeleton } = await import('@/app/page');

    render(<HomeSkeleton />);
    const skeleton = screen.getByTestId('home-skeleton');
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
    const bar = skeleton.querySelector('span');
    expect(computedAnimation(bar)).toBe('none');
  });
});
