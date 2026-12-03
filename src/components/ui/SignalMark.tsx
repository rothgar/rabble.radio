import type { CSSProperties, ReactElement } from 'react';

// src/components/ui/SignalMark.tsx
//
// The signal-arc vocabulary (issue #352): a dot with two arcs each side,
// drawn in `currentColor`. Replaces Phosphor's `Broadcast` on the on-air
// toggle, close enough that the button doesn't look redesigned, and is the
// new icon on the join family (Join / Listen / Open the studio). The only
// icon in the app that animates — see globals.css's `signal-out`/`signal-in`
// keyframes and DESIGN.md's Motion & Micro-interaction section.

export type SignalMotion = 'out' | 'in' | 'in-repeat' | 'off';

// Mirrors globals.css's `--duration-signal-out`/`--duration-signal-off`
// (issue #424): a deferred navigation waits in JS, which can't read a CSS
// custom property without laying out the element first, so the budget is
// duplicated here deliberately. Keep the two in sync.
export const SIGNAL_OUT_MS = 520;
export const SIGNAL_OFF_MS = 240;

export interface SignalMarkProps {
  size?: number;
  className?: string;
  /** One-shot (`out`/`in`/`off`) or looping (`in-repeat`, the connecting state). Omitted renders settled. */
  motion?: SignalMotion;
  /** Bump to replay a one-shot `motion` again; ignored for `in-repeat`, which just keeps looping. */
  playKey?: number;
}

const ARCS: Array<{ d: string; part: 'inner' | 'outer' }> = [
  // Inner, radius 5, right then left.
  { d: 'M 15.54 8.46 A 5 5 0 0 1 15.54 15.54', part: 'inner' },
  { d: 'M 8.46 8.46 A 5 5 0 0 0 8.46 15.54', part: 'inner' },
  // Outer, radius 8, right then left.
  { d: 'M 17.66 6.34 A 8 8 0 0 1 17.66 17.66', part: 'outer' },
  { d: 'M 6.34 6.34 A 8 8 0 0 0 6.34 17.66', part: 'outer' },
];

const ARC_STYLE: CSSProperties = { transformBox: 'view-box', transformOrigin: '50% 50%' };

/** The dot plus two arcs each side, settled by default; `motion` plays the signal-arc vocabulary. */
export function SignalMark({ size = 16, className = '', motion, playKey = 0 }: SignalMarkProps): ReactElement {
  const replayKey = motion === 'in-repeat' ? 'repeat' : playKey;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={className}
      style={{ overflow: 'visible' }}
    >
      <circle cx="12" cy="12" r="2" fill="currentColor" />
      {ARCS.map(({ d, part }, i) => (
        <path
          key={`${part}-${i}-${motion ?? 'rest'}-${replayKey}`}
          d={d}
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          className="signal-arc"
          data-anim={motion}
          data-part={part}
          style={ARC_STYLE}
        />
      ))}
    </svg>
  );
}

export default SignalMark;
