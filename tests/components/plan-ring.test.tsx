// tests/components/plan-ring.test.tsx — the paid-plan avatar ring (#585)

import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render } from '@testing-library/react';
import { MIN_RING_AVATAR_PX, PlanRing } from '@/components/ui';
import { asPlanBadge, isPlanBadge } from '@/lib/plan-badge';

afterEach(cleanup);

function ring(badge: 'dj' | 'producer' | null, inset?: number, reserve?: number) {
  const { container } = render(
    <PlanRing badge={badge} inset={inset} reserve={reserve}>
      <span data-testid="avatar" />
    </PlanRing>
  );
  const well = container.querySelector('[data-testid="plan-ring"]') as HTMLElement;
  return { well, inner: well.firstElementChild as HTMLElement };
}

describe('<PlanRing />', () => {
  it('marks the DJ tier on the element the ring is drawn on', () => {
    const { inner } = ring('dj');
    expect(inner.className).toContain('plan-ring');
    expect(inner).toHaveAttribute('data-plan-badge', 'dj');
  });

  it('marks the Producer tier the same way', () => {
    expect(ring('producer').inner).toHaveAttribute('data-plan-badge', 'producer');
  });

  it('draws nothing for Pirate', () => {
    const { inner } = ring(null);
    expect(inner).not.toHaveAttribute('data-plan-badge');
  });

  it('starts the ring outside the state ring it is given', () => {
    // Box-shadow spreads are absolute, so the speaking ring's 3px has to be
    // passed in or the plan ring would paint over it.
    expect(ring('producer', 3).inner.style.getPropertyValue('--plan-ring-inset')).toBe('3px');
  });

  it('assumes no state ring unless told of one', () => {
    // A default of 1.5 put a 1.5px band of the backdrop between a ringless
    // avatar and the hairline — the "paper gap" the design rejected — so a
    // forgotten call site now draws flush instead of gapped.
    expect(ring('dj').inner.style.getPropertyValue('--plan-ring-inset')).toBe('0px');
  });

  it('reserves a well as deep as the state ring plus the deepest band', () => {
    // Producer's band lands at inset + 4px, so anything shallower would let
    // the ring escape its own well and overlap the next tile.
    expect(ring('dj').well.style.padding).toBe('4px');
    expect(ring('producer', 3).well.style.padding).toBe('7px');
  });

  it('reserves the same well for Pirate as for a paid tier', () => {
    expect(ring(null, 2).well.style.padding).toBe(ring('producer', 2).well.style.padding);
  });

  it('holds the well still while the ring inside it moves, so rows never reflow', () => {
    // The half the badge comparison above is blind to. On the stage `inset`
    // follows LiveKit's voice-activity flag, so a well derived from it would
    // grow 2px every time someone spoke and the grid would push the page
    // below it down for the length of a conversation.
    const speaking = ring('dj', 3, 3);
    const idle = ring('dj', 2, 3);
    expect(idle.well.style.padding).toBe(speaking.well.style.padding);
    // …while the ring itself still tracks the live state.
    expect(idle.inner.style.getPropertyValue('--plan-ring-inset')).toBe('2px');
    expect(speaking.inner.style.getPropertyValue('--plan-ring-inset')).toBe('3px');
  });

  it('reserves what it is drawn against when a surface has only one state', () => {
    expect(ring('dj', 2).well.style.padding).toBe('6px');
  });

  it('renders its avatar either way', () => {
    expect(ring('dj').well.querySelector('[data-testid="avatar"]')).not.toBeNull();
    expect(ring(null).well.querySelector('[data-testid="avatar"]')).not.toBeNull();
  });
});

describe('the plan ring tokens in globals.css', () => {
  // Comments stripped: the block above the rules explains the trap in
  // prose, and prose is not a declaration.
  const css = readFileSync(join(__dirname, '..', '..', 'src', 'app', 'globals.css'), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    ''
  );

  // The trap this guards, which no render test in happy-dom or jsdom can
  // see: a var() inside a *custom property* is substituted at computed-value
  // time on the element that declares it. A composite
  // `--ring-plan-dj: … calc(var(--plan-ring-inset) + 1.5px) …` on :root
  // therefore freezes the inset at :root's own value and inherits the
  // resolved string, so setting --plan-ring-inset further down the tree
  // changes nothing and every ring draws at inset 0, underneath the state
  // ring. As ordinary box-shadow declarations the inset resolves on the
  // element the rule matches. Verified in Chromium; see REVIEW.md.
  it('resolves the inset in a rule, never inside a custom property', () => {
    for (const m of css.matchAll(/(--[a-z0-9-]+):\s*([^;]*);/g)) {
      if (m[1] === '--plan-ring-inset') continue;
      expect(m[2]).not.toContain('--plan-ring-inset');
    }
  });

  it('draws both tiers from a selector that can see the inset', () => {
    for (const tier of ['dj', 'producer']) {
      const rule = css.match(
        new RegExp(`\\.plan-ring\\[data-plan-badge='${tier}'\\] \\{([^}]*)\\}`)
      );
      expect(rule, `no .plan-ring rule for ${tier}`).not.toBeNull();
      expect(rule![1]).toContain('box-shadow');
      expect(rule![1]).toContain('var(--plan-ring-inset)');
      // The hairline inside the band is what carries the ring in light
      // appearance; losing it drops the only edge that clears 3:1 there.
      expect(rule![1]).toContain('var(--color-border)');
    }
  });
});

describe('plan badge guards', () => {
  it('accepts only the two tiers', () => {
    expect(isPlanBadge('dj')).toBe(true);
    expect(isPlanBadge('producer')).toBe(true);
    for (const bad of ['free', 'plus', 'pro', 'admin', '', 'DJ', 0, 1, null, undefined, {}, ['dj']]) {
      expect(isPlanBadge(bad)).toBe(false);
    }
  });

  it('narrows anything off the wire to a tier or no ring', () => {
    // The host_changed broadcast and the restored join session are both
    // re-read field by field; an unknown tier must draw no ring rather than
    // an unstyled one.
    expect(asPlanBadge('producer')).toBe('producer');
    expect(asPlanBadge('admin')).toBeNull();
    expect(asPlanBadge('../../etc')).toBeNull();
    expect(asPlanBadge(undefined)).toBeNull();
  });

  it('keeps the legibility floor where the facepiles are', () => {
    expect(MIN_RING_AVATAR_PX).toBe(32);
  });
});
