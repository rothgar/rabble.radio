// tests/components/site-header-server.test.tsx
//
// SiteHeaderServer seeds SiteHeader's initial auth state from the session
// cookie (#359). This covers the mapping only; SiteHeader's own rendering
// is covered by tests/components/site-header.test.tsx.

import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockGetCurrentUser = vi.fn();
const mockIsAdmin = vi.fn();
const mockIsModerator = vi.fn();

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/admin', () => ({ isAdmin: mockIsAdmin, isModerator: mockIsModerator }));

beforeEach(() => {
  mockGetCurrentUser.mockReset();
  mockIsAdmin.mockReset();
  mockIsModerator.mockReset();
  mockIsAdmin.mockReturnValue(false);
  mockIsModerator.mockReturnValue(false);
});

describe('SiteHeader (server)', () => {
  it('seeds a signed-in user from getCurrentUser', async () => {
    mockGetCurrentUser.mockResolvedValue({
      did: 'did:h',
      handle: 'host.test',
      displayName: 'Host',
    });
    const { SiteHeader } = await import('@/components/SiteHeaderServer');

    const el = (await SiteHeader()) as ReactElement<{ initialMe: unknown }>;

    expect(el.props.initialMe).toEqual({
      did: 'did:h',
      handle: 'host.test',
      displayName: 'Host',
      avatarUrl: null,
      isAdmin: false,
      isModerator: false,
    });
  });

  it('seeds isAdmin true for a DID in ADMIN_DIDS', async () => {
    mockGetCurrentUser.mockResolvedValue({
      did: 'did:admin',
      handle: 'admin.test',
      displayName: null,
    });
    mockIsAdmin.mockReturnValue(true);
    const { SiteHeader } = await import('@/components/SiteHeaderServer');

    const el = (await SiteHeader()) as ReactElement<{ initialMe: { isAdmin: boolean } }>;

    expect(el.props.initialMe.isAdmin).toBe(true);
  });

  it('seeds isModerator true for a DID in MODERATOR_DIDS (issue #459)', async () => {
    mockGetCurrentUser.mockResolvedValue({
      did: 'did:mod',
      handle: 'mod.test',
      displayName: null,
    });
    mockIsModerator.mockReturnValue(true);
    const { SiteHeader } = await import('@/components/SiteHeaderServer');

    const el = (await SiteHeader()) as ReactElement<{ initialMe: { isModerator: boolean } }>;

    expect(el.props.initialMe.isModerator).toBe(true);
  });

  it('seeds a confirmed anonymous visitor as null, not undefined', async () => {
    mockGetCurrentUser.mockResolvedValue(null);
    const { SiteHeader } = await import('@/components/SiteHeaderServer');

    const el = (await SiteHeader()) as ReactElement<{ initialMe: unknown }>;

    expect(el.props.initialMe).toBeNull();
  });

  it('degrades to unseeded rather than throwing when the session lookup fails', async () => {
    mockGetCurrentUser.mockRejectedValue(new Error('D1 unavailable'));
    const { SiteHeader } = await import('@/components/SiteHeaderServer');

    const el = (await SiteHeader()) as ReactElement<{ initialMe: unknown }>;

    expect(el.props.initialMe).toBeNull();
  });
});
