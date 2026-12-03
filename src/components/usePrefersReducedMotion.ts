'use client';

// src/components/usePrefersReducedMotion.ts
//
// First JS reader of the `prefers-reduced-motion` preference (issue #424).
// Every other reduced-motion check in the app is CSS-only (globals.css's
// `@media (prefers-reduced-motion: no-preference)` gates), which is enough
// when the only thing the preference controls is whether an animation
// plays. Deferring navigation for a button's signal-arc is not CSS-only:
// with the preference set, there is no wait to skip, since no arc plays for
// it to wait for.

import { useEffect, useState } from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

/** Settled (not reduced) until the browser's media query resolves, matching the CSS default. */
export function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => typeof window !== 'undefined' && window.matchMedia(QUERY).matches
  );

  useEffect(() => {
    const mql = window.matchMedia(QUERY);
    const onChange = (event: MediaQueryListEvent): void => setReduced(event.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

export default usePrefersReducedMotion;
