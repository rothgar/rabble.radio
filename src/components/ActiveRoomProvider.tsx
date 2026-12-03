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
import { usePathname } from 'next/navigation';
import { RoomContext, RoomAudioRenderer } from '@livekit/components-react';
import { Room } from 'livekit-client';

export type SpaceRole = 'host' | 'audience';

export interface ActiveRoomSession {
  spaceId: string;
  identity: string;
  role: SpaceRole;
  isHost: boolean;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  anonymous: boolean;
  title: string;
  host: {
    handle: string;
    displayName: string | null;
    avatarUrl: string | null;
  };
  shareableUrl: string;
  isLive: boolean;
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
  anonymous?: boolean;
  /** Per-join STUN/TURN servers; absent when no relay is configured. */
  iceServers?: RTCIceServer[];
  title: string;
  host: {
    handle: string;
    displayName?: string | null;
    avatarUrl?: string | null;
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
  join: (payload: JoinPayload) => void;
  leave: () => void;
  setLive: (isLive: boolean) => void;
  setTitle: (title: string) => void;
  setHost: (host: ActiveRoomSession['host']) => void;
  setMuted: (muted: boolean) => void;
}

const ActiveRoomContext = createContext<ActiveRoomContextValue | null>(null);

export function useActiveRoom(): ActiveRoomContextValue {
  const ctx = useContext(ActiveRoomContext);
  if (!ctx) {
    throw new Error('useActiveRoom must be used within an ActiveRoomProvider');
  }
  return ctx;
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
  const roomRef = useRef<Room | null>(null);
  // Mirrors `muted` for the visibilitychange handler below, which must not
  // re-subscribe on every mute toggle just to read the current value.
  const mutedRef = useRef(false);

  const leave = useCallback(() => {
    roomRef.current?.disconnect();
    roomRef.current = null;
    setRoom(null);
    setSession(null);
    setConnectionError(null);
    mutedRef.current = false;
    setMutedState(false);
  }, []);

  const join = useCallback((payload: JoinPayload) => {
    // A user can only be in one room at a time: drop whatever we were
    // previously connected to before starting the new one.
    roomRef.current?.disconnect();

    const next = new Room({
      adaptiveStream: true,
      dynacast: true,
      // A listener switching browser tab or app is not a leave (issue #382):
      // livekit-client's own default tears the room down on `pagehide` /
      // `beforeunload`, which fires on exactly that, not only on a real
      // navigation away. The app owns leaving, via the Leave button.
      disconnectOnPageLeave: false,
      ...(payload.iceServers && payload.iceServers.length > 0
        ? { rtcConfig: { iceServers: payload.iceServers } }
        : {}),
    });
    roomRef.current = next;

    setConnectionError(null);
    setRoom(next);
    mutedRef.current = false;
    setMutedState(false);
    setSession({
      spaceId: payload.spaceId,
      identity: payload.identity,
      role: payload.role,
      isHost: payload.isHost,
      handle: payload.handle,
      displayName: payload.displayName ?? null,
      avatarUrl: payload.avatarUrl ?? null,
      anonymous: payload.anonymous === true,
      title: payload.title,
      host: {
        handle: payload.host.handle,
        displayName: payload.host.displayName ?? null,
        avatarUrl: payload.host.avatarUrl ?? null,
      },
      shareableUrl: payload.shareableUrl,
      isLive: payload.isLive,
    });

    next.connect(payload.wsUrl, payload.token).catch((err: unknown) => {
      // A later join (or leave) already replaced this room; ignore the stale rejection.
      if (roomRef.current !== next) return;
      setConnectionError(
        err instanceof Error ? err.message : 'Connection error.'
      );
    });
  }, []);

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
      join,
      leave,
      setLive,
      setTitle,
      setHost,
      setMuted,
    }),
    [session, connectionError, barVisible, muted, join, leave, setLive, setTitle, setHost, setMuted]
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
    </ActiveRoomContext.Provider>
  );
}

export default ActiveRoomProvider;
