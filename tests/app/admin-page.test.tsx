// tests/app/admin-page.test.tsx

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';

const {
  mockGetCurrentUser,
  mockGetPlatformOverview,
  mockGetPlatformActivity,
  mockListUsersForAdmin,
  mockGetHostingLeaderboard,
  mockGetListeningLeaderboard,
  mockGetPlatformStatsTotals,
  mockGetUserStatsForAdmin,
  mockGetLocaleStats,
  mockIsAdmin,
  mockIsFeedbackAdmin,
  mockIsReportAdmin,
  mockNotFound,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockGetPlatformOverview: vi.fn(),
  mockGetPlatformActivity: vi.fn(),
  mockListUsersForAdmin: vi.fn(),
  mockGetHostingLeaderboard: vi.fn(),
  mockGetListeningLeaderboard: vi.fn(),
  mockGetPlatformStatsTotals: vi.fn(),
  mockGetUserStatsForAdmin: vi.fn(),
  mockGetLocaleStats: vi.fn(),
  mockIsAdmin: vi.fn(),
  mockIsFeedbackAdmin: vi.fn(),
  mockIsReportAdmin: vi.fn(),
  mockNotFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/admin', () => ({
  getPlatformOverview: mockGetPlatformOverview,
  getPlatformActivity: mockGetPlatformActivity,
  listUsersForAdmin: mockListUsersForAdmin,
  getHostingLeaderboard: mockGetHostingLeaderboard,
  getListeningLeaderboard: mockGetListeningLeaderboard,
  getPlatformStatsTotals: mockGetPlatformStatsTotals,
  getUserStatsForAdmin: mockGetUserStatsForAdmin,
  getLocaleStats: mockGetLocaleStats,
  isAdmin: mockIsAdmin,
  STATS_WINDOWS: ['7d', '30d', 'all'],
}));
vi.mock('@/lib/feedback', () => ({ isFeedbackAdmin: mockIsFeedbackAdmin }));
vi.mock('@/lib/reports', () => ({ isReportAdmin: mockIsReportAdmin }));
vi.mock('next/navigation', () => ({ notFound: mockNotFound }));
vi.mock('@/lib/plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/plans')>()),
  subscriptionPlanFor: vi.fn(async () => null),
}));
vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => <header data-testid="site-header" /> }));
vi.mock('@/components/AdminUserActions', () => ({
  AdminUserActions: ({ did }: { did: string }) => <div data-testid={`admin-actions-${did}`} />,
}));

import AdminPage from '@/app/admin/page';

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:admin', handle: 'admin.test' });
  mockIsFeedbackAdmin.mockReturnValue(true);
  mockIsReportAdmin.mockReturnValue(true);
  mockGetPlatformOverview.mockResolvedValue({
    totalUsers: 5,
    bannedUsers: 1,
    totalShows: 9,
    liveNow: 2,
    totalSessions: 20,
    buildId: 'abc1234',
  });
  mockGetPlatformActivity.mockResolvedValue({
    signUps: { current: 5, previous: 3 },
    showsHosted: { current: 4, previous: 2 },
    hoursHosted: { current: 6.5, previous: 3 },
    listenerJoins: { current: 20, previous: 15 },
    distinctListeners: { current: 8, previous: 5 },
    peakConcurrentListeners: { current: 10, previous: 6 },
    reactions: { current: 30, previous: 25 },
    likes: { current: 9, previous: 4 },
    weeklySeries: Array.from({ length: 12 }, (_, i) => ({
      weekStart: `2026-${String(9 + Math.floor(i / 4)).padStart(2, '0')}-${String((i % 4) * 7 + 1).padStart(2, '0')}`,
      signUps: i,
      showsHosted: i,
      listenerJoins: i,
    })),
  });
  mockGetHostingLeaderboard.mockResolvedValue([]);
  mockGetListeningLeaderboard.mockResolvedValue([]);
  mockGetPlatformStatsTotals.mockResolvedValue({
    hoursHosted: 0,
    signedInListeningHours: 0,
    anonymousListeningHours: 0,
    hasParticipationData: false,
  });
  mockGetUserStatsForAdmin.mockResolvedValue(new Map());
  mockGetLocaleStats.mockResolvedValue([]);
});

describe('/admin', () => {
  it('404s for non-admins', async () => {
    mockIsAdmin.mockReturnValue(false);
    await expect(AdminPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mockListUsersForAdmin).not.toHaveBeenCalled();
    expect(mockGetPlatformActivity).not.toHaveBeenCalled();
  });

  it('renders the overview counts and the build id', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage());
    expect(screen.getByText(/abc1234/)).toBeTruthy();
    expect(screen.getByTestId('admin-stat-users').textContent).toContain('5');
    expect(screen.getByTestId('admin-stat-banned').textContent).toContain('1');
    expect(screen.getByTestId('admin-stat-live-now').textContent).toContain('2');
  });

  it('renders the activity tiles with their trailing-week trend and the weekly table', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage());
    expect(screen.getByTestId('admin-stat-new-sign-ups').textContent).toContain('5');
    expect(screen.getByTestId('admin-stat-new-sign-ups').textContent).toContain('3');
    expect(screen.getByTestId('admin-stat-peak-concurrent-listeners').textContent).toContain('10');
    expect(screen.getByTestId('admin-stat-signed-in-listeners').textContent).toContain('8');
    const table = screen.getByTestId('admin-activity-weekly');
    expect(table.textContent).toContain('2026-09-01');
  });

  it('renders per-locale user counts and listening hours (issue #500)', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    mockGetLocaleStats.mockResolvedValue([
      { locale: 'en', users: 8, hoursListened: 12.5 },
      { locale: 'ja', users: 3, hoursListened: 4 },
    ]);
    render(await AdminPage());
    const table = screen.getByTestId('admin-locale-stats');
    expect(within(table).getByTestId('admin-locale-stats-row-en').textContent).toContain('8');
    expect(within(table).getByTestId('admin-locale-stats-row-ja').textContent).toContain('3');
  });

  it('renders users with their ban state, stats and actions', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([
      {
        did: 'did:plc:a',
        handle: 'alice.test',
        displayName: 'Alice',
        createdAt: new Date('2026-11-01T00:00:00Z'),
        bannedAt: new Date('2026-11-18T00:00:00Z'),
        banReason: 'spam',
      },
    ]);
    mockGetUserStatsForAdmin.mockResolvedValue(
      new Map([
        [
          'did:plc:a',
          {
            hoursHosted: 3,
            hoursGuested: 1,
            hoursListened: 5,
            showsHosted: 2,
            lastActiveAt: new Date('2026-11-20T00:00:00Z'),
          },
        ],
      ])
    );
    render(await AdminPage());

    // Mobile stacked list (scoped: the desktop table repeats the same data).
    const list = within(screen.getByTestId('admin-users-list'));
    expect(list.getByTestId('admin-user-did:plc:a')).toBeTruthy();
    expect(list.getByText('@alice.test')).toBeTruthy();
    expect(list.getByText('banned')).toBeTruthy();
    expect(list.getByText(/reason: spam/)).toBeTruthy();
    expect(list.getByTestId('admin-actions-did:plc:a')).toBeTruthy();
    expect(list.getByText('Hosted')).toBeTruthy();
    expect(list.getByText('3h')).toBeTruthy();

    // Desktop table carries the same stats.
    const table = within(screen.getByTestId('admin-users-table'));
    expect(table.getByTestId('admin-user-row-did:plc:a').textContent).toContain('5h');
  });

  it('shows an empty state', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage());
    expect(screen.getByTestId('admin-users-empty')).toBeTruthy();
  });

  it('renders the hosting and listening leaderboards for the default window', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    mockGetHostingLeaderboard.mockResolvedValue([
      { did: 'did:plc:a', handle: 'alice.test', displayName: 'Alice', avatarUrl: null, bannedAt: null, hours: 4, shows: 2 },
    ]);
    mockGetListeningLeaderboard.mockResolvedValue([
      { did: 'did:plc:b', handle: 'bob.test', displayName: null, avatarUrl: null, bannedAt: null, hours: 1.5, shows: 3 },
    ]);
    mockGetPlatformStatsTotals.mockResolvedValue({
      hoursHosted: 10,
      signedInListeningHours: 6,
      anonymousListeningHours: 2,
      hasParticipationData: true,
    });

    render(await AdminPage());

    expect(screen.getByTestId('admin-leaderboard-hosting').textContent).toContain('Alice');
    expect(screen.getByTestId('admin-leaderboard-listening').textContent).toContain('@bob.test');
    expect(screen.getByTestId('admin-stats-totals').textContent).toContain('10h');
  });

  it('shows an explanatory empty state when there is no participation data at all', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage());
    expect(screen.getByTestId('admin-stats-empty')).toBeTruthy();
    expect(screen.queryByTestId('admin-stats-totals')).toBeNull();
  });

  it('links to the Feedback and Reports pages near the top', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage());
    expect(screen.getByTestId('admin-nav-feedback').getAttribute('href')).toBe('/admin/feedback');
    expect(screen.getByTestId('admin-nav-reports').getAttribute('href')).toBe('/admin/reports');
  });

  it('hides the Feedback link for a platform admin who is not a feedback admin', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockIsFeedbackAdmin.mockReturnValue(false);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage());
    expect(screen.queryByTestId('admin-nav-feedback')).toBeNull();
    expect(screen.getByTestId('admin-nav-reports')).toBeTruthy();
  });

  it('hides the Reports link for a platform admin who is not a report admin', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockIsReportAdmin.mockReturnValue(false);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage());
    expect(screen.queryByTestId('admin-nav-reports')).toBeNull();
    expect(screen.getByTestId('admin-nav-feedback')).toBeTruthy();
  });

  it('renders no admin-nav at all when neither sub-allowlist includes this admin', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockIsFeedbackAdmin.mockReturnValue(false);
    mockIsReportAdmin.mockReturnValue(false);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage());
    expect(screen.queryByTestId('admin-nav')).toBeNull();
  });
});
