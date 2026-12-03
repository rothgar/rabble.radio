'use client';

// src/components/HostCard.tsx
//
// Renders a single ranked host on the /hosts page: profile, Bluesky link,
// popularity, and any upcoming scheduled spaces with calendar options. The
// avatar is itself a follow/unfollow quick-toggle (issue #240), sharing
// `following` state with the FollowHostButton below it so the two never
// disagree.

import { useState, type ReactElement } from 'react';
import Link from 'next/link';
import { defaultPublicOrigin } from '@/lib/spaces';
import type { TopHost } from '@/lib/hosts';
import { AddToCalendar } from '@/components/AddToCalendar';
import { FollowHostButton } from '@/components/FollowHostButton';
import { SupporterBadge } from '@/components/SupporterBadge';
import { TipHostButton } from '@/components/TipHostButton';
import { HostAvatarButton } from '@/components/HostAvatarButton';

interface HostCardProps {
  host: TopHost;
  rank: number;
  isAuthenticated: boolean;
  following: boolean;
  /** True once Stripe is configured; gates the Tip button next to Follow. */
  tipsEnabled: boolean;
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function HostCard({
  host,
  rank,
  isAuthenticated,
  following: initialFollowing,
  tipsEnabled,
}: HostCardProps): ReactElement {
  const profileUrl = `https://bsky.app/profile/${encodeURIComponent(host.host.handle)}`;
  const origin = defaultPublicOrigin();
  const name = host.host.displayName?.trim() || host.host.handle;
  const [following, setFollowing] = useState(initialFollowing);

  return (
    <article
      className="flex flex-col gap-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
      data-testid="host-card"
      data-rank={rank}
    >
      <div className="flex items-center gap-3">
        <span
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--color-surface-raised)] text-sm font-bold text-[var(--color-text-tertiary)]"
          data-testid="host-rank"
        >
          {rank}
        </span>
        <HostAvatarButton
          hostDid={host.host.did}
          hostName={name}
          avatarUrl={host.host.avatarUrl}
          isAuthenticated={isAuthenticated}
          following={following}
          onChange={setFollowing}
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold text-[var(--color-text)]">{name}</p>
          <p className="truncate text-xs text-[var(--color-text-secondary)]">@{host.host.handle}</p>
          {host.host.isSupporter ? (
            <div className="mt-1">
              <SupporterBadge />
            </div>
          ) : null}
        </div>
        <a
          href={profileUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 rounded-md border border-[var(--color-border)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-accent-2-700)] hover:bg-[var(--color-ink-muted)]"
          data-testid="host-profile-link"
        >
          View on Bluesky
        </a>
      </div>

      <div className="flex items-center gap-3 text-xs text-[var(--color-text-secondary)]" data-testid="host-popularity">
        <span title="On-air audience">👂 {host.popularity}</span>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <FollowHostButton
          hostDid={host.host.did}
          hostName={name}
          isAuthenticated={isAuthenticated}
          following={following}
          onChange={setFollowing}
          size="sm"
          loginNext="/hosts"
        />
        {tipsEnabled ? (
          <TipHostButton hostDid={host.host.did} hostName={name} returnPath="/hosts" size="sm" />
        ) : null}
      </div>

      {host.upcoming.length > 0 ? (
        <div className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">
            Upcoming · {host.upcoming.length}
          </p>
          {host.upcoming.map((space) => {
            const scheduledAt = space.scheduledAt
              ? space.scheduledAt.toISOString()
              : '';
            return (
              <div
                key={space.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2"
                data-testid="upcoming-space"
              >
                <div className="min-w-0">
                  <Link
                    href={`/show/${space.id}`}
                    className="block truncate text-sm font-medium text-[var(--color-text)] hover:text-[var(--color-accent-2-700)]"
                    data-testid="upcoming-space-link"
                  >
                    {space.title}
                  </Link>
                  <span className="text-xs text-[var(--color-accent-2-700)]" data-testid="upcoming-space-time">
                    {formatWhen(scheduledAt)}
                  </span>
                </div>
                <AddToCalendar
                  spaceId={space.id}
                  title={space.title}
                  description={space.description}
                  scheduledAt={scheduledAt}
                  url={`${origin}/show/${space.id}`}
                />
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-[var(--color-text-tertiary)]" data-testid="host-no-upcoming">
          No upcoming scheduled spaces.
        </p>
      )}
    </article>
  );
}

export default HostCard;
