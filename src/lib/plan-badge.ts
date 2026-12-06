// src/lib/plan-badge.ts
//
// The public, display-only mark a paid plan puts on a person's avatar
// (issue #585), and the one guard that narrows an untrusted value to it.
//
// Separate from src/lib/plans.ts on purpose: that module reaches for Prisma
// and the admin allowlist, so a client component importing it would pull the
// database client into the browser bundle. Everything here is pure, so the
// room (`SpaceRoom`), the avatar ring and the server all share it.

/**
 * A paid plan's avatar mark: `dj` for Plus, `producer` for Pro and for a
 * platform admin (owner's decision, issue #585). Pirate has none, which is
 * `null` rather than a third value — "no ring" is an absence, not a tier.
 *
 * Named for what people see (`PLAN_DISPLAY_NAMES`, lower-cased) rather than
 * the internal plan id, because this is the only part of a plan that ever
 * reaches a stranger: it carries no tier id, no source, no gift or
 * subscription detail, no limits, and no hint of who is an admin.
 */
export type PlanBadge = 'dj' | 'producer';

export function isPlanBadge(value: unknown): value is PlanBadge {
  return value === 'dj' || value === 'producer';
}

/**
 * Narrow a value off the wire to a badge, or null. The `host_changed`
 * LiveKit broadcast is re-read field by field by the room
 * (`SpaceRoom.tsx`), so the badge is too: anything else — an unknown tier,
 * a number, an object — becomes no ring rather than an unstyled one.
 */
export function asPlanBadge(value: unknown): PlanBadge | null {
  return isPlanBadge(value) ? value : null;
}
