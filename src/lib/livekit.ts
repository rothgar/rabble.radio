// src/lib/livekit.ts
//
// Server-side LiveKit helpers. Used by the /api/spaces/[id]/join route to
// mint JWTs scoped to a single LiveKit room with role-based publish
// permissions.
//
// Configuration:
//   LIVEKIT_URL        ws://host:port that the browser client connects to
//                      (e.g. ws://livekit:7880 inside kind, ws://localhost:7880
//                      for local dev).
//   LIVEKIT_API_KEY    API key issued by the LiveKit server.
//   LIVEKIT_API_SECRET API secret matching the key.
//
// When these are not set the helpers throw a descriptive error so misconfigured
// deployments fail fast instead of silently issuing unusable tokens.

import {
  AccessToken,
  DataPacket_Kind,
  EgressClient,
  EncodedFileOutput,
  EncodedFileType,
  RoomServiceClient,
  S3Upload,
} from 'livekit-server-sdk';
import { logger, serializeError } from '@/lib/logger';
import { isAnonymousIdentity } from '@/lib/anonymous';

export type SpaceRole = 'host' | 'cohost' | 'speaker' | 'audience';

export interface LiveKitConfig {
  url: string;
  apiKey: string;
  apiSecret: string;
}

export interface GenerateTokenInput {
  room: string;
  identity: string;
  role: SpaceRole;
  /** Optional display name shown in the participant tile. */
  name?: string;
  /** Token TTL in seconds. Defaults to 1 hour. */
  ttlSeconds?: number;
  /**
   * Override the subscribe grant. Audience members get `false` while a show
   * is off air so only the host and co-hosts hear each other; the live route
   * flips it to `true` for everyone in the room when the host goes on air.
   */
  canSubscribe?: boolean;
}

export interface GeneratedToken {
  token: string;
  wsUrl: string;
}

let cachedClient: RoomServiceClient | null = null;
let cachedConfig: LiveKitConfig | null = null;
let cachedEgressClient: EgressClient | null = null;
let cachedEgressConfig: LiveKitConfig | null = null;

export class LiveKitConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LiveKitConfigError';
  }
}

/**
 * Read LiveKit configuration from environment variables. Throws if anything is
 * missing. Centralised so callers don't have to repeat the validation.
 */
export function getLiveKitConfig(): LiveKitConfig {
  if (cachedConfig) return cachedConfig;

  const url = process.env.LIVEKIT_URL?.trim();
  const apiKey = process.env.LIVEKIT_API_KEY?.trim();
  const apiSecret = process.env.LIVEKIT_API_SECRET?.trim();

  if (!url) {
    throw new LiveKitConfigError(
      'LIVEKIT_URL is not configured. Set it to the LiveKit server ws://host:port URL.'
    );
  }
  if (!apiKey) {
    throw new LiveKitConfigError(
      'LIVEKIT_API_KEY is not configured. Set it to the API key issued by the LiveKit server.'
    );
  }
  if (!apiSecret) {
    throw new LiveKitConfigError(
      'LIVEKIT_API_SECRET is not configured. Set it to the API secret matching LIVEKIT_API_KEY.'
    );
  }

  cachedConfig = { url, apiKey, apiSecret };
  return cachedConfig;
}

/**
 * Return the configured LiveKit ws:// URL that browser clients should
 * connect to. Pulled from the env via `getLiveKitConfig` so the URL is
 * validated alongside the API credentials.
 *
 * NOTE: This is the *internal* URL (`LIVEKIT_URL`). It is intended for
 * server-to-server calls (token minting, room service, egress). Browser
 * clients must use {@link getLiveKitPublicWsUrl} instead, which returns
 * a URL the public internet can reach.
 */
export function getLiveKitWsUrl(): string {
  return getLiveKitConfig().url;
}

/**
 * Return the public WebSocket URL that browser clients should use when
 * connecting to LiveKit. Browsers cannot reach internal container
 * addresses like `ws://livekit:7880`, so we resolve the URL through:
 *
 *   1. `LIVEKIT_PUBLIC_URL` — operator-provided public WSS endpoint.
 *   2. `NEXT_PUBLIC_LIVEKIT_URL` — public, NEXT_PUBLIC_-prefixed value
 *      that can be bundled into client code if needed.
 *   3. Derive from `NEXT_PUBLIC_APP_URL` / `PUBLIC_URL` by swapping
 *      `https://` for `wss://` (and `http://` for `ws://`).
 *   4. Fall back to the internal `LIVEKIT_URL` so dev environments
 *      without a public URL continue to work (the operator is expected
 *      to set one of the above in production).
 */
export function getLiveKitPublicWsUrl(): string {
  const explicit =
    process.env.LIVEKIT_PUBLIC_URL?.trim() ||
    process.env.NEXT_PUBLIC_LIVEKIT_URL?.trim() ||
    '';
  if (explicit) {
    return normalizeWsUrl(explicit);
  }
  const derivedFrom =
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    process.env.PUBLIC_URL?.trim() ||
    '';
  // A hosted LiveKit project is reached at the same wss:// URL from the
  // browser and the server, so a separate public URL is only needed when the
  // SFU sits behind its own ingress.
  const serverUrl = process.env.LIVEKIT_URL?.trim() || '';
  if (/^wss:\/\//.test(serverUrl)) {
    return normalizeWsUrl(serverUrl);
  }
  if (derivedFrom) {
    return httpsToWss(derivedFrom);
  }
  // Last resort: the internal URL. In production this will not be
  // reachable by browsers, but we keep the helper total so callers do
  // not have to branch on missing env vars.
  return getLiveKitWsUrl();
}

/**
 * Convert an https:// URL to a wss:// URL (or http:// to ws://). Returns
 * the input unchanged if it already uses the ws:// or wss:// scheme.
 */
function httpsToWss(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
    else if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
    return parsed.toString();
  } catch {
    return url;
  }
}

/**
 * Normalise a WS URL so it is acceptable as a `serverUrl` for the
 * LiveKit browser SDK. Strips trailing slashes and ensures a scheme.
 */
function normalizeWsUrl(url: string): string {
  const trimmed = url.trim().replace(/\/+$/, '');
  if (!trimmed) return trimmed;
  if (
    trimmed.startsWith('ws://') ||
    trimmed.startsWith('wss://')
  ) {
    return trimmed;
  }
  // No scheme: assume secure websocket.
  return `wss://${trimmed}`;
}

/**
 * Get a server SDK client for the LiveKit room service. The client is cached
 * for the lifetime of the process because it only holds the host URL +
 * credentials (no per-call state).
 */
export function getLiveKitClient(): RoomServiceClient {
  if (cachedClient) return cachedClient;
  const { url, apiKey, apiSecret } = getLiveKitConfig();
  cachedClient = new RoomServiceClient(url, apiKey, apiSecret);
  return cachedClient;
}

/**
 * Get a server SDK client for the LiveKit Egress service. The egress
 * service may live at a different host than the SFU (`EGRESS_WS_URL`),
 * falling back to the SFU URL. Like the room client, this is cached.
 */
export function getEgressClient(): EgressClient {
  if (cachedEgressClient && cachedEgressConfig) return cachedEgressClient;
  const cfg = getLiveKitConfig();
  const wsUrl = (process.env.EGRESS_WS_URL?.trim() || cfg.url) as string;
  cachedEgressConfig = { ...cfg, url: wsUrl };
  cachedEgressClient = new EgressClient(wsUrl, cfg.apiKey, cfg.apiSecret);
  return cachedEgressClient;
}

/**
 * Map an internal role to LiveKit VideoGrant flags.
 *
 * Only `host` carries `canPublish` in the token itself. A `speaker` token
 * (minted by `acceptStageInvite` and the join route's seated-speaker
 * reconnect) gets the same grant as `audience`: a kept token must not be
 * able to re-open the mic on its own (issue #540). Publish rights for a
 * speaker come only from the server's live `updateParticipant` call — on
 * accept, and from the webhook's `participant_joined` handler when a
 * seated speaker's new connection appears.
 *
 * A `cohost` token (issue #764) is the same story as a speaker for publish:
 * a co-host's mic must not come from the token, or the stage cap and the
 * weekly allowance would rest on the webhook's `participant_joined` revoke
 * arriving in time. Their mic comes from the same live grant a speaker's
 * does — the webhook's reconnect restore or the stage API's unmute path.
 * The data-publish grant follows the same rule: it comes from the webhook's
 * live grant, not the token, so a co-host who loses standing (removed, or out
 * of their weekly allowance) cannot keep publishing data messages on a kept
 * token. They keep only the host's subscribe grant, so a co-host still hears
 * the pre-show hold.
 */
function videoGrantForRole(role: SpaceRole): {
  canPublish: boolean;
  canSubscribe: boolean;
  canPublishData: boolean;
} {
  if (role === 'host') {
    return {
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    };
  }
  if (role === 'cohost') {
    return {
      canPublish: false,
      canSubscribe: true,
      canPublishData: false,
    };
  }
  return {
    canPublish: false,
    canSubscribe: true,
    canPublishData: false,
  };
}

/**
 * Mint a LiveKit access token for `identity` joining `room` with the given
 * role. Returns the signed JWT and the public ws:// URL the browser
 * should connect to. The internal `LIVEKIT_URL` is used for token minting
 * (server-to-server), while the returned `wsUrl` is the public-facing URL
 * browsers can reach via `getLiveKitPublicWsUrl`.
 */
export async function generateToken(
  input: GenerateTokenInput
): Promise<GeneratedToken> {
  const { room, identity, role } = input;
  if (!room) throw new LiveKitConfigError('Room name is required.');
  if (!identity) throw new LiveKitConfigError('Participant identity is required.');

  const { apiKey, apiSecret } = getLiveKitConfig();
  const at = new AccessToken(apiKey, apiSecret, {
    identity,
    name: input.name,
    ttl: input.ttlSeconds ?? 60 * 60, // 1 hour
  });
  const flags = videoGrantForRole(role);
  at.addGrant({
    roomJoin: true,
    room,
    canPublish: flags.canPublish,
    canSubscribe: input.canSubscribe ?? flags.canSubscribe,
    canPublishData: flags.canPublishData,
    canUpdateOwnMetadata: true,
  });
  const token = await at.toJwt();
  return { token, wsUrl: getLiveKitPublicWsUrl() };
}

export interface RoomParticipantSummary {
  /** Participants with publish rights (hosts + speakers). */
  speakers: number;
  /** Participants without publish rights (listen-only). */
  listeners: number;
}

export interface RoomListenerCheck {
  /** Current listen-only (non-publishing) participant count. */
  listenerCount: number;
  /** True when `identity` already holds a presence in the room. */
  alreadyPresent: boolean;
}

/**
 * Return a breakdown of a room's participants by role, or `null` if the
 * LiveKit server could not be reached. A speaker is a participant with
 * publish rights (`canPublish`); everyone else is a listener, including one
 * whose `permission` is missing or not yet synced (see REVIEW.md). Used by
 * the metrics sweep to snapshot live occupancy.
 */
export async function getRoomParticipantSummary(
  roomName: string
): Promise<RoomParticipantSummary | null> {
  try {
    const client = getLiveKitClient();
    // A room LiveKit has already closed (departureTimeout after the last
    // participant left, or never created because nobody joined) is empty.
    // Ask for it by name first: listRooms answers an empty list for a
    // missing room, whereas listParticipants may answer not_found.
    const rooms = await client.listRooms([roomName]);
    if (!rooms.some((r) => r.name === roomName)) {
      return { speakers: 0, listeners: 0 };
    }
    const participants = await client.listParticipants(roomName);
    let speakers = 0;
    let listeners = 0;
    for (const p of participants) {
      const perms = (p.permission ?? {}) as { canPublish?: boolean };
      if (perms.canPublish === true) speakers++;
      else listeners++;
    }
    return { speakers, listeners };
  } catch (err) {
    if (isRoomNotFound(err)) return { speakers: 0, listeners: 0 };
    // Callers fail safe on null (a show is never ended on a guess), so the
    // reason has to be visible somewhere: this is the only trace of it.
    logger.warn('livekit.participants.failed', { roomName, err: serializeError(err) });
    return null;
  }
}

export interface RoomAudienceSummary {
  /** Listeners with a real (signed-in) identity: no publish rights, not `anon:`. */
  signedInListeners: number;
  /** Identities of the anonymous guests currently in the room. */
  anonymousIdentities: string[];
}

/**
 * Return a breakdown of the room's audience (listeners only — hosts and
 * speakers are never audience) by signed-in vs. anonymous guest, or `null`
 * if the LiveKit server could not be reached. Used by the join route to cap
 * anonymous listeners relative to the signed-in audience (issue #474); a
 * `null` result means callers fail open rather than block a join on a guess.
 */
export async function getRoomAudienceSummary(roomName: string): Promise<RoomAudienceSummary | null> {
  try {
    const client = getLiveKitClient();
    const rooms = await client.listRooms([roomName]);
    if (!rooms.some((r) => r.name === roomName)) {
      return { signedInListeners: 0, anonymousIdentities: [] };
    }
    const participants = await client.listParticipants(roomName);
    let signedInListeners = 0;
    const anonymousIdentities: string[] = [];
    for (const p of participants) {
      const perms = (p.permission ?? {}) as { canPublish?: boolean };
      if (perms.canPublish === true) continue;
      if (isAnonymousIdentity(p.identity)) {
        anonymousIdentities.push(p.identity);
      } else {
        signedInListeners++;
      }
    }
    return { signedInListeners, anonymousIdentities };
  } catch (err) {
    if (isRoomNotFound(err)) return { signedInListeners: 0, anonymousIdentities: [] };
    logger.warn('livekit.audience.failed', { roomName, err: serializeError(err) });
    return null;
  }
}

/**
 * Identities currently in the room's audience (no publish rights) — hosts
 * and stage speakers excluded, since this issue's weekly listen limit
 * (#480) never applies to them. Returns `null` if LiveKit could not be
 * reached; the cron backstop that calls this simply skips the room on
 * `null` rather than guess who to remove.
 *
 * Unlike the other readers of `permission.canPublish` in this file, this one
 * feeds a destructive action (`removeParticipant`), so it keeps the
 * conservative default `setAudienceSubscriptions` uses rather than
 * `getRoomParticipantSummary`/`getRoomListenerCheck`'s: a participant whose
 * permission is missing or not yet synced is left out, not treated as a
 * listener (see REVIEW.md).
 */
export async function getRoomListenerIdentities(roomName: string): Promise<string[] | null> {
  try {
    const client = getLiveKitClient();
    const rooms = await client.listRooms([roomName]);
    if (!rooms.some((r) => r.name === roomName)) return [];
    const participants = await client.listParticipants(roomName);
    return participants
      .filter((p) => (p.permission as { canPublish?: boolean } | undefined)?.canPublish === false)
      .map((p) => p.identity);
  } catch (err) {
    if (isRoomNotFound(err)) return [];
    logger.warn('livekit.listener_identities.failed', { roomName, err: serializeError(err) });
    return null;
  }
}

/**
 * Identities currently on stage (publish rights) — the host and any
 * speakers, used by `action: 'start'` (issue #539) to backfill
 * `ShowParticipation` for stage participants who joined during the
 * pre-show hold, same reasoning as `getRoomListenerIdentities` (issue
 * #480) for the audience. A participant whose permission is missing or
 * not yet synced is left out, not treated as a speaker.
 */
export async function getRoomSpeakerIdentities(roomName: string): Promise<string[] | null> {
  try {
    const client = getLiveKitClient();
    const rooms = await client.listRooms([roomName]);
    if (!rooms.some((r) => r.name === roomName)) return [];
    const participants = await client.listParticipants(roomName);
    return participants
      .filter((p) => (p.permission as { canPublish?: boolean } | undefined)?.canPublish === true)
      .map((p) => p.identity);
  } catch (err) {
    if (isRoomNotFound(err)) return [];
    logger.warn('livekit.speaker_identities.failed', { roomName, err: serializeError(err) });
    return null;
  }
}

/**
 * Listener count plus whether `identity` already holds a presence in the
 * room, in one LiveKit call — used by the join route's listener cap
 * (issue #476): a reconnecting listener is always readmitted regardless of
 * the count, so the cap check needs both numbers together. Returns `null`
 * if LiveKit could not be reached; callers fail open on that.
 */
export async function getRoomListenerCheck(
  roomName: string,
  identity: string
): Promise<RoomListenerCheck | null> {
  try {
    const client = getLiveKitClient();
    const rooms = await client.listRooms([roomName]);
    if (!rooms.some((r) => r.name === roomName)) {
      return { listenerCount: 0, alreadyPresent: false };
    }
    const participants = await client.listParticipants(roomName);
    let listenerCount = 0;
    let alreadyPresent = false;
    for (const p of participants) {
      const perms = (p.permission ?? {}) as { canPublish?: boolean };
      if (perms.canPublish !== true) listenerCount++;
      if (p.identity === identity) alreadyPresent = true;
    }
    return { listenerCount, alreadyPresent };
  } catch (err) {
    if (isRoomNotFound(err)) return { listenerCount: 0, alreadyPresent: false };
    logger.warn('livekit.listener_check.failed', { roomName, err: serializeError(err) });
    return null;
  }
}

/**
 * Whether `identity` currently holds a connection in the room — used to
 * tell a failed LiveKit call that actually matters (the participant is
 * still there) from one that doesn't (they've already left, issue #592).
 * Returns `null` if LiveKit could not be reached; callers that need to fail
 * safe on a real mic still being live treat `null` the same as `true`.
 */
export async function isParticipantConnected(roomName: string, identity: string): Promise<boolean | null> {
  try {
    const client = getLiveKitClient();
    const rooms = await client.listRooms([roomName]);
    if (!rooms.some((r) => r.name === roomName)) return false;
    const participants = await client.listParticipants(roomName);
    return participants.some((p) => p.identity === identity);
  } catch (err) {
    if (isRoomNotFound(err)) return false;
    logger.warn('livekit.participant_connected.failed', { roomName, identity, err: serializeError(err) });
    return null;
  }
}

/** True for LiveKit's twirp `not_found` ("requested room does not exist"). */
function isRoomNotFound(err: unknown): boolean {
  const e = err as { code?: unknown; status?: unknown; message?: unknown } | null;
  if (!e || typeof e !== 'object') return false;
  if (e.code === 'not_found' || e.status === 404) return true;
  return typeof e.message === 'string' && /room does not exist/i.test(e.message);
}

/**
 * LiveKit's own room cap, set well above the default listener limit (issue
 * #476, src/lib/show-limits.ts) so it never cuts a join off before the
 * join route's own `show_full` check does. An admin's gifted
 * `maxListeners` override is validated against this same ceiling
 * (src/lib/admin.ts#setShowLimits).
 */
export const ROOM_MAX_PARTICIPANTS = 1000;

/**
 * Idempotently create a LiveKit room. If the room already exists this is a
 * no-op; otherwise it creates it with sensible defaults for an audio space
 * (emptyTimeout / departureTimeout keep the room around long enough for
 * audience reconnects but not indefinitely).
 */
export async function createRoom(spaceId: string): Promise<void> {
  const name = roomNameForSpace(spaceId);
  const client = getLiveKitClient();
  try {
    await client.createRoom({
      name,
      emptyTimeout: 60 * 30, // 30 min after last participant leaves
      departureTimeout: 60 * 5, // 5 min grace for re-joins
      maxParticipants: ROOM_MAX_PARTICIPANTS,
    });
  } catch (err) {
    // ALREADY_EXISTS is fine — the room is already there. Anything else
    // bubbles up so callers can surface a 500.
    const code = (err as { code?: string; message?: string } | undefined)?.code;
    const message = (err as { message?: string } | undefined)?.message ?? '';
    if (
      code === 'already_exists' ||
      message.toLowerCase().includes('already exists')
    ) {
      return;
    }
    throw err;
  }
}

/**
 * Derive a deterministic LiveKit room name from the internal space id. We use
 * the cuid id (not the slug) so URLs cannot be guessed and so the host can
 * rename slugs without affecting the underlying room.
 */
export function roomNameForSpace(spaceId: string): string {
  const safe = spaceId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `space-${safe}`;
}

/**
 * Idempotently provision a LiveKit room and mint a host-scoped JWT for the
 * given user. Used by the start-now flow so the caller can hand the
 * browser the token + wsUrl + room metadata in one round trip.
 *
 * - The room is created (no-op if it already exists) so the host can join
 *   immediately even if the room hasn't been opened by another participant.
 * - The token is generated with `role: 'host'` so the participant is granted
 *   publish + subscribe + data rights.
 */
export async function createHostToken(
  spaceId: string,
  user: { did: string; handle: string }
): Promise<{
  token: string;
  wsUrl: string;
  roomName: string;
  identity: string;
}> {
  const roomName = roomNameForSpace(spaceId);
  await createRoom(spaceId);
  const { token, wsUrl } = await generateToken({
    room: roomName,
    identity: user.did,
    name: user.handle,
    role: 'host',
  });
  return {
    token,
    wsUrl,
    roomName,
    identity: user.did,
  };
}

/**
 * Best-effort LiveKit helper: forcibly remove a participant from a room.
 * Used by the host's "kick" action. Returns true if the call succeeded,
 * false otherwise. The caller should not treat a `false` return as fatal
 * because LiveKit may auto-disconnect the user anyway.
 */
export async function removeParticipant(
  roomName: string,
  identity: string
): Promise<boolean> {
  try {
    const client = getLiveKitClient();
    await client.removeParticipant(roomName, identity);
    return true;
  } catch {
    return false;
  }
}

/**
 * Best-effort LiveKit helper: set the microphone mute state for a
 * participant. We delegate to `updateParticipant` with the matching
 * `permission.canPublish` flag, which the LiveKit server treats as a
 * publish gate. `canSubscribe` defaults to `true` (muting a current
 * speaker never changes whether they can hear the room); stage.ts passes
 * it explicitly when revoking stage membership entirely, so a speaker who
 * steps down or is removed during the pre-show hold doesn't keep hearing
 * host-only audio a regular off-air audience member can't. Returns true on
 * success, false otherwise.
 */
export async function muteParticipant(
  roomName: string,
  identity: string,
  muted: boolean,
  canSubscribe = true
): Promise<boolean> {
  try {
    const client = getLiveKitClient() as unknown as {
      updateParticipant: (...args: unknown[]) => Promise<unknown>;
    };
    try {
      await client.updateParticipant(roomName, identity, undefined, {
        canPublish: !muted,
        canSubscribe,
        canPublishData: !muted,
      });
    } catch {
      // Legacy positional signature.
      await client.updateParticipant(
        roomName,
        identity,
        undefined,
        { canPublish: !muted, canSubscribe, canPublishData: !muted } as unknown as undefined
      );
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Flip the subscribe permission for every audience participant (no publish
 * rights) currently in a room. Called when the host goes on or off air so
 * listeners who joined during the pre-show start (or stop) hearing the
 * stage. Hosts and co-hosts are left untouched, including one whose
 * `permission` is missing or not yet synced: unlike the occupancy count
 * above, this mutates the participant (forcing `canPublish: false`), so an
 * unclear case is left alone rather than risk muting a host (see
 * REVIEW.md). Best-effort: returns the number of participants updated, or
 * -1 when LiveKit could not be reached.
 */
export async function setAudienceSubscriptions(
  roomName: string,
  allowed: boolean
): Promise<number> {
  try {
    const client = getLiveKitClient();
    const participants = await client.listParticipants(roomName);
    let updated = 0;
    for (const p of participants) {
      const perms = (p.permission ?? {}) as {
        canPublish?: boolean;
        canSubscribe?: boolean;
      };
      if (perms.canPublish !== false) continue;
      if (perms.canSubscribe === allowed) continue;
      try {
        await client.updateParticipant(roomName, p.identity, undefined, {
          canPublish: false,
          canSubscribe: allowed,
          canPublishData: false,
        });
        updated++;
      } catch {
        /* one failure must not stop the rest of the room */
      }
    }
    return updated;
  } catch {
    return -1;
  }
}

/**
 * Best-effort reliable data message to everyone in a room (or to the given
 * identities). Used for room-wide state changes such as going on air or the
 * host editing the show title. Failures are swallowed: the database is the
 * source of truth and clients re-fetch on reconnect.
 */
export async function broadcastRoomData(
  roomName: string,
  payload: Record<string, unknown>,
  targetIdentities?: string[]
): Promise<boolean> {
  try {
    const client = getLiveKitClient();
    const data = new TextEncoder().encode(JSON.stringify(payload));
    await client.sendData(roomName, data, DataPacket_Kind.RELIABLE, {
      destinationIdentities: targetIdentities,
    });
    return true;
  } catch {
    return false;
  }
}

// Test-only: reset the module-level caches so unit tests can change env vars
// between runs. Not exported via the public API surface.
export function __resetLiveKitCacheForTests(): void {
  cachedClient = null;
  cachedConfig = null;
  cachedEgressClient = null;
  cachedEgressConfig = null;
}

// ---------------------------------------------------------------------------
// Recording helpers (LiveKit Egress)
//
// `startRecording` returns either the egress ID (success) or `null` if the
// Egress service is unavailable / misconfigured. We intentionally swallow
// egress errors here because the host's "go live" flow must still succeed
// when the recording infra is down — recording is a best-effort feature.
// Callers should treat `null` as "no recording will be produced" but the
// space going live is unaffected.
// ---------------------------------------------------------------------------

export interface StartRecordingOptions {
  /** Optional file basename. Defaults to `recordings/<roomName>-<timestamp>.mp4`. */
  filepath?: string;
  /** Recording format. Defaults to MP4. */
  fileType?: EncodedFileType;
}

export interface RecordingStartResult {
  egressId: string;
}

/**
 * Start a composite room recording. By default this records audio only,
 * uploads the file to MinIO/S3, and uses an MP4 container.
 */
export async function startRecording(
  roomName: string,
  options: StartRecordingOptions = {}
): Promise<RecordingStartResult | null> {
  try {
    const cfg = getLiveKitConfig();
    const bucket = process.env.RECORDING_BUCKET?.trim() || 'rabble-recordings';
    const endpoint = process.env.S3_ENDPOINT?.trim() || '';
    const accessKey = process.env.S3_ACCESS_KEY?.trim() || cfg.apiKey;
    const secret = process.env.S3_SECRET_KEY?.trim() || cfg.apiSecret;
    const region = process.env.S3_REGION?.trim() || 'us-east-1';
    if (!endpoint) {
      // Misconfigured storage — fall back to no recording rather than
      // throwing, so the host's "go live" flow continues to work.
      return null;
    }

    const s3 = new S3Upload({
      accessKey,
      secret,
      bucket,
      region,
      endpoint,
      forcePathStyle: true,
    });
    const filepath =
      options.filepath ?? `recordings/${roomName}-${Date.now()}.mp4`;
    const output = new EncodedFileOutput({
      fileType: options.fileType ?? EncodedFileType.MP4,
      filepath,
      disableManifest: true,
    });
    (output as unknown as { s3: S3Upload }).s3 = s3;
    const egress = getEgressClient();
    const info = await egress.startTrackCompositeEgress(
      roomName,
      output,
      {}
    );
    if (!info?.egressId) {
      return null;
    }
    return { egressId: info.egressId };
  } catch {
    return null;
  }
}

/**
 * Stop an in-flight egress. Returns `true` when the egress is confirmed not
 * running any more — the stop call succeeded, or LiveKit reports the egress
 * already ended / no longer exists (calling stopEgress on one of those still
 * throws). Returns `false` only for a genuine failure (API error, timeout):
 * the egress may still be running, so callers must not treat that the same
 * as a stop (issue #721) — they should leave their own state untouched so a
 * retry can try the stop again.
 */
export async function stopRecording(egressId: string): Promise<boolean> {
  if (!egressId) return false;
  try {
    const egress = getEgressClient();
    await egress.stopEgress(egressId);
    return true;
  } catch (err) {
    if (isEgressAlreadyEnded(err)) return true;
    logger.warn('livekit.stop_recording.failed', { egressId, err: serializeError(err) });
    return false;
  }
}

/**
 * True for LiveKit's own twirp `not_found` on an egress id that no longer
 * exists — there is nothing left to stop, so the caller should treat this
 * the same as a successful stop (issue #721). Keyed on the twirp `code`
 * alone, not a bare HTTP `status` or message match: a 404 can also come
 * from a proxy/LB in front of LiveKit with the egress still running, and
 * misreading that as "already ended" would reopen the exact orphan-egress
 * hole this issue closes.
 */
function isEgressAlreadyEnded(err: unknown): boolean {
  const e = err as { code?: unknown } | null;
  if (!e || typeof e !== 'object') return false;
  return e.code === 'not_found';
}

// ---------------------------------------------------------------------------
// EncodedFileOutput construction helper.
//
// The generated `EncodedFileOutput` is a protobuf-es Message with a oneof
// `output` field. The TS class doesn't accept the oneof discriminator via
// the constructor; the SDK sets it via `.s3 = ...` after construction.
// ---------------------------------------------------------------------------

/**
 * Inverse of roomNameForSpace for webhook payloads. Space ids are cuids, so
 * the sanitising in roomNameForSpace never changes them.
 */
export function spaceIdFromRoomName(roomName: string): string | null {
  if (!roomName.startsWith('space-')) return null;
  const id = roomName.slice('space-'.length);
  return id.length > 0 ? id : null;
}
