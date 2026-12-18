// src/app/me/page.tsx
//
// The signed-in user's page: start a show, manage the stations they host
// (publish recordings to their podcast feed), and revisit shows they joined.

import { redirect } from 'next/navigation';
import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { getCurrentUser } from '@/lib/session';
import { getUserByDid } from '@/lib/users';
import { defaultPublicOrigin, getHostedSpaces, getSpaceById, toPublicSpace } from '@/lib/spaces';
import { canAccessSpace } from '@/lib/space-access';
import { getJoinedShows } from '@/lib/metrics';
import { getRecordingsForHost, toPublicRecording } from '@/lib/recording';
import { getEpisodeDownloadTotals } from '@/lib/episode-downloads';
import { getOrCreateFollowingFeedToken } from '@/lib/feed-token';
import { isRestrictedAudience, SPACE_AUDIENCE } from '@/lib/audience';
import { showLimitsFor } from '@/lib/show-limits';
import { PLAN_DISPLAY_NAMES, planBadgesFor, type PlanBadge } from '@/lib/plans';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { StartShowButton } from '@/components/StartShowButton';
import { HostedShowCard, type HostedRecording } from '@/components/HostedShowCard';
import { JoinedShowCard, type JoinedShowView } from '@/components/JoinedShowCard';
import { CoHostInviteCards, type CoHostInvite } from '@/components/CoHostInviteCards';
import { ProfileShareButton, UrlShareActions } from '@/components/ShareUrlActions';
import { getPendingCoHostInvites, listCoHostsForSpaces, type CoHostRow } from '@/lib/cohosts';
import { getTopicLabelsBySpace } from '@/lib/space-topics';
import { Avatar, Card, PageLayout } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function MePage(): Promise<ReactElement> {
  const t = await getTranslations('MePage');
  const user = await getCurrentUser();
  if (!user) {
    redirect(`/login?next=${encodeURIComponent('/me')}`);
  }

  const [profile, hostedRows, joinedRows, recordingRows, followingFeedToken, limits, pendingInvites] =
    await Promise.all([
      getUserByDid(user.did),
      getHostedSpaces(user.did),
      getJoinedShows(user.did),
      getRecordingsForHost(user.did),
      getOrCreateFollowingFeedToken(user.did),
      showLimitsFor(user.did),
      getPendingCoHostInvites(user.did).catch(() => []),
    ]);

  // The viewer's own ring and every host they listened to, in two queries
  // (issue #585). Display only: a failure costs the rings, not the page.
  const planBadges = await planBadgesFor([
    user.did,
    ...joinedRows.map((j) => j.space.host.did),
  ]).catch(() => new Map<string, PlanBadge>());

  const origin = defaultPublicOrigin();
  const hosted = hostedRows.map((s) => toPublicSpace(s, origin));

  // Auto-classified topic labels per hosted show (issue #1029): the host can
  // see them on their cards below and remove a wrong one.
  const topicLabels = await getTopicLabelsBySpace(hostedRows);

  // Co-host rosters for every hosted show in one query (issue #682). The
  // owner sees every invite with its status; a co-host who isn't the owner
  // sees only the accepted ones, mirroring GET /api/spaces/[id]/cohosts.
  const coHostsBySpace = await listCoHostsForSpaces(hostedRows.map((s) => s.id)).catch(
    () => new Map<string, CoHostRow[]>()
  );
  const coHostViews = new Map<
    string,
    { did: string; handle: string | null; status: string }[]
  >();
  for (const space of hosted) {
    const isOwner = user.did === space.host.did;
    coHostViews.set(
      space.id,
      (coHostsBySpace.get(space.id) ?? [])
        .filter((r) => (isOwner ? true : r.status === 'accepted'))
        .map((r) => ({ did: r.did, handle: r.handle, status: r.status }))
    );
  }

  // Per-episode download totals, shown only on this page to the host and
  // co-hosts (the recordings belong to a show they host).
  const downloadTotals = await getEpisodeDownloadTotals(recordingRows.map((r) => r.id));

  const recordingsBySpace = new Map<string, HostedRecording[]>();
  for (const row of recordingRows) {
    const pub = toPublicRecording(row);
    const list = recordingsBySpace.get(row.spaceId) ?? [];
    list.push({
      id: pub.id,
      status: pub.status,
      startedAt: pub.startedAt,
      endedAt: pub.endedAt,
      sizeBytes: pub.sizeBytes,
      published: pub.published,
      publishedAt: pub.publishedAt,
      downloadCount: downloadTotals.get(pub.id) ?? 0,
    });
    recordingsBySpace.set(row.spaceId, list);
  }
  // A show the viewer can no longer access must not leak its title or
  // on-air state (issue #758) — the same re-check GET /api/me/shows applies.
  // A lookup or check failure fails closed: the show is dropped.
  const joinedAccessible = await Promise.all(
    joinedRows.map(async (j) => {
      const space = await getSpaceById(j.space.id).catch(() => null);
      return space ? canAccessSpace(space, user.did).catch(() => false) : false;
    })
  );
  const joined: JoinedShowView[] = joinedRows
    .filter((_, i) => joinedAccessible[i])
    .map((j) => ({
      sessionId: j.sessionId,
      role: j.role,
      joinedAt: j.joinedAt.toISOString(),
      stageSeconds: j.stageSeconds,
      space: {
        id: j.space.id,
        title: j.space.title,
        isLive: j.space.isLive,
        tags: j.space.tags,
        host: { ...j.space.host, planBadge: planBadges.get(j.space.host.did) ?? null },
      },
    }));

  // Co-host invitations awaiting this user's answer (issue #682), shaped for
  // the client component (invitedAt as an ISO string, not a Date).
  const coHostInvites: CoHostInvite[] = pendingInvites.map((inv) => ({
    spaceId: inv.spaceId,
    spaceTitle: inv.spaceTitle,
    hostDid: inv.hostDid,
    hostHandle: inv.hostHandle,
    invitedAt: inv.invitedAt.toISOString(),
  }));

  const handle = profile?.handle ?? user.handle;
  const name = profile?.displayName?.trim() || `@${handle}`;
  const profileUrl = `${origin}/hosts/${encodeURIComponent(handle)}`;
  const feedUrl = `${origin}/podcast/${encodeURIComponent(handle)}/feed.xml`;
  const followingFeedUrl = `${origin}/podcast/following/${encodeURIComponent(followingFeedToken)}/feed.xml`;
  // getPublishedEpisodesForHost (the feed this count describes) filters to
  // `audience: "public"` shows (issue #679): a restricted show's published
  // recording counts here as "published" but is in no feed, so it's excluded
  // the same way (issue #685).
  const restrictedSpaceIds = new Set(
    hosted.filter((s) => isRestrictedAudience(s.audience ?? SPACE_AUDIENCE.PUBLIC)).map((s) => s.id)
  );
  const publishedCount = recordingRows.filter((r) => r.published && !restrictedSpaceIds.has(r.spaceId)).length;

  return (
    <>
      <SiteHeader />
      <PageLayout>
        <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between" data-testid="me-header">
          <div className="flex items-center gap-3">
            <Avatar
              size={48}
              name={handle}
              url={profile?.avatarUrl ?? null}
              badge={planBadges.get(user.did) ?? null}
              tone="ink"
              className="shrink-0"
            />
            <div className="flex min-w-0 flex-col">
              <h1 className="truncate text-heading font-bold tracking-tight">{name}</h1>
              <p className="truncate text-label text-[var(--color-text-secondary)]">@{handle}</p>
            </div>
            <ProfileShareButton url={profileUrl} title={name} />
          </div>
          <StartShowButton size="lg" />
        </header>

        <Card className="flex flex-col gap-1" data-testid="me-plan">
          <p className="text-label font-semibold text-[var(--color-text)]">
            {t('yourPlan', { plan: PLAN_DISPLAY_NAMES[limits.plan] })}
          </p>
          <p className="text-caption text-[var(--color-text-secondary)]">
            {limits.maxListeners === null ? t('noListenerCap') : t('listenersCount', { count: limits.maxListeners })}
            {' · '}
            {limits.maxStageSize === null ? t('noStageSizeCap') : t('onStageCount', { count: limits.maxStageSize })}
            {' · '}
            {limits.maxShowMinutes === null ? t('unlimitedShowLength') : t('minShows', { minutes: limits.maxShowMinutes })}
            {limits.canRecord ? ` · ${t('recording')}` : ''}
            {limits.hasPodcastFeed ? ` · ${t('podcastFeed')}` : ''}
          </p>
          {limits.canRecord ? (
            <p className="text-caption text-[var(--color-text-tertiary)]" data-testid="me-transcription-notice">
              {t('transcriptionNotice')}
            </p>
          ) : null}
          <a
            href="/plans"
            className="text-caption text-[var(--color-accent-2-700)] hover:underline"
            data-testid="me-plan-see-plans"
          >
            {t('seePlans')}
          </a>
        </Card>

        <section className="flex flex-col gap-3" data-testid="me-hosted">
          <div className="flex items-end justify-between gap-3">
            <h2 className="text-title font-semibold">{t('hostedTitle')}</h2>
            <span className="text-caption text-[var(--color-text-tertiary)]">{hosted.length}</span>
          </div>
          <div
            className="flex flex-col gap-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-4"
            data-testid="me-podcast-feed"
          >
            <p className="text-label font-semibold text-[var(--color-text)]">{t('podcastFeedTitle')}</p>
            <p className="text-caption text-[var(--color-text-secondary)]">
              {publishedCount > 0
                ? t('podcastFeedPublished', { count: publishedCount })
                : t('podcastFeedEmpty')}
            </p>
            <a
              href={feedUrl}
              className="break-all text-caption text-[var(--color-accent-2-700)] hover:underline"
              data-testid="me-podcast-feed-url"
            >
              {feedUrl}
            </a>
          </div>
          {hosted.length === 0 ? (
            <div
              className="flex flex-col items-center gap-3 rounded-md border border-dashed border-[var(--color-border-strong)] p-8 text-center"
              data-testid="me-hosted-empty"
            >
              <p className="text-body text-[var(--color-text-secondary)]">{t('hostedEmpty')}</p>
              <StartShowButton size="md" />
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {hosted.map((space) => {
                const recordings = recordingsBySpace.get(space.id) ?? [];
                return (
                  <HostedShowCard
                    key={space.id}
                    space={space}
                    recordings={recordings}
                    downloadTotal={recordings.reduce((sum, r) => sum + (r.downloadCount ?? 0), 0)}
                    canRecord={limits.canRecord}
                    hasPodcastFeed={limits.hasPodcastFeed}
                    isOwner={user.did === space.host.did}
                    topicLabels={topicLabels.get(space.id) ?? []}
                    coHosts={coHostViews.get(space.id) ?? []}
                    generatedArtUrl={`${origin}/podcast/${encodeURIComponent(space.host.handle)}/show/${encodeURIComponent(
                      space.id
                    )}/artwork`}
                  />
                );
              })}
            </div>
          )}
        </section>

        <CoHostInviteCards invites={coHostInvites} />

        <section className="flex flex-col gap-3" data-testid="me-following-feed-section">
          <h2 className="text-title font-semibold">{t('followingTitle')}</h2>
          <Card className="flex flex-col gap-2" data-testid="me-following-feed">
            <p className="text-label font-semibold text-[var(--color-text)]">{t('followingFeedTitle')}</p>
            <p className="text-caption text-[var(--color-text-secondary)]">{t('followingFeedDescription')}</p>
            <UrlShareActions
              url={followingFeedUrl}
              title={t('followingFeedTitle')}
              text={t('followingFeedDescription')}
              testIdPrefix="me-following-feed"
            />
          </Card>
        </section>

        <section className="flex flex-col gap-3" data-testid="me-joined">
          <div className="flex items-end justify-between gap-3">
            <h2 className="text-title font-semibold">{t('joinedTitle')}</h2>
            <span className="text-caption text-[var(--color-text-tertiary)]">{joined.length}</span>
          </div>
          {joined.length === 0 ? (
            <p
              className="rounded-md border border-dashed border-[var(--color-border-strong)] p-6 text-center text-body text-[var(--color-text-secondary)]"
              data-testid="me-joined-empty"
            >
              {t('joinedEmpty')}
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              {joined.map((show) => (
                <JoinedShowCard key={show.sessionId} show={show} />
              ))}
            </div>
          )}
        </section>
      </PageLayout>
    </>
  );
}
