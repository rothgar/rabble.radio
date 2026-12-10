// src/lib/anon-listen-limit.ts
//
// The anonymous listening budget (issue #865): an anonymous identity (the
// `anon:` identity derived from the rabble_anon_id cookie) may listen for
// ANONYMOUS_LISTEN_BUDGET_SECONDS in total, across every show, before it
// must sign in to keep listening. The budget belongs to the identity, not
// the show, so moving shows never resets it; clearing the cookie mints a
// fresh identity and with it a fresh budget. It is deliberately coarser than
// the weekly listen limit (src/lib/listen-limit.ts), which also applies to
// anonymous listeners; the join route checks this budget before the weekly
// cap, so an exhausted guest always sees the sign-in prompt, never the
// weekly limit's upgrade prompt.
//
// Usage is measured the same way the weekly limit measures it
// (src/lib/metrics.ts#getListenWindowUsage): ShowParticipation listening
// seconds, stage time excluded. An identity only exists while its cookie
// lives, so "all time" for it is simply "since the cookie was minted".

import { getListenWindowUsage } from '@/lib/metrics';

/** Total seconds an anonymous identity may listen before it must sign in. */
export const ANONYMOUS_LISTEN_BUDGET_SECONDS = 5 * 60;

export interface AnonListenBudget {
  /** The full budget, in seconds. */
  limitSeconds: number;
  /** Listening seconds this identity has already used, across all shows. */
  secondsUsed: number;
  /** limitSeconds - secondsUsed, clamped at 0. */
  secondsLeft: number;
  /** True once the identity has used its whole budget. */
  overLimit: boolean;
}

/**
 * The anonymous listening budget for an `anon:` identity. `since` is the
 * epoch because the identity was minted with its cookie, so everything it
 * has ever listened to counts toward the budget.
 */
export async function anonListenBudgetFor(
  identity: string,
  now: Date = new Date()
): Promise<AnonListenBudget> {
  const { secondsUsed } = await getListenWindowUsage(identity, new Date(0), now);
  return {
    limitSeconds: ANONYMOUS_LISTEN_BUDGET_SECONDS,
    secondsUsed,
    secondsLeft: Math.max(0, ANONYMOUS_LISTEN_BUDGET_SECONDS - secondsUsed),
    overLimit: secondsUsed >= ANONYMOUS_LISTEN_BUDGET_SECONDS,
  };
}
