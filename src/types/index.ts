// Shared type definitions for Bluesky Spaces MVP
export {};

import type { PlanBadge } from '@/lib/plan-badge';
import type { PodcatcherLink } from '@/lib/podcatchers';

export type { PlanBadge };

export interface HealthStatus {
  status: 'ok' | 'degraded' | 'down';
  timestamp: string;
  uptime: number;
  service: string;
}

export interface PublicUser {
  id: string;
  did: string;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  /** Whether this DID is in the ADMIN_DIDS allowlist (src/lib/admin.ts). */
  isAdmin: boolean;
  /** Whether this DID is in the MODERATOR_DIDS allowlist (src/lib/admin.ts,
   *  issue #459) — may ban, unban and kick, but not an admin's other powers. */
  isModerator: boolean;
}

/** A published episode in a listener's "shows I follow" feed (issue #268). */
export interface FollowingFeedEpisode {
  replay: PublicReplay;
  showId: string;
  showTitle: string;
}

/** Whether the viewer may host a show (src/lib/host-eligibility.ts, issue #475). */
export interface HostEligibility {
  eligible: boolean;
  followers: number;
  follows: number;
  minFollowers: number;
  minFollows: number;
}

/** The host's weekly show allowance (src/lib/weekly-show-limit.ts, issue
 *  #479/#517): how many of their plan's shows-per-week they've used. Null
 *  `limit` is unlimited. */
export interface WeeklyShowUsageInfo {
  limit: number | null;
  used: number;
  resetsAt: string | null;
}

/**
 * GET /api/me's body: PublicUser plus the listener's following-feed link
 * and episode list, for the Android/iOS podcatcher-import flow. The feed
 * token itself stays off PublicUser; only this route's body carries it.
 */
export interface MeResponse extends PublicUser {
  followingFeedUrl: string;
  episodes: FollowingFeedEpisode[];
  hostEligibility: HostEligibility;
  /** Scheduling a show and restricting who can join need a paid plan, any
   *  tier (src/lib/paid-features.ts). The mobile create screen needs this
   *  before a show exists, where GET /api/spaces/[id]'s hostPaidFeatures
   *  isn't available yet. */
  paidFeatures: boolean;
  /** Mobile has no server-rendered equivalent of /stations/new, so it reads
   *  the host's weekly show allowance here instead (issue #517). */
  weeklyShowUsage: WeeklyShowUsageInfo;
  /** This person's own avatar-ring mark (issue #585); see
   *  {@link PublicHost.planBadge}. Null for Pirate. */
  planBadge: PlanBadge | null;
  /** The viewer's resolved plan (src/lib/plans.ts#planFor), so the apps can
   *  name it without re-resolving (issue #914). */
  plan: 'free' | 'plus' | 'pro' | 'admin';
  /** PLAN_DISPLAY_NAMES[plan] (src/lib/plans.ts) — the display name stays
   *  server-owned, mirroring PlanOption's plan + displayName pair. */
  planName: string;
  /** Subscribe links for the viewer's following feed, one per podcatcher
   *  (src/lib/podcatchers.ts), so a new podcatcher reaches the apps without
   *  an app release (issue #914). */
  followingFeedLinks: PodcatcherLink[];
}

export interface PublicHost {
  did: string;
  handle: string;
  displayName: string | null;
  avatarUrl: string | null;
  /**
   * The paid-plan mark on this person's avatar ring (issue #585), or null
   * for Pirate and for anyone with no account. Display-only: it carries no
   * tier id, limits, gift or subscription detail, and an admin reads as
   * `producer` so no ring exposes the admin allowlist.
   *
   * Required on purpose, unlike `isSupporter` below. An optional field
   * drifts — `isSupporter` is hard-coded false for on-stage speakers in
   * `decoratePublicSpaces` — and a ring that comes and goes between the
   * home page and the room would read as a bug.
   */
  planBadge: PlanBadge | null;
  /** True once this host has received at least one verified Stripe tip. */
  isSupporter?: boolean;
  /** True for the reserved system account that owns an unclaimed hostless
   *  placeholder show (issue #265); any signed-in viewer can claim it. */
  isSystem?: boolean;
}

/** A finished show's recording, playable without joining the room. */
export interface PublicReplay {
  recordingId: string;
  /** Stable URL that redirects to a short-lived signed object URL. */
  audioUrl: string;
  contentType: string;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number | null;
  sizeBytes: number | null;
}

/**
 * One row of an ended show's recording list (issue #965): a replay plus
 * whether it is a published podcast episode. Recordings carry no title, so
 * the row's label is its `startedAt` date.
 */
export interface PublicRecordingEntry extends PublicReplay {
  /** True when this recording is a published podcast episode. */
  published: boolean;
}

export interface PublicSpace {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  isLive: boolean;
  /** "scheduled" | "active" | "live" | "ended" | "expired". */
  status: string;
  /** ISO string when the space is scheduled to go live, null otherwise. */
  scheduledAt: string | null;
  /** ISO string when the space should be considered expired, null otherwise. */
  expiresAt: string | null;
  /** Live occupancy/reaction metrics (drives popularity sorting). */
  listenerCount: number;
  speakerCount: number;
  reactionCount: number;
  /** Cumulative unique listeners who joined the open session, even if they've
   *  since left. Falls back to `listenerCount` when off air or undecorated. */
  tunedInCount: number;
  /** Lifetime totals rolled up from finished shows (see src/lib/metrics.ts). */
  likeCount: number;
  sessionCount: number;
  totalListeners: number;
  hostedSeconds: number;
  /** ISO string of the last time a show on this station ended, null if never. */
  lastLiveAt: string | null;
  /** Up to 3 category tags used to group shows into stations. */
  tags: string[];
  createdAt: string;
  updatedAt: string;
  host: PublicHost;
  /** The host plus up to 3 currently on-stage speakers, capped at 4 total.
   *  Off air (or no extra speakers), this is just the host. Drives the
   *  per-show opengraph image (src/app/show/[id]/opengraph-image.tsx). */
  onStageHosts: PublicHost[];
  shareableUrl: string;
  /** Latest playable recording when the show is off air; null otherwise. */
  replay: PublicReplay | null;
  /** Every playable recording of this show, newest first (issue #965).
   *  Attached by decoratePublicSpaces when asked for (the show view); the
   *  ended/expired page lists it instead of offering a join. */
  recordings?: PublicRecordingEntry[];
  /** True when the viewer asked to be notified when this show goes on air. */
  reminded: boolean;
  /** Pre-show music mood id (src/lib/music.ts), null for silence. */
  musicMood?: string | null;
  /** True while music sits on stage; false once removed while on air. Ignored off air. */
  musicOnStage?: boolean;
  /** True once the host has turned this show into its own podcast feed. */
  podcastFeedEnabled: boolean;
  /** This show's own feed URL, scoped to just its published recordings; null when disabled. */
  podcastFeedUrl: string | null;
  /** True once the host opted in to also saving this show's recordings to
   *  their own PDS as a blob (issue #923). Optional so partial fixtures stay
   *  valid; `toPublicSpace` always populates it. */
  saveToPds?: boolean;
  // Podcast-customisation fields (issue #857). toPublicSpace always populates
  // these, but they're optional so partial fixtures (tests, minimal views)
  // remain valid; the one consumer (HostedShowCard) treats them as possibly
  // absent.
  /** Resolved feed <title>: the host's override, else the derived "<show> — <host> on Rabble Radio". */
  podcastTitle?: string;
  /** Resolved feed <description>: the host's override, else the show's, else a derived blurb. */
  podcastDescription?: string;
  /** Absolute URL of the cover art: the uploaded art, else the generated cover. */
  podcastArtUrl?: string;
  /** True when the host has uploaded custom cover art (vs. the generated cover). */
  podcastHasCustomArt?: boolean;
  /** The show's podcast landing page; null exactly when the feed is off. */
  podcastPageUrl?: string | null;
  /** True once Stripe is configured (STRIPE_SECRET_KEY set); gates the Tip button. */
  tipsEnabled: boolean;
  /** Signed-in viewers: the host is someone they follow on Bluesky. */
  hostFollowed?: boolean;
  /** True when the viewer asked to be notified whenever this host goes on air, any show. */
  hostSubscribed?: boolean;
  /** True when this show has a name of its own, not the host's default-titled show. */
  isNamedShow: boolean;
  /** True when the viewer asked to be notified whenever this exact show goes on air. */
  showFollowed?: boolean;
  /** Signed-in viewers: people they follow who are in the room right now. */
  followedInRoom?: PublicHost[];
  /** Who may join (issue #331): "public" (default), "followers", "following" or "invited". */
  audience?: string;
  /** Accepted co-hosts (issue #682), public. The owner is not listed here
   *  (they are `host`); only accepted co-hosts appear. */
  coHosts?: PublicHost[];
  /** Host-only (issue #682): every co-host invite with its status, so the
   *  owner can manage pending/declined invites. Omitted for non-hosts. */
  coHostInvites?: CoHostInviteEntry[];
  /** Host-only: the named allowlist for an "invited" show. */
  inviteDids?: ShowInviteEntry[];
  /** Host-only: the host has a paid plan, so restricting who can join is unlocked (src/lib/paid-features.ts). */
  hostPaidFeatures?: boolean;
  /** Host-only: whether the host's plan records shows into replays (src/lib/plans.ts#PlanLimits.canRecord). */
  hostCanRecord?: boolean;
  /** Host-only: the Plus/Pro plans' current display names (src/lib/plans.ts#PLAN_DISPLAY_NAMES), for the "wasn't recorded" upgrade hint. */
  hostUpgradePlanNames?: { plus: string; pro: string };
  /** Distinct identities who ever reached speaker/host, cumulative for the life of the show, including the host. Attached by decoratePublicSpaces. */
  hostsCount?: number;
  /** Distinct identities other than the host who were ever in the room, cumulative for the life of the show. Attached by decoratePublicSpaces. */
  audienceCount?: number;
  /** Running count of share taps (Share on Bluesky or Copy link), cumulative for the life of the show, never reset. */
  shareCount?: number;
}

/** One entry in an "invited"-audience show's allowlist (issue #331). */
export interface ShowInviteEntry {
  did: string;
  handle: string | null;
}

/** One plan's display name, price and limits — GET /api/subscriptions/status's
 *  `plans`, so the limits table lives only on the server (issue #483's iOS
 *  Plans screen has no server-rendered page of its own, unlike /plans on
 *  the web). Mirrors src/lib/plans.ts#PlanLimits plus the display name and
 *  price those limits don't carry. */
export interface PlanInfo {
  displayName: string;
  priceCents: number;
  maxListeners: number | null;
  maxStageSize: number | null;
  maxShowMinutes: number | null;
  maxShowsPerWeek: number | null;
  maxListenSecondsPerWeek: number | null;
  canRecord: boolean;
  hasPodcastFeed: boolean;
  /** The App Store Connect product id this plan's auto-renewable
   *  subscription is configured as (src/lib/app-store.ts#appStoreProductIdForPlan);
   *  null for Free, and for Plus/Pro until the owner sets it
   *  (issue #483) — the iOS app needs the actual id to call StoreKit 2's
   *  `Product.products(for:)`, so the server is this value's one source of
   *  truth rather than a copy hardcoded into the app. */
  appStoreProductId: string | null;
}

/** A plan's enforced numbers (src/lib/plans.ts#PlanLimits), carried over the
 *  wire so the mobile Plans screen never hard-codes one (issue #484). */
export interface PlanLimitsInfo {
  maxListeners: number | null;
  maxStageSize: number | null;
  maxShowMinutes: number | null;
  maxShowsPerWeek: number | null;
  maxListenSecondsPerWeek: number | null;
  canRecord: boolean;
  hasPodcastFeed: boolean;
}

/** The signed-in viewer's resolved plan (src/lib/plans.ts#resolvePlan) plus,
 *  for an active subscription, which store granted it — so a subscriber
 *  from Stripe or Play sees where to manage it instead of a second
 *  purchase (issue #483). Null `provider` for a gift or Free. */
export interface CurrentSubscriptionInfo {
  plan: 'free' | 'plus' | 'pro' | 'admin';
  source: 'subscription' | 'gift' | 'free';
  provider: string | null;
}

/** GET /api/subscriptions/status's body (issue #483): the Plus/Pro iOS
 *  Plans screen's only source for plan limits and the viewer's current
 *  plan — there is no server-rendered page on mobile to read them from the
 *  way /plans does on the web. */
export interface SubscriptionStatusResponse {
  plans: { free: PlanInfo; plus: PlanInfo; pro: PlanInfo };
  /** Null when signed out. */
  current: CurrentSubscriptionInfo | null;
  /** Whether the App Store product ids are configured yet
   *  (src/lib/app-store.ts#appStoreProductsConfigured) — the Plans screen
   *  hides Subscribe until true, like Stripe's subscriptionsEnabled on the
   *  web. */
  appStoreEnabled: boolean;
}

/** One co-host invite as seen by the show's owner (issue #682). */
export interface CoHostInviteEntry {
  did: string;
  handle: string | null;
  /** "pending" | "accepted" | "declined". */
  status: string;
}

/** One row of GET /api/subscriptions/plans's comparison table. */
export interface PlanOption {
  plan: 'free' | 'plus' | 'pro';
  displayName: string;
  priceCents: number;
  limits: PlanLimitsInfo;
}

/**
 * GET /api/subscriptions/plans's body: the Free/Plus/Pro comparison table
 * and the viewer's own plan, for the mobile apps' Plans screen (web reads
 * the same data server-side, src/app/plans/page.tsx). `current` is null
 * when signed out. `provider` is which store an active subscription came
 * from ("stripe"/"play"/"app_store"), so a subscriber who bought elsewhere
 * is shown their plan instead of a second purchase button (issue #484).
 */
export interface PlansResponse {
  plans: PlanOption[];
  current: { plan: 'free' | 'plus' | 'pro' | 'admin'; source: 'subscription' | 'gift' | 'free'; provider: string | null } | null;
  stripeCustomerId: string | null;
  play: {
    /** Both GOOGLE_PLAY_PRODUCT_PLUS/_PRO are configured (owner setup). */
    enabled: boolean;
    /** This viewer's obfuscated Play account id, to send as `obfuscatedAccountId`; null when signed out. */
    accountId: string | null;
    productIds: { plus: string | null; pro: string | null };
  };
}
