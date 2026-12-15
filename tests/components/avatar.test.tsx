// tests/components/avatar.test.tsx — the one ringed-avatar primitive (#921)

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { Avatar } from '@/components/ui';

afterEach(cleanup);

// Every assertion reaches the circle through the test id we pass in, which the
// primitive forwards onto the circle itself (not the well around it).
function renderAvatar(props: Record<string, unknown> = {}) {
  return render(
    <Avatar size={48} name="Ada Lovelace" data-testid="the-avatar" {...props} />
  );
}

const circle = (getByTestId: (id: string) => HTMLElement) =>
  getByTestId('the-avatar') as HTMLElement;

describe('<Avatar /> state ring', () => {
  it('draws the quiet hairline (1.5px border) by default', () => {
    const { getByTestId } = renderAvatar();
    const shadow = circle(getByTestId).style.boxShadow;
    expect(shadow).toContain('1.5px');
    expect(shadow).toContain('var(--color-border)');
  });

  it('draws the "you" ring as a 2px accent band', () => {
    const { getByTestId } = renderAvatar({ ring: 'you' });
    const shadow = circle(getByTestId).style.boxShadow;
    expect(shadow).toContain('2px');
    expect(shadow).toContain('var(--color-accent)');
  });

  it('draws the speaking ring as a 3px accent band', () => {
    const { getByTestId } = renderAvatar({ ring: 'speaking' });
    const shadow = circle(getByTestId).style.boxShadow;
    expect(shadow).toContain('3px');
    expect(shadow).toContain('var(--color-accent)');
  });

  it('draws the pile ring (2px, page background) for overlap separators', () => {
    const { getByTestId } = renderAvatar({ ring: 'pile' });
    const shadow = circle(getByTestId).style.boxShadow;
    expect(shadow).toContain('2px');
    expect(shadow).toContain('var(--color-bg)');
  });

  it('draws no ring for ring="none"', () => {
    const { getByTestId } = renderAvatar({ ring: 'none' });
    expect(circle(getByTestId).style.boxShadow).toBe('');
  });
});

describe('<Avatar /> plan ring', () => {
  it('insets the plan ring by the width of the state ring it draws', () => {
    const { getByTestId } = renderAvatar({ ring: 'speaking', badge: 'dj' });
    const inner = getByTestId('plan-ring').firstElementChild as HTMLElement;
    expect(inner.style.getPropertyValue('--plan-ring-inset')).toBe('3px');
    expect(inner).toHaveAttribute('data-plan-badge', 'dj');
  });

  it('reserves the well against the deepest ring, not the live one', () => {
    // maxRing "speaking" (3px) reserves a 7px well even while the live ring is
    // the 1.5px quiet hairline, so the tile never reflows with its own state.
    const { getByTestId } = renderAvatar({ ring: 'quiet', maxRing: 'speaking' });
    expect(getByTestId('plan-ring').style.padding).toBe('7px');
  });

  it('keeps the well the same size while the live ring moves', () => {
    // The well is reserved against maxRing, so the live ring (quiet 1.5px vs
    // speaking 3px) must not change the reserved 7px (3 + 4) either way.
    const a = renderAvatar({ ring: 'quiet', maxRing: 'speaking' });
    const aPad = a.getByTestId('plan-ring').style.padding;
    cleanup();
    const b = renderAvatar({ ring: 'speaking', maxRing: 'speaking' });
    const bPad = b.getByTestId('plan-ring').style.padding;
    expect(aPad).toBe('7px');
    expect(bPad).toBe('7px');
  });

  it('forwards the plan badge to the ring well', () => {
    const { getByTestId } = renderAvatar({ badge: 'producer' });
    const inner = getByTestId('plan-ring').firstElementChild as HTMLElement;
    expect(inner.getAttribute('data-plan-badge')).toBe('producer');
  });
});

describe('<Avatar /> image and fallbacks', () => {
  it('shows initials when there is no image', () => {
    // "Ada Lovelace" → first two characters, matching the pre-existing
    // per-component initials helpers this primitive replaces.
    renderAvatar();
    expect(document.body.textContent).toContain('AD');
  });

  it('shows the image when one is given', () => {
    const { getByTestId } = renderAvatar({ url: 'https://cdn.example/a.png' });
    expect(circle(getByTestId).querySelector('img')).not.toBeNull();
  });

  it('falls back to initials when the image 404s', () => {
    const { getByTestId } = renderAvatar({ url: 'https://cdn.example/a.png' });
    const img = circle(getByTestId).querySelector('img') as HTMLImageElement;
    fireEvent.error(img);
    expect(document.body.textContent).toContain('AD');
    expect(circle(getByTestId).querySelector('img')).toBeNull();
  });

  it('renders an icon child in place of the person', () => {
    renderAvatar({ children: <span data-testid="icon">M</span> });
    expect(document.querySelector('[data-testid="icon"]')).not.toBeNull();
  });
});

describe('<Avatar /> overlay and small avatars', () => {
  it('pins the overlay to the circle, not the well', () => {
    renderAvatar({ overlay: <span data-testid="badge">★</span> });
    const badge = document.querySelector(
      '[data-testid="badge"]'
    ) as HTMLElement;
    expect(badge).not.toBeNull();
    // The overlay sits inside an inset-0 span over the circle.
    expect(badge.parentElement?.className).toContain('inset-0');
  });

  it('drops the well and the plan ring under the legibility floor', () => {
    const { getByTestId, queryByTestId } = renderAvatar({
      size: 24,
      badge: 'dj',
    });
    expect(queryByTestId('plan-ring')).toBeNull();
    // The pile ring takes over: 2px of page background.
    const shadow = circle(getByTestId).style.boxShadow;
    expect(shadow).toContain('2px');
    expect(shadow).toContain('var(--color-bg)');
  });
});
