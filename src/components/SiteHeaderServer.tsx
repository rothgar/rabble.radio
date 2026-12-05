// src/components/SiteHeaderServer.tsx
//
// Seeds SiteHeader's signed-in state from the same session cookie the rest
// of the page renders from (src/lib/session.ts), so first paint never shows
// "Sign in" to a visitor the page itself already knows is signed in (#359).
// `/api/me` still runs client-side to refine it (SiteHeader.tsx).
//
// Only used by pages that are themselves Server Components. The one page
// that renders SiteHeader from a client component
// (src/app/show/[id]/page.tsx, kept that way to avoid bundling Prisma into
// it) imports the unseeded SiteHeader directly instead.

import type { ReactElement } from 'react';
import { getCurrentUser } from '@/lib/session';
import { isAdmin, isModerator } from '@/lib/admin';
import { SiteHeader as SiteHeaderClient } from '@/components/SiteHeader';

export async function SiteHeader(): Promise<ReactElement> {
  // A page that previously rendered no matter what (about, downloads,
  // privacy: see the REVIEW.md note on this file) now depends on this
  // succeeding. Degrade to the unseeded client fetch rather than 500 the
  // whole page over a session/DB hiccup, same as
  // src/app/api/feedback/route.ts and src/app/api/crashes/route.ts do.
  const user = await getCurrentUser().catch(() => null);
  return (
    <SiteHeaderClient
      initialMe={
        user
          ? {
              did: user.did,
              handle: user.handle,
              displayName: user.displayName,
              avatarUrl: null,
              isAdmin: isAdmin(user),
              isModerator: isModerator(user),
            }
          : null
      }
    />
  );
}

export default SiteHeader;
