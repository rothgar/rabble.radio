'use client';

// src/components/ui/Avatar.tsx
//
// The one primitive behind every avatar in the product. It owns the whole
// "ringed avatar": the circle, the state ring around it, the paid-plan ring
// outside that, the well that reserves their space, the overlay pinned to the
// circle, and the initials fallback when an image is missing or fails.
//
// Every avatar in the app is this component, so the ring is concentric with
// its circle at every size, a 404 image can never leave an empty circle, and
// no call site can draw a ring that disagrees with the well that reserves it
// — the two numbers that used to be able to disagree are now one number,
// owned here.
//
// The state ring (the avatar's own: quiet, you, speaking, pile) is drawn as a
// box-shadow on the circle. The paid-plan ring is drawn outside it by the
// `.plan-ring` box-shadow (globals.css), inset by the state ring's width. The
// well reserves `deepest ring + 4px` so a tile never reflows when a plan or a
// speaking state changes.

import { useState } from 'react';
import type { CSSProperties, HTMLAttributes, ReactElement, ReactNode } from 'react';
import { MIN_RING_AVATAR_PX, PlanRing } from './PlanRing';
import type { PlanBadge } from '@/lib/plan-badge';

export type AvatarRing = 'none' | 'quiet' | 'you' | 'speaking' | 'pile';

/**
 * The width of each state ring, in px. These two numbers — the live ring and
 * the deepest one a surface can draw — are the whole geometry of a ringed
 * avatar: the well is reserved against the deepest, the plan ring is inset by
 * the live one.
 */
const RING_WIDTH: Record<AvatarRing, number> = {
  none: 0,
  quiet: 1.5,
  you: 2,
  speaking: 3,
  pile: 2,
};

/** The colour of each state ring, as a token (never a raw value). */
const RING_COLOR: Record<AvatarRing, string> = {
  none: '',
  quiet: 'var(--color-border)',
  you: 'var(--color-accent)',
  speaking: 'var(--color-accent)',
  pile: 'var(--color-bg)',
};

/**
 * The circle's fill and the colour of its initials. Kept per-surface (as the
 * product has always drawn it) rather than forced to one look: the room's
 * avatars sit on ink, a host card's on the raised surface, and so on.
 */
export type AvatarTone = 'ink' | 'raised' | 'muted' | 'accent' | 'surface';

const TONE_CLASSES: Record<AvatarTone, string> = {
  ink: 'bg-[var(--color-ink)] text-[var(--color-text-on-ink)]',
  raised: 'bg-[var(--color-surface-raised)] text-[var(--color-text-secondary)]',
  muted: 'bg-[var(--color-highlight-muted)] text-[var(--color-text)]',
  accent: 'bg-[var(--color-accent)] text-white',
  surface: 'bg-[var(--color-surface)] text-[var(--color-text)]',
};

export interface AvatarProps {
  /**
   * The circle's diameter. A number is a fixed px diameter; a string is a set
   * of Tailwind size classes for a responsive circle (e.g. the stage tiles'
   * `"h-16 w-16 sm:h-20 sm:w-20"`).
   */
  size: number | string;
  /** The person's name, used for the initials fallback when there's no image. */
  name: string;
  /** The avatar image; a 404 or a broken URL falls back to the initials. */
  url?: string | null;
  /** The ring drawn right now. Defaults to the quiet hairline. */
  ring?: AvatarRing;
  /**
   * The deepest ring this surface can ever draw. The well is reserved against
   * this, never against the live `ring`, so a tile never breathes with its own
   * state. Defaults to `ring`.
   */
  maxRing?: AvatarRing;
  /** The paid-plan ring drawn outside the state ring, or null for Pirate. */
  badge?: PlanBadge | null;
  /** The circle's fill and initials colour. Defaults to the room's ink. */
  tone?: AvatarTone;
  /** Pinned to the circle, not to the well. */
  overlay?: ReactNode;
  /** An icon instead of a person: the share, music and invite tiles. */
  children?: ReactNode;
  className?: string;
}

/**
 * `AvatarProps` plus any plain HTML attribute for the circle — `data-*`,
 * `aria-*`, `title`, … — so a test id or an a11y label sits on the visible
 * circle, not on the well that reserves it.
 */
export type AvatarPropsWithRest = AvatarProps &
  Omit<HTMLAttributes<HTMLSpanElement>, keyof AvatarProps>;

function initialsOf(name: string): string {
  const clean = (name || '').replace(/^@/, '').trim();
  if (!clean) return '??';
  return clean.slice(0, 2).toUpperCase();
}

export function Avatar(props: AvatarPropsWithRest): ReactElement {
  const {
    size,
    name,
    url,
    ring = 'quiet',
    maxRing,
    badge = null,
    tone = 'ink',
    overlay,
    children,
    className,
    // Everything else (data-*, aria-*, title, …) rides on the circle.
    ...rest
  } = props;

  const [broken, setBroken] = useState(false);

  // Under the legibility floor the plan band is mush and the well would break
  // a facepile's spacing, so both are dropped and the pile ring takes over —
  // exactly the facepiles' behaviour today. A string size is a stage tile
  // (64/80px), never a facepile, so it is never "small".
  const small = typeof size === 'number' && size < MIN_RING_AVATAR_PX;
  const liveRing: AvatarRing = small ? 'pile' : ring;
  const reserveRing: AvatarRing = small ? 'pile' : (maxRing ?? ring);
  const ringWidth = RING_WIDTH[liveRing];
  const reserveWidth = RING_WIDTH[reserveRing];
  const showBadge = !small && badge != null;

  const circleContent = children ?? (
    url && !broken ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt=""
        className="h-full w-full object-cover"
        onError={() => setBroken(true)}
      />
    ) : (
      <span className="flex h-full w-full items-center justify-center text-sm font-semibold">
        {initialsOf(name)}
      </span>
    )
  );

  const stateShadow: CSSProperties =
    ringWidth > 0
      ? { boxShadow: `0 0 0 ${ringWidth}px ${RING_COLOR[liveRing]}` }
      : {};

  // flex-centred so an icon child (the share/music/invite tiles) sits in the
  // middle of the circle; for image/initials the child already fills it.
  const circle = (
    <span
      className={`flex h-full w-full items-center justify-center overflow-hidden rounded-full ${TONE_CLASSES[tone]}`}
      style={stateShadow}
      {...rest}
    >
      {circleContent}
    </span>
  );

  // The circle's diameter lives on this wrapper: an inline px size, or a set
  // of Tailwind size classes for a responsive circle. The circle fills it.
  const isPxSize = typeof size === 'number';
  const bodyStyle: CSSProperties | undefined = isPxSize
    ? { width: size, height: size }
    : undefined;
  const bodyClass = isPxSize
    ? 'relative inline-flex shrink-0'
    : `relative inline-flex shrink-0 ${size}`;

  const body = (
    <span className={bodyClass} style={bodyStyle}>
      {circle}
      {overlay ? (
        <span className="pointer-events-none absolute inset-0">{overlay}</span>
      ) : null}
    </span>
  );

  // Small avatars (facepiles) draw no plan ring and reserve no well, exactly
  // as they always have — the pile ring is the whole of their treatment.
  if (small) {
    return <span className={className}>{body}</span>;
  }

  return (
    <PlanRing
      badge={showBadge ? badge : null}
      inset={ringWidth}
      reserve={reserveWidth}
      className={className}
    >
      {body}
    </PlanRing>
  );
}

export default Avatar;
