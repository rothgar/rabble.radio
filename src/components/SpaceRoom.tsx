'use client';

// src/components/SpaceRoom.tsx
//
// Full-viewport room UI for the redesigned Nocturne live-room: nav bar,
// two-column content, sticky bottom bar, via NocturneShell, with
// RoomHeader / speaker grid / audience section / RoomSidebar /
// BottomControlBar nested inside. The LiveKit connection itself is owned by
// ActiveRoomProvider (so it survives navigating away from this page); this
// component only consumes the ambient room via useRoomContext().
//
// Stage membership is determined by `participant.permissions.canPublish`.
// The local participant mirrors onto the stage grid when role is host or
// the local track has publish rights.
//
// Floating emoji reactions are spawned from the local user's avatar
// (speaker card if on stage, audience "YOU" bubble otherwise) via
// getBoundingClientRect().

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactElement, ReactNode } from 'react';
import {
  useLocalParticipant,
  useParticipants,
  useTracks,
} from '@livekit/components-react';
import type { Participant } from 'livekit-client';
import { RoomEvent, Track } from 'livekit-client';
import { useTranslations } from 'next-intl';
import { MusicCard } from '@/components/MusicCard';
import { useRoomContext } from '@livekit/components-react';
import { useActiveRoom, type SpaceRole } from '@/components/ActiveRoomProvider';
import { NocturneShell } from '@/components/NocturneShell';
import { RoomHeader } from '@/components/RoomHeader';
import { SpeakerCard } from '@/components/SpeakerCard';
import { AudienceBubbles, type AudienceMember } from '@/components/AudienceBubbles';
import { AudienceRows } from '@/components/AudienceRows';
import { ShareEntry } from '@/components/ShareEntry';
import { Avatar } from '@/components/ui';
import { StageInviteEntry } from '@/components/StageInviteEntry';
import { RoomSidebar, type PublicRecording } from '@/components/RoomSidebar';
import { BottomControlBar } from '@/components/BottomControlBar';
import { FloatingReaction } from '@/components/FloatingReaction';
import { FeedbackButton } from '@/components/FeedbackButton';
import { UserMenu } from '@/components/UserMenu';
import { setRoomSnapshot } from '@/lib/diagnostics';
import { readMicPreference, writeMicPreference } from '@/lib/mic-preference';
import { ShowDurationBanner } from '@/components/ShowDurationBanner';
import { ListenLimitBanner } from '@/components/ListenLimitBanner';
import { ShowEndedFollowPopup } from '@/components/ShowEndedFollowPopup';
import { StageInvitePrompt } from '@/components/StageInvitePrompt';
import type { ShowDetails } from '@/components/ShowDetailsForm';
import { isAnonymousIdentity } from '@/lib/anonymous';
import { asPlanBadge, type PlanBadge } from '@/lib/plan-badge';
import type { PublicHost, ShowInviteEntry } from '@/types';

export type { SpaceRole };
export type BottomRole = 'host' | 'speaker' | 'audience';

export interface SpaceRoomProps {
  role: SpaceRole;
  identity: string;
  displayName?: string;
  handle?: string;
  avatarUrl?: string | null;
  /** The local user's own paid-plan ring, from the join
   *  response. Null for Pirate and for an anonymous listener. */
  planBadge?: PlanBadge | null;
  isHost?: boolean;
  /**
   * True when the local user joined without an account. Anonymous listeners
   * hear the room and count toward the listener total but are never rendered
   * as participants and cannot raise a hand.
   */
  anonymous?: boolean;
  /**
   * The viewer's own admin/moderator flags (from GET /api/me), so the in-room
   * user menu can offer the admin link exactly like the site header does.
   */
  isAdmin?: boolean;
  isModerator?: boolean;
  hostActions?: {
    onInvite?: (identity: string) => Promise<void> | void;
    onMuteToggle?: (
      identity: string,
      nextMuted: boolean
    ) => Promise<void> | void;
    onRemoveFromStage?: (identity: string) => Promise<void> | void;
    onRemoveFromSpace?: (identity: string) => Promise<void> | void;
    /**
     * Block the speaker. `scope` is the host's choice from the block dialog:
     * 'show' blocks them from this show only, 'network' also
     * blocks them on Bluesky / all AT apps.
     */
    onBlock?: (identity: string, scope: 'show' | 'network') => Promise<void> | void;
    onReport?: (
      identity: string,
      reason: string,
      handle?: string
    ) => Promise<void> | void;
  };
  onLeave?: () => void;
  /**
   * Reserved slot for any extra children that need access to LiveKit
   * context. Currently unused by the redesigned layout but kept for
   * future host controls that want to live inside the room.
   */
  stageSlot?: ReactNode;
  /** Title shown in the room header. */
  title: string;
  /** Station topics; fixed at creation, not editable in the room. */
  tags?: string[];
  /** Who may join; fixed at creation, not editable in the room. */
  audience?: string;
  /** Host-only: the allowlist of an "invited" show. */
  inviteDids?: ShowInviteEntry[];
  /** Host-only: restricting who can join is unlocked (a paid plan). */
  hostPaidFeatures?: boolean;
  /** Called when another client broadcasts new show details. */
  onSpaceUpdated?: (details: ShowDetails) => void;
  /** Host metadata shown in the header. */
  host: {
    did?: string;
    handle: string;
    displayName?: string | null;
    avatarUrl?: string | null;
  };
  /**
   * Called when another participant claims a hostless placeholder show
   * while we're already in the room, carrying the full new `PublicHost`
   * from the `host_changed` data message so the caller can redraw the host
   * card without a refetch.
   */
  onHostChanged?: (host: PublicHost) => void;
  /** Whether the viewer already follows this host (any of their shows). */
  hostSubscribed?: boolean;
  /** Public shareable URL for the room. */
  shareableUrl: string;
  isLive: boolean;
  onLiveChange: (next: boolean) => void;
  /**
   * ISO string of when the duration cap will end this show, or
   * null off air or unlimited. Everyone in the room sees the countdown it
   * drives; the host's client ends the show itself once it runs out.
   */
  endsAt?: string | null;
  /** The cap behind `endsAt`, for the "reached its N-minute limit" message. */
  maxShowMinutes?: number | null;
  /**
   * Called after the host goes on air with the fresh deadline from the
   * server, so the parent can keep `endsAt`/`maxShowMinutes`
   * in step the same way `onLiveChange` keeps `isLive` in step.
   */
  onEndsAtChange?: (endsAt: string | null, maxShowMinutes: number | null) => void;
  /**
   * The host's plan's cap on people on stage, host included;
   * null = no cap. Host-only UI: disables "Invite to stage" (and accepting
   * a raised hand, the same action) once the stage and its pending invites
   * already reach it. `src/lib/stage.ts` enforces the same cap
   * server-side regardless of what this client believes.
   */
  maxStageSize?: number | null;
  /** The host's resolved plan, for the upgrade hint shown at the stage cap
   * (Plus and Pro share `maxStageSize`, so it only applies to Free). */
  hostPlan?: string;
  /**
   * True while this show is eligible for the host-leaves-an-empty-room
   * auto-delete: never had a session and not `scheduled` —
   * mirrors the condition the LiveKit webhook deletes on.
   */
  neverWentLive?: boolean;
  /**
   * True before the show's scheduled start time. A host can preview a
   * scheduled show's (off-air) room, but the webhook never auto-ends or
   * deletes one, so `lastOnStage` below must not warn
   * about something that won't happen.
   */
  scheduled?: boolean;
  spaceId: string;
  recording?: PublicRecording | null;
  /** Pre-show music mood id (null for silence). */
  musicMood?: string | null;
  /** Host only: persist a new mood. */
  onMusicMoodChange?: (mood: string | null) => Promise<void> | void;
  /** On stage vs. removed to the audience while live; ignored off air. */
  musicOnStage?: boolean;
  /**
   * True when the host opted this show into also saving its recordings to
   * their own PDS (issue #923). Drives the on-stage marker and the stage
   * invite notice so people on stage know their audio will be copied.
   */
  saveToPds?: boolean;
  /** Host only: move music on/off the stage without changing the mood. */
  onMusicOnStageChange?: (onStage: boolean) => Promise<void> | void;
  /**
   * Seconds left before the weekly listen limit, from the join
   * response — null when the listener's plan is unlimited or they are not
   * audience. The room counts this down and disconnects at zero.
   */
  listenSecondsLeft?: number | null;
  /** Called after disconnecting for hitting the weekly listen limit, so the
   * parent can show the "used your listening time" message in its place. */
  onListenLimitReached?: () => void;
  /**
   * Seconds left on the anonymous listening budget (issue #865), from the
   * join response — set only for anonymous listeners, for whom it replaces
   * the weekly countdown (their budget always runs out first).
   */
  anonSecondsLeft?: number | null;
  /** Called after disconnecting for exhausting the anonymous listening
   * budget, so the parent can show the sign-in prompt in its place. */
  onAnonLimitReached?: () => void;
}

/**
 * Lightweight profile metadata shared between the speaker grid and the
 * audience bubbles/rows.
 */
export interface AudioParticipantTileData {
  handle?: string;
  avatarUrl?: string | null;
  displayName?: string | null;
  /** Paid-plan ring, from GET /api/users. */
  planBadge?: PlanBadge | null;
}

export type ResolvedProfileMap = Record<string, AudioParticipantTileData>;

function useResolvedProfiles(identities: string[]): ResolvedProfileMap {
  const [profiles, setProfiles] = useState<ResolvedProfileMap>({});

  const identitiesKey = useMemo(
    () =>
      Array.from(new Set(identities.filter((id) => !isAnonymousIdentity(id))))
        .sort()
        .join('|'),
    [identities]
  );

  useEffect(() => {
    const list = identitiesKey ? identitiesKey.split('|') : [];
    if (list.length === 0) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(
          `/api/users?identities=${encodeURIComponent(list.join(','))}`,
          { method: 'GET', headers: { accept: 'application/json' } }
        );
        if (!res.ok) return;
        const body = (await res.json().catch(() => ({}))) as {
          users?: Array<{
            did: string;
            handle?: string;
            avatarUrl?: string | null;
            displayName?: string | null;
            planBadge?: unknown;
          }>;
        };
        if (cancelled || !body.users) return;
        setProfiles((prev) => {
          const next = { ...prev };
          for (const u of body.users ?? []) {
            if (!u?.did) continue;
            next[u.did] = {
              handle: u.handle ?? u.did,
              avatarUrl: u.avatarUrl ?? null,
              displayName: u.displayName ?? null,
              planBadge: asPlanBadge(u.planBadge),
            };
          }
          return next;
        });
      } catch {
        // Best-effort; the fallback initials will still render.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [identitiesKey]);

  return profiles;
}

interface FloatingReactionState {
  id: string;
  emoji: string;
  x: number;
  y: number;
}

/** A `reaction` data message from POST /api/spaces/[id]/reactions. */
export interface RemoteReaction {
  did: string;
  emoji: string;
  handle?: string;
  displayName?: string | null;
  avatarUrl?: string | null;
}

/**
 * Determine whether a LiveKit participant has publish rights (i.e. is a
 * speaker on stage). The LiveKit participant exposes
 * `permissions.canPublish`; when the permission metadata is unavailable
 * we fall back to the microphone state as a best-effort signal.
 */
function canPublishFor(p: Participant | undefined | null): boolean {
  if (!p) return false;
  const perms = (p as { permissions?: { canPublish?: boolean } }).permissions;
  if (perms && typeof perms.canPublish === 'boolean') {
    return perms.canPublish;
  }
  return Boolean((p as { isMicrophoneEnabled?: boolean }).isMicrophoneEnabled);
}

/**
 * The input device actually in use for the local participant's published
 * microphone track, if LiveKit has one (this is what gets saved
 * as the mic preference's `deviceId`). Absent for the mocked LiveKit
 * boundary in tests, and best-effort everywhere: a missing publication or
 * track just means nothing to save yet.
 */
function activeMicDeviceId(
  participant: {
    getTrackPublication?: (source: Track.Source) => { track?: { mediaStreamTrack?: MediaStreamTrack } } | undefined;
  } | null | undefined
): string | undefined {
  try {
    const track = participant?.getTrackPublication?.(Track.Source.Microphone)?.track;
    return track?.mediaStreamTrack?.getSettings().deviceId || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Rooms the host's microphone has already been auto-unmuted for, keyed on
 * the Room instance rather than a per-mount ref: the room now survives
 * SpaceRoom unmounting (it lives in ActiveRoomProvider), so a
 * host who steps away from the studio page and comes back via
 * PersistentShowBar must not have their deliberate mute reversed just
 * because the component remounted.
 */
const autoUnmutedRooms = new WeakSet<object>();

/**
 * HostAutoUnmute: when the role is 'host', enable the local microphone
 * exactly once per connection (not per mount) so the host appears as a live
 * speaker.
 */
function HostAutoUnmute({
  role,
  onError,
  deniedMessage,
}: {
  role: SpaceRole;
  onError?: (err: Error) => void;
  deniedMessage: string;
}): null {
  const room = useRoomContext();
  const { localParticipant } = useLocalParticipant();

  useEffect(() => {
    if (role !== 'host') return;
    if (autoUnmutedRooms.has(room)) return;
    if (!localParticipant) return;
    autoUnmutedRooms.add(room);
    // A host who last left their mic off (saved preference)
    // stays muted on join too: the browser is only asked for the
    // microphone once they deliberately unmute, never just on arrival.
    if (!readMicPreference().enabled) return;
    void localParticipant.setMicrophoneEnabled(true).catch((err: unknown) => {
      autoUnmutedRooms.delete(room);
      onError?.(err instanceof Error ? err : new Error(deniedMessage));
    });
  }, [deniedMessage, localParticipant, onError, role, room]);

  return null;
}

/**
 * A `DataReceived` listener's `sender` argument (livekit-client's
 * `this.remoteParticipants.get(packet.participantIdentity)`) is `undefined`
 * not only for the server's own `broadcastRoomData`, but for any message
 * published by a participant the receiving client doesn't currently have in
 * its `remoteParticipants` map (a speaker who published then left, a
 * receiver mid-resync) — so it can't tell a real server broadcast from that
 * race. The packet's own `participantIdentity` (the data event's 6th
 * argument) can: the server's broadcast always carries none, a
 * participant-published message always carries the publisher's.
 */
function isServerBroadcast(participantIdentity?: string): boolean {
  return !participantIdentity;
}

/**
 * RoomSync: keeps the room UI in step with server-side state changes.
 *
 *  - `on_air_changed` data messages (sent by POST /api/spaces/[id]/live)
 *    flip the on-air flag for everyone without a reload.
 *  - `space_updated` data messages (PATCH /api/spaces/[id]) carry the new
 *    title / description / tags.
 *  - `stage_invite` tells the local listener the host invited them to the
 *    stage; `stage_role_changed` and `stage_invite_declined` tell whoever
 *    was tracking a pending invite (the host's own "Invited" tag) that it
 *    is resolved.
 *  - `host_changed` (sent by claiming a hostless placeholder show)
 *    carries the full new `PublicHost` so a listener
 *    already in the room redraws the host card without a reload.
 *  - As a fallback for listeners, a local permission change that grants
 *    `canSubscribe` means the host went on air (and vice versa).
 */
function RoomSync({
  spaceId,
  isHost,
  localIdentity,
  onLiveChange,
  onSpaceUpdated,
  onRemoteReaction,
  onAttributesChanged,
  onStageInvite,
  onInviteResolved,
  onHostChanged,
  onDurationLimitReached,
  onEndsAtChange,
}: {
  spaceId: string;
  isHost: boolean;
  localIdentity: string;
  onLiveChange: (next: boolean) => void;
  onSpaceUpdated?: (details: ShowDetails) => void;
  onRemoteReaction?: (reaction: RemoteReaction) => void;
  /** A participant changed attributes (raised or lowered a hand). */
  onAttributesChanged?: () => void;
  /** The host invited the local listener to the stage. */
  onStageInvite?: () => void;
  /** A pending invite for `identity` is resolved (accepted, declined, or removed). */
  onInviteResolved?: (identity: string) => void;
  /**
   * The show just ended because it hit its duration cap,
   * reported by whichever client actually ended it — the host's own
   * countdown, another of the host's devices, or the cron backstop.
   */
  onDurationLimitReached?: () => void;
  /** Someone else just claimed a hostless show; carries the full new host. */
  onHostChanged?: (host: PublicHost) => void;
  /**
   * The fresh duration-cap deadline for the segment `on_air_changed` just
   * announced, null off air or unlimited — keeps a listener who
   * stayed in the room across an off-air -> on-air cycle from showing the
   * previous segment's stale "time limit reached" message.
   */
  onEndsAtChange?: (endsAt: string | null, maxShowMinutes: number | null) => void;
}): null {
  const room = useRoomContext();
  // The room is always inside ActiveRoomProvider (mounted in the root layout),
  // so this is safe to call unconditionally here (issue #814).
  const { demoteToAudience } = useActiveRoom();

  useEffect(() => {
    if (!room) return;
    const onData = (
      payload: Uint8Array,
      _sender?: unknown,
      _kind?: unknown,
      _topic?: unknown,
      _encryptionType?: unknown,
      participantIdentity?: string
    ): void => {
      let parsed: {
        type?: string;
        spaceId?: string;
        onAir?: boolean;
        reason?: string;
        endsAt?: string | null;
        maxShowMinutes?: number | null;
        musicOnStage?: boolean;
        identity?: string;
        host?: Partial<PublicHost>;
      } & Partial<ShowDetails> &
        Partial<RemoteReaction>;
      try {
        parsed = JSON.parse(new TextDecoder().decode(payload));
      } catch {
        return;
      }
      if (!parsed || parsed.spaceId !== spaceId) return;
      if (parsed.type === 'on_air_changed' && typeof parsed.onAir === 'boolean') {
        onLiveChange(parsed.onAir);
        // Unlike `onAir` itself (cosmetic), a forged `endsAt` drives the
        // host's own end-show action through ShowDurationBanner's
        // onLimitReached — so, like host_changed below, only a real
        // server broadcast may set it. A stage speaker also holds
        // canPublishData (src/lib/livekit.ts's videoGrantForRole) and must
        // not be able to force-end the show by publishing a fake deadline.
        if (isServerBroadcast(participantIdentity)) {
          onEndsAtChange?.(
            typeof parsed.endsAt === 'string' ? parsed.endsAt : null,
            typeof parsed.maxShowMinutes === 'number' ? parsed.maxShowMinutes : null
          );
        }
        if (parsed.onAir === false && parsed.reason === 'duration_limit') {
          onDurationLimitReached?.();
        }
      } else if (parsed.type === 'space_updated' && typeof parsed.title === 'string') {
        onSpaceUpdated?.({
          title: parsed.title,
          description: parsed.description ?? null,
          tags: Array.isArray(parsed.tags) ? parsed.tags : [],
          musicMood:
            parsed.musicMood === undefined ? undefined : typeof parsed.musicMood === 'string' ? parsed.musicMood : null,
          musicOnStage: typeof parsed.musicOnStage === 'boolean' ? parsed.musicOnStage : undefined,
          saveToPds: typeof parsed.saveToPds === 'boolean' ? parsed.saveToPds : undefined,
        });
      } else if (
        parsed.type === 'reaction' &&
        typeof parsed.did === 'string' &&
        typeof parsed.emoji === 'string'
      ) {
        onRemoteReaction?.({
          did: parsed.did,
          emoji: parsed.emoji,
          handle: parsed.handle,
          displayName: parsed.displayName ?? null,
          avatarUrl: parsed.avatarUrl ?? null,
        });
      } else if (parsed.type === 'stage_invite' && parsed.identity === localIdentity) {
        onStageInvite?.();
      } else if (
        (parsed.type === 'stage_role_changed' || parsed.type === 'stage_invite_declined') &&
        typeof parsed.identity === 'string'
      ) {
        onInviteResolved?.(parsed.identity);
      } else if (
        // A co-host was removed or left (issue #814). If that's us, drop our
        // own host state so the host controls and "you are a host" UI clear
        // without a refetch or reconnect. Server-only, like host_changed: a
        // participant could otherwise forge it to nudge a co-host's UI.
        parsed.type === 'cohost_removed' &&
        parsed.identity === localIdentity &&
        isServerBroadcast(participantIdentity)
      ) {
        demoteToAudience();
      } else if (
        parsed.type === 'host_changed' &&
        // Every other data message here is cosmetic (a renamed title, a
        // floated reaction); this one redraws the host card a Tip/Follow
        // button acts on, so unlike the rest it must be tied to the server's
        // own broadcastRoomData, not merely accepted at face value. A
        // participant's own canPublishData grant (host and speaker alike,
        // src/lib/livekit.ts's videoGrantForRole) lets them publish this
        // same message type directly — a speaker forging it could otherwise
        // repaint the host card with their own DID and redirect a
        // listener's tip to themselves.
        isServerBroadcast(participantIdentity) &&
        typeof parsed.host?.did === 'string' &&
        typeof parsed.host?.handle === 'string'
      ) {
        onHostChanged?.({
          did: parsed.host.did,
          handle: parsed.host.handle,
          displayName: parsed.host.displayName ?? null,
          avatarUrl: parsed.host.avatarUrl ?? null,
          // Narrowed like every other field off this message:
          // an unknown tier draws no ring rather than an unstyled one.
          planBadge: asPlanBadge(parsed.host.planBadge),
          isSupporter: parsed.host.isSupporter,
          isSystem: parsed.host.isSystem,
        });
      }
    };
    const onPermissions = (
      _prev: unknown,
      participant: { isLocal?: boolean; permissions?: { canSubscribe?: boolean; canPublish?: boolean } }
    ): void => {
      if (isHost || !participant?.isLocal) return;
      const perms = participant.permissions;
      if (!perms || perms.canPublish) return; // stage members always subscribe
      if (typeof perms.canSubscribe === 'boolean') onLiveChange(perms.canSubscribe);
    };
    const onAttributes = (): void => onAttributesChanged?.();
    room.on(RoomEvent.DataReceived, onData);
    room.on(RoomEvent.ParticipantPermissionsChanged, onPermissions);
    room.on(RoomEvent.ParticipantAttributesChanged, onAttributes);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      room.off(RoomEvent.ParticipantPermissionsChanged, onPermissions);
      room.off(RoomEvent.ParticipantAttributesChanged, onAttributes);
    };
  }, [
    isHost,
    localIdentity,
    onAttributesChanged,
    onDurationLimitReached,
    onEndsAtChange,
    onHostChanged,
    onInviteResolved,
    onLiveChange,
    onRemoteReaction,
    onSpaceUpdated,
    onStageInvite,
    demoteToAudience,
    room,
    spaceId,
  ]);

  return null;
}

/**
 * Inner content rendered inside the ambient LiveKit room context. Has
 * access to room context hooks and renders the redesigned grid + bottom bar.
 */
interface InnerProps {
  identity: string;
  displayName?: string;
  isHost: boolean;
  anonymous: boolean;
  /** The viewer's own admin/moderator flags, for the in-room user menu. */
  isAdmin: boolean;
  isModerator: boolean;
  hostActions: SpaceRoomProps['hostActions'];
  mergedProfiles: ResolvedProfileMap;
  handleLeave: () => void;
  role: SpaceRole;
  title: string;
  host: SpaceRoomProps['host'];
  hostSubscribed: boolean;
  shareableUrl: string;
  isLive: boolean;
  onLiveChange: (next: boolean) => void;
  /** The duration cap's deadline, or null off air/unlimited. */
  endsAt: string | null;
  /**
   * Refreshes `endsAt`/`maxShowMinutes` from the `on_air_changed` broadcast,
   * so a listener who stayed in the room across an off-air ->
   * on-air cycle doesn't keep the previous segment's stale deadline.
   */
  onEndsAtChange?: (endsAt: string | null, maxShowMinutes: number | null) => void;
  /** The host's plan's cap on people on stage, host included; null = no cap. */
  maxStageSize: number | null;
  /** The host's resolved plan, for the upgrade hint shown at the stage cap. */
  hostPlan: string;
  /** Host only: the local user ends the show itself once `endsAt` passes. */
  onDurationLimitReached?: () => void;
  /** Set once this show just ended for hitting `endsAt`, cleared when back on air. */
  durationLimitReachedMinutes: number | null;
  /** The show just ended for hitting its duration cap, reported by whichever client ended it. */
  onShowEndedForDurationLimit: () => void;
  neverWentLive: boolean;
  scheduled: boolean;
  tags: string[];
  audience?: string;
  inviteDids?: ShowInviteEntry[];
  hostPaidFeatures: boolean;
  onSpaceUpdated?: (details: ShowDetails) => void;
  onHostChanged?: (host: PublicHost) => void;
  onAirBusy: boolean;
  onAirError: string | null;
  onToggleOnAir: () => void;
  spaceId: string;
  recording: PublicRecording | null;
  handRaised: boolean;
  toggleHand: () => void;
  onReact: (emoji: string) => void;
  onRemoteReaction: (reaction: RemoteReaction) => void;
  floatingReactions: FloatingReactionState[];
  removeFloatingReaction: (id: string) => void;
  stageSlot?: ReactNode;
  onMicError?: (err: Error) => void;
  musicMood: string | null;
  onMusicMoodChange?: (mood: string | null) => Promise<void> | void;
  musicOnStage: boolean;
  onMusicOnStageChange?: (onStage: boolean) => Promise<void> | void;
  /** True when the host opted this show into also saving recordings to their PDS. */
  saveToPds: boolean;
  /** Seconds left before the weekly listen limit, or null. */
  listenSecondsLeft: number | null;
  /** Called once the room disconnects the listener for hitting that limit. */
  onListenLimitReached?: () => void;
  /** Seconds left on the anonymous listening budget, or null (issue #865). */
  anonSecondsLeft?: number | null;
  /** Called once the room disconnects the listener for exhausting it. */
  onAnonLimitReached?: () => void;
}

function Inner({
  identity,
  displayName,
  isHost,
  anonymous,
  isAdmin,
  isModerator,
  hostActions,
  mergedProfiles,
  handleLeave,
  role,
  title,
  host,
  hostSubscribed,
  shareableUrl,
  isLive,
  onLiveChange,
  endsAt,
  onEndsAtChange,
  maxStageSize,
  hostPlan,
  onDurationLimitReached,
  durationLimitReachedMinutes,
  onShowEndedForDurationLimit,
  neverWentLive,
  scheduled,
  onSpaceUpdated,
  onHostChanged,
  onAirBusy,
  onAirError,
  onToggleOnAir,
  spaceId,
  recording,
  handRaised,
  toggleHand,
  onReact,
  onRemoteReaction,
  floatingReactions,
  removeFloatingReaction,
  stageSlot,
  onMicError,
  musicMood,
  onMusicMoodChange,
  musicOnStage,
  onMusicOnStageChange,
  saveToPds,
  listenSecondsLeft,
  onListenLimitReached,
  anonSecondsLeft,
  onAnonLimitReached,
}: InnerProps): ReactElement {
  const t = useTranslations('SpaceRoom');
  const participants = useParticipants();
  const { localParticipant } = useLocalParticipant();
  const { setLastOnStage } = useActiveRoom();
  // Music plays while nobody is sending audio: the show is off air, or it is
  // on air but no microphone (host's own included, so a solo host's device
  // mutes itself the moment it starts broadcasting) is published (the demo
  // shows).
  const micTracks = useTracks([Track.Source.Microphone], { onlySubscribed: false });
  const liveAudioCount = micTracks.filter((t) => Boolean(t.publication)).length;
  // musicOnStage only matters while live: off air, music is always on stage
  // once a mood is set (there is no audience placement to fall back to).
  const musicStaysOnStage = !isLive || musicOnStage;
  const musicActive = Boolean(musicMood) && musicStaysOnStage && (!isLive || liveAudioCount === 0);
  // Music shows up on stage like any other guest: visible to everyone once
  // a mood is set, and to the host beforehand too so there's a tile to tap
  // to pick one. Removed from stage while live, it moves to
  // the audience/listening list instead of disappearing.
  const showMusicCard = (Boolean(musicMood) && musicStaysOnStage) || (isHost && !isLive);
  const musicInAudience = Boolean(musicMood) && isLive && !musicOnStage;
  // The stage tile's "Remove from stage" button always calls onMoodChange
  // with null; while live that must not erase the mood (so re-inviting can
  // restore it automatically), only move it to the audience.
  const handleMusicMoodChange = useCallback(
    (mood: string | null) => {
      if (mood === null && isLive && musicOnStage) {
        return onMusicOnStageChange?.(false);
      }
      return onMusicMoodChange?.(mood);
    },
    [isLive, musicOnStage, onMusicMoodChange, onMusicOnStageChange]
  );
  const inviteMusicToStage = useCallback(() => {
    void (async () => {
      try {
        await onMusicOnStageChange?.(true);
      } catch (err) {
        // The audience list has no error surface of its own (unlike the
        // stage tile's menu, which shows a failed save inline); log so a
        // failed re-invite isn't a silent no-op.
        // eslint-disable-next-line no-console
        console.error('[SpaceRoom] Could not bring music back on stage:', err);
      }
    })();
  }, [onMusicOnStageChange]);
  const localAvatarRef = useRef<HTMLDivElement | null>(null);
  const [micOn, setMicOn] = useState<boolean>(
    Boolean(localParticipant?.isMicrophoneEnabled)
  );
  const [invitedSet, setInvitedSet] = useState<Set<string>>(new Set());
  const clearInvited = useCallback((target: string) => {
    setInvitedSet((prev) => {
      if (!prev.has(target)) return prev;
      const next = new Set(prev);
      next.delete(target);
      return next;
    });
  }, []);
  // Shared by the Listening section's rows and the on-stage invite tile:
  // both invite by identity the same way, optimistically
  // marking it invited and rolling back on failure.
  const handleInvite = useCallback(
    (target: string) => {
      setInvitedSet((prev) => {
        if (prev.has(target)) return prev;
        const next = new Set(prev);
        next.add(target);
        return next;
      });
      void (async () => {
        try {
          await hostActions?.onInvite?.(target);
        } catch {
          setInvitedSet((prev) => {
            const next = new Set(prev);
            next.delete(target);
            return next;
          });
        }
      })();
    },
    [hostActions]
  );
  // True while the host's invite to join the stage is awaiting our answer.
  const [stageInvitePending, setStageInvitePending] = useState(false);
  const onStageInvite = useCallback(() => setStageInvitePending(true), []);
  // Bumped when any participant's attributes change so raised hands show
  // up without waiting for another participant event.
  const [, setAttributesVersion] = useState(0);
  const onAttributesChanged = useCallback(() => setAttributesVersion((v) => v + 1), []);

  useEffect(() => {
    setMicOn(Boolean(localParticipant?.isMicrophoneEnabled));
  }, [localParticipant?.isMicrophoneEnabled]);

  // Keep a snapshot of the room for the feedback button's diagnostics.
  useEffect(() => {
    setRoomSnapshot({
      spaceId,
      role: isHost ? 'host' : role,
      connected: Boolean(localParticipant),
      onAir: isLive,
      micOn,
      participants: participants.length,
      speakers: participants.filter((p) => canPublishFor(p)).length,
    });
    return () => setRoomSnapshot(null);
  }, [isHost, isLive, localParticipant, micOn, participants, role, spaceId]);

  const onMicToggle = useCallback(async () => {
    if (!localParticipant) return;
    try {
      const next = !localParticipant.isMicrophoneEnabled;
      await localParticipant.setMicrophoneEnabled(next);
      setMicOn(next);
      // A deliberate mute/unmute is the preference to remember,
      // unlike HostAutoUnmute's own silent join-time attempt. Keep the last
      // known device either way: a transient failure to read the just-enabled
      // track's device (or muting, which has no active track to read at all)
      // must not erase an already-remembered one.
      const deviceId = activeMicDeviceId(localParticipant) ?? readMicPreference().deviceId;
      writeMicPreference({ enabled: next, deviceId });
    } catch {
      /* swallow */
    }
  }, [localParticipant]);

  const onStepDown = useCallback(() => {
    if (!localParticipant) return;
    void localParticipant.setMicrophoneEnabled(false).catch(() => {});
    // Revokes publish rights server-side; the room sees it live, with no
    // reconnect, via the LiveKit permission push.
    void fetch(`/api/spaces/${encodeURIComponent(spaceId)}/stage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'leave' }),
    }).catch(() => undefined);
  }, [localParticipant, spaceId]);

  const postStageAction = useCallback(
    async (action: 'accept' | 'decline') => {
      try {
        await fetch(`/api/spaces/${encodeURIComponent(spaceId)}/stage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action }),
        });
      } catch {
        /* best-effort: the toast clears either way */
      } finally {
        setStageInvitePending(false);
      }
    },
    [spaceId]
  );
  const onAcceptStageInvite = useCallback(() => {
    void postStageAction('accept');
  }, [postStageAction]);
  const onDeclineStageInvite = useCallback(() => {
    void postStageAction('decline');
  }, [postStageAction]);

  // Partition participants into speakers / audience using permissions.
  // The local participant is handled separately so we never render it in
  // both the speaker grid and the audience section.
  const localIdentityKey = localParticipant?.identity || identity;
  const remoteParticipants = participants.filter(
    (p) => !(p as { isLocal?: boolean }).isLocal && p.identity !== localIdentityKey
  );

  // Anonymous listeners (identity `anon:…`) are counted but never rendered.
  const speakers: Participant[] = [];
  const audience: Participant[] = [];
  let anonymousListeners = 0;
  for (const p of remoteParticipants) {
    if (isAnonymousIdentity(p.identity)) anonymousListeners++;
    else if (canPublishFor(p)) speakers.push(p);
    else audience.push(p);
  }

  const localOnStage =
    isHost || role === 'host' || canPublishFor(localParticipant);
  if (localOnStage && localParticipant) {
    // Render the local user at the top of the stage grid with the known
    // identity (the LiveKit local participant may have an empty identity
    // before the room fully connects).
    speakers.unshift(localParticipant);
  }

  // Stage size cap: `speakers` already includes the host, so
  // this plus the host's own pending invites this session is a live proxy
  // for src/lib/stage.ts's own host-plus-speakers-plus-invites count. It's
  // only ever a soft, client-side gate — inviteToStage/acceptStageInvite
  // enforce the real cap server-side regardless of what this adds up to.
  const stageCap =
    isHost && maxStageSize !== null && speakers.length + invitedSet.size >= maxStageSize
      ? { limit: maxStageSize, isFreeHost: hostPlan === 'free' }
      : null;

  const bottomRole: BottomRole = useMemo(() => {
    if (isHost) return 'host';
    if (localOnStage) return 'speaker';
    return 'audience';
  }, [isHost, localOnStage]);

  // Mirrors the condition BottomControlBar's own `lastOnStage` prop below
  // uses, up to ActiveRoomProvider: its "leave your show?" join gate
  // needs the same answer for a show it isn't rendering
  // anymore, once the user has navigated away to join another one. Not
  // gated on `isLive`: off air after airing before, the last host leaving
  // ends the show just as surely. Scheduled is excluded: the
  // webhook never acts on one, so a host previewing it alone
  // should not be warned that leaving ends it.
  useEffect(() => {
    setLastOnStage(!scheduled && localOnStage && speakers.length <= 1);
  }, [setLastOnStage, scheduled, localOnStage, speakers.length]);

  // Fallback for a `stage_invite` data message missed on the wire (a reload
  // right after the host invites, a dropped data channel): poll the status
  // endpoint GET /api/spaces/[id]/stage, same as the mobile apps do, so a
  // pending invite doesn't go unseen. Not for the host, anonymous listeners
  // (unauthenticated, nothing to poll) or anyone already on stage.
  useEffect(() => {
    if (isHost || anonymous || localOnStage) return;
    let cancelled = false;
    const poll = async (): Promise<void> => {
      try {
        const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}/stage`, {
          headers: { accept: 'application/json' },
        });
        if (!res.ok || cancelled) return;
        const body = (await res.json().catch(() => null)) as { pendingInvite?: unknown } | null;
        if (cancelled) return;
        setStageInvitePending(Boolean(body?.pendingInvite));
      } catch {
        /* best-effort */
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [anonymous, isHost, localOnStage, spaceId]);

  // Offer to follow the host the moment the show goes off air, to a
  // listener who was in the room when it happened (not someone who shows
  // up afterwards to a room that was already quiet).
  const wasLiveRef = useRef(isLive);
  const [showFollowPopup, setShowFollowPopup] = useState(false);
  useEffect(() => {
    if (wasLiveRef.current && !isLive && bottomRole === 'audience' && host.did) {
      setShowFollowPopup(true);
    }
    wasLiveRef.current = isLive;
  }, [isLive, bottomRole, host.did]);

  // Seeded from the server-rendered `hostSubscribed`, then kept in step with
  // the stage avatar's own follow toggle so the end-of-show
  // popup below doesn't still offer to follow a host the viewer just
  // followed from their on-stage avatar.
  const [hostFollowing, setHostFollowing] = useState(hostSubscribed);

  // A hand comes down once its owner is on stage.
  useEffect(() => {
    if (localOnStage && handRaised) toggleHand();
  }, [handRaised, localOnStage, toggleHand]);

  const handFor = useCallback(
    (p: Participant): boolean =>
      (p as { attributes?: Record<string, string> }).attributes?.hand === '1',
    []
  );

  const resolveIdentity = useCallback(
    (p: Participant): string => p.identity || identity,
    [identity]
  );

  const localResolved = mergedProfiles[identity];
  const localHandle = localResolved?.handle;
  const localAvatar = localResolved?.avatarUrl ?? null;
  const localName =
    localResolved?.displayName ??
    displayName ??
    (localHandle ? `@${localHandle}` : t('you'));

  const displayFor = useCallback(
    (p: Participant): string => {
      const id = resolveIdentity(p);
      const isLocal = id === localIdentityKey;
      const profile = mergedProfiles[id];
      const fallback = isLocal
        ? displayName ?? undefined
        : (p as { name?: string }).name ?? undefined;
      const display = profile?.displayName?.trim() || fallback?.trim();
      if (display && !display.startsWith('did:')) return display;
      if (profile?.handle && !profile.handle.startsWith('did:')) {
        return `@${profile.handle}`;
      }
      if (isLocal && localHandle) return `@${localHandle}`;
      return id.startsWith('did:') ? t('listener') : id;
    },
    [displayName, identity, localHandle, localIdentityKey, mergedProfiles, resolveIdentity, t]
  );

  const handleFor = useCallback(
    (p: Participant): string | undefined => {
      const id = resolveIdentity(p);
      return mergedProfiles[id]?.handle;
    },
    [identity, mergedProfiles, resolveIdentity]
  );

  const avatarFor = useCallback(
    (p: Participant): string | null | undefined => {
      const id = resolveIdentity(p);
      return mergedProfiles[id]?.avatarUrl ?? null;
    },
    [identity, mergedProfiles, resolveIdentity]
  );

  const planBadgeOf = useCallback(
    (p: Participant): PlanBadge | null => {
      const id = resolveIdentity(p);
      return mergedProfiles[id]?.planBadge ?? null;
    },
    // `identity` is already closed over by resolveIdentity; its neighbours
    // above still list it and still warn for it.
    [mergedProfiles, resolveIdentity]
  );

  const isLocalParticipant = useCallback(
    (p: Participant): boolean => resolveIdentity(p) === localIdentityKey,
    [localIdentityKey, resolveIdentity]
  );

  // Everyone in the room, including anonymous listeners and the local user
  // when they are an anonymous listener themselves.
  const listenerCount =
    audience.length + speakers.length + anonymousListeners + (anonymous ? 1 : 0);
  const anonymousNote =
    anonymousListeners > 0 ? (
      <p
        className="text-label text-[var(--color-text-tertiary)]"
        data-testid="anonymous-listeners"
      >
        {t('anonymousListeners', { count: anonymousListeners })}
      </p>
    ) : null;

  // The viewer's own ring follows them into the room: this is the
  // same person as the header avatar outside, so the ring can't stop at the
  // door. A signed-in viewer gets the same account menu the site header has;
  // an anonymous listener has no account, so they keep a plain,
  // non-interactive avatar that resolves to no badge.
  const navAvatar = anonymous ? (
    <div className="flex items-center gap-2" data-testid="nav-avatar">
      <Avatar
        size={36}
        name={localName}
        url={localAvatar}
        tone="ink"
        badge={localResolved?.planBadge ?? null}
        data-testid="nav-avatar-tile"
        {...(localAvatar
          ? {}
          : {
              children: (
                <span className="flex h-full w-full items-center justify-center text-[10px] font-semibold text-[var(--color-text-on-ink)]">
                  {t('youAvatar')}
                </span>
              ),
            })}
      />
      <span className="hidden text-sm text-[var(--color-text-tertiary)] sm:inline">
        {localName}
      </span>
    </div>
  ) : (
    <div className="flex items-center gap-2" data-testid="nav-avatar">
      <UserMenu
        handle={localHandle ?? ''}
        displayName={localResolved?.displayName ?? localName}
        avatarUrl={localAvatar ?? null}
        planBadge={localResolved?.planBadge ?? null}
        isAdmin={isAdmin}
        isModerator={isModerator}
      />
      <span className="hidden text-sm text-[var(--color-text-tertiary)] sm:inline">
        {localName}
      </span>
    </div>
  );

  // Shared by the Listening section and the on-stage invite tile, so
  // searching the audience there doesn't duplicate this mapping.
  const audienceMembers: AudienceMember[] = audience.map((p) => ({
    identity: resolveIdentity(p),
    name: displayFor(p),
    handle: handleFor(p),
    avatarUrl: avatarFor(p) ?? null,
    handRaised: handFor(p),
    planBadge: planBadgeOf(p),
  }));

  // The studio: the stage section's own container, whose outline carries
  // on-air state the way the mobile apps' studio box does
  // (DESIGN.md Elevation & Depth) — live at 2px while on air, the ordinary
  // 1.5px card outline off air. The on-air toggle itself stays in the
  // sticky BottomControlBar; only the outline moves here.
  const onStageSection = (
    <section
      className={[
        'flex flex-col gap-2 rounded-[var(--radius-md)] bg-[var(--color-surface)] p-3 transition-colors sm:gap-3 sm:p-4',
        isLive ? 'border-2 border-[var(--color-live-border)]' : 'border border-[var(--color-border)]',
      ].join(' ')}
      data-testid="on-stage-section"
      data-on-air={isLive ? 'true' : 'false'}
    >
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">
        {t('onStage.heading')}
      </h2>
      {saveToPds ? (
        <p
          className="rounded-[var(--radius-md)] border border-[var(--color-border)] bg-[var(--color-surface-translucent)] px-3 py-2 text-caption text-[var(--color-text-secondary)]"
          data-testid="pds-notice"
        >
          {t('pdsNotice')}
        </p>
      ) : null}
      {speakers.length === 0 && !showMusicCard ? (
        <p
          className="rounded-[var(--radius-md)] border border-dashed border-[var(--color-divider)] bg-[var(--color-surface-translucent)] p-4 text-sm text-[var(--color-text-secondary)]"
          data-testid="on-stage-empty"
        >
          {t('onStage.empty')}
        </p>
      ) : (
        <div
          className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4"
          data-testid="speakers-grid"
        >
          {showMusicCard ? (
            <MusicCard
              spaceId={spaceId}
              moodId={musicMood}
              active={musicActive}
              isHost={isHost}
              isLive={isLive}
              onMoodChange={handleMusicMoodChange}
            />
          ) : null}
          {speakers.map((p) => {
            const id = resolveIdentity(p);
            const isLocal = isLocalParticipant(p);
            // The host's own on-stage avatar becomes a follow toggle for a
            // signed-in, non-host viewer, and the host's own
            // self-mute toggle for the host themself, mirroring
            // Android's `HostSelfMicAvatarButton`.
            const isHostAvatar = Boolean(host.did) && id === host.did;
            return (
              <SpeakerCard
                key={id}
                identity={id}
                name={displayFor(p)}
                handle={handleFor(p)}
                avatarUrl={avatarFor(p)}
                planBadge={planBadgeOf(p)}
                isHost={isHost && isLocal}
                isHostCard={isHost && !isLocal}
                isLocal={isLocal}
                isMuted={!p.isMicrophoneEnabled}
                isSpeaking={p.isSpeaking}
                avatarRef={isLocal ? localAvatarRef : undefined}
                followHost={
                  isHostAvatar && !isHost && !anonymous && host.did
                    ? {
                        hostDid: host.did,
                        hostName: host.displayName?.trim() || `@${host.handle}`,
                        following: hostFollowing,
                        onChange: setHostFollowing,
                      }
                    : undefined
                }
                onSelfMuteToggle={isHost && isLocal ? onMicToggle : undefined}
                onMuteToggle={
                  hostActions?.onMuteToggle
                    ? () =>
                        hostActions.onMuteToggle!(
                          id,
                          !p.isMicrophoneEnabled
                        )
                    : undefined
                }
                onRemoveFromStage={
                  hostActions?.onRemoveFromStage
                    ? async () => {
                        await hostActions.onRemoveFromStage!(id);
                        // A returning audience member isn't still "invited";
                        // this is the host's own action, so clear it here
                        // rather than waiting on a targeted broadcast.
                        clearInvited(id);
                      }
                    : undefined
                }
                onBlock={
                  hostActions?.onBlock
                    ? (scope) => hostActions.onBlock!(id, scope)
                    : undefined
                }
                onReport={
                  hostActions?.onReport
                    ? (reason) => hostActions.onReport!(id, reason, handleFor(p))
                    : undefined
                }
              />
            );
          })}
          <ShareEntry variant="stage" spaceId={spaceId} shareableUrl={shareableUrl} title={title} />
          {isHost && !stageCap ? (
            <StageInviteEntry
              audience={audienceMembers}
              invitedSet={invitedSet}
              onInvite={handleInvite}
            />
          ) : null}
        </div>
      )}
    </section>
  );

  const audienceSection = isHost ? (
    <section
      className="flex flex-col gap-3"
      data-testid="audience-section"
      data-view="rows"
    >
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">
        {t('listening', { count: audience.length + anonymousListeners })}
      </h2>
      {anonymousNote}
      <AudienceRows
        audience={audienceMembers}
        musicGuest={musicInAudience ? { onInvite: inviteMusicToStage } : null}
        invitedSet={invitedSet}
        stageCap={stageCap}
        onInvite={handleInvite}
      />
    </section>
  ) : (
    <section
      className="flex flex-col gap-3"
      data-testid="audience-section"
      data-view="bubbles"
    >
      <h2 className="text-sm font-semibold uppercase tracking-wide text-[var(--color-text-tertiary)]">
        {t('listening', { count: audience.length + anonymousListeners + 1 })}
      </h2>
      {anonymousNote}
      <AudienceBubbles
        localIdentity={localIdentityKey}
        localName={localName}
        localHandle={localHandle}
        localAvatarUrl={localAvatar ?? null}
        localPlanBadge={localResolved?.planBadge ?? null}
        localAvatarRef={localAvatarRef}
        spaceId={spaceId}
        shareableUrl={shareableUrl}
        title={title}
        audience={audienceMembers}
        musicGuest={musicInAudience}
      />
    </section>
  );

  const preShowBanner = isLive ? null : (
    <section
      className="flex flex-col gap-2 rounded-md border border-[var(--color-accent)] bg-[var(--color-accent-muted)] p-4"
      data-testid="pre-show-banner"
      data-role={bottomRole}
    >
      {bottomRole === 'host' ? (
        <>
          <p className="text-title font-semibold text-[var(--color-text)]">{t('preShow.host.title')}</p>
          {durationLimitReachedMinutes !== null ? (
            <p
              className="text-body font-semibold text-[var(--color-live-text)]"
              data-testid="show-limit-reached"
            >
              {t('preShow.host.limitReached', { minutes: durationLimitReachedMinutes })}
            </p>
          ) : null}
          <p className="text-body text-[var(--color-text-secondary)]">
            {t('preShow.host.bodyLead')}
            <span className="font-semibold text-[var(--color-text)]">{t('preShow.host.onAir')}</span>
            {t('preShow.host.bodyTail')}
          </p>
        </>
      ) : bottomRole === 'speaker' ? (
        <>
          <p className="text-title font-semibold text-[var(--color-text)]">{t('preShow.speaker.title')}</p>
          <p className="text-body text-[var(--color-text-secondary)]">
            {t('preShow.speaker.body')}
          </p>
        </>
      ) : (
        <>
          <p className="text-title font-semibold text-[var(--color-text)]">{t('preShow.audience.title')}</p>
          <p className="text-body text-[var(--color-text-secondary)]">
            {t('preShow.audience.body')}
          </p>
        </>
      )}
    </section>
  );

  return (
    <>
      <HostAutoUnmute
        role={role}
        onError={onMicError}
        deniedMessage={t('errors.micAccessDenied')}
      />
      <RoomSync
        spaceId={spaceId}
        isHost={isHost}
        localIdentity={localIdentityKey}
        onLiveChange={onLiveChange}
        onSpaceUpdated={onSpaceUpdated}
        onRemoteReaction={onRemoteReaction}
        onAttributesChanged={onAttributesChanged}
        onStageInvite={onStageInvite}
        onInviteResolved={clearInvited}
        onHostChanged={onHostChanged}
        onDurationLimitReached={onShowEndedForDurationLimit}
        onEndsAtChange={onEndsAtChange}
      />
      {stageSlot}
      <NocturneShell
        navAvatar={navAvatar}
        feedback={<FeedbackButton variant="icon" spaceId={spaceId} />}
        header={
          <RoomHeader
            title={title}
            host={host}
            listenerCount={listenerCount}
            onAir={isLive}
          />
        }
        main={
          <div className="flex flex-col gap-6">
            <ShowDurationBanner endsAt={isLive ? endsAt : null} onLimitReached={onDurationLimitReached} />
            {anonymous ? (
              // An anonymous listener's binding constraint is their 5-minute
              // budget (issue #865), which always runs out before the weekly
              // limit could, so it is the only one they see. It only counts
              // while the show is on air, matching the server: the budget is
              // metered from go-live (recordJoin no-ops before a ShowSession
              // opens), so counting a pre-show hold would cut a guest off
              // early. Gating on isLive also remounts the banner at go-live,
              // so its countdown starts then, not at join.
              isLive ? (
                <ListenLimitBanner
                  variant="anonymous"
                  secondsLeft={anonSecondsLeft ?? null}
                  onLimitReached={onAnonLimitReached}
                />
              ) : null
            ) : (
              <ListenLimitBanner secondsLeft={listenSecondsLeft} onLimitReached={onListenLimitReached} />
            )}
            {onAirError ? (
              <p
                role="alert"
                className="rounded-sm border border-[var(--color-live-border)] bg-[var(--color-live-muted)] px-3 py-2 text-label text-[var(--color-live-text)]"
                data-testid="on-air-error"
              >
                {onAirError}
              </p>
            ) : null}
            {preShowBanner}
            {onStageSection}
            {audienceSection}
          </div>
        }
        sidebar={
          <RoomSidebar spaceId={spaceId} isHost={isHost} recording={recording} />
        }
        bottomBar={
          <BottomControlBar
            role={bottomRole}
            anonymous={anonymous}
            signInHref={`/login?next=${encodeURIComponent(`/show/${spaceId}`)}`}
            micOn={micOn}
            onMicToggle={onMicToggle}
            onLeave={handleLeave}
            onStepDown={onStepDown}
            onReact={onReact}
            handRaised={handRaised}
            onToggleHand={toggleHand}
            onAir={isLive}
            onToggleOnAir={isHost ? onToggleOnAir : undefined}
            onAirBusy={onAirBusy}
            lastOnStage={!scheduled && localOnStage && speakers.length <= 1}
            deletesShowOnLeave={isHost && !isLive && neverWentLive && speakers.length <= 1}
          />
        }
      />
      {floatingReactions.map((r) => (
        <FloatingReaction
          key={r.id}
          id={r.id}
          emoji={r.emoji}
          x={r.x}
          y={r.y}
          onDone={removeFloatingReaction}
        />
      ))}
      {showFollowPopup && host.did ? (
        <ShowEndedFollowPopup
          hostDid={host.did}
          hostName={host.displayName?.trim() || `@${host.handle}`}
          isAuthenticated={!anonymous}
          following={hostFollowing}
          loginNext={`/show/${spaceId}`}
          onClose={() => setShowFollowPopup(false)}
        />
      ) : null}
      {stageInvitePending ? (
        <StageInvitePrompt
          hostName={host.displayName?.trim() || `@${host.handle}`}
          saveToPds={saveToPds}
          onAccept={onAcceptStageInvite}
          onDecline={onDeclineStageInvite}
        />
      ) : null}
    </>
  );
}

export function SpaceRoom({
  role,
  identity,
  displayName,
  handle,
  avatarUrl,
  planBadge = null,
  onLeave,
  stageSlot,
  isHost = false,
  anonymous = false,
  isAdmin = false,
  isModerator = false,
  hostActions,
  title,
  host,
  hostSubscribed = false,
  shareableUrl,
  isLive,
  onLiveChange,
  endsAt = null,
  maxShowMinutes = null,
  onEndsAtChange,
  maxStageSize = null,
  hostPlan = 'free',
  neverWentLive = false,
  scheduled = false,
  tags = [],
  audience,
  inviteDids,
  hostPaidFeatures = false,
  onSpaceUpdated,
  onHostChanged,
  spaceId,
  recording,
  musicMood,
  onMusicMoodChange,
  musicOnStage = true,
  onMusicOnStageChange,
  saveToPds = false,
  listenSecondsLeft = null,
  onListenLimitReached,
  anonSecondsLeft = null,
  onAnonLimitReached,
}: SpaceRoomProps): ReactElement {
  // The connection itself is owned by ActiveRoomProvider (mounted in the
  // root layout) so it survives navigating away from this page; this
  // component only consumes the ambient room it already connected.
  const t = useTranslations('SpaceRoom');
  const room = useRoomContext();
  const {
    connectionError: joinError,
    connecting: isConnecting,
    leave: leaveActiveRoom,
  } = useActiveRoom();
  const reactionId = useId();

  // Exposed to the DOM so e2e tests can wait on a real LiveKit connection
  // rather than the listener count, which reads "0 listening" for both a
  // healthy solo listener and one whose PeerConnection never opened.
  const connectionState = isConnecting
    ? 'connecting'
    : joinError
      ? 'error'
      : 'connected';

  const [micError, setMicError] = useState<string | null>(null);
  const [handRaised, setHandRaised] = useState(false);
  const [floatingReactions, setFloatingReactions] = useState<
    FloatingReactionState[]
  >([]);
  // Someone just claimed a hostless show while we were already
  // in the room: tell the parent so it can redraw the host card, and float
  // a toast here so a listener notices without a reload.
  const [hostChangeToast, setHostChangeToast] = useState<{ id: string; name: string } | null>(null);
  const handleHostChanged = useCallback(
    (nextHost: PublicHost) => {
      onHostChanged?.(nextHost);
      setHostChangeToast({
        id: `${nextHost.did}-${Date.now()}`,
        name: nextHost.displayName?.trim() || `@${nextHost.handle}`,
      });
    },
    [onHostChanged]
  );
  useEffect(() => {
    if (!hostChangeToast) return undefined;
    const timer = window.setTimeout(() => setHostChangeToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [hostChangeToast]);

  /**
   * The raised hand is a LiveKit participant attribute (`hand: "1"`), so
   * the host and everyone else see it, including people who join later.
   */
  const setHand = useCallback(
    (next: boolean) => {
      setHandRaised(next);
      const local = room.localParticipant as {
        setAttributes?: (attrs: Record<string, string>) => Promise<void>;
      };
      void local.setAttributes?.({ hand: next ? '1' : '' }).catch(() => {});
    },
    [room]
  );
  const toggleHand = useCallback(() => setHand(!handRaised), [handRaised, setHand]);

  const micErrorMsg = t('errors.micError');
  const micBlockedMsg = t('errors.micAccessBlocked');
  const handleError = useCallback((err: Error) => {
    // eslint-disable-next-line no-console
    console.error('[SpaceRoom] LiveKit error:', err);
    void (async () => {
      // The browser's own rejection text ("Permission denied", a raw
      // NotAllowedError) isn't actionable; when the permission is actually
      // blocked, say so in terms the host can act on instead.
      // Firefox and Safari don't support querying 'microphone' at all, so
      // this is best-effort and falls back to the original message.
      let message = err?.message ?? micErrorMsg;
      try {
        const status = await navigator.permissions?.query?.({ name: 'microphone' });
        if (status?.state === 'denied') {
          message = micBlockedMsg;
        }
      } catch {
        /* Permissions API unavailable, or 'microphone' isn't a queryable name */
      }
      setMicError(message);
    })();
  }, [micBlockedMsg, micErrorMsg]);

  const handleLeave = useCallback(() => {
    leaveActiveRoom();
    onLeave?.();
  }, [onLeave, leaveActiveRoom]);

  const handleListenLimitReached = useCallback(() => {
    leaveActiveRoom();
    onListenLimitReached?.();
  }, [leaveActiveRoom, onListenLimitReached]);

  const handleAnonLimitReached = useCallback(() => {
    leaveActiveRoom();
    onAnonLimitReached?.();
  }, [leaveActiveRoom, onAnonLimitReached]);

  useEffect(() => {
    const logState = (state: string): void => {
      // eslint-disable-next-line no-console
      console.info('[SpaceRoom] connection state:', state);
    };
    logState('init');
    const onConnected = (): void => logState('connected');
    const onDisconnected = (): void => logState('disconnected');
    const onReconnecting = (): void => logState('reconnecting');
    const onReconnected = (): void => logState('reconnected');
    room.on('connected', onConnected);
    room.on('disconnected', onDisconnected);
    room.on('reconnecting', onReconnecting);
    room.on('reconnected', onReconnected);
    return () => {
      room.off('connected', onConnected);
      room.off('disconnected', onDisconnected);
      room.off('reconnecting', onReconnecting);
      room.off('reconnected', onReconnected);
    };
  }, [room]);

  // Pre-seed the profile map with the locally-known handle so the host
  // header can render a friendly label immediately.
  const seededProfiles = useMemo<ResolvedProfileMap>(() => {
    if (!handle && !avatarUrl && !displayName && !planBadge) return {};
    return {
      [identity]: {
        handle: handle ?? undefined,
        avatarUrl: avatarUrl ?? null,
        displayName: displayName ?? null,
        planBadge: planBadge ?? null,
      },
    };
  }, [avatarUrl, displayName, handle, identity, planBadge]);

  // Everyone currently in the room, not just the viewer: the speaker grid
  // and audience list render every participant's avatar, not only our own.
  const roomParticipants = useParticipants();
  const profileIdentities = useMemo(
    () => [identity, ...roomParticipants.map((p) => p.identity)],
    [identity, roomParticipants]
  );
  const profiles = useResolvedProfiles(profileIdentities);

  const mergedProfiles = useMemo<ResolvedProfileMap>(() => {
    const next: ResolvedProfileMap = { ...profiles, ...seededProfiles };
    const seeded = seededProfiles[identity];
    if (seeded) {
      const current = next[identity] ?? {};
      next[identity] = {
        handle: current.handle ?? seeded.handle,
        displayName: current.displayName ?? seeded.displayName,
        avatarUrl:
          (current.avatarUrl && current.avatarUrl.length > 0
            ? current.avatarUrl
            : null) ?? seeded.avatarUrl ?? null,
        planBadge: current.planBadge ?? seeded.planBadge ?? null,
      };
    }
    return next;
  }, [identity, profiles, seededProfiles]);

  // On-air toggle (host only). POSTs to the live route; the server flips the
  // audience's subscribe permission and broadcasts `on_air_changed`, but we
  // also update locally so the host's UI responds immediately.
  const [onAirBusy, setOnAirBusy] = useState(false);
  const [onAirError, setOnAirError] = useState<string | null>(null);
  const onAirToggleFailedMsg = t('errors.onAirToggleFailed');
  // Duration cap: set once this show ends for hitting its
  // limit — by this client's own countdown, another of the host's devices,
  // or the cron backstop — all reported through the `on_air_changed`
  // broadcast's `reason` (RoomSync below), never guessed locally. Cleared
  // the moment the show goes back on air. 75 mirrors
  // src/lib/show-limits.ts's DEFAULT_MAX_SHOW_MINUTES, duplicated rather
  // than imported since that module pulls in the Prisma client (server
  // only) and this component ships to the browser.
  const FALLBACK_MAX_SHOW_MINUTES = 75;
  const [limitReachedMinutes, setLimitReachedMinutes] = useState<number | null>(null);
  useEffect(() => {
    if (isLive) setLimitReachedMinutes(null);
  }, [isLive]);
  const handleShowEndedForDurationLimit = useCallback(() => {
    setLimitReachedMinutes(maxShowMinutes ?? FALLBACK_MAX_SHOW_MINUTES);
  }, [maxShowMinutes]);
  const handleToggleOnAir = useCallback(async (opts?: { reason?: 'duration_limit' }) => {
    if (onAirBusy) return;
    setOnAirBusy(true);
    setOnAirError(null);
    try {
      const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}/live`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action: isLive ? 'end' : 'start',
          ...(opts?.reason ? { reason: opts.reason } : {}),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
        endsAt?: string | null;
        maxShowMinutes?: number | null;
        space?: { isLive?: boolean };
      };
      if (!res.ok || body.ok === false) {
        setOnAirError(body.message || body.error || `HTTP ${res.status}`);
        return;
      }
      // A "start" can come back still off air: an "end" that
      // landed while it was publishing its go-live status backs it off
      // rather than reopening a show that's already over. Trust the
      // server's own `space.isLive`, not a blind toggle of what we asked
      // for, so the host's own UI doesn't claim on-air for a show that
      // isn't.
      const live = typeof body.space?.isLive === 'boolean' ? body.space.isLive : !isLive;
      onLiveChange(live);
      if (live) {
        onEndsAtChange?.(body.endsAt ?? null, body.maxShowMinutes ?? null);
      }
    } catch (err) {
      setOnAirError(err instanceof Error ? err.message : onAirToggleFailedMsg);
    } finally {
      setOnAirBusy(false);
    }
  }, [isLive, onAirBusy, onAirToggleFailedMsg, onEndsAtChange, onLiveChange, spaceId]);

  const handleDurationLimitTrigger = useCallback(() => {
    void handleToggleOnAir({ reason: 'duration_limit' });
  }, [handleToggleOnAir]);

  const removeFloatingReaction = useCallback((id: string) => {
    setFloatingReactions((prev) => prev.filter((r) => r.id !== id));
  }, []);

  /**
   * Float an emoji up from someone's avatar in the stage/audience area. If
   * their tile is not on screen (e.g. the grid is still loading) it rises
   * from the bottom centre instead.
   */
  const spawnReaction = useCallback(
    (emoji: string, el: HTMLElement | null) => {
      let x = window.innerWidth / 2;
      let y = window.innerHeight - 120;
      if (el) {
        const rect = el.getBoundingClientRect();
        // A tile at the top of the viewport has no room above it for the
        // chip to rise through; those reactions float up from the bottom.
        if (rect.top >= 240 && rect.top <= window.innerHeight) {
          x = rect.left + rect.width / 2;
          y = rect.top;
        }
      }
      // The sticky footer can sit over the sender's tile. When the tile is
      // just behind the bar, nudge the chip up so it still reads as rising
      // from this column: just above the bar, but no higher than ~40px above
      // the tile, so it stays visually attached to the sender. Tiles far
      // behind the bar keep the chip at the tile itself (it is z-50, so it
      // stays visible above the z-30 bar).
      const footer = document.querySelector<HTMLElement>('[data-room-footer]');
      if (footer) {
        const barTop = footer.getBoundingClientRect().top;
        if (y >= barTop && y - barTop <= 40) y = Math.max(barTop - 20, y - 38);
      }
      const id = `${reactionId}-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 7)}`;
      setFloatingReactions((prev) => [...prev, { id, emoji, x, y }]);
    },
    [reactionId]
  );

  const handleReact = useCallback(
    (emoji: string) => {
      spawnReaction(emoji, document.querySelector<HTMLElement>('[data-local-avatar="true"]'));
      // Best-effort: record the reaction server-side so it feeds the show's
      // metrics and is broadcast to the rest of the room. Failures are
      // swallowed — the local emoji already rendered.
      void fetch(`/api/spaces/${encodeURIComponent(spaceId)}/reactions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ emoji }),
      }).catch(() => undefined);
    },
    [spaceId, spawnReaction]
  );

  /** Someone else reacted: float it from their avatar. Our own come back too; skip those. */
  const handleRemoteReaction = useCallback(
    (reaction: RemoteReaction) => {
      if (reaction.did === identity) return;
      const el = document.querySelector<HTMLElement>(
        `[data-testid$="-avatar-${CSS.escape(reaction.did)}"]`
      );
      spawnReaction(reaction.emoji, el);
    },
    [identity, spawnReaction]
  );

  return (
    <div
      className="flex flex-col"
      data-testid="space-room"
      data-connection-state={connectionState}
      data-role={role}
      data-anonymous={anonymous ? 'true' : 'false'}
      data-on-air={isLive ? 'true' : 'false'}
    >
      {joinError || micError ? (
        <div
          role="alert"
          className="mx-4 my-3 max-w-md rounded-md border border-[var(--color-error)] bg-[var(--color-error-muted)] px-3 py-2 text-xs text-[var(--color-error-text)] sm:mx-auto"
          data-testid="space-room-error"
        >
          {joinError ?? micError}
        </div>
      ) : null}

      <Inner
        musicMood={musicMood ?? null}
        onMusicMoodChange={onMusicMoodChange}
        musicOnStage={musicOnStage}
        onMusicOnStageChange={onMusicOnStageChange}
        saveToPds={saveToPds}
        identity={identity}
        displayName={displayName}
        isHost={isHost}
        anonymous={anonymous}
        isAdmin={isAdmin}
        isModerator={isModerator}
        hostActions={hostActions}
        mergedProfiles={mergedProfiles}
        handleLeave={handleLeave}
        role={role}
        title={title}
        host={host}
        hostSubscribed={hostSubscribed}
        shareableUrl={shareableUrl}
        isLive={isLive}
        onLiveChange={onLiveChange}
        endsAt={endsAt}
        onEndsAtChange={onEndsAtChange}
        maxStageSize={maxStageSize}
        hostPlan={hostPlan}
        onDurationLimitReached={isHost && isLive ? handleDurationLimitTrigger : undefined}
        durationLimitReachedMinutes={limitReachedMinutes}
        onShowEndedForDurationLimit={handleShowEndedForDurationLimit}
        neverWentLive={neverWentLive}
        scheduled={scheduled}
        tags={tags}
        audience={audience}
        inviteDids={inviteDids}
        hostPaidFeatures={hostPaidFeatures}
        onSpaceUpdated={onSpaceUpdated}
        onHostChanged={handleHostChanged}
        onAirBusy={onAirBusy}
        onAirError={onAirError}
        onToggleOnAir={() => {
          void handleToggleOnAir();
        }}
        spaceId={spaceId}
        recording={recording ?? null}
        handRaised={handRaised}
        toggleHand={toggleHand}
        onReact={handleReact}
        onRemoteReaction={handleRemoteReaction}
        floatingReactions={floatingReactions}
        removeFloatingReaction={removeFloatingReaction}
        stageSlot={stageSlot}
        onMicError={handleError}
        listenSecondsLeft={role === 'audience' ? listenSecondsLeft : null}
        onListenLimitReached={handleListenLimitReached}
        anonSecondsLeft={role === 'audience' ? anonSecondsLeft : null}
        onAnonLimitReached={handleAnonLimitReached}
      />
      {hostChangeToast ? (
        <div
          // Below NocturneShell's own sticky top-0 header (min-h-touch + py-3,
          // z-30), not on top of it; same floating-card recipe as
          // ReminderToasts.tsx (rounded-lg panel radius, text-body/caption
          // tokens, not the rounded-full/raw-Tailwind shape DESIGN.md
          // reserves for pills and dialogs).
          className="pointer-events-none fixed inset-x-0 top-20 z-20 flex justify-center px-4"
          aria-live="polite"
          data-testid="host-changed-toast"
        >
          <div className="pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-lg border border-[var(--color-border-strong)] bg-[var(--color-surface)] p-3 shadow-xl">
            <span className="h-2 w-2 shrink-0 rounded-full bg-[var(--color-live)]" aria-hidden />
            <p className="min-w-0 flex-1 text-body font-semibold text-[var(--color-text)]">
              {t('hostChanged', { name: hostChangeToast.name })}
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export default SpaceRoom;
