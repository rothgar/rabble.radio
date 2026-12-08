// tests/components/create-space-form.test.tsx
//
// Exercises the Start a show form:
// - Default mode is "Start now" with no schedule input visible, and no
//   description field at all.
// - "Schedule for later" sits beside "Start now"; it reveals the datetime
//   input for a paid host, and for a free host stays on "Start now" and
//   explains it's part of a paid plan. The restricted audiences work the
//   same way.
// - Default schedule value is the next local 15-minute boundary.
// - Submitting in now mode POSTs { title?, startNow: true, tags, audience }
//   and stores the join payload in sessionStorage under
//   `rabble_join_<spaceId>` before navigating to /show/<id>; a blank title
//   is left out so the server names the show after the host.
// - Submitting in schedule mode POSTs { title, scheduledAt } and navigates
//   to /stations.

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
  it('defaults to Start now mode and hides the schedule input', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    const submit = screen.getByTestId('submit-button');
    expect(submit).toHaveTextContent('Start now');
    expect(screen.queryByTestId('schedule-input')).not.toBeInTheDocument();
  });

  it('has no description field', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
    expect(screen.queryByTestId('description-input')).not.toBeInTheDocument();
    expect(screen.queryByText(/Description/)).not.toBeInTheDocument();
  });

  it('switches to schedule mode for a paid host', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
    expect(screen.queryByTestId('paid-tag')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mode-option-schedule'));
    expect(screen.getByTestId('mode-option-schedule')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('schedule-input')).toBeInTheDocument();
    expect(screen.getByTestId('submit-button')).toHaveTextContent('Schedule');
    fireEvent.click(screen.getByTestId('mode-option-now'));
    expect(screen.queryByTestId('schedule-input')).not.toBeInTheDocument();
  });

  it('shows scheduling to a free host as a paid option that stays on Start now', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    const schedule = screen.getByTestId('mode-option-schedule');
    expect(schedule).toHaveAttribute('aria-disabled', 'true');
    expect(schedule).toHaveTextContent('Paid');
    fireEvent.click(schedule);
    expect(screen.queryByTestId('schedule-input')).not.toBeInTheDocument();
    expect(screen.getByTestId('mode-option-now')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('schedule-locked-note')).toHaveTextContent('paid plan');
  });

  it('keeps the When options at a 44px touch target', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    for (const id of ['mode-option-now', 'mode-option-schedule']) {
      expect(screen.getByTestId(id).className).toContain('min-h-touch');
    }
  });

  it('uses a 15-minute boundary as the default schedule value', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
    fireEvent.click(screen.getByTestId('mode-option-schedule'));
    const input = screen.getByTestId(
      'schedule-input'
    ) as HTMLInputElement;
    expect(input).toHaveAttribute('step', '900');
    expect(input.value).not.toBe('');
    // The value is formatted as YYYY-MM-DDTHH:mm; the minute portion must
    // be a multiple of 15.
    const value = input.value;
    expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    const minutes = Number(value.slice(14, 16));
    expect(minutes % 15).toBe(0);
    // And the default must be in the future relative to now.
    const candidate = new Date(value);
    expect(candidate.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('POSTs startNow: true in now mode, stores join payload, and navigates to the space', async () => {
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

  it('still needs a title to schedule a show', () => {
    mockFetchSequence([{ ok: true, status: 201, body: { space: SCHEDULED_SPACE } }]);
    render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
    fireEvent.click(screen.getByTestId('mode-option-schedule'));
    fireEvent.submit(screen.getByTestId('submit-button').closest('form')!);
    expect(screen.getByTestId('form-error')).toHaveTextContent('title');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('POSTs scheduledAt in schedule mode and navigates to /stations', async () => {
    const calls = mockFetchSequence([
      { ok: true, status: 201, body: { space: SCHEDULED_SPACE } },
    ]);

    render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
    setTitle('Scheduled space');
    fireEvent.click(screen.getByTestId('mode-option-schedule'));
    const input = screen.getByTestId(
      'schedule-input'
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '2030-01-15T14:30' } });
    submit();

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
    // And there must be no join payload stored for scheduled spaces.
    expect(sessionStorage.getItem(`rabble_join_${SPACE_ID}`)).toBeNull();
    // A scheduled show doesn't open a studio, so the header doesn't echo.
    expect(signalEchoMock).not.toHaveBeenCalled();
  });

  describe('audience (issue #331)', () => {
    it('shows the restricted audiences to a free host as paid options that stay on Everyone', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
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

    it('hides the audience picker in schedule mode', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      expect(screen.getByTestId('audience-picker')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('mode-option-schedule'));
      expect(screen.queryByTestId('audience-picker')).not.toBeInTheDocument();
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
      fireEvent.click(screen.getByTestId('audience-option-followers'));
      submit();
      await waitFor(() => expect(pushMock).toHaveBeenCalled());
      const body = JSON.parse(String(calls[0].init?.body));
      expect(body.audience).toBe('followers');
      expect(body.inviteDids).toBeUndefined();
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
      fireEvent.click(screen.getByTestId('audience-option-invited'));
      fireEvent.change(screen.getByTestId('handle-input'), { target: { value: 'friend' } });
      await waitFor(() => expect(screen.getByTestId('handle-suggestion')).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('handle-suggestion'));
      expect(screen.getByTestId('audience-invitee')).toHaveTextContent('@friend.bsky.social');

      submit();
      await waitFor(() => expect(pushMock).toHaveBeenCalled());
      const body = JSON.parse(String(calls[0].init?.body));
      expect(body.audience).toBe('invited');
      expect(body.inviteDids).toEqual([{ did: 'did:plc:friend', handle: 'friend.bsky.social' }]);
    });

    it('removes an invitee from the list', async () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      fireEvent.click(screen.getByTestId('audience-option-invited'));
      fireEvent.change(screen.getByTestId('handle-input'), { target: { value: 'friend' } });
      await waitFor(() => expect(screen.getByTestId('handle-suggestion')).toBeInTheDocument());
      fireEvent.click(screen.getByTestId('handle-suggestion'));
      expect(screen.getByTestId('audience-invitee')).toBeInTheDocument();

      fireEvent.click(screen.getByLabelText('Remove friend.bsky.social'));
      expect(screen.queryByTestId('audience-invitee')).not.toBeInTheDocument();
    });

    it('OR\'s multiple audiences together and sends them as a combo (issue #675)', async () => {
      const calls = mockFetchSequence([
        {
          ok: true,
          status: 200,
          body: { space: NOW_SPACE, startNow: true, token: 'jwt', wsUrl: 'wss://x', role: 'host', roomName: 'r', identity: 'did:plc:abc', handle: 'host.bsky.social' },
        },
      ]);
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      setTitle('Followers or invited');
      fireEvent.click(screen.getByTestId('audience-option-followers'));
      fireEvent.click(screen.getByTestId('audience-option-invited'));
      expect(screen.getByTestId('audience-option-followers')).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('audience-option-invited')).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('audience-option-public')).toHaveAttribute('aria-checked', 'false');

      submit();
      await waitFor(() => expect(pushMock).toHaveBeenCalled());
      const body = JSON.parse(String(calls[0].init?.body));
      expect(body.audience).toBe('followers,invited');
    });

    it('picking Everyone clears a multi-select combo', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      fireEvent.click(screen.getByTestId('audience-option-followers'));
      fireEvent.click(screen.getByTestId('audience-option-following'));
      fireEvent.click(screen.getByTestId('audience-option-public'));
      expect(screen.getByTestId('audience-option-public')).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('audience-option-followers')).toHaveAttribute('aria-checked', 'false');
      expect(screen.getByTestId('audience-option-following')).toHaveAttribute('aria-checked', 'false');
    });

    it('unchecking the last selected mode falls back to Everyone', () => {
      render(<CreateSpaceForm defaultTitle="The Alice Example show" paidFeatures />);
      fireEvent.click(screen.getByTestId('audience-option-followers'));
      expect(screen.getByTestId('audience-option-public')).toHaveAttribute('aria-checked', 'false');
      fireEvent.click(screen.getByTestId('audience-option-followers'));
      expect(screen.getByTestId('audience-option-public')).toHaveAttribute('aria-checked', 'true');
      expect(screen.getByTestId('audience-option-followers')).toHaveAttribute('aria-checked', 'false');
    });
  });
});

describe('weekly show allowance (issue #479)', () => {
  it('shows nothing for an unlimited host', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" weeklyShowUsage={{ limit: null, used: 5, resetsAt: null }} />);
    expect(screen.queryByTestId('weekly-show-usage')).not.toBeInTheDocument();
  });

  it('shows nothing when no usage was given', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    expect(screen.queryByTestId('weekly-show-usage')).not.toBeInTheDocument();
  });

  it('shows how many shows are left this week', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" weeklyShowUsage={{ limit: 3, used: 1, resetsAt: null }} />);
    expect(screen.getByTestId('weekly-show-usage')).toHaveTextContent('2 shows left this week.');
  });

  it('uses singular wording for exactly one show left', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" weeklyShowUsage={{ limit: 3, used: 2, resetsAt: null }} />);
    expect(screen.getByTestId('weekly-show-usage')).toHaveTextContent('1 show left this week.');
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

describe('CreateSpaceForm submit button press/hover feedback (DESIGN.md Motion & Micro-interaction)', () => {
  it('gives the submit button hover/press transition classes', () => {
    render(<CreateSpaceForm defaultTitle="The Alice Example show" />);
    const className = screen.getByTestId('submit-button').className;
    expect(className).toContain('pressable');
  });
});
