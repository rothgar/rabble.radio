// src/app/robots.ts
//
// Next.js's MetadataRoute.Robots convention: served at /robots.txt (issue
// #502). Everything public is crawlable; disallows mirror the auth-gated
// and machine-only routes (API handlers, admin, sign-in/out, the
// account/create-show pages that just redirect a signed-out crawler to
// /login).

import type { MetadataRoute } from 'next';
import { canonicalizeOrigin, defaultPublicOrigin } from '@/lib/spaces';

export default function robots(): MetadataRoute.Robots {
  const origin = canonicalizeOrigin(defaultPublicOrigin());
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/admin', '/login', '/logout', '/me', '/stations/new'],
    },
    sitemap: `${origin}/sitemap.xml`,
  };
}
