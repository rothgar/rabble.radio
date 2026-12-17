// src/app/api/search/route.ts
//
// GET /api/search?q=<text>  -> spaces whose title, description, host handle/
// display name or tags match the query, using the same visibility rules as
// GET /api/spaces, plus the home page's own blocked-host rule (an off-air
// show from a blocked host is excluded; a live one isn't). No auth required;
// the viewer is inferred from the session cookie when present, same as the
// spaces list.

import { NextResponse, type NextRequest } from 'next/server';
import { originFromRequest, searchSpaces, toPublicSpace } from '@/lib/spaces';
import { getCurrentUser } from '@/lib/session';
import { decoratePublicSpaces } from '@/lib/space-extras';
import { getBlockedDids } from '@/lib/blocks';
import { jsonError } from '@/lib/api';
import { LOCALE_COOKIE, viewerLocale } from '@/lib/locale';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/** Longer than any real search phrase; guards against pathological input. */
const MAX_QUERY_LENGTH = 200;

export async function GET(request: NextRequest): Promise<NextResponse> {
  const query = (request.nextUrl.searchParams.get('q') ?? '').trim();
  if (!query) {
    return NextResponse.json({ query: '', spaces: [] }, { status: 200 });
  }
  if (query.length > MAX_QUERY_LENGTH) {
    return jsonError(
      400,
      'validation_error',
      `Query must be ${MAX_QUERY_LENGTH} characters or fewer.`
    );
  }

  const user = await getCurrentUser();
  const blockedDids = await getBlockedDids(user?.did ?? null);
  // Results are scoped to the viewer's language (issue #1004): an explicit
  // `?locale=`, else the cookie, then Accept-Language.
  const locale = viewerLocale(
    request.nextUrl.searchParams.get('locale'),
    request.cookies.get(LOCALE_COOKIE)?.value,
    request.headers.get('accept-language')
  );
  const rows = await searchSpaces(query, user?.did ?? null, { blockedDids, locale });
  const origin = originFromRequest(request);
  const decorated = await decoratePublicSpaces(
    rows.map((s) => toPublicSpace(s, origin)),
    user?.did ?? null
  );
  return NextResponse.json({ query, spaces: decorated }, { status: 200 });
}
