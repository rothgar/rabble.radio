// tests/components/use-prefers-reduced-motion.test.tsx
//
// The first JS reader of `prefers-reduced-motion` (issue #424): reads the
// media query on mount and again on every `change` event, so a deferred
// navigation can skip its wait outright rather than just skipping CSS.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, cleanup } from '@testing-library/react';
import { usePrefersReducedMotion } from '@/components/usePrefersReducedMotion';

function Probe() {
  const reduced = usePrefersReducedMotion();
  return <span data-testid="probe">{String(reduced)}</span>;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('usePrefersReducedMotion', () => {
  it('reads false when the browser has no preference', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: false,
        media: '(prefers-reduced-motion: reduce)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })
    );
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent('false');
  });

  it('reads true when the browser asks for reduced motion', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: true,
        media: '(prefers-reduced-motion: reduce)',
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })
    );
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent('true');
  });

  it('updates when the preference changes after mount', () => {
    let onChange: ((event: { matches: boolean }) => void) | undefined;
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockReturnValue({
        matches: false,
        media: '(prefers-reduced-motion: reduce)',
        addEventListener: (_event: string, listener: (event: { matches: boolean }) => void) => {
          onChange = listener;
        },
        removeEventListener: vi.fn(),
      })
    );
    render(<Probe />);
    expect(screen.getByTestId('probe')).toHaveTextContent('false');

    act(() => {
      onChange?.({ matches: true });
    });
    expect(screen.getByTestId('probe')).toHaveTextContent('true');
  });
});
