// tests/app/robots.test.ts
//
// /robots.txt: crawlable by default, auth-gated and machine-only routes
// disallowed, pointing at the sitemap (issue #502).

import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/spaces', () => ({
  canonicalizeOrigin: (origin?: string | null) => origin ?? 'https://rabble.rodeo',
  defaultPublicOrigin: () => 'https://rabble.rodeo',
}));

import robots from '@/app/robots';

describe('robots', () => {
  it('allows the site and disallows auth-gated and machine-only routes', () => {
    const result = robots();
    expect(result.rules).toEqual({
      userAgent: '*',
      allow: '/',
      disallow: ['/api/', '/admin', '/login', '/logout', '/me', '/stations/new'],
    });
  });

  it('points at the sitemap on the canonical origin', () => {
    const result = robots();
    expect(result.sitemap).toBe('https://rabble.rodeo/sitemap.xml');
  });
});
