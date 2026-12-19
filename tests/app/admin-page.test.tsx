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
  mockListModerationActions,
  mockIsAdmin,
  mockCanModerate,
  mockIsProtectedTarget,
  mockIsFeedbackAdmin,
  mockIsReportAdmin,
  mockEstimateMonthlyCosts,
  mockNotFound,
  mockAdminUsersTableProps,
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
  mockListModerationActions: vi.fn(),
  mockIsAdmin: vi.fn(),
  mockCanModerate: vi.fn(),
  mockIsProtectedTarget: vi.fn(),
  mockIsFeedbackAdmin: vi.fn(),
  mockIsReportAdmin: vi.fn(),
  mockEstimateMonthlyCosts: vi.fn(),
  mockNotFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
  mockAdminUsersTableProps: vi.fn(),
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
  listModerationActions: mockListModerationActions,
  isAdmin: mockIsAdmin,
  canModerate: mockCanModerate,
  isProtectedTarget: mockIsProtectedTarget,
  STATS_WINDOWS: ['7d', '30d', 'all'],
}));
vi.mock('@/lib/feedback', () => ({ isFeedbackAdmin: mockIsFeedbackAdmin }));
vi.mock('@/lib/reports', () => ({ isReportAdmin: mockIsReportAdmin }));
vi.mock('@/lib/cost-estimate', () => ({
  estimateMonthlyCosts: mockEstimateMonthlyCosts,
  LIVEKIT_PLANS: {
    ship: { label: 'Ship' },
    scale: { label: 'Scale' },
  },
}));
vi.mock('next/navigation', () => ({ notFound: mockNotFound }));
vi.mock('@/lib/plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/plans')>()),
  subscriptionPlanFor: vi.fn(async () => null),
}));
vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => <header data-testid="site-header" /> }));
vi.mock('@/components/AdminUserActions', () => ({
  AdminUserActions: ({ did }: { did: string }) => <div data-testid={`admin-actions-${did}`} />,
}));
// Records the exact props the server page hands the client boundary — what
// actually reaches the browser, as opposed to what the table chooses to
// display (the finding on #589 was a prop leak, not a rendering one).
vi.mock('@/components/AdminUsersTable', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/AdminUsersTable')>();
  return {
    ...actual,
    AdminUsersTable: (props: import('@/components/AdminUsersTable').AdminUsersTableProps) => {
      mockAdminUsersTableProps(props);
      return actual.AdminUsersTable(props);
    },
  };
});

import AdminPage from '@/app/admin/page';

function pageProps(
  q?: string,
  modAction?: string
): { searchParams: Promise<{ q?: string | string[]; modAction?: string | string[] }> } {
  return { searchParams: Promise.resolve({ q, modAction }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:admin', handle: 'admin.test' });
  mockIsFeedbackAdmin.mockReturnValue(true);
  mockIsReportAdmin.mockReturnValue(true);
  mockIsProtectedTarget.mockReturnValue(false);
  mockListModerationActions.mockResolvedValue([]);
  // Most tests below exercise the admin view: canModerate tracks isAdmin by
  // default so existing `mockIsAdmin.mockReturnValue(...)` calls still gate
  // the page the same way they did before moderators existed (issue #459).
  // The moderator-only tests override mockCanModerate directly.
  mockCanModerate.mockImplementation(() => mockIsAdmin());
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
  mockEstimateMonthlyCosts.mockResolvedValue({
    monthStart: '2026-12-01T00:00:00.000Z',
    monthEnd: '2027-01-01T00:00:00.000Z',
    elapsedFraction: 0.6,
    participantMinutes: 600,
    listenerHours: 10,
    recordingMinutes: 120,
    transcribedMinutes: 30,
    liveKit: {
      shipUsd: 50,
      scaleUsd: 500,
      cheapestPlan: 'ship',
      cheapestUsd: 50,
      projectedUsd: 83.33,
    },
    cloudflare: {
      requests: 3000,
      cpuMs: 45000,
      totalUsd: 5,
      projectedUsd: 8.33,
    },
    revenueUsd: 22.95,
    activeSubscriptions: { plus: 3, pro: 2 },
  });
});

describe('/admin', () => {
  it('404s for non-admins', async () => {
    mockIsAdmin.mockReturnValue(false);
    await expect(AdminPage(pageProps())).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mockListUsersForAdmin).not.toHaveBeenCalled();
    expect(mockGetPlatformActivity).not.toHaveBeenCalled();
  });

  it('renders the overview counts and the build id', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps()));
    expect(screen.getByText(/abc1234/)).toBeTruthy();
    expect(screen.getByTestId('admin-stat-users').textContent).toContain('5');
    expect(screen.getByTestId('admin-stat-banned').textContent).toContain('1');
    expect(screen.getByTestId('admin-stat-live-now').textContent).toContain('2');
  });

  it('renders the activity tiles with their trailing-week trend and the weekly table', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps()));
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
    render(await AdminPage(pageProps()));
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
    render(await AdminPage(pageProps()));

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
    render(await AdminPage(pageProps()));
    expect(screen.getByTestId('admin-users-empty')).toBeTruthy();
  });

  it('loads the default 100-row list with no query', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps()));
    expect(mockListUsersForAdmin).toHaveBeenCalledWith(100, undefined);
  });

  it('passes a trimmed query through to listUsersForAdmin with a raised limit, so a search is not quietly truncated at the default 100 (issue #556)', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([
      {
        did: 'did:plc:old',
        handle: 'oldtimer.test',
        displayName: null,
        createdAt: new Date('2020-01-01T00:00:00Z'),
        bannedAt: null,
        banReason: null,
      },
    ]);
    render(await AdminPage(pageProps('  oldtimer  ')));
    expect(mockListUsersForAdmin).toHaveBeenCalledWith(500, 'oldtimer');
    expect(screen.getByTestId('admin-users-search-summary').textContent).toContain('oldtimer');
    expect(screen.getAllByText('@oldtimer.test').length).toBeGreaterThan(0);
  });

  it('takes the first value when ?q is repeated, instead of throwing on an array (issue #556 review)', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    await expect(
      AdminPage({ searchParams: Promise.resolve({ q: ['alice', 'bob'] }) })
    ).resolves.toBeTruthy();
    expect(mockListUsersForAdmin).toHaveBeenCalledWith(500, 'alice');
  });

  it('shows a search-specific empty state when a query matches nothing', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps('nobody')));
    expect(screen.getByTestId('admin-users-empty').textContent).toContain('nobody');
  });

  it('offers to clear the search only when one is active', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps()));
    expect(screen.queryByTestId('admin-users-search-clear')).toBeNull();

    cleanup();
    render(await AdminPage(pageProps('alice')));
    expect(screen.getByTestId('admin-users-search-clear').getAttribute('href')).toBe('/admin');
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

    render(await AdminPage(pageProps()));

    expect(screen.getByTestId('admin-leaderboard-hosting').textContent).toContain('Alice');
    expect(screen.getByTestId('admin-leaderboard-listening').textContent).toContain('@bob.test');
    expect(screen.getByTestId('admin-stats-totals').textContent).toContain('10h');
  });

  it('shows an explanatory empty state when there is no participation data at all', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps()));
    expect(screen.getByTestId('admin-stats-empty')).toBeTruthy();
    expect(screen.queryByTestId('admin-stats-totals')).toBeNull();
  });

  it('shows the Costs card with the month-to-date figures, projection and disclaimer', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps()));
    const card = screen.getByTestId('admin-costs-card');
    expect(within(card).getByTestId('admin-costs-row-livekit').textContent).toContain('Ship');
    expect(within(card).getByTestId('admin-costs-row-livekit').textContent).toContain('$50.00');
    expect(within(card).getByTestId('admin-costs-row-cloudflare').textContent).toContain('$5.00');
    expect(within(card).getByTestId('admin-costs-row-revenue').textContent).toContain('$22.95');
    expect(within(card).getByTestId('admin-costs-row-listener-hours').textContent).toContain('10h');
    expect(within(card).getByTestId('admin-costs-disclaimer').textContent).toContain(
      "Estimates from Rabble's own activity"
    );
  });

  it('links to the Feedback, Reports, Mentions and Usage pages near the top', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps()));
    expect(screen.getByTestId('admin-nav-feedback').getAttribute('href')).toBe('/admin/feedback');
    expect(screen.getByTestId('admin-nav-reports').getAttribute('href')).toBe('/admin/reports');
    expect(screen.getByTestId('admin-nav-mentions').getAttribute('href')).toBe('/admin/mentions');
    expect(screen.getByTestId('admin-nav-usage').getAttribute('href')).toBe('/admin/usage');
  });

  it('hides the Feedback and Mentions links for a platform admin who is not a feedback admin', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockIsFeedbackAdmin.mockReturnValue(false);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps()));
    expect(screen.queryByTestId('admin-nav-feedback')).toBeNull();
    expect(screen.queryByTestId('admin-nav-mentions')).toBeNull();
    expect(screen.getByTestId('admin-nav-reports')).toBeTruthy();
  });

  it('still shows Reports to a platform admin who is not a report admin (issue #459: canModerate widens the gate)', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockIsReportAdmin.mockReturnValue(false);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps()));
    expect(screen.getByTestId('admin-nav-reports')).toBeTruthy();
    expect(screen.getByTestId('admin-nav-feedback')).toBeTruthy();
  });

  it('still shows Reports (but never Feedback or Mentions) when neither sub-allowlist includes this admin', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockIsFeedbackAdmin.mockReturnValue(false);
    mockIsReportAdmin.mockReturnValue(false);
    mockListUsersForAdmin.mockResolvedValue([]);
    render(await AdminPage(pageProps()));
    expect(screen.queryByTestId('admin-nav-feedback')).toBeNull();
    expect(screen.queryByTestId('admin-nav-mentions')).toBeNull();
    expect(screen.getByTestId('admin-nav-reports')).toBeTruthy();
  });

  describe('moderator view (issue #459)', () => {
    beforeEach(() => {
      mockIsAdmin.mockReturnValue(false);
      mockCanModerate.mockReturnValue(true);
      mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:mod', handle: 'mod.test' });
    });

    it('404s someone who is neither an admin nor a moderator', async () => {
      mockCanModerate.mockReturnValue(false);
      await expect(AdminPage(pageProps())).rejects.toThrow('NEXT_NOT_FOUND');
    });

    it('renders for a moderator', async () => {
      mockListUsersForAdmin.mockResolvedValue([]);
      await expect(AdminPage(pageProps())).resolves.toBeTruthy();
    });

    it('fetches the user list and moderation log, but no admin-only data', async () => {
      mockListUsersForAdmin.mockResolvedValue([]);
      render(await AdminPage(pageProps()));
      expect(mockListUsersForAdmin).toHaveBeenCalled();
      expect(mockListModerationActions).toHaveBeenCalled();
      expect(mockGetPlatformOverview).not.toHaveBeenCalled();
      expect(mockGetPlatformActivity).not.toHaveBeenCalled();
      expect(mockGetHostingLeaderboard).not.toHaveBeenCalled();
      expect(mockGetLocaleStats).not.toHaveBeenCalled();
    });

    it('shows neither the overview, activity, leaderboards, locale stats nor Feedback/Mentions/Usage', async () => {
      mockListUsersForAdmin.mockResolvedValue([]);
      render(await AdminPage(pageProps()));
      expect(screen.queryByTestId('admin-overview')).toBeNull();
      expect(screen.queryByTestId('admin-activity-overview')).toBeNull();
      expect(screen.queryByTestId('admin-locale-stats')).toBeNull();
      expect(screen.queryByTestId('admin-nav-feedback')).toBeNull();
      expect(screen.queryByTestId('admin-nav-mentions')).toBeNull();
      expect(screen.queryByTestId('admin-nav-usage')).toBeNull();
      expect(screen.getByTestId('admin-nav-reports')).toBeTruthy();
    });

    it('hides the Costs card from a moderator (admin-only, like Usage)', async () => {
      mockListUsersForAdmin.mockResolvedValue([]);
      render(await AdminPage(pageProps()));
      expect(screen.queryByTestId('admin-costs')).toBeNull();
      expect(mockEstimateMonthlyCosts).not.toHaveBeenCalled();
    });

    it('shows the user list without the Plan column, and the moderation log', async () => {
      mockListUsersForAdmin.mockResolvedValue([
        {
          did: 'did:plc:a',
          handle: 'alice.test',
          displayName: 'Alice',
          createdAt: new Date('2026-11-01T00:00:00Z'),
          bannedAt: null,
          banReason: null,
          maxListeners: null,
          maxShowMinutes: null,
          limitsUntil: null,
          giftPlan: null,
          giftPlanUntil: null,
        },
      ]);
      mockListModerationActions.mockResolvedValue([
        {
          id: 'm1',
          actorDid: 'did:plc:mod',
          actorHandle: 'mod.test',
          action: 'kick',
          targetDid: 'did:plc:a',
          targetHandle: 'alice.test',
          reason: null,
          createdAt: new Date('2026-11-20T00:00:00Z'),
        },
      ]);
      render(await AdminPage(pageProps()));
      expect(screen.queryByTestId('admin-user-plan-did:plc:a')).toBeNull();
      const log = screen.getByTestId('admin-moderation-log');
      expect(log.textContent).toContain('mod.test');
      expect(log.textContent).toContain('alice.test');
    });

    it('shows an empty state for the moderation log when there are no actions yet', async () => {
      mockListUsersForAdmin.mockResolvedValue([]);
      render(await AdminPage(pageProps()));
      expect(screen.getByTestId('admin-moderation-log-empty')).toBeTruthy();
    });

    it('passes a modAction filter to listModerationActions and preserves it across the user search form (issue #645)', async () => {
      mockListUsersForAdmin.mockResolvedValue([]);
      render(await AdminPage(pageProps('alice', 'ban')));
      expect(mockListModerationActions).toHaveBeenCalledWith(100, 'ban');
      const searchForm = screen.getByTestId('admin-users-search');
      expect((within(searchForm).getByDisplayValue('ban') as HTMLInputElement).type).toBe('hidden');
    });

    it('ignores an unrecognized modAction value', async () => {
      mockListUsersForAdmin.mockResolvedValue([]);
      render(await AdminPage(pageProps(undefined, 'not-a-real-action')));
      expect(mockListModerationActions).toHaveBeenCalledWith(100, undefined);
    });

    it('shows the filtered empty state when a filter matches nothing', async () => {
      mockListUsersForAdmin.mockResolvedValue([]);
      mockListModerationActions.mockResolvedValue([]);
      render(await AdminPage(pageProps(undefined, 'ban')));
      expect(screen.getByTestId('admin-moderation-log-empty').textContent).toBe(
        'No moderation actions match this filter.'
      );
    });

    it('sends none of a gifted plan or show-limit override in a moderator render (audit finding on #589)', async () => {
      mockListUsersForAdmin.mockResolvedValue([
        {
          did: 'did:plc:a',
          handle: 'alice.test',
          displayName: 'Alice',
          createdAt: new Date('2026-11-01T00:00:00Z'),
          bannedAt: null,
          banReason: null,
          maxListeners: 777,
          maxShowMinutes: 555,
          limitsUntil: new Date('2027-01-01T00:00:00Z'),
          giftPlan: 'pro',
          giftPlanUntil: new Date('2027-03-01T00:00:00Z'),
        },
      ]);
      render(await AdminPage(pageProps()));
      const row = mockAdminUsersTableProps.mock.calls[0][0].users[0];
      expect(row.maxListeners).toBeNull();
      expect(row.maxShowMinutes).toBeNull();
      expect(row.limitsUntil).toBeNull();
      expect(row.giftPlan).toBeNull();
      expect(row.giftPlanUntil).toBeNull();
      expect(row.effectiveMaxListeners).toBeNull();
      expect(row.effectiveMaxShowMinutes).toBeNull();
    });
  });

  it('still sends a gifted plan and show-limit override to an admin render', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListUsersForAdmin.mockResolvedValue([
      {
        did: 'did:plc:a',
        handle: 'alice.test',
        displayName: 'Alice',
        createdAt: new Date('2026-11-01T00:00:00Z'),
        bannedAt: null,
        banReason: null,
        maxListeners: 777,
        maxShowMinutes: 555,
        limitsUntil: new Date('2027-01-01T00:00:00Z'),
        giftPlan: 'pro',
        giftPlanUntil: new Date('2027-03-01T00:00:00Z'),
      },
    ]);
    render(await AdminPage(pageProps()));
    const row = mockAdminUsersTableProps.mock.calls[0][0].users[0];
    expect(row.maxListeners).toBe(777);
    expect(row.maxShowMinutes).toBe(555);
    expect(row.giftPlan).toBe('pro');
    expect(row.giftPlanUntil).toBe('2027-03-01T00:00:00.000Z');
  });
});
