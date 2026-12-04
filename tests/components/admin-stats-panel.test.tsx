// tests/components/admin-stats-panel.test.tsx

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AdminStatsPanel, type WindowedStats } from '@/components/AdminStatsPanel';

afterEach(() => cleanup());

function windowed(overrides: Partial<WindowedStats> = {}): WindowedStats {
  return {
    hosting: [],
    listening: [],
    totals: { hoursHosted: 0, signedInListeningHours: 0, anonymousListeningHours: 0, hasParticipationData: true },
    ...overrides,
  };
}

describe('AdminStatsPanel', () => {
  it('shows the 7-day window by default and switches on tab click', () => {
    render(
      <AdminStatsPanel
        windows={{
          '7d': windowed({
            hosting: [
              { did: 'did:plc:a', handle: 'alice.test', displayName: 'Alice', bannedAt: null, hours: 4, shows: 2 },
            ],
            totals: {
              hoursHosted: 4,
              signedInListeningHours: 2,
              anonymousListeningHours: 1,
              hasParticipationData: true,
            },
          }),
          '30d': windowed({
            hosting: [
              { did: 'did:plc:b', handle: 'bob.test', displayName: null, bannedAt: null, hours: 40, shows: 20 },
            ],
            totals: {
              hoursHosted: 40,
              signedInListeningHours: 20,
              anonymousListeningHours: 10,
              hasParticipationData: true,
            },
          }),
          all: windowed(),
        }}
      />
    );

    expect(screen.getByTestId('admin-leaderboard-hosting').textContent).toContain('Alice');
    expect(screen.getByTestId('admin-stats-totals').textContent).toContain('4h');

    fireEvent.click(screen.getByTestId('admin-stats-window-30d'));

    expect(screen.getByTestId('admin-leaderboard-hosting').textContent).toContain('@bob.test');
    expect(screen.getByTestId('admin-stats-totals').textContent).toContain('40h');
  });

  it('marks a banned user on the leaderboard', () => {
    render(
      <AdminStatsPanel
        windows={{
          '7d': windowed({
            listening: [
              {
                did: 'did:plc:c',
                handle: 'carol.test',
                displayName: 'Carol',
                bannedAt: '2026-01-01T00:00:00Z',
                hours: 3,
                shows: 1,
              },
            ],
          }),
          '30d': windowed(),
          all: windowed(),
        }}
      />
    );
    expect(screen.getByTestId('admin-leaderboard-listening').textContent).toContain('banned');
  });

  it('shows an explanatory empty state instead of zeros when there is no participation data', () => {
    render(
      <AdminStatsPanel
        windows={{
          '7d': windowed({
            totals: {
              hoursHosted: 0,
              signedInListeningHours: 0,
              anonymousListeningHours: 0,
              hasParticipationData: false,
            },
          }),
          '30d': windowed(),
          all: windowed(),
        }}
      />
    );
    expect(screen.getByTestId('admin-stats-empty')).toBeTruthy();
    expect(screen.queryByTestId('admin-stats-totals')).toBeNull();
  });
});
