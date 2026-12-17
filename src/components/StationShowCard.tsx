// src/components/StationShowCard.tsx
//
// A single show on a station detail page. The main area is clickable and
// navigates to the show. Shows the host's profile picture, a stacked cluster
// of audience avatars, and the hosts/shares metrics — all three cumulative
// for the life of the show, not just who's there right now.
// The host's avatar links to their own host page rather than
// the show; it and the tag chips are rendered outside the show's own link
// to avoid nested interactive elements.

import Link from 'next/link';
import type { ReactElement } from 'react';
import type { PublicSpace } from '@/types';
import { TagChip } from '@/components/TagChip';
import { Avatar } from '@/components/ui';
import { AudienceIcon, MicIcon, RepostIcon, StatCount } from '@/components/ui/StatIcons';
import { useTranslations } from 'next-intl';

interface StationShowCardProps {
  show: PublicSpace;
  /** The station's tag — highlighted on this show's chips. */
  activeTag: string;
}

/** Number of audience placeholder avatars to render before collapsing. */
const AUDIENCE_AVATAR_CAP = 4;

function HostAvatar({ show }: { show: PublicSpace }): ReactElement {
  return (
    <Avatar
      size={36}
      name={show.host.handle}
      url={show.host.avatarUrl}
      badge={show.host.planBadge}
      tone="raised"
      className="shrink-0"
      data-testid="station-show-host"
      title={`@${show.host.handle}`}
    />
  );
}

function AudienceStack({ count }: { count: number }): ReactElement {
  const t = useTranslations('StationShowCard');
  const visible = Math.min(count, AUDIENCE_AVATAR_CAP);
  return (
    <span className="flex items-center gap-1.5">
      <span className="flex -space-x-1.5" data-testid="station-show-audience">
        {Array.from({ length: visible }).map((_, i) => (
          <span
            key={i}
            className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--color-surface-raised)] text-[9px] font-medium text-[var(--color-text-tertiary)] ring-2 ring-[var(--color-bg)]"
            aria-hidden
          >
            {count > 0 ? '' : ''}
          </span>
        ))}
      </span>
      <StatCount
        icon={<AudienceIcon />}
        count={count}
        label={t('audienceCount', { count })}
        className="text-xs text-[var(--color-text-secondary)]"
        testId="station-show-audience-count"
      />
    </span>
  );
}

export function StationShowCard({
  show,
  activeTag,
}: StationShowCardProps): ReactElement {
  const t = useTranslations('StationShowCard');
  return (
    <li
      className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-4 transition hover:border-[var(--color-accent)] hover:bg-[var(--color-surface-raised)]"
      data-testid="station-show"
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex items-center gap-3">
          <Link
            href={`/hosts/${encodeURIComponent(show.host.handle)}`}
            className="flex min-h-touch min-w-touch shrink-0 items-center justify-center"
            data-testid="station-show-host-link"
          >
            <HostAvatar show={show} />
          </Link>
          <Link href={`/show/${show.id}`} className="min-w-0">
            <h3 className="truncate text-base font-semibold text-[var(--color-text)] group-hover:text-[var(--color-accent-2-700)]">
              {show.title}
            </h3>
            <p className="truncate text-xs text-[var(--color-text-tertiary)]">
              @{show.host.handle}
            </p>
          </Link>
        </div>
        <Link href={`/show/${show.id}`} className="flex flex-col gap-2.5">
          <AudienceStack count={show.audienceCount ?? 0} />
          <div
            className="flex flex-wrap items-center gap-3 text-xs text-[var(--color-text-secondary)]"
            data-testid="station-show-metrics"
          >
            <StatCount
              icon={<MicIcon />}
              count={show.hostsCount ?? 0}
              label={t('hostsCount', { count: show.hostsCount ?? 0 })}
            />
            <StatCount
              icon={<RepostIcon />}
              count={show.shareCount ?? 0}
              label={t('sharesCount', { count: show.shareCount ?? 0 })}
            />
          </div>
        </Link>
      </div>
      {show.tags.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-1" data-testid="station-show-tags">
          {show.tags.map((t) => (
            <TagChip key={t} tag={t} active={t === activeTag} />
          ))}
        </div>
      ) : null}
    </li>
  );
}

export default StationShowCard;
