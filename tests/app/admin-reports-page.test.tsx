// tests/app/admin-reports-page.test.tsx

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const { mockGetCurrentUser, mockListReports, mockIsAdmin, mockCanModerate, mockNotFound } = vi.hoisted(() => ({
  mockGetCurrentUser: vi.fn(),
  mockListReports: vi.fn(),
  mockIsAdmin: vi.fn(),
  mockCanModerate: vi.fn(),
  mockNotFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND');
  }),
}));

vi.mock('@/lib/session', () => ({ getCurrentUser: mockGetCurrentUser }));
vi.mock('@/lib/reports', () => ({ listReports: mockListReports, isReportAdmin: mockIsAdmin }));
vi.mock('@/lib/admin', () => ({ canModerate: mockCanModerate }));
vi.mock('next/navigation', () => ({ notFound: mockNotFound }));
vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => <header data-testid="site-header" /> }));

import AdminReportsPage from '@/app/admin/reports/page';

beforeEach(() => {
  vi.clearAllMocks();
  cleanup();
  mockGetCurrentUser.mockResolvedValue({ did: 'did:plc:admin', handle: 'admin.test' });
  mockCanModerate.mockReturnValue(false);
});

describe('/admin/reports', () => {
  it('404s someone who is neither a report admin, a platform admin nor a moderator', async () => {
    mockIsAdmin.mockReturnValue(false);
    await expect(AdminReportsPage()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(mockListReports).not.toHaveBeenCalled();
  });

  it('renders for a moderator who is not in REPORT_ADMIN_DIDS (issue #459)', async () => {
    mockIsAdmin.mockReturnValue(false);
    mockCanModerate.mockReturnValue(true);
    mockListReports.mockResolvedValue([]);
    render(await AdminReportsPage());
    expect(screen.getByTestId('report-empty')).toBeTruthy();
  });

  it('renders reports with reason and reporter/reported identities', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListReports.mockResolvedValue([
      {
        id: 'r1',
        spaceId: 'sp1',
        reporterDid: 'did:plc:host',
        reporterHandle: 'host.test',
        reportedDid: 'did:plc:guest',
        reportedHandle: 'guest.test',
        reason: 'Shouted slurs on air',
        createdAt: new Date('2026-11-19T20:00:00Z'),
      },
    ]);
    render(await AdminReportsPage());
    expect(screen.getByTestId('report-list')).toBeTruthy();
    expect(screen.getByTestId('report-reason').textContent).toBe('Shouted slurs on air');
    expect(screen.getByText('@guest.test')).toBeTruthy();
    expect(screen.getByText('@host.test')).toBeTruthy();
  });

  it('shows an empty state', async () => {
    mockIsAdmin.mockReturnValue(true);
    mockListReports.mockResolvedValue([]);
    render(await AdminReportsPage());
    expect(screen.getByTestId('report-empty')).toBeTruthy();
  });
});
