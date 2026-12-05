// tests/components/admin-users-table.test.tsx

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('@/components/AdminUserActions', () => ({
  AdminUserActions: ({ did }: { did: string }) => <div data-testid={`admin-actions-${did}`} />,
}));

import { AdminUsersTable, type AdminUserStatsView } from '@/components/AdminUsersTable';

function user(overrides: Partial<AdminUserStatsView> = {}): AdminUserStatsView {
  return {
    did: 'did:plc:a',
    handle: 'alice.test',
    displayName: null,
    createdAt: '2026-11-01T00:00:00Z',
    bannedAt: null,
    banReason: null,
    hoursHosted: 0,
    hoursGuested: 0,
    hoursListened: 0,
    showsHosted: 0,
    lastActiveAt: null,
    maxListeners: null,
    maxShowMinutes: null,
    limitsUntil: null,
    effectiveMaxListeners: null,
    effectiveMaxShowMinutes: null,
    giftPlan: null,
    giftPlanUntil: null,
    plan: 'free',
    planSource: 'free',
    canAct: true,
    ...overrides,
  };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => cleanup());

describe('AdminUsersTable', () => {
  it('renders both a desktop table and a mobile stacked list for the same users', () => {
    render(
      <AdminUsersTable
        users={[user({ did: 'did:plc:a', hoursHosted: 3, showsHosted: 2 })]}
      />
    );
    expect(within(screen.getByTestId('admin-users-table')).getByTestId('admin-user-row-did:plc:a')).toBeTruthy();
    expect(within(screen.getByTestId('admin-users-list')).getByTestId('admin-user-did:plc:a')).toBeTruthy();
  });

  it('marks a banned user and shows the ban reason on the mobile card', () => {
    render(<AdminUsersTable users={[user({ bannedAt: '2026-01-01', banReason: 'spam' })]} />);
    const list = within(screen.getByTestId('admin-users-list'));
    expect(list.getByText('banned')).toBeTruthy();
    expect(list.getByText(/reason: spam/)).toBeTruthy();
  });

  it('sorts by a clicked column, toggling direction on a second click', () => {
    render(
      <AdminUsersTable
        users={[
          user({ did: 'did:plc:a', handle: 'alice.test', hoursHosted: 1 }),
          user({ did: 'did:plc:b', handle: 'bob.test', hoursHosted: 5 }),
        ]}
      />
    );
    const table = within(screen.getByTestId('admin-users-table'));
    const rowOrder = () => table.getAllByTestId(/admin-user-row-/).map((r) => r.getAttribute('data-testid'));

    fireEvent.click(table.getByTestId('admin-users-sort-hoursHosted'));
    expect(rowOrder()).toEqual(['admin-user-row-did:plc:b', 'admin-user-row-did:plc:a']);

    fireEvent.click(table.getByTestId('admin-users-sort-hoursHosted'));
    expect(rowOrder()).toEqual(['admin-user-row-did:plc:a', 'admin-user-row-did:plc:b']);
  });

  it('shows "never" for a user with no recorded activity', () => {
    render(<AdminUsersTable users={[user({ lastActiveAt: null })]} />);
    expect(within(screen.getByTestId('admin-users-table')).getByTestId('admin-user-row-did:plc:a').textContent).toContain(
      'never'
    );
  });

  it('shows the resolved plan and its source (issue #478)', () => {
    render(<AdminUsersTable users={[user({ plan: 'pro', planSource: 'gift' })]} />);
    expect(screen.getAllByTestId('admin-user-plan-did:plc:a')[0]).toHaveTextContent('Producer (gift)');
  });

  it('shows a bare label for Free and Admin, with no source', () => {
    render(<AdminUsersTable users={[user({ plan: 'admin', planSource: 'free' })]} />);
    expect(screen.getAllByTestId('admin-user-plan-did:plc:a')[0]).toHaveTextContent('Admin');
  });

  describe('moderator view (issue #459)', () => {
    it('hides the Plan column and header for a moderator viewer', () => {
      render(<AdminUsersTable users={[user()]} isAdminView={false} />);
      expect(screen.queryByTestId('admin-user-plan-did:plc:a')).toBeNull();
      expect(screen.queryByText('Plan')).toBeNull();
    });

    it('still shows the Plan column for an admin viewer (the default)', () => {
      render(<AdminUsersTable users={[user()]} />);
      expect(screen.getAllByTestId('admin-user-plan-did:plc:a')[0]).toBeTruthy();
    });
  });
});
