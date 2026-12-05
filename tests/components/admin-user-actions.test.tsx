// tests/components/admin-user-actions.test.tsx

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AdminUserActions, type AdminUserActionsProps } from '@/components/AdminUserActions';

const fetchMock = vi.fn();

function baseProps(overrides: Partial<AdminUserActionsProps> = {}): AdminUserActionsProps {
  return {
    did: 'did:plc:a',
    bannedAt: null,
    maxListeners: null,
    maxShowMinutes: null,
    limitsUntil: null,
    effectiveMaxListeners: null,
    effectiveMaxShowMinutes: null,
    giftPlan: null,
    giftPlanUntil: null,
    ...overrides,
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(window.location, 'reload').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('AdminUserActions', () => {
  it('kicks without a confirmation prompt', async () => {
    render(<AdminUserActions {...baseProps()} />);
    fireEvent.click(screen.getByTestId('admin-kick-did:plc:a'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/admin/users',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ did: 'did:plc:a', action: 'kick', reason: undefined }),
      })
    );
    await waitFor(() => expect(window.location.reload).toHaveBeenCalled());
  });

  it('bans only after confirming, sending the typed reason', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    vi.stubGlobal('prompt', vi.fn(() => 'spam'));
    render(<AdminUserActions {...baseProps()} />);
    fireEvent.click(screen.getByTestId('admin-ban-did:plc:a'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/admin/users',
      expect.objectContaining({
        body: JSON.stringify({ did: 'did:plc:a', action: 'ban', reason: 'spam' }),
      })
    );
  });

  it('does not call the API when the ban confirmation is declined', () => {
    vi.stubGlobal('confirm', vi.fn(() => false));
    render(<AdminUserActions {...baseProps()} />);
    fireEvent.click(screen.getByTestId('admin-ban-did:plc:a'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows Unban instead of Ban for an already-banned user', () => {
    render(<AdminUserActions {...baseProps({ bannedAt: '2026-11-18T00:00:00.000Z' })} />);
    expect(screen.getByTestId('admin-unban-did:plc:a')).toBeTruthy();
    expect(screen.queryByTestId('admin-ban-did:plc:a')).toBeFalsy();
  });

  it('shows an error message when the request fails', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'not_found' }) });
    render(<AdminUserActions {...baseProps({ bannedAt: '2026-11-18T00:00:00.000Z' })} />);
    fireEvent.click(screen.getByTestId('admin-unban-did:plc:a'));
    await waitFor(() => expect(screen.getByTestId('admin-user-error-did:plc:a').textContent).toBe('not_found'));
  });

  describe('show limits (issue #476)', () => {
    it('shows "Gift limits" and no current-gift line with no override', () => {
      render(<AdminUserActions {...baseProps()} />);
      expect(screen.getByTestId('admin-gift-limits-toggle-did:plc:a').textContent).toBe('Gift limits');
      expect(screen.queryByTestId('admin-limits-current-did:plc:a')).toBeFalsy();
      expect(screen.queryByTestId('admin-clear-limits-did:plc:a')).toBeFalsy();
    });

    it('shows the current gift and an "Edit limits" label when one is set', () => {
      render(
        <AdminUserActions
          {...baseProps({
            maxListeners: 1000,
            maxShowMinutes: 180,
            limitsUntil: '2026-12-11T00:00:00.000Z',
            effectiveMaxListeners: 1000,
            effectiveMaxShowMinutes: 180,
          })}
        />
      );
      expect(screen.getByTestId('admin-gift-limits-toggle-did:plc:a').textContent).toBe('Edit limits');
      expect(screen.getByTestId('admin-limits-current-did:plc:a').textContent).toBe(
        'Gifted: 1000 listeners, 180 min until 2026-12-11'
      );
      expect(screen.getByTestId('admin-clear-limits-did:plc:a')).toBeTruthy();
    });

    it('opens the form and submits a gift with an expiry', async () => {
      render(<AdminUserActions {...baseProps()} />);
      fireEvent.click(screen.getByTestId('admin-gift-limits-toggle-did:plc:a'));
      fireEvent.change(screen.getByTestId('admin-gift-listeners-did:plc:a'), { target: { value: '1000' } });
      fireEvent.change(screen.getByTestId('admin-gift-minutes-did:plc:a'), { target: { value: '180' } });
      fireEvent.change(screen.getByTestId('admin-gift-until-did:plc:a'), { target: { value: '2026-12-11' } });
      fireEvent.click(screen.getByTestId('admin-gift-save-did:plc:a'));

      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/admin/users',
        expect.objectContaining({
          body: JSON.stringify({
            did: 'did:plc:a',
            action: 'set-limits',
            reason: undefined,
            maxListeners: 1000,
            maxShowMinutes: 180,
            limitsUntil: '2026-12-11T00:00:00.000Z',
          }),
        })
      );
    });

    it('submits a never-expiring gift when the "until" field is left blank', async () => {
      render(<AdminUserActions {...baseProps()} />);
      fireEvent.click(screen.getByTestId('admin-gift-limits-toggle-did:plc:a'));
      fireEvent.change(screen.getByTestId('admin-gift-listeners-did:plc:a'), { target: { value: '1000' } });
      fireEvent.click(screen.getByTestId('admin-gift-save-did:plc:a'));

      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/admin/users',
        expect.objectContaining({
          body: JSON.stringify({
            did: 'did:plc:a',
            action: 'set-limits',
            reason: undefined,
            maxListeners: 1000,
            maxShowMinutes: null,
            limitsUntil: null,
          }),
        })
      );
    });

    it('clears a gift without a confirmation prompt', async () => {
      render(<AdminUserActions {...baseProps({ maxListeners: 1000, maxShowMinutes: 180 })} />);
      fireEvent.click(screen.getByTestId('admin-clear-limits-did:plc:a'));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/admin/users',
        expect.objectContaining({
          body: JSON.stringify({ did: 'did:plc:a', action: 'clear-limits', reason: undefined }),
        })
      );
    });

    it('shows the enforced number when the gift is below the plan baseline (issue #478)', () => {
      render(
        <AdminUserActions
          {...baseProps({
            maxListeners: 50,
            maxShowMinutes: 10,
            effectiveMaxListeners: 100,
            effectiveMaxShowMinutes: 75,
          })}
        />
      );
      const text = screen.getByTestId('admin-limits-current-did:plc:a').textContent;
      expect(text).toContain('Gifted: 50 listeners, 10 min');
      expect(text).toContain('enforced: 100 listeners, 75 min');
    });
  });

  describe('plan gift (issue #478)', () => {
    it('shows "Gift plan" and no current-gift line with no gift', () => {
      render(<AdminUserActions {...baseProps()} />);
      expect(screen.getByTestId('admin-gift-plan-toggle-did:plc:a').textContent).toBe('Gift plan');
      expect(screen.queryByTestId('admin-plan-current-did:plc:a')).toBeFalsy();
      expect(screen.queryByTestId('admin-clear-plan-did:plc:a')).toBeFalsy();
    });

    it('shows the current gifted plan and an "Edit plan gift" label when one is set', () => {
      render(<AdminUserActions {...baseProps({ giftPlan: 'pro', giftPlanUntil: '2026-12-11T00:00:00.000Z' })} />);
      expect(screen.getByTestId('admin-gift-plan-toggle-did:plc:a').textContent).toBe('Edit plan gift');
      expect(screen.getByTestId('admin-plan-current-did:plc:a').textContent).toBe('Gifted plan: Producer until 2026-12-11');
      expect(screen.getByTestId('admin-clear-plan-did:plc:a')).toBeTruthy();
    });

    it('shows no expiry when the gift never expires', () => {
      render(<AdminUserActions {...baseProps({ giftPlan: 'plus', giftPlanUntil: null })} />);
      expect(screen.getByTestId('admin-plan-current-did:plc:a').textContent).toBe('Gifted plan: DJ (no expiry)');
    });

    it('opens the form and submits a plan gift with an expiry', async () => {
      render(<AdminUserActions {...baseProps()} />);
      fireEvent.click(screen.getByTestId('admin-gift-plan-toggle-did:plc:a'));
      fireEvent.change(screen.getByTestId('admin-gift-plan-select-did:plc:a'), { target: { value: 'pro' } });
      fireEvent.change(screen.getByTestId('admin-gift-plan-until-did:plc:a'), { target: { value: '2026-12-11' } });
      fireEvent.click(screen.getByTestId('admin-gift-plan-save-did:plc:a'));

      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/admin/users',
        expect.objectContaining({
          body: JSON.stringify({
            did: 'did:plc:a',
            action: 'gift-plan',
            reason: undefined,
            plan: 'pro',
            giftPlanUntil: '2026-12-11T00:00:00.000Z',
          }),
        })
      );
    });

    it('clears a plan gift without a confirmation prompt', async () => {
      render(<AdminUserActions {...baseProps({ giftPlan: 'plus', giftPlanUntil: null })} />);
      fireEvent.click(screen.getByTestId('admin-clear-plan-did:plc:a'));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/admin/users',
        expect.objectContaining({
          body: JSON.stringify({ did: 'did:plc:a', action: 'clear-plan', reason: undefined }),
        })
      );
    });
  });

  describe('moderator view (issue #459)', () => {
    it('hides show-limit and plan gifting for isAdminView=false', () => {
      render(
        <AdminUserActions
          {...baseProps({
            isAdminView: false,
            maxListeners: 1000,
            giftPlan: 'pro',
            giftPlanUntil: null,
          })}
        />
      );
      expect(screen.queryByTestId('admin-gift-limits-toggle-did:plc:a')).toBeNull();
      expect(screen.queryByTestId('admin-gift-plan-toggle-did:plc:a')).toBeNull();
      expect(screen.queryByTestId('admin-limits-current-did:plc:a')).toBeNull();
      expect(screen.queryByTestId('admin-plan-current-did:plc:a')).toBeNull();
      // Kick/ban still show: a moderator may still moderate.
      expect(screen.getByTestId('admin-kick-did:plc:a')).toBeTruthy();
      expect(screen.getByTestId('admin-ban-did:plc:a')).toBeTruthy();
    });

    it('hides kick/ban/unban for canAct=false (a protected target)', () => {
      render(<AdminUserActions {...baseProps({ canAct: false })} />);
      expect(screen.queryByTestId('admin-kick-did:plc:a')).toBeNull();
      expect(screen.queryByTestId('admin-ban-did:plc:a')).toBeNull();
      expect(screen.queryByTestId('admin-unban-did:plc:a')).toBeNull();
      // Gifting (an admin-only action anyway) is unaffected by canAct.
      expect(screen.getByTestId('admin-gift-limits-toggle-did:plc:a')).toBeTruthy();
    });
  });
});
