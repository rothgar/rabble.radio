// src/components/JoinedShowCard.tsx
//
// One show the signed-in user listened to or spoke on, for the account
// page. Server-renderable: no state, just a link back to the station.

import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { Card, PlanRing } from '@/components/ui';
import { formatLocalDateTime } from '@/lib/format';
import type { PlanBadge } from '@/lib/plan-badge';

export interface JoinedShowView {
  sessionId: string;
  role: 'listener' | 'speaker' | 'host';
  joinedAt: string;
  stageSeconds: number;
  space: {
    id: string;
    title: string;
    isLive: boolean;
    tags: string[];
    host: {
      handle: string;
      displayName: string | null;
      avatarUrl: string | null;
      /**
       * The host's paid-plan ring (issue #585), or null for Pirate.
       * Required, like `PublicHost.planBadge` and for the same reason: /me
       * has two renderers (this page server-side, and the native apps
       * through GET /api/me/shows) and an optional field lets one of them
       * quietly stop passing it.
       */
      planBadge: PlanBadge | null;
    };
  };
}

export function JoinedShowCard({ show }: { show: JoinedShowView }): ReactElement {
  const t = useTranslations('JoinedShowCard');
  const hostName = show.space.host.displayName?.trim() || `@${show.space.host.handle}`;
  const roleLabel = show.role === 'listener' ? t('listened') : t('spokeOnStage');
  return (
    <Card
      href={`/show/${encodeURIComponent(show.space.id)}`}
      interactive
      className="flex items-center gap-3"
      data-testid={`joined-show-${show.sessionId}`}
    >
      <PlanRing badge={show.space.host.planBadge} className="shrink-0">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--color-ink)] text-caption font-semibold text-[var(--color-text-on-ink)]">
          {show.space.host.avatarUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={show.space.host.avatarUrl} alt="" className="h-full w-full object-cover" />
          ) : (
            show.space.host.handle.slice(0, 2).toUpperCase()
          )}
        </span>
      </PlanRing>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-body font-semibold text-[var(--color-text)]">{show.space.title}</span>
        <span className="truncate text-caption text-[var(--color-text-secondary)]">
          {hostName} · {formatLocalDateTime(show.joinedAt)}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        {show.space.isLive ? (
          <span className="rounded-full bg-[var(--color-live-muted)] px-2 py-0.5 text-caption font-medium text-[var(--color-live-text)]">
            {t('onAir')}
          </span>
        ) : null}
        <span className="text-caption text-[var(--color-text-tertiary)]" data-testid="joined-show-role">
          {roleLabel}
        </span>
      </span>
    </Card>
  );
}

export default JoinedShowCard;
