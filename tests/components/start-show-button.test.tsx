// tests/components/start-show-button.test.tsx
//
// A new show starts on the Start a show form (/stations/new). Reopening a
// show the host already has (spaceId) is still one tap: it reopens the
// show off air, hands the host token to the show page through
// sessionStorage, and navigates there.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SIGNAL_OUT_MS } from '@/components/ui/SignalMark';

const pushMock = vi.fn();
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}));

const signalEchoMock = vi.fn();
const activeRoomMock = vi.fn();
vi.mock('@/components/ActiveRoomProvider', () => ({
  useActiveRoomOptional: () => activeRoomMock(),
}));

import { StartShowButton } from '@/components/StartShowButton';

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
  signalEchoMock.mockReset();
  activeRoomMock.mockReset();
  activeRoomMock.mockReturnValue({ signalEcho: signalEchoMock });
  sessionStorage.clear();
  stubMatchMedia(false);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function startResponse() {
  return {
    ok: true,
    status: 201,
    json: async () => ({
      space: { id: 'sp-new' },
      startNow: true,
      token: 'jwt',
      wsUrl: 'wss://livekit.example',
      role: 'host',
      roomName: 'space-sp-new',
      identity: 'did:plc:me',
      handle: 'me.bsky.social',
      displayName: 'Me',
      avatarUrl: null,
    }),
  };
}

describe('<StartShowButton />', () => {
  it('opens the Start a show form for a new show, without creating anything', () => {
    global.fetch = vi.fn() as unknown as typeof fetch;
    render(<StartShowButton />);
    const link = screen.getByTestId('start-show-button');
    expect(link.tagName).toBe('A');
    expect(link).toHaveAttribute('href', '/stations/new');
    fireEvent.click(link);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('is a 44px touch target', () => {
    render(<StartShowButton />);
    expect(screen.getByTestId('start-show-button').className).toContain('min-h-touch');
  });
});

describe('<StartShowButton spaceId /> one-tap reopen', () => {
  it('reopens the show with startNow and jumps into the room', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn().mockResolvedValue(startResponse()) as unknown as typeof fetch;

    render(<StartShowButton spaceId="sp-new" />);
    fireEvent.click(screen.getByTestId('start-show-button'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGNAL_OUT_MS);
    });

    expect(pushMock).toHaveBeenCalledWith('/show/sp-new');
    const [url, init] = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe('/api/spaces');
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ startNow: true, spaceId: 'sp-new' });
    const stored = JSON.parse(sessionStorage.getItem('rabble_join_sp-new') ?? '{}');
    expect(stored.token).toBe('jwt');
    expect(stored.role).toBe('host');
    // issue #352: the header logo echoes `signal-out` once the show exists.
    expect(signalEchoMock).toHaveBeenCalledWith('out');
  });

  it("plays the button's own arc from the moment of press, and waits for it before navigating (issue #424)", async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn().mockResolvedValue(startResponse()) as unknown as typeof fetch;

    render(<StartShowButton spaceId="sp-new" />);
    fireEvent.click(screen.getByTestId('start-show-button'));

    // The arc plays from the instant of press, not once the request resolves.
    expect(
      screen.getByTestId('start-show-button').querySelector('.signal-arc[data-anim="out"]')
    ).toBeTruthy();
    expect(pushMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SIGNAL_OUT_MS - 1);
    });
    expect(pushMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(pushMock).toHaveBeenCalledWith('/show/sp-new');
  });

  it('navigates immediately under reduced motion, with no arc and no wait (issue #424)', async () => {
    stubMatchMedia(true);
    global.fetch = vi.fn().mockResolvedValue(startResponse()) as unknown as typeof fetch;

    render(<StartShowButton spaceId="sp-new" />);
    fireEvent.click(screen.getByTestId('start-show-button'));

    expect(
      screen.getByTestId('start-show-button').querySelector('.signal-arc')
    ).not.toBeInTheDocument();
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/show/sp-new'));
  });

  it('surfaces an error when the request fails', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'token_failed', message: 'LiveKit is down' }),
    }) as unknown as typeof fetch;

    render(<StartShowButton spaceId="sp-new" />);
    fireEvent.click(screen.getByTestId('start-show-button'));
    await waitFor(() =>
      expect(screen.getByTestId('start-show-error')).toHaveTextContent('LiveKit is down')
    );
    expect(pushMock).not.toHaveBeenCalled();
    expect(signalEchoMock).not.toHaveBeenCalled();
  });

  it('re-enables the button after a failed request so the host can retry', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'token_failed', message: 'LiveKit is down' }),
    }) as unknown as typeof fetch;

    render(<StartShowButton spaceId="sp-new" />);
    const button = screen.getByTestId('start-show-button');
    fireEvent.click(button);
    await waitFor(() =>
      expect(screen.getByTestId('start-show-error')).toHaveTextContent('LiveKit is down')
    );

    expect(screen.getByTestId('start-show-button')).toBeEnabled();
    expect(screen.getByTestId('start-show-button')).toHaveTextContent('Start a show');

    fireEvent.click(screen.getByTestId('start-show-button'));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledTimes(2));
  });

  it('re-enables the button when the API answers without a space id', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ message: 'no space came back' }),
    }) as unknown as typeof fetch;

    render(<StartShowButton spaceId="sp-new" />);
    fireEvent.click(screen.getByTestId('start-show-button'));
    await waitFor(() =>
      expect(screen.getByTestId('start-show-error')).toHaveTextContent('no space came back')
    );

    expect(screen.getByTestId('start-show-button')).toBeEnabled();
    expect(screen.getByTestId('start-show-button')).toHaveTextContent('Start a show');
  });

  it('sends signed-out users to login', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({ error: 'unauthorized' }),
    }) as unknown as typeof fetch;

    render(<StartShowButton spaceId="sp-new" />);
    fireEvent.click(screen.getByTestId('start-show-button'));
    await waitFor(() => expect(pushMock).toHaveBeenCalledWith('/login?next=%2Fme'));
  });

  it('is a 44px touch target', () => {
    render(<StartShowButton spaceId="sp-new" />);
    expect(screen.getByTestId('start-show-button').className).toContain('min-h-touch');
  });
});

describe('<StartShowButton spaceId />', () => {
  it('asks the API to reopen that show', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => ({ space: { id: 'sp2' } }),
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StartShowButton spaceId="sp2" label="Custom label" />);
    fireEvent.click(screen.getByTestId('start-show-button'));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(init.body as string)).toEqual({ startNow: true, spaceId: 'sp2' });
    vi.unstubAllGlobals();
  });
});

describe('<StartShowButton /> while already hosting a show', () => {
  it('links back to the studio instead of starting another show (issue #417)', () => {
    activeRoomMock.mockReturnValue({
      signalEcho: signalEchoMock,
      session: { spaceId: 'sp-live', isHost: true, isLive: true },
    });
    render(<StartShowButton />);
    expect(screen.queryByText('Start a show')).not.toBeInTheDocument();
    const back = screen.getByTestId('start-show-button');
    expect(back).toHaveAttribute('href', '/show/sp-live');
  });

  it('ignores a spaceId prop and links back to the session, not the prop (issue #417)', () => {
    activeRoomMock.mockReturnValue({
      signalEcho: signalEchoMock,
      session: { spaceId: 'sp-live', isHost: true, isLive: true },
    });
    render(<StartShowButton spaceId="sp-other" label="Reopen" />);
    const back = screen.getByTestId('start-show-button');
    expect(back).toHaveAttribute('href', '/show/sp-live');
  });
});
