// tests/app/admin-mentions-page.test.tsx

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const { mockGetCurrentUser, mockListMentions, mockIsAdmin, mockNotFound } = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockListMentions: vi.fn(),
  mockIsAdmin: vi.fn(),
  mockNotFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/feedback', () => ({ isFeedbackAdmin: mockIsAdmin }));
vi.mock('@/lib/bluesky-mentions', () => ({ listMentions: mockListMentions }));
vi.mock('next/navigation', () => ({ notFound: mockNotFound }));
vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => <header data-testid="site-header" /> }));

import AdminMentionsPage from '@/app/admin/mentions/page';

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:admin', handle: 'admin.test' });
});

describe('/admin/mentions', () => {
  it('404s for non-admins', async () => {
    mockIsAdmin.mockReturnValue(false);
    await expect(AdminMentionsPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mockListMentions).not.toHaveBeenCalled();
  });

  it('renders mentions with author, reason, text and a link to the post', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListMentions.mockResolvedValue([
      {
        id: 'm1',
        uri: 'at://did:plc:alice/app.bsky.feed.post/abc',
        authorDid: 'did:plc:alice',
        authorHandle: 'alice.bsky.social',
        reason: 'mention',
        text: 'hey @rabble.radio nice show',
        indexedAt: new Date('2026-11-06T20:00:00Z'),
        postUrl: 'https://bsky.app/profile/did%3Aplc%3Aalice/post/abc',
      },
    ]);
    render(await AdminMentionsPage());
    expect(screen.getByTestId('mention-list')).toBeTruthy();
    expect(screen.getByText('@alice.bsky.social')).toBeTruthy();
    expect(screen.getByText('mention')).toBeTruthy();
    expect(screen.getByTestId('mention-text').textContent).toBe('hey @rabble.radio nice show');
    expect(screen.getByTestId('mention-view-post').getAttribute('href')).toBe(
      'https://bsky.app/profile/did%3Aplc%3Aalice/post/abc'
    );
  });

  it('renders a link row with no text', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListMentions.mockResolvedValue([
      {
        id: 'm2',
        uri: 'at://did:plc:carol/app.bsky.feed.post/xyz',
        authorDid: 'did:plc:carol',
        authorHandle: 'carol.bsky.social',
        reason: 'link',
        text: null,
        indexedAt: new Date('2026-11-07T20:00:00Z'),
        postUrl: 'https://bsky.app/profile/did%3Aplc%3Acarol/post/xyz',
      },
    ]);
    render(await AdminMentionsPage());
    expect(screen.getByText('link')).toBeTruthy();
    expect(screen.queryByTestId('mention-text')).toBeNull();
  });

  it('shows an empty state', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListMentions.mockResolvedValue([]);
    render(await AdminMentionsPage());
    expect(screen.getByTestId('mention-empty')).toBeTruthy();
  });
});
