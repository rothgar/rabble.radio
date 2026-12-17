// src/app/api/me/route.ts
//
// GET /api/me
// Returns the authenticated user from the session + Prisma. 401 if no
// session, or if the session's DID is now banned (src/lib/admin.ts) — reads
// the User row itself rather than going through getCurrentUser
// (src/lib/session.ts) since it already needs the full row.
//
// Also carries the listener's "shows I follow" following-feed link and
// episode list (issue #268: neither mobile app has an RSS reader, so they
// play replays from this JSON instead of parsing the feed's XML). The feed
// token (src/lib/feed-token.ts) stays off the shared PublicUser type; only
// this route's body exposes it, as `followingFeedUrl`.
//
// `paidFeatures` (src/lib/paid-features.ts) tells the mobile create screen
// whether scheduling and restricted audiences unlock, before any show
// exists to carry GET /api/spaces/[id]'s host-only `hostPaidFeatures`.
//
// `weeklyShowUsage` (src/lib/weekly-show-limit.ts, issue #517) is the same
// allowance /stations/new reads on the web, for the Android/iOS home and
// show screens, which have no server-rendered page of their own to read it
// from.

import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { getSession, renewSessionIfStale } from '@/lib/session';
import { isAdmin, isModerator } from '@/lib/admin';
import { getOrCreateFollowingFeedToken } from '@/lib/feed-token';
import { getAllFollowedHostDids } from '@/lib/host-follows';
import { getPublishedEpisodesForFollowedHosts } from '@/lib/recording';
import { toPublicReplay } from '@/lib/space-extras';
import { defaultPublicOrigin } from '@/lib/spaces';
import { checkHostEligibility, MIN_FOLLOWERS, MIN_FOLLOWS } from '@/lib/host-eligibility';
import { canUsePaidFeatures } from '@/lib/paid-features';
import { weeklyShowUsage } from '@/lib/weekly-show-limit';
import { isLocale, negotiateLocale } from '@/lib/locale';
import { observeUserLocale } from '@/lib/users';
import { PLAN_DISPLAY_NAMES, badgeForPlan, planFor } from '@/lib/plans';
import { podcatcherLinks } from '@/lib/podcatchers';
import type { FollowingFeedEpisode, MeResponse } from '@/types';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: NextRequest): Promise<NextResponse<MeResponse | { error: string }>> {
  const session = await getSession();
  const did = session.bluesky?.did;
  if (!did) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }

  const user = await prisma.user.findUnique({ where: { did } });
  if (!user) {
    return NextResponse.json({ error: 'user_not_found' }, { status: 404 });
  }
  if (user.bannedAt) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  }
  // Rolling session: an active user is never signed out mid-use (and the QA
  // account's stored cookie renews itself through this call).
  await renewSessionIfStale();

  // The Android/iOS apps' own, frequently-polled way of keeping their
  // stored locale (issue #500) current: every call carries the device's
  // current Accept-Language, so a person's language change on their phone
  // reaches us even with no explicit "set my locale" call. Best-effort and
  // never blocks the response; a header this doesn't recognize, or a
  // locale a person (the web switcher, or #587's apps) already chose
  // deliberately, leaves the stored value alone (issue #562).
  const negotiated = negotiateLocale(request.headers.get('accept-language'));
  if (negotiated && negotiated !== user.locale && !user.localeSetAt) {
    await observeUserLocale(did, negotiated).catch(() => undefined);
  }

  const [followingFeedToken, hostDids, eligibility, paidFeatures, showUsage, resolvedPlan] = await Promise.all([
    getOrCreateFollowingFeedToken(did),
    getAllFollowedHostDids(did),
    // Display only: a lookup failure here shows the create flow rather than
    // a false "ineligible" (the actual create/go-live routes re-check and
    // fail closed/open on their own terms).
    checkHostEligibility(user, { failOpen: true }),
    // Same fail-closed-to-locked tolerance as GET /api/spaces/[id]'s
    // hostPaidFeatures: a lookup failure shows the free, locked UI, never a
    // false unlock.
    canUsePaidFeatures(user).catch(() => false),
    // Display only, same as /stations/new on the web: a lookup failure
    // shows nothing rather than a false "at the limit" (POST .../live
    // re-checks and fails closed on its own terms).
    weeklyShowUsage(user.did).catch(() => ({ limit: null, used: 0, resetsAt: null })),
    // Display only (issues #585, #914): one resolution feeds both the avatar
    // ring and the named plan; a lookup failure drops the ring and names the
    // baseline plan for one call, never blocks the response.
    planFor(did).catch(() => null),
  ]);
  // The following-feed episodes are scoped to the listener's own language
  // (issue #1004), matching the /podcast/following feed they mirror.
  const locale = isLocale(user.locale) ? user.locale : undefined;
  const publishedEpisodes = await getPublishedEpisodesForFollowedHosts(hostDids, locale);
  const episodes: FollowingFeedEpisode[] = publishedEpisodes.map((e) => ({
    replay: toPublicReplay(e.recording),
    showId: e.space.id,
    showTitle: e.space.title,
  }));

  const origin = defaultPublicOrigin();
  const followingFeedUrl = `${origin}/podcast/following/${encodeURIComponent(followingFeedToken)}/feed.xml`;
  const body: MeResponse = {
    id: user.id,
    did: user.did,
    handle: user.handle,
    displayName: user.displayName,
    avatarUrl: user.avatarUrl,
    isAdmin: isAdmin(user),
    isModerator: isModerator(user),
    followingFeedUrl,
    episodes,
    hostEligibility: {
      eligible: eligibility.eligible,
      followers: eligibility.followers,
      follows: eligibility.follows,
      minFollowers: MIN_FOLLOWERS,
      minFollows: MIN_FOLLOWS,
    },
    paidFeatures,
    weeklyShowUsage: showUsage,
    planBadge: resolvedPlan ? badgeForPlan(resolvedPlan.plan) : null,
    plan: resolvedPlan?.plan ?? 'free',
    planName: PLAN_DISPLAY_NAMES[resolvedPlan?.plan ?? 'free'],
    followingFeedLinks: podcatcherLinks(followingFeedUrl),
  };
  return NextResponse.json(body, { status: 200 });
}
