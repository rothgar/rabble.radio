// src/components/ui/StatIcons.tsx
//
// The three show-card stat icons: audience (people), hosts (microphone) and
// shares (repost loop). Hand-rolled inline SVG in the house style (24-unit
// viewBox, 2px round strokes, currentColor), like SignalMark. Each icon is
// 1em square so it tracks the count's font size, and aria-hidden — the
// surrounding stat span carries the accessible name.

import type { ReactElement, ReactNode } from 'react';

interface StatIconProps {
  className?: string;
}

function StatIcon({ children, className = '' }: { children: ReactNode; className?: string }): ReactElement {
  return (
    <svg
      viewBox="0 0 24 24"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`shrink-0 ${className}`.trim()}
    >
      {children}
    </svg>
  );
}

/** Two listeners — the audience stat. */
export function AudienceIcon({ className }: StatIconProps): ReactElement {
  return (
    <StatIcon className={className}>
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </StatIcon>
  );
}

/** A microphone — the hosts stat. */
export function MicIcon({ className }: StatIconProps): ReactElement {
  return (
    <StatIcon className={className}>
      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="23" />
      <line x1="8" y1="23" x2="16" y2="23" />
    </StatIcon>
  );
}

/** Two arrows in a loop — the shares stat. */
export function RepostIcon({ className }: StatIconProps): ReactElement {
  return (
    <StatIcon className={className}>
      <polyline points="23 4 23 10 17 10" />
      <polyline points="1 20 1 14 7 14" />
      <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10" />
      <path d="M1 14l4.64 5.36A9 9 0 0 0 20.49 15" />
    </StatIcon>
  );
}

/**
 * One stat: icon plus bare count. The full wording ("9 audience", "2
 * hosts", …) is the accessible name and tooltip; only the number is
 * painted, so the icon and the count read as one unit.
 */
export function StatCount({
  icon,
  count,
  label,
  className = '',
  testId,
}: {
  icon: ReactElement;
  count: number;
  label: string;
  className?: string;
  testId?: string;
}): ReactElement {
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-testid={testId}
      className={`inline-flex items-center gap-1 ${className}`.trim()}
    >
      {icon}
      {count}
    </span>
  );
}
