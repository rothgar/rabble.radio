'use client';

// src/components/ActiveRoomProvider.tsx
//
// Owns the LiveKit `Room` connection for whichever show the user has
// joined, independent of which page is on screen. Mounted once in the root
// layout (src/app/layout.tsx), so it survives client-side navigation: the
// room stays connected (and, for the host, still publishing) after the user
// clicks away from /show/[id]. SpacePageClient calls `join`/`leave` instead
// of owning the connection itself; SpaceRoom reads the ambient room via
// `useRoomContext()` instead of creating one. PersistentShowBar renders the
// sticky "you're still live" bar on every other route.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactElement, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter } from 'next/navigation';
import { RoomContext, RoomAudioRenderer } from '@livekit/components-react';
import { Room, RoomEvent } from 'livekit-client';
import { useTranslations } from 'next-intl';
import type { SignalMotion } from '@/components/ui/SignalMark';
import type { PlanBadge } from '@/lib/plan-badge';
import { Button } from '@/components/ui';
import { readMicPreference } from '@/lib/mic-preference';

export type SpaceRole = 'host' | 'audience';

export interface ActiveRoomSession {
  spaceId: string;
  identity: string;
  role: SpaceRole;
  isHost: boolean;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  /** This person's own paid-plan ring (issue #585), from the join response. */
  planBadge: PlanBadge | null;
  anonymous: boolean;
  title: string;
  host: {
    handle: string;
    displayName: string | null;
    avatarUrl: string | null;
    planBadge: PlanBadge | null;
  };
  shareableUrl: string;
  isLive: boolean;
  /**
   * True once this session is the only one left on stage (a solo host, or a
   * solo speaker), live or off air after airing before — the same condition
   * BottomControlBar's own "Leave the show?" dialog uses to warn that
   * leaving ends the show (issue #462). Kept here too so `join()`'s own
   * "leave your show?" gate (issue #418) can warn the same way about a show
   * it isn't even rendering anymore.
   */
  lastOnStage: boolean;
}

export interface JoinPayload {
  spaceId: string;
  token: string;
  wsUrl: string;
  role: SpaceRole;
  identity: string;
  isHost: boolean;
  handle: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  planBadge?: PlanBadge | null;
  anonymous?: boolean;
  /** Per-join STUN/TURN servers; absent when no relay is configured. */
  iceServers?: RTCIceServer[];
  title: string;
  host: {
    handle: string;
    displayName?: string | null;
    avatarUrl?: string | null;
    planBadge?: PlanBadge | null;
  };
  shareableUrl: string;
  isLive: boolean;
}

interface ActiveRoomContextValue {
  session: ActiveRoomSession | null;
  /** Set when the connect attempt itself failed (bad token, no network). */
  connectionError: string | null;
  /**
   * True once there is a connected session and the current route isn't the
   * session's own /show/[id] page — the one place that already has full
   * room controls. Anything that reserves space for, or coordinates with,
   * PersistentShowBar (its own visibility, ReminderToasts' position, page
   * bottom padding) reads this single flag rather than re-deriving it.
   */
  barVisible: boolean;
  /** True while the lock-screen/notification "mute" control has silenced the room. */
  muted: boolean;
  /**
   * True from `join()` until the room connects or the attempt fails. The
   * header logo (SiteHeader) repeats `signal-in` for as long as this is
   * true — the one allowed repeat, a loading state that ends (issue #352).
   */
  connecting: boolean;
  /**
   * A one-shot signal-arc motion for the header logo to echo, set by
   * `signalEcho` (issue #352: "going on air or starting a show" has no
   * connecting phase of its own to hang an animation on, unlike join/listen,
   * which already gets one via `connecting`). Also used to land the
   * connecting repeat: `in-repeat` stops the instant `connecting` goes
   * false, which can cut the loop off mid-cycle, so a successful connect
   * fires one more `in` pass here to settle the arcs cleanly instead of
   * snapping to rest.
   */
  echo: { motion: Extract<SignalMotion, 'out' | 'in' | 'off'>; key: number } | null;
  signalEcho: (motion: Extract<SignalMotion, 'out' | 'in' | 'off'>) => void;
  join: (payload: JoinPayload) => void;
  leave: () => void;
  setLive: (isLive: boolean) => void;
  setTitle: (title: string) => void;
  setHost: (host: ActiveRoomSession['host']) => void;
  setMuted: (muted: boolean) => void;
  setLastOnStage: (lastOnStage: boolean) => void;
  /**
   * Drop the local user from host to audience (issue #814). Called when the
   * server tells this client it has been removed as a co-host, so the host
   * controls and "you are a host" state clear without a refetch or reconnect.
   */
  demoteToAudience: () => void;
}

const ActiveRoomContext = createContext<ActiveRoomContextValue | null>(null);

export function useActiveRoom(): ActiveRoomContextValue {
  const ctx = useContext(ActiveRoomContext);
  if (!ctx) {
    throw new Error('useActiveRoom must be used within an ActiveRoomProvider');
  }
  return ctx;
}

/**
 * Like `useActiveRoom`, but `null` outside a provider instead of throwing —
 * for a component (StartShowButton, CreateSpaceForm, SiteHeader) whose own
 * tests render it standalone, with no room to echo to.
 */
export function useActiveRoomOptional(): ActiveRoomContextValue | null {
  return useContext(ActiveRoomContext);
}

/**
 * Drives the header logo's motion for whichever header is on screen
 * (SiteHeader everywhere; NocturneShell's own header once the room has
 * taken over the page — src/app/show/[id]/page.tsx:399 unmounts SiteHeader
 * the same moment `connecting` goes true, so NocturneShell is the only
 * logo visible for the whole connecting window). `connecting` wins — the
 * one allowed repeat, a loading state that ends — otherwise a one-shot
 * `echo` plays once.
 *
 * "Once" means once per actual action, not once per mount: `echo` lives in
 * the provider and outlives the component reading it, so whatever echo
 * already existed when this hook's component mounted is the baseline, not
 * something to play now — only an echo that arrives *after* mount is new.
 * Without that, a stale echo (going on air, say) replays as a page-load
 * reveal on every later mount of either header (a route change, or
 * SiteHeader unmounting and NocturneShell mounting in its place), which
 * is exactly what DESIGN.md's "Motion answers an action... no page-load
 * reveals" rules out.
 */
export function useHeaderLogoMotion(): { motion: SignalMotion | undefined; playKey: number | undefined } {
  const activeRoom = useActiveRoomOptional();
  const echo = activeRoom?.echo;
  const [played, setPlayed] = useState<{ motion: Extract<SignalMotion, 'out' | 'in' | 'off'>; key: number } | null>(null);
  const seenKey = useRef(echo?.key ?? 0);
  useEffect(() => {
    if (!echo || echo.key === seenKey.current) return;
    seenKey.current = echo.key;
    setPlayed({ motion: echo.motion, key: echo.key });
  }, [echo]);

  if (activeRoom?.connecting) return { motion: 'in-repeat', playKey: undefined };
  return { motion: played?.motion, playKey: played?.key };
}

export function ActiveRoomProvider({
  children,
}: {
  children: ReactNode;
}): ReactElement {
  const [session, setSession] = useState<ActiveRoomSession | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [room, setRoom] = useState<Room | null>(null);
  const [muted, setMutedState] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [echo, setEcho] = useState<ActiveRoomContextValue['echo']>(null);
  // A join() asked for while the caller is hosting a different show,
  // awaiting the owner's answer to the "leave your show?" dialog below.
  const [pendingJoin, setPendingJoin] = useState<JoinPayload | null>(null);
  const router = useRouter();
  const echoCounter = useRef(0);
  const roomRef = useRef<Room | null>(null);
  // Mirrors `muted` for the visibilitychange handler below, which must not
  // re-subscribe on every mute toggle just to read the current value.
  const mutedRef = useRef(false);
  const t = useTranslations('ActiveRoomProvider');

  const signalEcho = useCallback((motion: Extract<SignalMotion, 'out' | 'in' | 'off'>) => {
    echoCounter.current += 1;
    setEcho({ motion, key: echoCounter.current });
  }, []);

  const leave = useCallback(() => {
    roomRef.current?.disconnect();
    roomRef.current = null;
    setRoom(null);
    setSession(null);
    setConnectionError(null);
    setConnecting(false);
    mutedRef.current = false;
    setMutedState(false);
  }, []);

  const connectRoom = useCallback((payload: JoinPayload) => {
    // A user can only be in one room at a time: drop whatever we were
    // previously connected to before starting the new one.
    roomRef.current?.disconnect();

    // The saved deviceId (issue #443) is a plain, non-"exact" constraint, so
    // a device that has since disappeared (unplugged, OS default changed)
    // falls back to the browser's current default instead of failing.
    const savedDeviceId = readMicPreference().deviceId;

    const next = new Room({
      adaptiveStream: true,
      dynacast: true,
      // A listener switching browser tab or app is not a leave (issue #382):
      // livekit-client's own default tears the room down on `pagehide` /
      // `beforeunload`, which fires on exactly that, not only on a real
      // navigation away. The app owns leaving, via the Leave button.
      disconnectOnPageLeave: false,
      ...(savedDeviceId ? { audioCaptureDefaults: { deviceId: savedDeviceId } } : {}),
      ...(payload.iceServers && payload.iceServers.length > 0
        ? { rtcConfig: { iceServers: payload.iceServers } }
        : {}),
    });
    roomRef.current = next;

    setConnectionError(null);
    setConnecting(true);
    setRoom(next);
    mutedRef.current = false;
    setMutedState(false);
    next.once(RoomEvent.Connected, () => {
      if (roomRef.current !== next) return;
      setConnecting(false);
      signalEcho('in');
    });
    setSession({
      spaceId: payload.spaceId,
      identity: payload.identity,
      role: payload.role,
      isHost: payload.isHost,
      handle: payload.handle,
      displayName: payload.displayName ?? null,
      avatarUrl: payload.avatarUrl ?? null,
      planBadge: payload.planBadge ?? null,
      anonymous: payload.anonymous === true,
      title: payload.title,
      host: {
        handle: payload.host.handle,
        displayName: payload.host.displayName ?? null,
        avatarUrl: payload.host.avatarUrl ?? null,
        planBadge: payload.host.planBadge ?? null,
      },
      shareableUrl: payload.shareableUrl,
      isLive: payload.isLive,
      lastOnStage: false,
    });

    next.connect(payload.wsUrl, payload.token).catch((err: unknown) => {
      // A later join (or leave) already replaced this room; ignore the stale rejection.
      if (roomRef.current !== next) return;
      setConnecting(false);
      setConnectionError(
        err instanceof Error ? err.message : t('connectionError')
      );
    });
  }, [signalEcho, t]);

  // A host already on stage elsewhere who joins a different show is about
  // to leave their own in silence — gated here, the one place every path
  // that swaps rooms goes through (the Join button, the ?listen=1 auto-join,
  // and the "Start now" handoff alike), rather than at each of the ~8 call
  // sites that ask for a join (issue #418). A listener swapping rooms isn't
  // leaving anything behind, so only a hosting session asks.
  const join = useCallback((payload: JoinPayload) => {
    if (session && session.isHost && session.spaceId !== payload.spaceId) {
      setPendingJoin(payload);
      return;
    }
    connectRoom(payload);
  }, [session, connectRoom]);

  const confirmJoin = useCallback(() => {
    if (!pendingJoin) return;
    const payload = pendingJoin;
    setPendingJoin(null);
    connectRoom(payload);
  }, [pendingJoin, connectRoom]);

  // "Stay" (and Escape, and the backdrop): the attempted join never
  // happened, so there's nothing to disconnect — just return to the show
  // still playing underneath.
  const cancelJoin = useCallback(() => {
    setPendingJoin(null);
    if (session) router.push(`/show/${encodeURIComponent(session.spaceId)}`);
  }, [session, router]);

  useEffect(() => {
    if (!pendingJoin) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') cancelJoin();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [pendingJoin, cancelJoin]);

  const setLive = useCallback((isLive: boolean) => {
    setSession((prev) => (prev ? { ...prev, isLive } : prev));
  }, []);

  const setTitle = useCallback((title: string) => {
    setSession((prev) => (prev ? { ...prev, title } : prev));
  }, []);

  // Keeps PersistentShowBar's host label current after someone claims a
  // hostless show (issue #265) while we're in the room (issue #317).
  const setHost = useCallback((host: ActiveRoomSession['host']) => {
    setSession((prev) => (prev ? { ...prev, host } : prev));
  }, []);

  // The server told this client it is no longer a host (removed as a co-host,
  // issue #814): drop the host role so the host controls and "you are a host"
  // state clear without a refetch or reconnect. No-op for a session that was
  // never a host, so a stray signal can't demote a listener.
  const demoteToAudience = useCallback(() => {
    setSession((prev) =>
      prev && (prev.isHost || prev.role === 'host')
        ? { ...prev, isHost: false, role: 'audience' }
        : prev
    );
  }, []);

  // Pushed up by SpaceRoom, which already tracks the stage roster to drive
  // BottomControlBar's own "Leave the show?" copy (issue #418).
  const setLastOnStage = useCallback((lastOnStage: boolean) => {
    setSession((prev) => (prev && prev.lastOnStage !== lastOnStage ? { ...prev, lastOnStage } : prev));
  }, []);

  const setMuted = useCallback((next: boolean) => {
    mutedRef.current = next;
    setMutedState(next);
  }, []);

  // livekit-client registers its `freeze` hook unconditionally, outside
  // `disconnectOnPageLeave`: a backgrounded mobile-browser tab that the OS
  // freezes still disconnects without this. Suppressing the event here,
  // before the SDK's own listener on the same `window` target ever sees it,
  // only works because this effect runs on mount — before any `Room` is
  // created and adds its own listener in `connect()`. This also means a
  // 'freeze' listener added anywhere else in the app while this provider is
  // mounted (always) would never fire; there is none today.
  useEffect(() => {
    const onFreeze = (event: Event): void => {
      event.stopImmediatePropagation();
    };
    window.addEventListener('freeze', onFreeze);
    return () => window.removeEventListener('freeze', onFreeze);
  }, []);

  // The SDK's own foreground recovery only replays video elements
  // (livekit-client Track.ts handleAppVisibilityChanged); a remote audio
  // element the browser paused while backgrounded is never resumed. Kick it
  // on every return to the foreground — unless the lock-screen mute control
  // is on, since `room.startAudio()` unconditionally sets every attached
  // audio element's `.muted` back to `false` (livekit-client, `startAudio`),
  // which would silently fight the mute this same effect must not undo.
  useEffect(() => {
    const onVisibilityChange = (): void => {
      if (document.visibilityState !== 'visible') return;
      if (mutedRef.current) return;
      void Promise.resolve(roomRef.current?.startAudio?.()).catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  // Lock-screen / notification controls for the room (issue #382, revising
  // the #285 decision that kept MPNowPlayingInfoCenter out of scope). There
  // is no native "mute" action, so this maps the universal pause/play pair
  // onto muting playback locally rather than leaving the room.
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const mediaSession = navigator.mediaSession;
    if (!session) {
      mediaSession.metadata = null;
      mediaSession.setActionHandler('play', null);
      mediaSession.setActionHandler('pause', null);
      return;
    }
    if (typeof MediaMetadata !== 'undefined') {
      mediaSession.metadata = new MediaMetadata({
        title: session.title,
        artist: session.host.displayName ?? `@${session.host.handle}`,
        artwork: session.host.avatarUrl ? [{ src: session.host.avatarUrl }] : [],
      });
    }
    mediaSession.playbackState = muted ? 'paused' : 'playing';
    mediaSession.setActionHandler('pause', () => setMuted(true));
    mediaSession.setActionHandler('play', () => setMuted(false));
  }, [session, muted, setMuted]);

  const pathname = usePathname();
  const barVisible =
    session !== null &&
    connectionError === null &&
    pathname !== `/show/${encodeURIComponent(session.spaceId)}`;

  const value = useMemo<ActiveRoomContextValue>(
    () => ({
      session,
      connectionError,
      barVisible,
      muted,
      connecting,
      echo,
      signalEcho,
      join,
      leave,
      setLive,
      setTitle,
      setHost,
      setMuted,
      setLastOnStage,
      demoteToAudience,
    }),
    [
      session,
      connectionError,
      barVisible,
      muted,
      connecting,
      echo,
      signalEcho,
      join,
      leave,
      setLive,
      setTitle,
      setHost,
      setMuted,
      setLastOnStage,
      demoteToAudience,
    ]
  );

  return (
    <ActiveRoomContext.Provider value={value}>
      <RoomContext.Provider value={room ?? undefined}>
        {/* Reserves space so PersistentShowBar (fixed, bottom-0) never
            covers page content sitting at the bottom of the viewport;
            harmless on the children's own fixed-position descendants
            (the bar itself, ReminderToasts), which padding on this
            non-positioned wrapper does not affect. */}
        <div className={barVisible ? 'pb-24' : undefined}>{children}</div>
        {room ? <RoomAudioRenderer muted={muted} /> : null}
      </RoomContext.Provider>
      {pendingJoin && session
        ? createPortal(
            // The backdrop's click-to-dismiss is a pointer convenience; the
            // document-level Escape listener above and the Stay/Join buttons
            // further down already give keyboard users the same control, so
            // the backdrop itself doesn't need a focusable interactive role
            // or its own keyboard handler (BottomControlBar's own leave
            // dialog follows the same pattern).
            // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby="switch-show-dialog-title"
              className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--color-scrim)] p-4 sm:items-center"
              data-testid="switch-show-dialog"
              onClick={cancelJoin}
            >
              {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
              <div
                className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-xl"
                onClick={(e) => e.stopPropagation()}
              >
                <h2 id="switch-show-dialog-title" className="text-title font-semibold text-[var(--color-text)]">
                  {t('leaveTitle', { title: session.title })}
                </h2>
                <p className="text-body text-[var(--color-text-secondary)]">
                  {session.lastOnStage
                    ? t('lastOnStageBody', { title: pendingJoin.title })
                    : t('switchBody', { title: pendingJoin.title })}
                </p>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={cancelJoin}
                    data-testid="switch-show-stay"
                  >
                    {t('stay')}
                  </Button>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    onClick={confirmJoin}
                    data-testid="switch-show-join"
                  >
                    {t('join')}
                  </Button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </ActiveRoomContext.Provider>
  );
}

export default ActiveRoomProvider;
