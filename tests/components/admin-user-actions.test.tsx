// tests/components/admin-user-actions.test.tsx

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AdminUserActions } from '@/components/AdminUserActions';

const fetchMock = vi.fn();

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
    render(<AdminUserActions did="did:plc:a" bannedAt={null} maxListeners={null} maxShowMinutes={null} limitsUntil={null} />);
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
    render(<AdminUserActions did="did:plc:a" bannedAt={null} maxListeners={null} maxShowMinutes={null} limitsUntil={null} />);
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
    render(<AdminUserActions did="did:plc:a" bannedAt={null} maxListeners={null} maxShowMinutes={null} limitsUntil={null} />);
    fireEvent.click(screen.getByTestId('admin-ban-did:plc:a'));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows Unban instead of Ban for an already-banned user', () => {
    render(<AdminUserActions did="did:plc:a" bannedAt="2026-11-18T00:00:00.000Z" maxListeners={null} maxShowMinutes={null} limitsUntil={null} />);
    expect(screen.getByTestId('admin-unban-did:plc:a')).toBeTruthy();
    expect(screen.queryByTestId('admin-ban-did:plc:a')).toBeFalsy();
  });

  it('shows an error message when the request fails', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => ({ error: 'not_found' }) });
    render(<AdminUserActions did="did:plc:a" bannedAt="2026-11-18T00:00:00.000Z" maxListeners={null} maxShowMinutes={null} limitsUntil={null} />);
    fireEvent.click(screen.getByTestId('admin-unban-did:plc:a'));
    await waitFor(() => expect(screen.getByTestId('admin-user-error-did:plc:a').textContent).toBe('not_found'));
  });

  describe('show limits (issue #476)', () => {
    it('shows "Gift limits" and no current-gift line with no override', () => {
      render(<AdminUserActions did="did:plc:a" bannedAt={null} maxListeners={null} maxShowMinutes={null} limitsUntil={null} />);
      expect(screen.getByTestId('admin-gift-limits-toggle-did:plc:a').textContent).toBe('Gift limits');
      expect(screen.queryByTestId('admin-limits-current-did:plc:a')).toBeFalsy();
      expect(screen.queryByTestId('admin-clear-limits-did:plc:a')).toBeFalsy();
    });

    it('shows the current gift and an "Edit limits" label when one is set', () => {
      render(
        <AdminUserActions
          did="did:plc:a"
          bannedAt={null}
          maxListeners={1000}
          maxShowMinutes={180}
          limitsUntil="2026-12-11T00:00:00.000Z"
        />
      );
      expect(screen.getByTestId('admin-gift-limits-toggle-did:plc:a').textContent).toBe('Edit limits');
      expect(screen.getByTestId('admin-limits-current-did:plc:a').textContent).toBe(
        'Gifted: 1000 listeners, 180 min until 2026-12-11'
      );
      expect(screen.getByTestId('admin-clear-limits-did:plc:a')).toBeTruthy();
    });

    it('opens the form and submits a gift with an expiry', async () => {
      render(<AdminUserActions did="did:plc:a" bannedAt={null} maxListeners={null} maxShowMinutes={null} limitsUntil={null} />);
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
      render(<AdminUserActions did="did:plc:a" bannedAt={null} maxListeners={null} maxShowMinutes={null} limitsUntil={null} />);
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
      render(
        <AdminUserActions did="did:plc:a" bannedAt={null} maxListeners={1000} maxShowMinutes={180} limitsUntil={null} />
      );
      fireEvent.click(screen.getByTestId('admin-clear-limits-did:plc:a'));
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/admin/users',
        expect.objectContaining({
          body: JSON.stringify({ did: 'did:plc:a', action: 'clear-limits', reason: undefined }),
        })
      );
    });
  });
});
