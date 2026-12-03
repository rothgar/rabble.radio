// tests/components/ui/signal-mark.test.tsx
//
// SignalMark (issue #352): a dot with two arcs each side. Settled (no
// `motion`) by default — no `data-anim`, so globals.css's `animation: none`
// default applies and nothing plays on page load or while idle.

import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import { SignalMark } from '@/components/ui/SignalMark';

describe('<SignalMark />', () => {
  it('renders a dot and four arcs, settled with no motion prop', () => {
    const { container } = render(<SignalMark />);
    expect(container.querySelector('circle')).not.toBeNull();
    const arcs = container.querySelectorAll('path.signal-arc');
    expect(arcs).toHaveLength(4);
    for (const arc of arcs) {
      expect(arc.hasAttribute('data-anim')).toBe(false);
    }
  });

  it('tags two arcs inner and two outer', () => {
    const { container } = render(<SignalMark motion="out" />);
    expect(container.querySelectorAll('[data-part="inner"]')).toHaveLength(2);
    expect(container.querySelectorAll('[data-part="outer"]')).toHaveLength(2);
  });

  it('carries the motion on every arc via data-anim', () => {
    const { container } = render(<SignalMark motion="in" />);
    const arcs = container.querySelectorAll('path.signal-arc');
    for (const arc of arcs) {
      expect(arc.getAttribute('data-anim')).toBe('in');
    }
  });

  it('resizes with the size prop', () => {
    const { container } = render(<SignalMark size={24} />);
    const svg = container.querySelector('svg');
    expect(svg).toHaveAttribute('width', '24');
    expect(svg).toHaveAttribute('height', '24');
  });
});
