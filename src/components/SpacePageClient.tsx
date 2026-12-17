'use client';

// src/components/SpacePageClient.tsx
//
// Client-side join flow for the space detail page. Exposes a "Join Space"
// button that POSTs to /api/spaces/[id]/join and, on success, mounts
// SpaceRoom with the redesigned Nocturne layout. The joined-state layout is
// owned entirely by SpaceRoom — this component just forwards the metadata
// it needs.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactElement } from 'react';
import { SpaceRoom, type SpaceRole } from '@/components/SpaceRoom';
import { useActiveRoom } from '@/components/ActiveRoomProvider';
import type { ShowDetails } from '@/components/ShowDetailsForm';
import type { PublicRecording } from '@/components/RoomSidebar';
import type { PublicHost, PublicRecordingEntry, PublicReplay, ShowInviteEntry } from '@/types';
import { asPlanBadge, type PlanBadge } from '@/lib/plan-badge';
import { Button } from '@/components/ui';
import { SignalMark } from '@/components/ui/SignalMark';
import { NotifyMeButton } from '@/components/NotifyMeButton';
import { FollowHostButton } from '@/components/FollowHostButton';
import { ShowFollowButton } from '@/components/ShowFollowButton';
import { TipHostButton } from '@/components/TipHostButton';
import { ReplayPlayer } from '@/components/ReplayPlayer';
import { AddToCalendar } from '@/components/AddToCalendar';
import { postJson } from '@/lib/post-json';
import { useLocale, useTranslations } from 'next-intl';
import { formatLocalDateTime } from '@/lib/format';

/** Translates the space's raw status (src/lib/spaces.ts's SPACE_STATUS) for the status line below the join button. */
function statusText(status: string, t: (key: string) => string): string {
  switch (status) {
    case 'live':
      return t('statusLive');
    case 'scheduled':
      return t('statusScheduled');
    case 'active':
      return t('statusOffAir');
    case 'ended':
    case 'expired':
      return t('statusEnded');
    default:
      return status;
  }
}

export interface SpacePageClientProps {
  spaceId: string;
  isAuthenticated: boolean;
  isHost: boolean;
  /**
   * The viewer's own admin/moderator flags (from GET /api/me), forwarded to
   * the room so its in-room user menu can offer the admin link.
   */
  isAdmin?: boolean;
  isModerator?: boolean;
  /** True while this show's host is the reserved system account: any
   *  signed-in viewer can claim it. */
  isHostless?: boolean;
  isLive: boolean;
  status?: string;
  scheduledAt?: string | null;
  /**
   * True while this show is eligible for the host-leaves-an-empty-room
   * auto-delete: never had a session and not `scheduled`.
   */
  neverWentLive?: boolean;
  title: string;
  tags?: string[];
  /** Who may join; host-only `inviteDids` is the "invited" allowlist. */
  audience?: string;
  inviteDids?: ShowInviteEntry[];
  /** Host-only: restricting who can join is unlocked (a paid plan). */
  hostPaidFeatures?: boolean;
  /** Host-only: whether this host's plan records shows into replays. */
  hostCanRecord?: boolean;
  /** Host-only: the Plus/Pro plans' current display names (src/lib/plans.ts#PLAN_DISPLAY_NAMES),
   *  for the "wasn't recorded" upgrade hint. This page stays free of any module that
   *  touches Prisma (see the file header), so the names are resolved server-side and
   *  passed down rather than imported here; omitted, the hint is not shown. */
  hostUpgradePlanNames?: { plus: string; pro: string };
  host: {
    did?: string;
    handle: string;
    displayName?: string | null;
    avatarUrl?: string | null;
    /** The host's paid-plan ring, or null for Pirate. */
    planBadge?: PlanBadge | null;
  };
  shareableUrl: string;
  recording: PublicRecording | null;
  /** Latest playable recording while the show is off air. */
  replay?: PublicReplay | null;
  /**
   * Every playable recording of the show, newest first (issue #965). Ended
   * and expired shows render this list instead of a join button.
   */
  recordings?: PublicRecordingEntry[];
  /** Whether the viewer already asked to be notified (scheduled shows). */
  reminded?: boolean;
  /** Whether the viewer already follows this host (any of their shows). */
  hostSubscribed?: boolean;
  /** True when this show has a name of its own, not the host's default-titled show. */
  isNamedShow?: boolean;
  /** Whether the viewer already follows this exact named show. */
  showFollowed?: boolean;
  /** Pre-show music mood id, null for silence. */
  musicMood?: string | null;
  /** On stage vs. removed to the audience while live. */
  musicOnStage?: boolean;
  /** True once Stripe is configured; gates the Tip button next to Follow. */
  tipsEnabled?: boolean;
  /**
   * Called whenever the joined state changes (`true` once the user is in
   * the room, `false` after leaving). Lets the surrounding page swap its
   * chrome (site header, detail sections) for the full-bleed room.
   */
  onJoinedChange?: (joined: boolean) => void;
}

interface JoinResponse {
  token: string;
  wsUrl: string;
  role: SpaceRole;
  roomName: string;
  identity: string;
  handle: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  /** The caller's own paid-plan ring; null for Pirate. */
  planBadge?: unknown;
  /** True when joined without a session (listen-only). */
  anonymous?: boolean;
  /** Server-side on-air state at join time. */
  onAir?: boolean;
  /** Duration cap's deadline, null off air or unlimited. */
  endsAt?: string | null;
  /** The cap behind `endsAt`, for the "reached its N-minute limit" message. */
  maxShowMinutes?: number | null;
  /** Seconds left before the weekly listen limit, null when unlimited. */
  listenSecondsLeft?: number | null;
  /** When some of this window's usage ages out, for the limit message. */
  listenLimitResetsAt?: string | null;
  /**
   * Seconds left on the anonymous listening budget (issue #865), for an
   * anonymous listener; null for a signed-in listener, who has no budget.
   */
  anonymousSecondsLeft?: number | null;
  /** The host's plan's cap on people on stage, host included; null = no cap. */
  maxStageSize?: number | null;
  /** The host's resolved plan, for the upgrade hint at the stage cap. */
  hostPlan?: string;
  /** Per-join STUN/TURN servers; absent when no relay is configured. */
  iceServers?: RTCIceServer[];
}

export function SpacePageClient({
  spaceId,
  isAuthenticated,
  isHost: isHostProp,
  isAdmin = false,
  isModerator = false,
  isHostless = false,
  isLive,
  status,
  scheduledAt,
  neverWentLive = false,
  title,
  tags = [],
  audience,
  inviteDids,
  hostPaidFeatures = false,
  hostCanRecord = true,
  hostUpgradePlanNames,
  host: hostProp,
  shareableUrl,
  recording,
  replay = null,
  recordings = [],
  reminded = false,
  hostSubscribed = false,
  isNamedShow = false,
  showFollowed = false,
  musicMood = null,
  musicOnStage = true,
  tipsEnabled = false,
  onJoinedChange,
}: SpacePageClientProps): ReactElement {
  const t = useTranslations('SpacePageClient');
  const locale = useLocale();
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set alongside `error` only for a join failure, so the UI can offer a
  // sign-in link on `anonymous_limit` without reparsing the message text.
  const [errorCode, setErrorCode] = useState<string | null>(null);
  // Claiming a hostless placeholder flips this locally the
  // moment the server confirms it, without waiting on a page reload: every
  // `isHost`-gated bit of this component reads `isHost` below, not the prop.
  const [claimed, setClaimed] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const isHost = isHostProp || claimed;
  // The join session and the LiveKit connection itself live in
  // ActiveRoomProvider (root layout) so they survive navigating away from
  // this page; `joinedHere` is true once that session is for this space.
  const activeRoom = useActiveRoom();
  const joinedHere = activeRoom.session?.spaceId === spaceId;
  const [live, setLiveState] = useState<boolean>(isLive);
  const setLive = useCallback(
    (next: boolean) => {
      setLiveState(next);
      if (activeRoom.session?.spaceId === spaceId) activeRoom.setLive(next);
    },
    [activeRoom, spaceId]
  );
  // Duration cap: learned from the join/live-start response,
  // null off air or unlimited. SpaceRoom owns the countdown and reports
  // back the fresh deadline once the host goes on air.
  const [endsAt, setEndsAt] = useState<string | null>(null);
  const [maxShowMinutes, setMaxShowMinutes] = useState<number | null>(null);
  const setEndsAtAndMinutes = useCallback((nextEndsAt: string | null, nextMaxShowMinutes: number | null) => {
    setEndsAt(nextEndsAt);
    setMaxShowMinutes(nextMaxShowMinutes);
  }, []);
  // Weekly listen limit: learned from the join response, null
  // when the listener's plan is unlimited. SpaceRoom owns the in-room
  // countdown and disconnects itself at zero, then calls
  // handleListenLimitReached below so this screen shows the right message
  // once it falls back to the pre-join view.
  const [listenSecondsLeft, setListenSecondsLeft] = useState<number | null>(null);
  const [listenLimitResetsAt, setListenLimitResetsAt] = useState<string | null>(null);
  // Anonymous listening budget (issue #865): learned from the join response
  // for an anonymous listener, null for a signed-in one. SpaceRoom counts it
  // down and calls handleAnonLimitReached at zero so this screen can show
  // the sign-in prompt once it falls back to the pre-join view.
  const [anonSecondsLeft, setAnonSecondsLeft] = useState<number | null>(null);
  // Stage size cap: learned from the join response, fixed for
  // the session like maxShowMinutes above. hostPlan only matters to decide
  // whether the host's own UI shows an upgrade hint at the cap (Plus and
  // Pro share the same stage cap, so reaching it isn't itself a sign
  // upgrading would help).
  const [maxStageSize, setMaxStageSize] = useState<number | null>(null);
  const [hostPlan, setHostPlan] = useState<string>('free');
  // Show details can change while in the room (the host renames the show
  // or picks topics), so they live in state seeded from the page props.
  const [details, setDetails] = useState<ShowDetails>({
    title,
    // Shows have no description in the UI any more; kept in the shape for
    // the room's space_updated messages, which still carry the column.
    description: null,
    tags,
    musicMood: musicMood ?? null,
    musicOnStage,
  });
  // Messages that predate a field leave its current value alone.
  const mergeDetails = useCallback(
    (next: ShowDetails) => {
      setDetails((prev) => ({
        ...prev,
        ...next,
        musicMood: next.musicMood === undefined ? prev.musicMood : next.musicMood,
        musicOnStage: next.musicOnStage === undefined ? prev.musicOnStage : next.musicOnStage,
      }));
      // Keep PersistentShowBar's title current even after the host
      // navigates away from this page.
      if (activeRoom.session?.spaceId === spaceId) activeRoom.setTitle(next.title);
    },
    [activeRoom, spaceId]
  );
  // Host metadata, similarly seeded from props: a `host_changed` data
  // message (the claim action, broadcast) updates it live while someone
  // is already in the room, so SpaceRoom redraws the host card without a
  // reload.
  const [hostState, setHostState] = useState(hostProp);
  // Mirrors hostState for code that must read the latest host synchronously
  // within the same tick it was merged (handleClaim joining right after
  // merging the claimer's own new host; a `hostState` closure read there
  // would still see the pre-claim value, since the join that follows reads
  // it before the re-render setHostState schedules ever commits).
  const hostRef = useRef(hostProp);
  const mergeHost = useCallback(
    (next: PublicHost) => {
      const nextHost = {
        did: next.did,
        handle: next.handle,
        displayName: next.displayName ?? null,
        avatarUrl: next.avatarUrl ?? null,
        planBadge: next.planBadge ?? null,
      };
      hostRef.current = nextHost;
      setHostState(nextHost);
      if (activeRoom.session?.spaceId === spaceId) activeRoom.setHost(nextHost);
    },
    [activeRoom, spaceId]
  );
  const changeMusicMood = useCallback(
    async (mood: string | null) => {
      const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ musicMood: mood }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(
          body.message ?? t('musicMoodSaveFailed', { status: res.status })
        );
      }
      // Picking (or clearing) a mood always puts it on stage server-side.
      setDetails((prev) => ({ ...prev, musicMood: mood, musicOnStage: true }));
    },
    [spaceId, t]
  );
  const changeMusicOnStage = useCallback(
    async (onStage: boolean) => {
      const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ musicOnStage: onStage }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(body.message ?? t('musicMoveFailed', { status: res.status }));
      }
      setDetails((prev) => ({ ...prev, musicOnStage: onStage }));
    },
    [spaceId, t]
  );
  // Notify the surrounding page whenever the user enters or leaves the
  // room so it can hide the page chrome while the full-screen shell is up.
  useEffect(() => {
    onJoinedChange?.(joinedHere);
  }, [joinedHere, onJoinedChange]);

  // Auto-join handoff: when the user just created a space with "Start
  // now", the create form stored a join payload under
  // `rabble_join_<spaceId>` and navigated here. Consume it on mount so
  // the host lands directly in the room without clicking Join.
  useEffect(() => {
    const key = `rabble_join_${spaceId}`;
    const raw = sessionStorage.getItem(key);
    if (!raw) {
      return;
    }
    sessionStorage.removeItem(key);
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof (parsed as JoinResponse).token === 'string' &&
        (parsed as JoinResponse).token.length > 0 &&
        typeof (parsed as JoinResponse).wsUrl === 'string' &&
        (parsed as JoinResponse).wsUrl.length > 0 &&
        typeof (parsed as JoinResponse).role === 'string' &&
        (parsed as JoinResponse).role.length > 0 &&
        typeof (parsed as JoinResponse).roomName === 'string' &&
        (parsed as JoinResponse).roomName.length > 0 &&
        typeof (parsed as JoinResponse).identity === 'string' &&
        (parsed as JoinResponse).identity.length > 0 &&
        typeof (parsed as JoinResponse).handle === 'string' &&
        (parsed as JoinResponse).handle.length > 0
      ) {
        const session = parsed as JoinResponse;
        activeRoom.join({
          spaceId,
          token: session.token,
          wsUrl: session.wsUrl,
          role: session.role,
          identity: session.identity,
          isHost,
          handle: session.handle,
          displayName: session.displayName,
          avatarUrl: session.avatarUrl,
          planBadge: asPlanBadge(session.planBadge),
          anonymous: session.anonymous,
          iceServers: session.iceServers,
          title: details.title,
          host: hostState,
          shareableUrl,
          isLive: live,
        });
      }
    } catch {
      // Malformed JSON: fall through to the manual join button.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // One-click "Listen" from the home page: /show/[id]?listen=1 joins on
  // mount (anonymously when signed out) instead of showing the join card.
  // Not for the host, who should choose when to open the studio.
  const [autoListen, setAutoListen] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('listen') === '1' && !isHost && isLive) setAutoListen(true);
  }, [isHost, isLive]);

  // Stripe Checkout redirects back here with ?tip=success|cancelled
  // (src/app/api/hosts/[did]/tip/route.ts). A cancelled tip gets no banner —
  // the listener chose to back out, nothing to confirm. The supporter badge
  // itself shows once the webhook confirms the payment, which can take a
  // moment, so this is just an immediate "thanks" — not proof it's verified.
  const [tipSucceeded, setTipSucceeded] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const tip = params.get('tip');
    if (tip === 'success' || tip === 'cancelled') {
      if (tip === 'success') setTipSucceeded(true);
      params.delete('tip');
      const query = params.toString();
      window.history.replaceState(null, '', `${window.location.pathname}${query ? `?${query}` : ''}`);
    }
  }, []);

  const postStage = useCallback(
    async (action: string, targetIdentity: string, failedLabel: string, scope?: 'show' | 'network') => {
      try {
        // `scope` is only set for the `block` action; JSON
        // drops the key entirely when it is undefined, so other actions
        // send exactly the same body as before.
        await postJson(`/api/spaces/${spaceId}/stage`, { action, targetIdentity, scope }, failedLabel);
      } catch (err) {
        setError(err instanceof Error ? err.message : `${failedLabel}.`);
        setErrorCode(null);
      }
    },
    [spaceId]
  );

  const hostActions = useMemo(() => {
    if (!isHost) return undefined;
    return {
      onInvite: (targetIdentity: string) => postStage('invite', targetIdentity, t('inviteFailed')),
      onRemoveFromStage: (targetIdentity: string) =>
        postStage('remove', targetIdentity, t('removeFailed')),
      onMuteToggle: (targetIdentity: string, nextMuted: boolean) =>
        postStage(nextMuted ? 'mute' : 'unmute', targetIdentity, t('muteFailed')),
      onRemoveFromSpace: (targetIdentity: string) => postStage('kick', targetIdentity, t('kickFailed')),
      onBlock: (targetIdentity: string, scope: 'show' | 'network') =>
        postStage('block', targetIdentity, t('blockFailed'), scope),
      onReport: async (targetIdentity: string, reason: string, targetHandle?: string) => {
        try {
          await postJson(
            '/api/reports',
            { spaceId, targetIdentity, reason, targetHandle },
            t('reportFailed')
          );
        } catch (err) {
          setError(err instanceof Error ? err.message : `${t('reportFailed')}.`);
          setErrorCode(null);
        }
      },
    };
  }, [isHost, postStage, spaceId, t]);

  const onJoin = useCallback(async () => {
    if (joining) return;
    setJoining(true);
    setError(null);
    setErrorCode(null);
    try {
      const res = await fetch(`/api/spaces/${spaceId}/join`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      });
      const body = (await res.json().catch(() => ({}))) as Partial<JoinResponse> & {
        error?: string;
        message?: string;
      };
      if (!res.ok || !body.token || !body.wsUrl) {
        setError(body.message || body.error || t('joinFailedHttp', { status: res.status }));
        setErrorCode(body.error ?? null);
        return;
      }
      const role: SpaceRole = (body.role as SpaceRole) ?? (isHost ? 'host' : 'audience');
      const onAir = typeof body.onAir === 'boolean' ? body.onAir : live;
      activeRoom.join({
        spaceId,
        token: body.token,
        wsUrl: body.wsUrl,
        role,
        identity: body.identity ?? '',
        isHost,
        handle: body.handle ?? '',
        displayName: body.displayName ?? null,
        avatarUrl: body.avatarUrl ?? null,
        planBadge: asPlanBadge(body.planBadge),
        anonymous: body.anonymous === true,
        iceServers: body.iceServers,
        title: details.title,
        host: hostRef.current,
        shareableUrl,
        isLive: onAir,
      });
      if (typeof body.onAir === 'boolean') setLive(body.onAir);
      setEndsAtAndMinutes(body.endsAt ?? null, body.maxShowMinutes ?? null);
      setListenSecondsLeft(body.listenSecondsLeft ?? null);
      setListenLimitResetsAt(body.listenLimitResetsAt ?? null);
      setAnonSecondsLeft(body.anonymousSecondsLeft ?? null);
      setMaxStageSize(body.maxStageSize ?? null);
      if (body.hostPlan) setHostPlan(body.hostPlan);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('joinUnexpectedError'));
      setErrorCode(null);
    } finally {
      setJoining(false);
    }
  }, [activeRoom, details.title, isHost, joining, live, setEndsAtAndMinutes, setLive, shareableUrl, spaceId, t]);

  // The room disconnected us for hitting the weekly listen limit: once it
  // falls back to this pre-join view, show the same message a refused join
  // would, with the reset time and an upgrade link.
  const handleListenLimitReached = useCallback(() => {
    setError(t('listenLimitReached'));
    setErrorCode('weekly_listen_limit');
  }, [t]);

  // The room disconnected us for exhausting the anonymous listening budget
  // (issue #865): show the sign-in prompt (errorCode 'anonymous_limit' drives
  // the sign-in link below) so signing in drops them straight back in.
  const handleAnonLimitReached = useCallback(() => {
    setError(t('anonListenLimitReached'));
    setErrorCode('anonymous_limit');
  }, [t]);

  // Claim a hostless placeholder, then join as its new host:
  // re-running the normal join flow is what picks up the host role, since
  // the join route itself resolves it from the now-updated Space.hostId.
  const handleClaim = useCallback(async () => {
    if (claiming) return;
    setClaiming(true);
    setError(null);
    setErrorCode(null);
    try {
      await postJson(`/api/spaces/${spaceId}/stage`, { action: 'claim' }, t('couldNotBecomeHost'));
      setClaimed(true);
      // We are the new host: merge it in (synchronously, via hostRef) before
      // joining, so our own room doesn't open still showing the stale
      // hostless placeholder until a reload.
      try {
        const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}`, { cache: 'no-store' });
        const body = (await res.json().catch(() => ({}))) as { space?: { host?: PublicHost } };
        if (body.space?.host) mergeHost(body.space.host);
      } catch {
        // Best-effort: the join below still succeeds either way.
      }
      await onJoin();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('couldNotBecomeHost'));
      setErrorCode(null);
    } finally {
      setClaiming(false);
    }
  }, [claiming, mergeHost, onJoin, spaceId, t]);

  useEffect(() => {
    if (!autoListen || joinedHere || joining) return;
    setAutoListen(false);
    void onJoin();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoListen]);

  // Weekly listen limit: shown next to the join error on every
  // branch below that can refuse a join, with the reset time and an
  // upgrade link — there's no payment flow yet, so this points
  // at the account page, which shows the listener's plan.
  const listenLimitNotice =
    errorCode === 'weekly_listen_limit' ? (
      <div className="flex flex-col gap-2" data-testid="listen-limit-notice">
        {listenLimitResetsAt ? (
          <p className="text-caption text-[var(--color-text-secondary)]">
            {t('listenLimitResetsAt', { date: formatLocalDateTime(listenLimitResetsAt, locale) })}
          </p>
        ) : null}
        <Button
          href="/me"
          variant="secondary"
          size="sm"
          data-testid="listen-limit-upgrade-link"
        >
          {t('upgradeLink')}
        </Button>
      </div>
    ) : null;

  if (joinedHere && activeRoom.session) {
    const session = activeRoom.session;
    return (
      <SpaceRoom
        role={session.role}
        identity={session.identity}
        displayName={session.displayName ?? session.handle}
        handle={session.handle}
        avatarUrl={session.avatarUrl}
        planBadge={session.planBadge}
        isHost={isHost}
        anonymous={session.anonymous}
        isAdmin={isAdmin}
        isModerator={isModerator}
        hostActions={hostActions}
        title={details.title}
        tags={details.tags}
        audience={audience}
        inviteDids={inviteDids}
        hostPaidFeatures={hostPaidFeatures}
        onSpaceUpdated={mergeDetails}
        musicMood={details.musicMood ?? null}
        onMusicMoodChange={isHost ? changeMusicMood : undefined}
        musicOnStage={details.musicOnStage ?? true}
        onMusicOnStageChange={isHost ? changeMusicOnStage : undefined}
        host={hostState}
        onHostChanged={mergeHost}
        hostSubscribed={hostSubscribed}
        shareableUrl={shareableUrl}
        isLive={live}
        onLiveChange={setLive}
        endsAt={endsAt}
        maxShowMinutes={maxShowMinutes}
        onEndsAtChange={setEndsAtAndMinutes}
        listenSecondsLeft={listenSecondsLeft}
        onListenLimitReached={handleListenLimitReached}
        anonSecondsLeft={anonSecondsLeft}
        onAnonLimitReached={handleAnonLimitReached}
        maxStageSize={maxStageSize}
        hostPlan={hostPlan}
        neverWentLive={neverWentLive}
        scheduled={status === 'scheduled'}
        spaceId={spaceId}
        recording={recording}
      />
    );
  }

  // An ended or expired show is a page about what already aired, not a room
  // to enter (issue #965): its past recordings, or an empty state. No join,
  // listen or studio button for anyone, host included.
  if (status === 'ended' || status === 'expired') {
    return (
      <section className="flex flex-col gap-4" data-testid="space-ended">
        {recordings.length === 0 ? (
          <section
            className="flex flex-col gap-2 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-4 text-sm text-[var(--color-text)] sm:p-6"
            data-testid="ended-empty"
          >
            <p>{t('noRecordings')}</p>
            {isHost && !hostCanRecord && hostUpgradePlanNames ? (
              <p
                className="text-xs text-[var(--color-text-secondary)]"
                data-testid="no-replay-upgrade-hint"
              >
                {t('noReplayUpgradeHint', {
                  plusPlan: hostUpgradePlanNames.plus,
                  proPlan: hostUpgradePlanNames.pro,
                })}
              </p>
            ) : null}
          </section>
        ) : (
          recordings.map((rec) => (
            <ReplayPlayer key={rec.recordingId} replay={rec} episode={rec.published} />
          ))
        )}
      </section>
    );
  }

  // Off air with a recording: play it back instead of opening an empty stage.
  // The host still gets a way into the studio underneath.
  if (!live && replay) {
    return (
      <div className="flex flex-col gap-4" data-testid="space-replay">
        <ReplayPlayer replay={replay} title={details.title} />
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-2 text-sm text-[var(--color-live-text)]"
            data-testid="join-error"
          >
            {error}
          </p>
        ) : null}
        {isHost ? (
          <Button
            type="button"
            onClick={() => {
              void onJoin();
            }}
            disabled={joining}
            variant="secondary"
            size="sm"
            className="self-start"
            data-testid="join-button"
          >
            <SignalMark size={16} motion={joining ? 'in-repeat' : undefined} />
            {joining ? t('openingStudio') : t('openStudio')}
          </Button>
        ) : null}
      </div>
    );
  }

  // Scheduled: nothing to listen to yet, so everyone but the host gets
  // "Notify me". Off air (created, not yet broadcasting): a reminder won't
  // fire any sooner, so every listener — anonymous included — gets a Join
  // button instead, putting them in the audience ready for the moment the
  // host goes on air. This replaces the old host-invited
  // "Enter the studio" link (c4109072): the backend already treated both
  // the same way, an audience token with canSubscribe:false pre-air.
  if (!isHost && !live) {
    // A hostless placeholder has nobody to join, follow, or get notified
    // about: the only action is taking the host seat, or signing in to take
    // it. Nothing else belongs on the page.
    if (isHostless) {
      return (
        <section
          className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-4 text-sm text-[var(--color-text)] sm:p-6"
          data-testid="space-hostless"
        >
          {error ? (
            <p
              role="alert"
              className="rounded-md border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-2 text-sm text-[var(--color-live-text)]"
              data-testid="join-error"
            >
              {error}
            </p>
          ) : null}
          {isAuthenticated ? (
            <div className="flex flex-col items-start gap-2 rounded-md border border-[var(--color-accent)] bg-[var(--color-accent-muted)] px-3 py-2">
              <Button
                type="button"
                onClick={() => {
                  void handleClaim();
                }}
                disabled={claiming}
                size="sm"
                data-testid="claim-host-button"
              >
                {claiming ? t('becomingHost') : t('becomeHost')}
              </Button>
            </div>
          ) : (
            <Button
              href={`/login?next=${encodeURIComponent(`/show/${spaceId}`)}`}
              variant="secondary"
              size="sm"
              data-testid="space-signin-link"
            >
              {t('signIn')}
            </Button>
          )}
        </section>
      );
    }
    const scheduled = status === 'scheduled';
    const offAir = status === 'active';
    return (
      <section
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-4 text-sm text-[var(--color-text)] sm:p-6"
        data-testid={scheduled ? 'space-scheduled' : 'space-off-air'}
      >
        <p>
          {scheduled
            ? scheduledAt
              ? t('notStartedWithDate', { date: formatLocalDateTime(scheduledAt, locale) })
              : t('notStarted')
            : offAir
              ? t('offAirJoin')
              : t('offAirNotify')}
        </p>
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-2 text-sm text-[var(--color-live-text)]"
            data-testid="join-error"
          >
            {error}
          </p>
        ) : null}
        {errorCode === 'anonymous_limit' ? (
          <Button
            // ?listen=1 auto-joins on mount while the show is on air, so
            // signing in drops them straight back into this show's audience
            // (issue #865); off air they land on the show page and join from
            // there.
            href={`/login?next=${encodeURIComponent(`/show/${spaceId}?listen=1`)}`}
            variant="secondary"
            size="sm"
            data-testid="space-signin-link"
          >
            {t('signIn')}
          </Button>
        ) : null}
        {listenLimitNotice}
        {tipSucceeded ? (
          <p
            className="rounded-md border border-[var(--color-success)] bg-[var(--color-success-muted)] px-3 py-2 text-sm text-[var(--color-success-text)]"
            data-testid="tip-success"
          >
            {t('tipThanks')}
          </p>
        ) : null}
        {offAir ? null : (
          <div className="flex flex-col items-start gap-2">
            <NotifyMeButton
              spaceId={spaceId}
              isAuthenticated={isAuthenticated}
              reminded={reminded}
              scheduledAt={scheduledAt}
              pill
            />
          </div>
        )}
        {scheduled && scheduledAt ? (
          <div>
            <AddToCalendar
              spaceId={spaceId}
              title={title}
              scheduledAt={scheduledAt}
              url={shareableUrl}
            />
          </div>
        ) : null}
        {offAir ? (
          <div className="flex flex-col items-start gap-2">
            <Button
              type="button"
              onClick={() => {
                void onJoin();
              }}
              disabled={joining}
              size="sm"
              pill
              data-testid="join-button"
            >
              <SignalMark size={16} motion={joining ? 'in-repeat' : undefined} />
              {joining ? t('joining') : t('join')}
            </Button>
          </div>
        ) : null}
        {hostState.did ? (
          <div className="flex flex-wrap items-center gap-2">
            <FollowHostButton
              hostDid={hostState.did}
              hostName={hostState.displayName?.trim() || `@${hostState.handle}`}
              isAuthenticated={isAuthenticated}
              following={hostSubscribed}
              loginNext={`/show/${spaceId}`}
              pill
              showHint={false}
              avatarUrl={hostState.avatarUrl}
            />
            {tipsEnabled ? (
              <TipHostButton
                hostDid={hostState.did}
                hostName={hostState.displayName?.trim() || `@${hostState.handle}`}
                returnPath={`/show/${spaceId}`}
                spaceId={spaceId}
                size="md"
                pill
              />
            ) : null}
          </div>
        ) : null}
        {isNamedShow ? (
          <div className="flex flex-col items-start gap-2">
            <ShowFollowButton
              spaceId={spaceId}
              showTitle={details.title}
              isAuthenticated={isAuthenticated}
              following={showFollowed}
              loginNext={`/show/${spaceId}`}
              pill
              showHint={false}
            />
          </div>
        ) : null}
      </section>
    );
  }

  if (!isAuthenticated) {
    return (
      <section
        className="flex flex-col gap-3 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-4 text-sm text-[var(--color-text)] sm:p-6"
        data-testid="space-unauthenticated"
      >
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-2 text-sm text-[var(--color-live-text)]"
            data-testid="join-error"
          >
            {error}
          </p>
        ) : null}
        {listenLimitNotice}
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            onClick={() => {
              void onJoin();
            }}
            disabled={joining}
            variant="primary"
            size="sm"
            data-testid="listen-button"
          >
            <SignalMark size={16} motion={joining ? 'in-repeat' : undefined} />
            {joining ? t('connecting') : t('listen')}
          </Button>
          <Button
            // ?listen=1 auto-joins on mount while the show is on air, so
            // signing in drops the listener straight back into this show's
            // audience (issue #865); off air they land on the show page and
            // join from there.
            href={`/login?next=${encodeURIComponent(`/show/${spaceId}?listen=1`)}`}
            variant="secondary"
            size="sm"
            data-testid="space-signin-link"
          >
            {t('signIn')}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section
      className="rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-4 text-sm text-[var(--color-text)]"
      data-testid="space-join-card"
    >
      <div className="flex flex-col gap-3">
        {error ? (
          <p
            role="alert"
            className="rounded-md border border-[var(--color-error)] bg-[var(--color-error-muted)] px-3 py-2 text-sm text-[var(--color-error-text)]"
            data-testid="join-error"
          >
            {error}
          </p>
        ) : null}
        {listenLimitNotice}
        <div>
          <button
            type="button"
            onClick={() => {
              void onJoin();
            }}
            disabled={joining}
            className="inline-flex items-center gap-2 rounded-[var(--radius-md)] bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-white pressable hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
            data-testid="join-button"
          >
            <SignalMark size={16} motion={joining ? 'in-repeat' : undefined} />
            {joining ? t('joining') : t('joinTheShow')}
          </button>
        </div>
        {status ? (
          <p className="text-xs text-[var(--color-text-secondary)]">
            {t('statusLabel')} {statusText(status, t)}
            {scheduledAt ? ` · ${formatLocalDateTime(scheduledAt, locale)}` : ''}
          </p>
        ) : null}
      </div>
    </section>
  );
}

export default SpacePageClient;
