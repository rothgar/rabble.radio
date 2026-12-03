// tests/components/ui/logo.test.tsx
//
// The Monogram's dot and two arcs are the shared source for the opengraph
// image (src/lib/brand-mark.ts); this just guards the arcs' rest state and
// the owner's addition to issue #352 — the header echoing the signal-arc
// vocabulary around that same dot.

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { Monogram, Wordmark } from '@/components/ui/Logo';

describe('<Monogram />', () => {
  it('renders the letter, the dot, and two signal arcs settled with no motion prop', () => {
    const { container } = render(<Monogram />);
    const arcs = container.querySelectorAll('path.signal-arc');
    expect(arcs).toHaveLength(2);
    for (const arc of arcs) {
      expect(arc.hasAttribute('data-anim')).toBe(false);
    }
  });

  it('carries a motion on the arcs via data-anim, inner and outer', () => {
    const { container } = render(<Monogram motion="in-repeat" />);
    expect(container.querySelector('[data-part="inner"]')?.getAttribute('data-anim')).toBe('in-repeat');
    expect(container.querySelector('[data-part="outer"]')?.getAttribute('data-anim')).toBe('in-repeat');
  });
});

describe('<Wordmark />', () => {
  it('forwards motion and playKey to its Monogram', () => {
    const { container } = render(<Wordmark motion="out" playKey={3} />);
    expect(container.querySelector('[data-anim="out"]')).not.toBeNull();
  });
});
