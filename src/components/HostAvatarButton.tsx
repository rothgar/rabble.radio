'use client';

// src/components/HostAvatarButton.tsx
//
// A host's profile picture doubles as a quick follow/unfollow toggle
// (issue #240), alongside the full FollowHostButton on the same card: tap
// the avatar for the same effect without reading the button underneath.
// Shares its toggle logic with FollowToggleButton through useFollowToggle,
// and reports changes up through `onChange` so a sibling FollowHostButton
// (fed the same `following` state) stays in sync.

import type { ReactElement } from 'react';
import { useFollowToggle } from '@/lib/use-follow-toggle';
import { PlanRing } from '@/components/ui';
import type { PlanBadge } from '@/lib/plan-badge';

export interface HostAvatarButtonProps {
  hostDid: string;
  hostName: string;
  avatarUrl: string | null;
  /** The host's paid-plan ring (issue #585), or null for Pirate. */
  planBadge?: PlanBadge | null;
  isAuthenticated: boolean;
  following: boolean;
  onChange?: (following: boolean) => void;
  size?: number;
}

function initials(name: string): string {
  return (name || '?').trim().replace(/^@/, '').slice(0, 2).toUpperCase();
}

export function HostAvatarButton({
  hostDid,
  hostName,
  avatarUrl,
  planBadge = null,
  isAuthenticated,
  following: initial,
  onChange,
  size = 48,
}: HostAvatarButtonProps): ReactElement {
  const { active, busy, toggle } = useFollowToggle({
    endpoint: `/api/hosts/${encodeURIComponent(hostDid)}/follow`,
    responseKey: 'following',
    initial,
    errorFallback: 'Could not update the follow',
    onChange,
  });

  const avatar = avatarUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={avatarUrl} alt="" className="h-full w-full object-cover" />
  ) : (
    <span className="flex h-full w-full items-center justify-center text-sm font-medium text-[var(--color-text-secondary)]">
      {initials(hostName)}
    </span>
  );

  // The plan ring is drawn outside the follow ring, never in place of it
  // (issue #585): the follow state is the one people tap on.
  if (!isAuthenticated) {
    return (
      <PlanRing badge={planBadge} inset={1} className="shrink-0">
        <span
          className="relative shrink-0 overflow-hidden rounded-full bg-[var(--color-surface-raised)] ring-1 ring-[var(--color-border)]"
          style={{ width: size, height: size }}
        >
          {avatar}
        </span>
      </PlanRing>
    );
  }

  return (
    <PlanRing badge={planBadge} inset={2} className="shrink-0">
      <button
        type="button"
        onClick={() => {
          void toggle();
        }}
        disabled={busy}
        aria-pressed={active}
        aria-label={active ? `Following ${hostName}. Tap to unfollow.` : `Follow ${hostName}`}
        title={active ? `Following ${hostName}` : `Follow ${hostName}`}
        className={`relative min-h-touch min-w-touch shrink-0 overflow-hidden rounded-full bg-[var(--color-surface-raised)] ring-2 disabled:opacity-50 ${
          active ? 'ring-[var(--color-accent)]' : 'ring-[var(--color-border)]'
        }`}
        style={{ width: Math.max(size, 44), height: Math.max(size, 44) }}
        data-testid="host-avatar-follow"
      >
        {avatar}
      </button>
    </PlanRing>
  );
}

export default HostAvatarButton;
