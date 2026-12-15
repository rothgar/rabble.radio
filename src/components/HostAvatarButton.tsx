'use client';

// src/components/HostAvatarButton.tsx
//
// A host's profile picture doubles as a quick follow/unfollow toggle,
// alongside the full FollowHostButton on the same card: tap the avatar for
// the same effect without reading the button underneath.
// Shares its toggle logic with FollowToggleButton through useFollowToggle,
// and reports changes up through `onChange` so a sibling FollowHostButton
// (fed the same `following` state) stays in sync.

import type { ReactElement } from 'react';
import { useFollowToggle } from '@/lib/use-follow-toggle';
import { Avatar } from '@/components/ui';
import type { PlanBadge } from '@/lib/plan-badge';

export interface HostAvatarButtonProps {
  hostDid: string;
  hostName: string;
  avatarUrl: string | null;
  /** The host's paid-plan ring, or null for Pirate. */
  planBadge?: PlanBadge | null;
  isAuthenticated: boolean;
  following: boolean;
  onChange?: (following: boolean) => void;
  size?: number;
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

  // Both auth states draw the same diameter and reserve the same well (the
  // deepest ring either can show), so the host header's avatar — and the
  // <h1> beside it — never shifts when the session's auth state changes.
  const diameter = Math.max(size, 44);

  // Signed out: a plain, non-interactive avatar. The well is still reserved
  // for the `you` ring so the box matches the signed-in branch exactly.
  if (!isAuthenticated) {
    return (
      <Avatar
        size={diameter}
        name={hostName}
        url={avatarUrl}
        ring="quiet"
        maxRing="you"
        badge={planBadge}
        tone="raised"
        className="shrink-0"
      />
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        void toggle();
      }}
      disabled={busy}
      aria-pressed={active}
      aria-label={active ? `Following ${hostName}. Tap to unfollow.` : `Follow ${hostName}`}
      title={active ? `Following ${hostName}` : `Follow ${hostName}`}
      className="inline-flex shrink-0 cursor-pointer rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-2)] disabled:opacity-50"
      data-testid="host-avatar-follow"
    >
      <Avatar
        size={diameter}
        name={hostName}
        url={avatarUrl}
        ring={active ? 'you' : 'quiet'}
        maxRing="you"
        badge={planBadge}
        tone="raised"
      />
    </button>
  );
}

export default HostAvatarButton;
