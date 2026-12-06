// src/components/ShowListCard.tsx
//
// A show row for the home page with a one-tap action: Listen for on-air
// shows (anonymous listening is allowed, so no sign-in gate), Replay for
// finished shows with a recording, Join for off-air shows (issue #380), and
// Notify me for scheduled ones. Shows social context for signed-in viewers:
// "you follow the host" and who they follow is in the room.

import type { ReactElement } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import type { PublicSpace } from '@/types';
import { formatLocalDateTime } from '@/lib/format';
import { TagChip } from '@/components/TagChip';
import { SupporterBadge } from '@/components/SupporterBadge';
import { MIN_RING_AVATAR_PX, PlanRing } from '@/components/ui';
import type { PlanBadge } from '@/lib/plan-badge';

export interface ShowListCardProps {
  space: PublicSpace;
  rank?: number;
}

function initials(name: string): string {
  return (name || '?').trim().replace(/^@/, '').slice(0, 2).toUpperCase();
}

function Avatar({
  name,
  url,
  planBadge,
  size = 40,
}: {
  name: string;
  url: string | null;
  planBadge: PlanBadge | null;
  size?: number;
}): ReactElement {
  const circle = (
    <span
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--color-highlight-muted)] text-xs font-semibold text-[var(--color-text)] ring-1 ring-[var(--color-border-strong)]"
      style={{ width: size, height: size }}
    >
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="h-full w-full object-cover" />
      ) : (
        initials(name)
      )}
    </span>
  );
  // Below MIN_RING_AVATAR_PX the band is mush and the ring well would break
  // the overlapping facepile's spacing, so small avatars skip both.
  if (size < MIN_RING_AVATAR_PX) return circle;
  return (
    <PlanRing badge={planBadge} inset={1} className="shrink-0">
      {circle}
    </PlanRing>
  );
}

export function actionFor(space: PublicSpace): { label: string; href: string; kind: 'listen' | 'replay' | 'join' | 'notify' | 'open' } {
  const base = `/show/${encodeURIComponent(space.id)}`;
  if (space.isLive) return { label: 'Listen', href: `${base}?listen=1`, kind: 'listen' };
  if (space.replay) return { label: 'Replay', href: base, kind: 'replay' };
  // Off air (created, not yet broadcasting): join and wait instead of a
  // reminder, matching the show page (issue #380).
  if (space.status === 'active') return { label: 'Join', href: base, kind: 'join' };
  // Scheduled, ended or expired: nothing to listen to yet, so offer a reminder.
  return { label: space.reminded ? 'Notifying you' : 'Notify me', href: base, kind: 'notify' };
}

export function ShowListCard({ space, rank }: ShowListCardProps): ReactElement {
  const t = useTranslations('ShowListCard');
  const locale = useLocale();
  const hostName = space.host.displayName?.trim() || `@${space.host.handle}`;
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
  const actionClass =
    action.kind === 'listen'
      ? 'bg-[var(--color-live)] text-white pressable hover:opacity-90'
      : action.kind === 'replay'
        ? 'bg-[var(--color-accent)] text-white pressable hover:bg-[var(--color-accent-hover)]'
        : 'border border-[var(--color-border-strong)] text-[var(--color-text)] pressable hover:bg-[var(--color-surface-raised)]';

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
      <Avatar name={hostName} url={space.host.avatarUrl} planBadge={space.host.planBadge} />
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
          {space.status === 'scheduled' && space.scheduledAt
            ? ` · ${t('startsAt', { date: formatLocalDateTime(space.scheduledAt, locale) })}`
            : (space.audienceCount ?? 0) > 0 || (space.hostsCount ?? 0) > 0
              ? ` · ${t('audienceCount', { count: space.audienceCount ?? 0 })} · ${t('hostsCount', { count: space.hostsCount ?? 0 })}`
              : ''}
        </p>
        {space.isLive && (space.tags.length > 0 || (space.shareCount ?? 0) > 0) ? (
          <div className="mt-1 flex flex-wrap items-center gap-1.5" data-testid="show-list-live-meta">
            {(space.shareCount ?? 0) > 0 ? (
              <span className="text-caption text-[var(--color-text-secondary)]" title={t('sharesTitle')}>
                🔗 {t('shares', { count: space.shareCount ?? 0 })}
              </span>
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
                  planBadge={null}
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
      <Link
        href={action.href}
        className={`inline-flex min-h-touch shrink-0 items-center justify-center rounded-[var(--radius-md)] px-4 text-sm font-semibold ${actionClass}`}
        data-testid="show-list-action"
      >
        {actionLabel}
      </Link>
    </article>
  );
}

export default ShowListCard;
