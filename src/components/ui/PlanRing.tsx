// src/components/ui/PlanRing.tsx
//
// The paid-plan mark on a person's avatar (issue #585): a second,
// concentric ring drawn outside whatever ring the avatar already wears.
//
// An avatar's own ring is the busiest surface in the product — it says
// following (HostAvatarButton), you (AudienceBubbles), speaking
// (SpeakerCard) and plain everywhere else — so the plan ring never replaces
// it. `PlanRing` wraps the avatar in a *ring well*: padding as deep as the
// state ring plus the deepest band that can be drawn outside it, reserved
// for everyone whether they pay or not, so a Producer walking into the
// audience doesn't make the row taller than a Pirate's.
//
// Pirate (null) renders the well and nothing in it. Nothing here animates:
// a plan isn't a state, so there's no transition to honour or to suppress
// under prefers-reduced-motion. The ring is a box-shadow and so invisible
// to assistive technology, which is deliberate — a stranger's plan isn't
// actionable, and the places where a person's own plan matters (/me,
// /plans) name it in words.

import type { CSSProperties, ReactElement, ReactNode } from 'react';
import type { PlanBadge } from '@/lib/plan-badge';

/**
 * How far the deepest band reaches past the state ring: Producer's 4px (DJ's
 * is 3px). The well reserves this much for every tier, so a Pirate, a DJ and
 * a Producer occupy the same box and a row never reflows with the people in
 * it. Keep it equal to the largest spread in `.plan-ring[data-plan-badge]`
 * in globals.css — the two numbers are the same measurement in two files.
 */
const RING_REACH_PX = 4;

export interface PlanRingProps {
  /** The tier's mark, or null for Pirate (and anyone with no account). */
  badge: PlanBadge | null;
  /**
   * The width of the ring the avatar already draws for its own state, so
   * the plan ring starts outside it rather than under it: `0` for an avatar
   * that draws none, `1` for `ring-1`, `2` for `ring-2`, `3` for the
   * speaking ring. Box-shadow spreads are measured from the element's edge,
   * not from the previous shadow, so this can't be inferred — read it off
   * the avatar's own ring class, and leave it at 0 when there isn't one. A
   * value larger than the real ring shows a band of the backdrop between
   * the two rings, which is the "paper gap" the design rejected.
   */
  inset?: number;
  /**
   * The deepest state ring this *surface* can ever draw, which is what the
   * well reserves. Separate from `inset` on purpose: `inset` tracks the
   * live state, so feeding it to the padding would make the well breathe
   * with it — on the stage, where `inset` follows LiveKit's voice-activity
   * flag, that reflows the whole grid on every utterance. A reservation
   * that changes is not a reservation. Defaults to `inset`, which is right
   * wherever the inset is constant for the surface.
   */
  reserve?: number;
  className?: string;
  children: ReactNode;
}

/**
 * True where a plan ring is legible at all. Below this the band is mush and
 * it collides with overlapping facepiles, so the two piles under it carry
 * none: `StationCard`'s 28px station facepile and `ShowListCard`'s 18px
 * in-room pile (the only caller that reads this).
 */
export const MIN_RING_AVATAR_PX = 32;

export function PlanRing({
  badge,
  inset = 0,
  reserve = inset,
  className,
  children,
}: PlanRingProps): ReactElement {
  return (
    <span
      className={`relative inline-flex${className ? ` ${className}` : ''}`}
      // Derived, not a Tailwind pad: the well has to be at least as deep as
      // the ring it reserves, and the ring's reach depends on the inset the
      // call site passes. A fixed `p-1` was 4px against a band that lands at
      // inset + 4px, so every ring but the stage's overflowed its own well.
      // It is derived from `reserve`, never from the live `inset`, so the
      // box stays one size while the ring inside it moves.
      style={{ padding: `${reserve + RING_REACH_PX}px` }}
      data-testid="plan-ring"
    >
      <span
        className="plan-ring relative inline-flex rounded-full"
        data-plan-badge={badge ?? undefined}
        style={{ '--plan-ring-inset': `${inset}px` } as CSSProperties}
      >
        {children}
      </span>
    </span>
  );
}

export default PlanRing;
