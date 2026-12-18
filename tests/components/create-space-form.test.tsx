// tests/components/create-space-form.test.tsx
//
// Exercises the Start a show composer (issue #1023):
// - The top bar holds Cancel, a Schedule text button and the primary
//   "Go live" button; there is no mode switch and no "When" section.
// - Go live POSTs { title?, startNow: true, tags, audience }, stores the
//   join payload in sessionStorage under `rabble_join_<spaceId>` and
//   navigates to /show/<id>; a blank title is left out so the server
//   names the show after the host.
// - The audience pill opens a "Who can join" sheet whose Save commits the
//   picked audience (restricted options are paid, like before).
// - Tags and co-hosts live in their own sheets behind icon buttons, with
//   the selected count shown on the icon.
// - The Schedule button opens a sheet with the datetime picker (15-minute
//   steps, 30-day cap) and its own confirm button for paid hosts; a free
//   host sees the upgrade note instead. Confirming POSTs scheduledAt and
//   navigates to /stations.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SIGNAL_OUT_MS } from '@/components/ui/SignalMark';

const pushMock = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
  useSearchParams: () => new URLSearchParams(''),
}));

vi.mock('@/lib/bluesky-typeahead', () => ({
  searchActorsTypeahead: vi.fn(async (q: string) =>
    q
      ? [{ did: 'did:plc:friend', handle: 'friend.bsky.social', displayName: 'Friend', avatar: null }]
      : []
  ),
}));

const signalEchoMock = vi.fn();
vi.mock('@/components/ActiveRoomProvider', () => ({
  useActiveRoomOptional: () => ({ signalEcho: signalEchoMock }),
}));

import { CreateSpaceForm } from '@/components/CreateSpaceForm';

const SPACE_ID = 'sp-create-now';
const NOW_SPACE = {
  id: SPACE_ID,
  slug: 'sp-create-now',
  title: 'Test',
  description: null,
  isLive: true,
  status: 'live',
  scheduledAt: null,
  expiresAt: null,
  createdAt: '2025-02-01T00:00:00.000Z',
  updatedAt: '2025-02-01T00:00:00.000Z',
  host: {
    did: 'did:plc:abc',
    handle: 'host.bsky.social',
    displayName: 'Host',
    avatarUrl: null,
  },
  shareableUrl: 'https://rabble.example/space/sp-create-now',
};

const SCHEDULED_SPACE = {
  ...NOW_SPACE,
  id: 'sp-create-sched',
  slug: 'sp-create-sched',
  status: 'scheduled',
  isLive: false,
  scheduledAt: '2025-02-02T15:00:00.000Z',
  shareableUrl: 'https://rabble.example/space/sp-create-sched',
};

/** `reduced` false matches the real browser default (`no-preference`). */
function stubMatchMedia(reduced: boolean): void {
  vi.stubGlobal(
    'matchMedia',
    vi.fn().mockReturnValue({
      matches: reduced,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
  );
}

beforeEach(() => {
  pushMock.mockReset();
  sessionStorage.clear();
  vi.clearAllMocks();
  stubMatchMedia(false);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function mockFetchSequence(
  responses: Array<{ ok: boolean; status?: number; body: unknown }>
) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  let i = 0;
  global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses[i] ?? responses[responses.length - 1];
    i += 1;
    return {
      ok: next.ok,
      status: next.status ?? (next.ok ? 200 : 500),
      json: async () => next.body,
    } as Response;
  }) as unknown as typeof fetch;
  return calls;
}

function setTitle(value: string) {
  fireEvent.change(screen.getByTestId('title-input'), {
    target: { value },
  });
}

function submit() {
  fireEvent.click(screen.getByTestId('submit-button'));
}

describe('<CreateSpaceForm />', () => {
  it('shows the Go live button and no schedule input by default', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    const submit = screen.getByTestId('submit-button');
    expect(submit).toHaveTextContent('Go live');
    expect(screen.queryByTestId('schedule-input')).not.toBeInTheDocument();
    // The top bar keeps Cancel and the Schedule text button.
    expect(screen.getByTestId('cancel-link')).toHaveTextContent('Cancel');
    expect(screen.getByTestId('schedule-button')).toHaveTextContent('Schedule');
  });

  it('has no description field', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
    expect(screen.queryByTestId('description-input')).not.toBeInTheDocument();
    expect(screen.queryByText(/Description/)).not.toBeInTheDocument();
  });

  it('shows the host avatar beside the title field', () => {
    render(
      <CreateSpaceForm
        defaultTitle="The Alice Example show"
        hostAvatar="https://cdn.example/avatar.png"
        hostName="Alice Example"
      />
    );
    const avatar = screen.getByTestId('host-avatar');
    expect(avatar).toBeInTheDocument();
    expect(avatar.querySelector('img')).toHaveAttribute(
      'src',
      'https://cdn.example/avatar.png'
    );
  });

  it('opens the schedule sheet with a 15-minute-boundary default for a paid host', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
    fireEvent.click(screen.getByTestId('schedule-button'));
    const input = screen.getByTestId('schedule-input') as HTMLInputElement;
    expect(input).toHaveAttribute('step', '900');
    // The value is formatted as YYYY-MM-DDTHH:mm on a 15-minute boundary.
    expect(input.value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    const minutes = Number(input.value.slice(14, 16));
    expect(minutes % 15).toBe(0);
    // And the default must be in the future relative to now.
    expect(new Date(input.value).getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('shows the free host an upgrade note instead of the schedule picker', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    fireEvent.click(screen.getByTestId('schedule-button'));
    expect(screen.queryByTestId('schedule-input')).not.toBeInTheDocument();
    expect(screen.getByTestId('schedule-locked-note')).toHaveTextContent('paid plan');
    expect(screen.getByTestId('schedule-locked-note-plans')).toHaveTextContent('See plans');
  });

  it('POSTs startNow: true, stores the join payload, and navigates to the space', async () => {
    vi.useFakeTimers();
    const calls = mockFetchSequence([
      {
        ok: true,
        status: 200,
        body: {
          space: NOW_SPACE,
          startNow: true,
          token: 'jwt',
          wsUrl: 'wss://livekit.example.com',
          role: 'host',
          roomName: 'space-room',
          identity: 'did:plc:abc',
          handle: 'host.bsky.social',
          displayName: 'Host',
          avatarUrl: 'https://cdn.example/avatar.png',
        },
      },
    ]);

    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    setTitle('My space');
    submit();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGNAL_OUT_MS);
    });
    expect(pushMock).toHaveBeenCalledWith(`/show/${SPACE_ID}`);
    expect(calls).toHaveLength(1);
    const init = calls[0].init;
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      title: 'My space',
      startNow: true,
      tags: [],
      audience: 'public',
    });
    const stored = sessionStorage.getItem(`rabble_join_${SPACE_ID}`);
    expect(stored).not.toBeNull();
    expect(JSON.parse(stored!)).toEqual({
      token: 'jwt',
      wsUrl: 'wss://livekit.example.com',
      role: 'host',
      roomName: 'space-room',
      identity: 'did:plc:abc',
      handle: 'host.bsky.social',
      displayName: 'Host',
      avatarUrl: 'https://cdn.example/avatar.png',
    });
    // issue #352: the header logo echoes `signal-out` once the studio opens.
    expect(signalEchoMock).toHaveBeenCalledWith('out');
  });

  it("plays the submit button's own arc from the moment of press, and waits for it before navigating (issue #424)", async () => {
    vi.useFakeTimers();
    mockFetchSequence([
      { ok: true, status: 200, body: { space: NOW_SPACE, startNow: true, token: 'jwt', wsUrl: 'wss://x', role: 'host', roomName: 'r', identity: 'did:plc:abc', handle: 'host.bsky.social' } },
    ]);

    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    setTitle('My space');
    submit();

    expect(
      screen.getByTestId('submit-button').querySelector('.signal-arc[data-anim="out"]')
    ).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGNAL_OUT_MS - 1);
    });
    expect(pushMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(pushMock).toHaveBeenCalledWith(`/show/${SPACE_ID}`);
  });

  it('navigates immediately under reduced motion, with no arc and no wait (issue #424)', async () => {
    stubMatchMedia(true);
    mockFetchSequence([
      { ok: true, status: 200, body: { space: NOW_SPACE, startNow: true, token: 'jwt', wsUrl: 'wss://x', role: 'host', roomName: 'r', identity: 'did:plc:abc', handle: 'host.bsky.social' } },
    ]);

    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    setTitle('My space');
    submit();

    expect(screen.getByTestId('submit-button').querySelector('.signal-arc')).not.toBeInTheDocument();
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith(`/show/${SPACE_ID}`));
  });

  it('leaves a blank title out so the server names the show after the host', async () => {
    const calls = mockFetchSequence([
      { ok: true, status: 200, body: { space: NOW_SPACE, startNow: true, token: 'jwt', wsUrl: 'wss://x', role: 'host', roomName: 'r', identity: 'did:plc:abc', handle: 'host.bsky.social' } },
    ]);
    stubMatchMedia(true);
    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    submit();
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith(`/show/${SPACE_ID}`));
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body.title).toBeUndefined();
    expect(body.startNow).toBe(true);
  });

  it('schedules an untitled show under the default title', async () => {
    const calls = mockFetchSequence([{ ok: true, status: 201, body: { space: SCHEDULED_SPACE } }]);
    render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
    fireEvent.click(screen.getByTestId('schedule-button'));
    fireEvent.change(screen.getByTestId('schedule-input'), { target: { value: '2030-01-15T14:30' } });
    fireEvent.click(screen.getByTestId('schedule-confirm'));
    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith('/stations');
    });
    const body = JSON.parse(String(calls[0].init?.body)) as { title: string };
    expect(body.title).toBe('The Alice Example show');
  });

  it('POSTs scheduledAt from the schedule sheet and navigates to /stations', async () => {
    const calls = mockFetchSequence([
      { ok: true, status: 201, body: { space: SCHEDULED_SPACE } },
    ]);

    render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
    setTitle('Scheduled space');
    fireEvent.click(screen.getByTestId('schedule-button'));
    const input = screen.getByTestId('schedule-input') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '2030-01-15T14:30' } });
    fireEvent.click(screen.getByTestId('schedule-confirm'));

    await waitFor(() => {
      expect(pushMock).toHaveBeenCalledWith('/stations');
    });
    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0].init?.body)) as {
      title: string;
      scheduledAt: string;
    };
    expect(body.title).toBe('Scheduled space');
    expect(typeof body.scheduledAt).toBe('string');
    const parsed = new Date(body.scheduledAt);
    expect(parsed.toISOString()).toBe(body.scheduledAt);
    // A scheduled show doesn't open a studio, so no join payload and no echo.
    expect(sessionStorage.getItem(`rabble_join_${SPACE_ID}`)).toBeNull();
    expect(signalEchoMock).not.toHaveBeenCalled();
  });

  describe('audience sheet', () => {
    it('shows the current audience on the pill and opens the sheet', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      const pill = screen.getByTestId('audience-pill');
      expect(pill).toHaveTextContent('Anyone can join');
      fireEvent.click(pill);
      expect(screen.getByTestId('audience-sheet')).toBeInTheDocument();
      expect(screen.getByTestId('audience-option-public')).toHaveAttribute('aria-checked', 'true');
    });

    it('saves a picked audience from the sheet and updates the pill', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      fireEvent.click(screen.getByTestId('audience-pill'));
      fireEvent.click(screen.getByTestId('audience-option-followers'));
      fireEvent.click(screen.getByTestId('audience-save'));
      expect(screen.queryByTestId('audience-sheet')).not.toBeInTheDocument();
      expect(screen.getByTestId('audience-pill')).toHaveTextContent('Your followers');
    });

    it('shows the restricted audiences to a free host as paid options that stay on Everyone', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
      fireEvent.click(screen.getByTestId('audience-pill'));
      for (const value of ['followers', 'following', 'invited']) {
        const option = screen.getByTestId(`audience-option-${value}`);
        expect(option).toHaveAttribute('aria-disabled', 'true');
        expect(option).toHaveTextContent('Paid');
      }
      expect(screen.getByTestId('audience-option-public')).not.toHaveAttribute('aria-disabled');
      fireEvent.click(screen.getByTestId('audience-option-followers'));
      expect(screen.getByTestId('audience-option-public')).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('audience-locked-note')).toHaveTextContent('paid plan');
    });

    it('keeps the audience options and the invitee remove button at a 44px touch target', async () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      fireEvent.click(screen.getByTestId('audience-pill'));
      const optionClassName = screen.getByTestId('audience-option-followers').className;
      expect(optionClassName).toContain('min-h-touch');
      expect(optionClassName).toContain('min-w-touch');

      fireEvent.click(screen.getByTestId('audience-option-invited'));
      fireEvent.change(screen.getByTestId('handle-input'), { target: { value: 'friend' } });
      await waitFor(() => expect(screen.getByTestId('handle-suggestion')).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('handle-suggestion'));
      const removeClassName = screen.getByLabelText('Remove friend.bsky.social').className;
      expect(removeClassName).toContain('min-h-touch');
      expect(removeClassName).toContain('min-w-touch');
    });

    it('includes the chosen audience in the POST body', async () => {
      const calls = mockFetchSequence([
        {
          ok: true,
          status: 200,
          body: { space: NOW_SPACE, startNow: true, token: 'jwt', wsUrl: 'wss://x', role: 'host', roomName: 'r', identity: 'did:plc:abc', handle: 'host.bsky.social' },
        },
      ]);
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      setTitle('Followers only');
      fireEvent.click(screen.getByTestId('audience-pill'));
      fireEvent.click(screen.getByTestId('audience-option-followers'));
      fireEvent.click(screen.getByTestId('audience-save'));
      submit();
      await waitFor(() => expect(pushMock).toHaveBeenCalled());
      const body = JSON.parse(String(calls[0].init?.body));
      expect(body.audience).toBe('followers');
    });

    it('adds a picked invitee and sends it as inviteDids for "People you invite"', async () => {
      const calls = mockFetchSequence([
        {
          ok: true,
          status: 200,
          body: { space: NOW_SPACE, startNow: true, token: 'jwt', wsUrl: 'wss://x', role: 'host', roomName: 'r', identity: 'did:plc:abc', handle: 'host.bsky.social' },
        },
      ]);
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      setTitle('Invite only');
      fireEvent.click(screen.getByTestId('audience-pill'));
      fireEvent.click(screen.getByTestId('audience-option-invited'));
      fireEvent.change(screen.getByTestId('handle-input'), { target: { value: 'friend' } });
      await waitFor(() => expect(screen.getByTestId('handle-suggestion')).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('handle-suggestion'));
      fireEvent.click(screen.getByTestId('audience-save'));
      expect(screen.getByTestId('audience-pill')).toHaveTextContent('People you invite');

      submit();
      await waitFor(() => expect(pushMock).toHaveBeenCalled());
      const body = JSON.parse(String(calls[0].init?.body));
      expect(body.audience).toBe('invited');
      expect(body.inviteDids).toEqual([{ did: 'did:plc:friend', handle: 'friend.bsky.social' }]);
    });

    it("OR's multiple audiences together and sends them as a combo (issue #675)", async () => {
      const calls = mockFetchSequence([
        {
          ok: true,
          status: 200,
          body: { space: NOW_SPACE, startNow: true, token: 'jwt', wsUrl: 'wss://x', role: 'host', roomName: 'r', identity: 'did:plc:abc', handle: 'host.bsky.social' },
        },
      ]);
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      setTitle('Followers or invited');
      fireEvent.click(screen.getByTestId('audience-pill'));
      fireEvent.click(screen.getByTestId('audience-option-followers'));
      fireEvent.click(screen.getByTestId('audience-option-invited'));
      fireEvent.click(screen.getByTestId('audience-save'));
      expect(screen.getByTestId('audience-pill')).toHaveTextContent('Your followers');
      expect(screen.getByTestId('audience-pill')).toHaveTextContent('People you invite');

      submit();
      await waitFor(() => expect(pushMock).toHaveBeenCalled());
      const body = JSON.parse(String(calls[0].init?.body));
      expect(body.audience).toBe('followers,invited');
    });

    it('picking Everyone clears a multi-select combo', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      fireEvent.click(screen.getByTestId('audience-pill'));
      fireEvent.click(screen.getByTestId('audience-option-followers'));
      fireEvent.click(screen.getByTestId('audience-option-following'));
      fireEvent.click(screen.getByTestId('audience-option-public'));
      fireEvent.click(screen.getByTestId('audience-save'));
      expect(screen.getByTestId('audience-pill')).toHaveTextContent('Anyone can join');
    });
  });

  describe('tags sheet', () => {
    it('opens the tags sheet, saves a tag, and shows the count on the icon', async () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      expect(screen.queryByTestId('tags-count')).not.toBeInTheDocument();

      fireEvent.click(screen.getByTestId('tags-button'));
      expect(screen.getByTestId('tags-sheet')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('tag-option-Comedy'));
      fireEvent.click(screen.getByTestId('tags-save'));

      expect(screen.queryByTestId('tags-sheet')).not.toBeInTheDocument();
      expect(screen.getByTestId('tags-count')).toHaveTextContent('1');
    });

    it('sends the picked tags with the POST body', async () => {
      const calls = mockFetchSequence([
        {
          ok: true,
          status: 200,
          body: { space: NOW_SPACE, startNow: true, token: 'jwt', wsUrl: 'wss://x', role: 'host', roomName: 'r', identity: 'did:plc:abc', handle: 'host.bsky.social' },
        },
      ]);
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      fireEvent.click(screen.getByTestId('tags-button'));
      fireEvent.click(screen.getByTestId('tag-option-Music'));
      fireEvent.click(screen.getByTestId('tags-save'));
      submit();
      await waitFor(() => expect(pushMock).toHaveBeenCalled());
      const body = JSON.parse(String(calls[0].init?.body));
      expect(body.tags).toEqual(['Music']);
    });

    it('caps the tags at three', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      fireEvent.click(screen.getByTestId('tags-button'));
      fireEvent.click(screen.getByTestId('tag-option-Comedy'));
      fireEvent.click(screen.getByTestId('tag-option-Music'));
      fireEvent.click(screen.getByTestId('tag-option-Sports'));
      const fourth = screen.getByTestId('tag-option-Gaming') as HTMLButtonElement;
      expect(fourth).toBeDisabled();
    });
  });

  describe('co-hosts sheet', () => {
    it('adds a co-host from the sheet and sends coHostDids', async () => {
      const calls = mockFetchSequence([
        {
          ok: true,
          status: 200,
          body: { space: NOW_SPACE, startNow: true, token: 'jwt', wsUrl: 'wss://x', role: 'host', roomName: 'r', identity: 'did:plc:abc', handle: 'host.bsky.social' },
        },
      ]);
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      fireEvent.click(screen.getByTestId('cohosts-button'));
      fireEvent.change(screen.getByTestId('cohost-handle-input'), { target: { value: 'friend' } });
      await waitFor(() => expect(screen.getByTestId('handle-suggestion')).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('handle-suggestion'));
      expect(screen.getByTestId('cohosts-count')).toHaveTextContent('1');
      fireEvent.click(screen.getByTestId('cohosts-save'));
      expect(screen.getByTestId('cohosts-count')).toHaveTextContent('1');

      submit();
      await waitFor(() => expect(pushMock).toHaveBeenCalled());
      const body = JSON.parse(String(calls[0].init?.body));
      expect(body.coHostDids).toEqual([{ did: 'did:plc:friend', handle: 'friend.bsky.social' }]);
    });

    it('shows the paid note instead of the search for a free host', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
      fireEvent.click(screen.getByTestId('cohosts-button'));
      expect(screen.getByTestId('cohost-locked-note')).toHaveTextContent('paid plan');
      expect(screen.getByTestId('cohost-locked-note-plans')).toHaveTextContent('See plans');
      expect(screen.queryByTestId('cohost-handle-input')).not.toBeInTheDocument();
    });
  });

  describe('weekly show allowance', () => {
    it('shows nothing for an unlimited host', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" weeklyShowUsage={{ limit: null, used: 5, resetsAt: null }} />);
      expect(screen.queryByTestId('weekly-show-usage')).not.toBeInTheDocument();
    });

    it('shows nothing when no usage was given', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
      expect(screen.queryByTestId('weekly-show-usage')).not.toBeInTheDocument();
    });

    it('shows nothing below the limit', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" weeklyShowUsage={{ limit: 3, used: 1, resetsAt: null }} />);
      expect(screen.queryByTestId('weekly-show-usage')).not.toBeInTheDocument();
    });

    it('shows the limit message and when the next slot opens, at the limit', () => {
      render(
        <CreateSpaceForm
          defaultTitle="The Alice Example show"
          weeklyShowUsage={{ limit: 3, used: 3, resetsAt: '2026-12-05T00:00:00.000Z' }}
        />
      );
      const note = screen.getByTestId('weekly-show-usage');
      expect(note).toHaveAttribute('role', 'alert');
      expect(note).toHaveTextContent("You've aired 3 shows this week, the most your plan allows.");
      expect(note).toHaveTextContent('Your next slot opens');
    });
  });

  describe('submit button press/hover feedback (DESIGN.md Motion & Micro-interaction)', () => {
    it('gives the submit button hover/press transition classes', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
      const className = screen.getByTestId('submit-button').className;
      expect(className).toContain('pressable');
    });
  });
});
