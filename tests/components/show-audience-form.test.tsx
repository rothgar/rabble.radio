// tests/components/show-audience-form.test.tsx
//
// The "Who can join" picker (issue #331). Audience is fixed at creation and
// no longer editable afterwards (issue #676); this tests the component
// directly since nothing in the room renders it any more.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShowAudienceForm } from '@/components/ShowAudienceForm';

function mockFetch(response: { ok: boolean; status: number; body: unknown }) {
  const fn = vi.fn().mockResolvedValue({
    ok: response.ok,
    status: response.status,
    json: async () => response.body,
  });
  global.fetch = fn as unknown as typeof fetch;
  return fn;
}

function lastPatchBody(fn: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const [, init] = fn.mock.calls[fn.mock.calls.length - 1];
  return JSON.parse((init as RequestInit).body as string);
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('<ShowAudienceForm />', () => {
  it('starts on the show’s saved audience', () => {
    mockFetch({ ok: true, status: 200, body: {} });
    render(<ShowAudienceForm spaceId="sp1" audience="followers" />);
    expect(screen.getByTestId('audience-option-followers')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('audience-option-public')).toHaveAttribute('aria-checked', 'false');
  });

  it('saves a new audience as soon as it is picked', async () => {
    const fetchMock = mockFetch({ ok: true, status: 200, body: { space: { audience: 'following' } } });
    render(<ShowAudienceForm spaceId="sp1" />);
    fireEvent.click(screen.getByTestId('audience-option-following'));

    await waitFor(() => expect(screen.getByTestId('show-audience-saved')).toHaveTextContent('Saved'));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/spaces/sp1');
    expect((init as RequestInit).method).toBe('PATCH');
    expect(lastPatchBody(fetchMock)).toEqual({ audience: 'following' });
    expect(screen.getByTestId('audience-option-following')).toHaveAttribute('aria-checked', 'true');
  });

  it('sends the invite list with an invite-only show, and saves removals', async () => {
    const fetchMock = mockFetch({ ok: true, status: 200, body: { space: { audience: 'invited' } } });
    render(
      <ShowAudienceForm
        spaceId="sp1"
        audience="invited"
        inviteDids={[
          { did: 'did:plc:alice', handle: 'alice.test' },
          { did: 'did:plc:bob', handle: 'bob.test' },
        ]}
      />
    );
    expect(screen.getAllByTestId('audience-invitee')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Remove alice.test' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(lastPatchBody(fetchMock)).toEqual({
      audience: 'invited',
      inviteDids: [{ did: 'did:plc:bob', handle: 'bob.test' }],
    });
    await waitFor(() => expect(screen.getAllByTestId('audience-invitee')).toHaveLength(1));
  });

  it('puts the choice back and shows the error when the save fails', async () => {
    mockFetch({
      ok: false,
      status: 400,
      body: { error: 'validation_error', message: 'A scheduled show cannot be made restricted.' },
    });
    render(<ShowAudienceForm spaceId="sp1" />);
    fireEvent.click(screen.getByTestId('audience-option-invited'));

    await waitFor(() =>
      expect(screen.getByTestId('show-audience-error')).toHaveTextContent(
        'A scheduled show cannot be made restricted.'
      )
    );
    expect(screen.getByTestId('audience-option-public')).toHaveAttribute('aria-checked', 'true');
  });

  it('sends the invite list when "invited" is OR\'d with another mode (issue #675)', async () => {
    const fetchMock = mockFetch({ ok: true, status: 200, body: { space: { audience: 'followers,invited' } } });
    render(
      <ShowAudienceForm
        spaceId="sp1"
        audience="followers"
        inviteDids={[{ did: 'did:plc:alice', handle: 'alice.test' }]}
      />
    );
    fireEvent.click(screen.getByTestId('audience-option-invited'));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(lastPatchBody(fetchMock)).toEqual({
      audience: 'followers,invited',
      inviteDids: [{ did: 'did:plc:alice', handle: 'alice.test' }],
    });
  });

  it('explains, instead of offering the picker, on a scheduled show', () => {
    mockFetch({ ok: true, status: 200, body: {} });
    render(<ShowAudienceForm spaceId="sp1" scheduled />);
    expect(screen.queryByTestId('audience-picker')).toBeNull();
    expect(screen.getByTestId('show-audience-scheduled')).toBeInTheDocument();
  });
});
