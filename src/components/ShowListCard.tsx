// src/components/ShowListCard.tsx
//
// A show row for the home page with a one-tap action: Listen for on-air
// shows (anonymous listening is allowed, so no sign-in gate), Replay for
// finished shows with a recording, Join for off-air shows, and
// Notify me for scheduled ones. Shows social context for signed-in viewers:
// "you follow the host" and who they follow is in the room.

import type { ReactElement } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { PublicSpace } from '@/types';
import { formatLocalDateTime } from '@/lib/format';
import { TagChip } from '@/components/TagChip';
import { SupporterBadge } from '@/components/SupporterBadge';
import { AudienceIcon, MicIcon, RepostIcon, StatCount } from '@/components/ui/StatIcons';
import { Avatar, Button } from '@/components/ui';

export interface ShowListCardProps {
  space: PublicSpace;
  rank?: number;
}

export function actionFor(space: PublicSpace): { label: string; href: string; kind: 'listen' | 'replay' | 'join' | 'notify' | 'open' } {
  const base = `/show/${encodeURIComponent(space.id)}`;
  if (space.isLive) return { label: 'Listen', href: `${base}?listen=1`, kind: 'listen' };
  if (space.replay) return { label: 'Replay', href: base, kind: 'replay' };
  // Off air (created, not yet broadcasting): join and wait instead of a
  // reminder, matching the show page.
  if (space.status === 'active') return { label: 'Join', href: base, kind: 'join' };
  // Scheduled, ended or expired: nothing to listen to yet, so offer a reminder.
  return { label: space.reminded ? 'Notifying you' : 'Notify me', href: base, kind: 'notify' };
}

export function ShowListCard({ space, rank }: ShowListCardProps): ReactElement {
  const t = useTranslations('ShowListCard');
  const locale = useLocale();
  const hostName = space.host.displayName?.trim() || `@${space.host.handle}`;
  const audienceCount = space.audienceCount ?? 0;
  const hostsCount = space.hostsCount ?? 0;
  const action = actionFor(space);
  const actionLabel =
    action.kind === 'listen'
      ? t('listen')
      : action.kind === 'replay'
        ? t('replay')
        : action.kind === 'join'
          ? t('join')
          : space.reminded
            ? t('notifyingYou')
            : t('notifyMe');
  const inRoom = space.followedInRoom ?? [];
  // Live and replay both read as the primary action; join/notify are the
  // quieter secondary affordance on the same card.
  const actionVariant =
    action.kind === 'listen' || action.kind === 'replay' ? 'primary' : 'secondary';

  return (
    <article
      className={`flex items-center gap-3 rounded-lg border p-3 sm:p-4 ${
        space.isLive
          ? 'border-[var(--color-live-border)] bg-[var(--color-live-muted)]'
          : 'border-[var(--color-border)] bg-[var(--color-surface)]'
      }`}
      data-testid={`show-list-card-${space.id}`}
      data-kind={action.kind}
    >
      {typeof rank === 'number' ? (
        <span className="w-5 shrink-0 text-center text-caption text-[var(--color-text-tertiary)]" aria-hidden>
          {rank}
        </span>
      ) : null}
      <Avatar
        name={hostName}
        url={space.host.avatarUrl}
        badge={space.host.planBadge}
        tone="muted"
        size={40}
        className="shrink-0"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/show/${encodeURIComponent(space.id)}`}
            className="truncate text-body font-semibold text-[var(--color-text)] hover:underline"
            data-testid="show-list-title"
          >
            {space.title}
          </Link>
          {space.isLive ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--color-live-muted)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--color-live-text)]">
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-live)]" aria-hidden /> {t('onAir')}
            </span>
          ) : space.replay ? (
            <span className="rounded-full bg-[var(--color-highlight-muted)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--color-accent-2-700)]">
              {t('replay')}
            </span>
          ) : space.status === 'scheduled' ? (
            <span className="rounded-full bg-[var(--color-surface-raised)] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[var(--color-text-secondary)]">
              {t('scheduled')}
            </span>
          ) : null}
          {space.hostFollowed ? (
            <span
              className="rounded-full bg-[var(--color-surface-raised)] px-2 py-0.5 text-[10px] font-semibold text-[var(--color-text-secondary)]"
              data-testid="show-list-following"
            >
              {t('followingHost')}
            </span>
          ) : null}
          {space.host.isSupporter ? <SupporterBadge /> : null}
        </div>
        <p className="truncate text-caption text-[var(--color-text-secondary)]">
          {hostName}
          {space.status === 'scheduled' && space.scheduledAt ? (
            ` · ${t('startsAt', { date: formatLocalDateTime(space.scheduledAt, locale) })}`
          ) : audienceCount > 0 || hostsCount > 0 ? (
            <span className="inline-flex items-center gap-1">
              <span aria-hidden> ·</span>
              <StatCount icon={<AudienceIcon />} count={audienceCount} label={t('audienceCount', { count: audienceCount })} />
              <span aria-hidden>·</span>
              <StatCount icon={<MicIcon />} count={hostsCount} label={t('hostsCount', { count: hostsCount })} />
            </span>
          ) : null}
        </p>
        {space.isLive && (space.tags.length > 0 || (space.shareCount ?? 0) > 0) ? (
          <div className="mt-1 flex flex-wrap items-center gap-1.5" data-testid="show-list-live-meta">
            {(space.shareCount ?? 0) > 0 ? (
              <StatCount
                icon={<RepostIcon />}
                count={space.shareCount ?? 0}
                label={t('shares', { count: space.shareCount ?? 0 })}
                className="text-caption text-[var(--color-text-secondary)]"
              />
            ) : null}
            {space.tags.map((t) => (
              <TagChip key={t} tag={t} />
            ))}
          </div>
        ) : null}
        {inRoom.length > 0 ? (
          <p className="mt-1 flex items-center gap-1 text-caption text-[var(--color-accent-2-700)]" data-testid="show-list-in-room">
            <span className="flex -space-x-1">
              {inRoom.slice(0, 3).map((p) => (
                <Avatar
                  key={p.did}
                  name={p.displayName ?? p.handle}
                  url={p.avatarUrl}
                  tone="muted"
                  size={18}
                />
              ))}
            </span>
            <span className="truncate">
              {inRoom.length === 1
                ? t('inRoomOne', { name: inRoom[0].displayName ?? '@' + inRoom[0].handle })
                : t('inRoomMany', {
                    name: inRoom[0].displayName ?? '@' + inRoom[0].handle,
                    count: inRoom.length - 1,
                  })}
            </span>
          </p>
        ) : null}
      </div>
      <Button
        href={action.href}
        variant={actionVariant}
        size="sm"
        className="shrink-0"
        data-testid="show-list-action"
      >
        {actionLabel}
      </Button>
    </article>
  );
}

export default ShowListCard;
