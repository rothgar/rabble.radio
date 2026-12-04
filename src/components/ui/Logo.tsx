import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { MONOGRAM_LETTER_PATH, MONOGRAM_VIEW_BOX, MONOGRAM_WAVE_ARCS, MONOGRAM_WAVE_DOT } from '@/lib/brand-mark';
import type { SignalMotion } from './SignalMark';

interface MonogramProps {
  className?: string;
  /** Wave colour defaults to Rebel Red; pass `currentColor` for single-tone. */
  wave?: string;
  /**
   * The owner's addition to issue #352: the header echoes the signal-arc
   * vocabulary the buttons use, around this same dot. Omitted (the default)
   * renders the arcs settled — no motion on page load or while idle.
   */
  motion?: SignalMotion;
  /** Bump to replay a one-shot `motion` again; ignored for `in-repeat`. */
  playKey?: number;
}

/* The dot's position as a percentage of the 1024-unit viewBox, so
   `transform-origin` (set with `transform-box: view-box`) lands on it
   however the arc paths themselves are scaled. */
const MONOGRAM_ORIGIN = `${(MONOGRAM_WAVE_DOT.cx / 1024) * 100}% ${(MONOGRAM_WAVE_DOT.cy / 1024) * 100}%`;

/**
 * The "R" monogram: a heavy slab-serif R whose bowl becomes a dot and whose
 * right side becomes two radio waves. Path data is shared with
 * src/app/show/[id]/opengraph-image.tsx via src/lib/brand-mark.ts.
 */
export function Monogram({
  className = 'h-10 w-10',
  wave = 'var(--color-accent)',
  motion,
  playKey = 0,
}: MonogramProps): ReactElement {
  const replayKey = motion === 'in-repeat' ? 'repeat' : playKey;
  return (
    <svg viewBox={MONOGRAM_VIEW_BOX} className={className} aria-hidden="true" focusable="false" style={{ overflow: 'visible' }}>
      <path fill="currentColor" d={MONOGRAM_LETTER_PATH} />
      <circle cx={MONOGRAM_WAVE_DOT.cx} cy={MONOGRAM_WAVE_DOT.cy} r={MONOGRAM_WAVE_DOT.r} fill={wave} />
      {MONOGRAM_WAVE_ARCS.map((d, i) => {
        const part = i === 0 ? 'inner' : 'outer';
        return (
          <path
            key={`${d}-${motion ?? 'rest'}-${replayKey}`}
            d={d}
            fill="none"
            stroke={wave}
            strokeWidth="58.5"
            strokeLinecap="round"
            className="signal-arc"
            data-anim={motion}
            data-part={part}
            style={{ transformBox: 'view-box', transformOrigin: MONOGRAM_ORIGIN }}
          />
        );
      })}
    </svg>
  );
}

interface WordmarkProps {
  className?: string;
  /** Visually hide the text on narrow screens (keeping its accessible name), show it from sm: */
  compact?: boolean;
  /** Forwarded to the Monogram — see its own doc comment. */
  motion?: SignalMotion;
  playKey?: number;
}

/** Monogram plus the lower-case "rabble radio" wordmark in the display face. */
export function Wordmark({ className = '', compact = false, motion, playKey }: WordmarkProps): ReactElement {
  const t = useTranslations('Logo');
  return (
    <span className={`inline-flex items-center gap-2 text-[var(--color-text)] ${className}`}>
      <Monogram className="h-10 w-10 shrink-0" motion={motion} playKey={playKey} />
      <span className={`font-display text-heading leading-none ${compact ? 'sr-only sm:not-sr-only' : ''}`}>
        {t('wordmark')}
      </span>
    </span>
  );
}

export default Wordmark;
