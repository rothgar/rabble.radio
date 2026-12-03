// tests/components/active-room-provider.test.tsx
//
// ActiveRoomProvider owns the LiveKit connection so it survives navigating
// away from /show/[id] (issue #7). These tests exercise join/leave and the
// "one room at a time" rule against a fake Room, without a real
// RTCPeerConnection.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import type { ReactElement } from 'react';
import {
  ActiveRoomProvider,
  useActiveRoom,
  type JoinPayload,
} from '@/components/ActiveRoomProvider';

const boundary = vi.hoisted(() => {
  const instances: Array<{
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    startAudio: ReturnType<typeof vi.fn>;
  }> = [];
  const audioRendererCalls: Array<{ muted?: boolean }> = [];
  let nextConnectResult: 'resolve' | 'reject' = 'resolve';

  class FakeRoom {
    connect = vi.fn(async () => {
      if (nextConnectResult === 'reject') throw new Error('bad token');
    });
    disconnect = vi.fn();
    startAudio = vi.fn(async () => {});
    constructor() {
      instances.push(this);
    }
  }

  return {
    FakeRoom,
    instances,
    audioRendererCalls,
    failNextConnect: (): void => {
      nextConnectResult = 'reject';
    },
    reset: (): void => {
      instances.length = 0;
      audioRendererCalls.length = 0;
      nextConnectResult = 'resolve';
    },
  };
});

let pathname = '/stations';

vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
}));

vi.mock('livekit-client', () => ({ Room: boundary.FakeRoom }));

vi.mock('@livekit/components-react', async () => {
  const React = await import('react');
  return {
    RoomContext: {
      Provider: ({ children }: { children: React.ReactNode }) =>
        React.createElement(React.Fragment, null, children),
    },
    RoomAudioRenderer: (props: { muted?: boolean }) => {
      boundary.audioRendererCalls.push(props);
      return null;
    },
  };
});

// navigator.mediaSession / MediaMetadata: present in real mobile and desktop
// browsers, absent in happy-dom, so the lock-screen controls effect
// (issue #382) needs its own fakes rather than relying on jsdom/happy-dom.
const mediaSessionHandlers = vi.hoisted(() => new Map<string, (() => void) | null>());

class FakeMediaMetadata {
  constructor(public init: Record<string, unknown>) {}
}

const fakeMediaSession = {
  metadata: null as unknown,
  playbackState: 'none' as string,
  setActionHandler: vi.fn((action: string, handler: (() => void) | null) => {
    mediaSessionHandlers.set(action, handler);
  }),
};

Object.defineProperty(navigator, 'mediaSession', {
  value: fakeMediaSession,
  configurable: true,
});
Object.defineProperty(globalThis, 'MediaMetadata', {
  value: FakeMediaMetadata,
  configurable: true,
  writable: true,
});

const PAYLOAD: JoinPayload = {
  spaceId: 'sp1',
  token: 't1',
  wsUrl: 'wss://livekit.example.com',
  role: 'host',
  identity: 'did:plc:host1',
  isHost: true,
  handle: 'host.bsky.social',
  displayName: 'Host',
  avatarUrl: null,
  title: 'Test show',
  host: { handle: 'host.bsky.social', displayName: 'Host' },
  shareableUrl: 'https://rabble.example/show/sp1',
  isLive: true,
};

function Harness(): ReactElement {
  const { session, connectionError, barVisible, muted, join, leave, setHost, setMuted } = useActiveRoom();
  return (
    <div>
      <p data-testid="session">{session ? JSON.stringify(session) : 'none'}</p>
      <p data-testid="error">{connectionError ?? 'none'}</p>
      <p data-testid="bar-visible">{String(barVisible)}</p>
      <p data-testid="muted">{String(muted)}</p>
      <button onClick={() => join(PAYLOAD)} data-testid="join">
        join
      </button>
      <button onClick={() => join({ ...PAYLOAD, spaceId: 'sp2', title: 'Other show' })} data-testid="join-other">
        join other
      </button>
      <button onClick={leave} data-testid="leave">
        leave
      </button>
      <button
        onClick={() => setHost({ handle: 'claimer.bsky.social', displayName: 'Claimer', avatarUrl: null })}
        data-testid="set-host"
      >
        set host
      </button>
      <button onClick={() => setMuted(true)} data-testid="mute">
        mute
      </button>
      <button onClick={() => setMuted(false)} data-testid="unmute">
        unmute
      </button>
    </div>
  );
}

function renderHarness(): ReturnType<typeof render> {
  return render(
    <ActiveRoomProvider>
      <Harness />
    </ActiveRoomProvider>
  );
}

beforeEach(() => {
  boundary.reset();
  pathname = '/stations';
  mediaSessionHandlers.clear();
  fakeMediaSession.metadata = null;
  fakeMediaSession.playbackState = 'none';
  fakeMediaSession.setActionHandler.mockClear();
});

describe('<ActiveRoomProvider />', () => {
  it('has no session before anyone joins', () => {
    renderHarness();
    expect(screen.getByTestId('session').textContent).toBe('none');
  });

  it('connects a new Room and exposes the session once joined', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));

    await waitFor(() => {
      expect(boundary.instances).toHaveLength(1);
    });
    expect(boundary.instances[0].connect).toHaveBeenCalledWith('wss://livekit.example.com', 't1');
    expect(screen.getByTestId('session').textContent).toContain('"spaceId":"sp1"');
  });

  it('disconnects the previous room when joining a different show', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));
    const first = boundary.instances[0];

    fireEvent.click(screen.getByTestId('join-other'));
    await waitFor(() => expect(boundary.instances).toHaveLength(2));

    expect(first.disconnect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('session').textContent).toContain('"spaceId":"sp2"');
  });

  it('disconnects the room and clears the session on leave', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));

    fireEvent.click(screen.getByTestId('leave'));
    expect(boundary.instances[0].disconnect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('session').textContent).toBe('none');
  });

  it('surfaces a connect failure as connectionError', async () => {
    boundary.failNextConnect();
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));

    await waitFor(() => {
      expect(screen.getByTestId('error').textContent).toBe('bad token');
    });
  });

  it('barVisible is false with no session, even off the show route', () => {
    pathname = '/stations';
    renderHarness();
    expect(screen.getByTestId('bar-visible').textContent).toBe('false');
  });

  it('barVisible is true once joined and off the session\'s own show page', async () => {
    pathname = '/stations';
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(screen.getByTestId('session').textContent).toContain('sp1'));
    expect(screen.getByTestId('bar-visible').textContent).toBe('true');
  });

  it('barVisible is false on the session\'s own show page', async () => {
    pathname = '/show/sp1';
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(screen.getByTestId('session').textContent).toContain('sp1'));
    expect(screen.getByTestId('bar-visible').textContent).toBe('false');
  });

  it('barVisible is false while the connect attempt has failed', async () => {
    boundary.failNextConnect();
    pathname = '/stations';
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(screen.getByTestId('error').textContent).toBe('bad token'));
    expect(screen.getByTestId('bar-visible').textContent).toBe('false');
  });

  it("setHost updates the session's host (issue #317: claiming a hostless show)", async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(screen.getByTestId('session').textContent).toContain('sp1'));

    fireEvent.click(screen.getByTestId('set-host'));

    expect(screen.getByTestId('session').textContent).toContain('"handle":"claimer.bsky.social"');
    expect(screen.getByTestId('session').textContent).toContain('"displayName":"Claimer"');
  });

  it('setHost is a no-op with no active session', () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('set-host'));
    expect(screen.getByTestId('session').textContent).toBe('none');
  });

  it('passes the muted state through to RoomAudioRenderer and defaults to unmuted', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));

    expect(screen.getByTestId('muted').textContent).toBe('false');
    expect(boundary.audioRendererCalls.at(-1)).toEqual({ muted: false });

    fireEvent.click(screen.getByTestId('mute'));

    expect(screen.getByTestId('muted').textContent).toBe('true');
    await waitFor(() => expect(boundary.audioRendererCalls.at(-1)).toEqual({ muted: true }));
  });

  it("wires Media Session metadata and maps its play/pause actions onto the room's mute (issue #382)", async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(screen.getByTestId('session').textContent).toContain('sp1'));

    expect(fakeMediaSession.metadata).toBeInstanceOf(FakeMediaMetadata);
    expect((fakeMediaSession.metadata as FakeMediaMetadata).init).toMatchObject({ title: 'Test show' });
    expect(fakeMediaSession.playbackState).toBe('playing');

    act(() => mediaSessionHandlers.get('pause')?.());
    expect(screen.getByTestId('muted').textContent).toBe('true');

    act(() => mediaSessionHandlers.get('play')?.());
    expect(screen.getByTestId('muted').textContent).toBe('false');
  });

  it('clears Media Session metadata and action handlers on leave', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(screen.getByTestId('session').textContent).toContain('sp1'));

    fireEvent.click(screen.getByTestId('leave'));

    expect(fakeMediaSession.metadata).toBeNull();
    expect(mediaSessionHandlers.get('play')).toBeNull();
    expect(mediaSessionHandlers.get('pause')).toBeNull();
  });

  it('resumes audio on returning to the foreground when not muted', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));
    const room = boundary.instances[0];

    document.dispatchEvent(new Event('visibilitychange'));

    await waitFor(() => expect(room.startAudio).toHaveBeenCalledTimes(1));
  });

  it('does not undo a lock-screen mute by resuming audio on returning to the foreground', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));
    const room = boundary.instances[0];

    fireEvent.click(screen.getByTestId('mute'));
    document.dispatchEvent(new Event('visibilitychange'));

    expect(room.startAudio).not.toHaveBeenCalled();
  });
});
