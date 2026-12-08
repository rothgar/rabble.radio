// tests/app/admin-usage-page.test.tsx

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const {
  mockGetCurrentUser,
  mockIsAdmin,
  mockPlanLimitUserRows,
  mockPlanLimitSummaryByPlan,
  mockPlanFor,
  mockWeeklyShowUsage,
  mockListenLimitStatusFor,
  mockUserFindMany,
  mockNotFound,
} = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockIsAdmin: vi.fn(),
  mockPlanLimitUserRows: vi.fn(),
  mockPlanLimitSummaryByPlan: vi.fn(),
  mockPlanFor: vi.fn(),
  mockWeeklyShowUsage: vi.fn(),
  mockListenLimitStatusFor: vi.fn(),
  mockUserFindMany: vi.fn(),
  mockNotFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/admin', () => ({ isAdmin: mockIsAdmin }));
vi.mock('@/lib/plan-limit-events', () => ({
  planLimitUserRows: mockPlanLimitUserRows,
  planLimitSummaryByPlan: mockPlanLimitSummaryByPlan,
}));
vi.mock('@/lib/plans', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/plans')>()),
  planFor: mockPlanFor,
}));
vi.mock('@/lib/weekly-show-limit', () => ({ weeklyShowUsage: mockWeeklyShowUsage }));
vi.mock('@/lib/listen-limit', () => ({ listenLimitStatusFor: mockListenLimitStatusFor }));
vi.mock('@/lib/db', () => ({ prisma: { user: { findMany: mockUserFindMany } } }));
vi.mock('next/navigation', () => ({ notFound: mockNotFound }));
vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => <header data-testid="site-header" /> }));

import AdminUsagePage from '@/app/admin/usage/page';

function pageProps(plan?: string): { searchParams: Promise<{ plan?: string | string[] }> } {
  return { searchParams: Promise.resolve({ plan }) };
}

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:admin', handle: 'admin.test' });
  mockPlanLimitUserRows.mockResolvedValue([]);
  mockPlanLimitSummaryByPlan.mockResolvedValue([]);
  mockUserFindMany.mockResolvedValue([]);
  mockWeeklyShowUsage.mockResolvedValue({ limit: null, used: 0, resetsAt: null });
  mockListenLimitStatusFor.mockResolvedValue({
    limitSeconds: null,
    secondsUsed: 0,
    secondsLeft: null,
    overLimit: false,
    overBySeconds: 0,
    resetsAt: null,
    plan: 'free',
  });
  mockPlanFor.mockResolvedValue({ plan: 'free', source: 'free' });
});

describe('/admin/usage', () => {
  it('404s for a non-admin', async () => {
    mockIsAdmin.mockReturnValue(false);
    await expect(AdminUsagePage(pageProps())).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mockPlanLimitUserRows).not.toHaveBeenCalled();
  });

  it('shows an empty state when nobody hit a limit this week', async () => {
    mockIsAdmin.mockReturnValue(true);
    render(await AdminUsagePage(pageProps()));
    expect(screen.getByTestId('admin-usage-empty')).toBeTruthy();
    expect(screen.getByTestId('admin-usage-summary-empty')).toBeTruthy();
  });

  it('renders a row per subject, resolving their handle, current plan and usage', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockPlanLimitUserRows.mockResolvedValue([
      {
        subjectDid: 'did:plc:host',
        refusedCount: 3,
        weeklyShowCount: 2,
        listenCount: 0,
        listenerCapCount: 1,
        stageCapCount: 1,
        showLengthCount: 0,
      },
    ]);
    mockUserFindMany.mockResolvedValue([{ did: 'did:plc:host', handle: 'alice.bsky.social' }]);
    mockPlanFor.mockResolvedValue({ plan: 'plus', source: 'subscription' });
    mockWeeklyShowUsage.mockResolvedValue({ limit: 10, used: 10, resetsAt: null });

    render(await AdminUsagePage(pageProps()));
    const row = screen.getByTestId('admin-usage-row-did:plc:host');
    expect(row.textContent).toContain('@alice.bsky.social');
    expect(row.textContent).toContain('DJ');
    expect(row.textContent).toContain('10 / 10');
    expect(row.textContent).toContain('3'); // refused attempts
    expect(screen.getByTestId('admin-usage-gift-did:plc:host').getAttribute('href')).toBe(
      '/admin?q=alice.bsky.social'
    );
  });

  it('omits the gift link for an anonymous identity (no account to gift)', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockPlanLimitUserRows.mockResolvedValue([
      {
        subjectDid: 'anon:abc123',
        refusedCount: 1,
        weeklyShowCount: 0,
        listenCount: 1,
        listenerCapCount: 0,
        stageCapCount: 0,
        showLengthCount: 0,
      },
    ]);

    render(await AdminUsagePage(pageProps()));
    expect(screen.getByTestId('admin-usage-row-anon:abc123').textContent).toContain('anon:abc123');
    expect(screen.queryByTestId('admin-usage-gift-anon:abc123')).toBeNull();
  });

  it('filters by the current resolved plan, not the plan events were recorded under', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockPlanLimitUserRows.mockResolvedValue([
      { subjectDid: 'did:plc:a', refusedCount: 1, weeklyShowCount: 1, listenCount: 0, listenerCapCount: 0, stageCapCount: 0, showLengthCount: 0 },
      { subjectDid: 'did:plc:b', refusedCount: 1, weeklyShowCount: 1, listenCount: 0, listenerCapCount: 0, stageCapCount: 0, showLengthCount: 0 },
    ]);
    mockPlanFor.mockImplementation(async (did: string) => ({
      plan: did === 'did:plc:a' ? 'free' : 'plus',
      source: 'free',
    }));

    render(await AdminUsagePage(pageProps('plus')));
    expect(screen.queryByTestId('admin-usage-row-did:plc:a')).toBeNull();
    expect(screen.getByTestId('admin-usage-row-did:plc:b')).toBeTruthy();
  });

  it('renders the per-limit summary grouped by plan', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockPlanLimitSummaryByPlan.mockResolvedValue([
      { kind: 'weekly_show', plan: 'free', count: 4 },
      { kind: 'stage_cap', plan: 'plus', count: 1 },
    ]);
    render(await AdminUsagePage(pageProps()));
    const table = screen.getByTestId('admin-usage-summary-table');
    expect(table.textContent).toContain('Weekly show allowance');
    expect(table.textContent).toContain('Stage cap');
  });
});
