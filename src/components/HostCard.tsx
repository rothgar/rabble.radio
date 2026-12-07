'use client';

// src/components/HostCard.tsx
//
// Renders a single ranked host on the /hosts page: profile, a link to their
// own host page, popularity, and any upcoming scheduled spaces with
// calendar options. The avatar is itself a follow/unfollow quick-toggle
// (issue #240), sharing `following` state with the FollowHostButton below
// it so the two never disagree. The name/avatar link to the host's own
// page (issue #680) rather than out to Bluesky — that link lives on the
// host page itself.

import { useState, type ReactElement } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { defaultPublicOrigin } from '@/lib/spaces';
import type { TopHost } from '@/lib/hosts';
import { formatLocalDateTime } from '@/lib/format';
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

export function HostCard({
  host,
  rank,
  isAuthenticated,
  following: initialFollowing,
  tipsEnabled,
}: HostCardProps): ReactElement {
  const t = useTranslations('HostCard');
  const locale = useLocale();
  const profileHref = `/hosts/${encodeURIComponent(host.host.handle)}`;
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
          planBadge={host.host.planBadge}
          isAuthenticated={isAuthenticated}
          following={following}
          onChange={setFollowing}
        />
        <div className="min-w-0 flex-1">
          <Link
            href={profileHref}
            className="block truncate text-sm font-semibold text-[var(--color-text)] hover:underline"
            data-testid="host-name-link"
          >
            {name}
          </Link>
          <p className="truncate text-xs text-[var(--color-text-secondary)]">@{host.host.handle}</p>
          {host.host.isSupporter ? (
            <div className="mt-1">
              <SupporterBadge />
            </div>
          ) : null}
        </div>
        <Link
          href={profileHref}
          className="shrink-0 rounded-md border border-[var(--color-border)] px-2.5 py-1.5 text-xs font-medium text-[var(--color-accent-2-700)] hover:bg-[var(--color-ink-muted)]"
          data-testid="host-profile-link"
        >
          {t('viewProfile')}
        </Link>
      </div>

      <div className="flex items-center gap-3 text-xs text-[var(--color-text-secondary)]" data-testid="host-popularity">
        <span title={t('onAirAudience')}>👂 {host.popularity}</span>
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
            {t('upcomingCount', { count: host.upcoming.length })}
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
                    {formatLocalDateTime(scheduledAt, locale)}
                  </span>
                </div>
                <AddToCalendar
                  spaceId={space.id}
                  title={space.title}
                  scheduledAt={scheduledAt}
                  url={`${origin}/show/${space.id}`}
                />
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-xs text-[var(--color-text-tertiary)]" data-testid="host-no-upcoming">
          {t('noUpcoming')}
        </p>
      )}
    </article>
  );
}

export default HostCard;
