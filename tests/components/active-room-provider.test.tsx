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
  useHeaderLogoMotion,
  type JoinPayload,
} from '@/components/ActiveRoomProvider';
import { MIC_STORAGE_KEY } from '@/lib/mic-preference';

const boundary = vi.hoisted(() => {
  const instances: Array<{
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    startAudio: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
    emitConnected: () => void;
    options: Record<string, unknown>;
  }> = [];
  const audioRendererCalls: Array<{ muted?: boolean }> = [];
  let nextConnectResult: 'resolve' | 'reject' = 'resolve';

  class FakeRoom {
    connect = vi.fn(async () => {
      if (nextConnectResult === 'reject') throw new Error('bad token');
    });
    disconnect = vi.fn();
    startAudio = vi.fn(async () => {});
    handlers = new Map<string, () => void>();
    once = vi.fn((event: string, cb: () => void) => {
      this.handlers.set(event, cb);
    });
    /** Simulates the SDK emitting RoomEvent.Connected, for the `connecting` tests. */
    emitConnected(): void {
      this.handlers.get('connected')?.();
    }
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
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
const routerPush = vi.fn();

vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: routerPush }),
}));

vi.mock('livekit-client', () => ({
  Room: boundary.FakeRoom,
  RoomEvent: { Connected: 'connected' },
}));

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
  const {
    session,
    connectionError,
    barVisible,
    muted,
    connecting,
    echo,
    signalEcho,
    join,
    leave,
    setHost,
    setMuted,
    setLastOnStage,
    demoteToAudience,
  } = useActiveRoom();
  return (
    <div>
      <p data-testid="session">{session ? JSON.stringify(session) : 'none'}</p>
      <p data-testid="error">{connectionError ?? 'none'}</p>
      <p data-testid="bar-visible">{String(barVisible)}</p>
      <p data-testid="muted">{String(muted)}</p>
      <p data-testid="connecting">{String(connecting)}</p>
      <p data-testid="echo">{echo ? `${echo.motion}:${echo.key}` : 'none'}</p>
      <button onClick={() => signalEcho('out')} data-testid="signal-echo-out">
        signal echo out
      </button>
      <button onClick={() => join(PAYLOAD)} data-testid="join">
        join
      </button>
      <button
        onClick={() => join({ ...PAYLOAD, isHost: false, role: 'audience' })}
        data-testid="join-audience"
      >
        join as audience
      </button>
      <button onClick={() => join({ ...PAYLOAD, spaceId: 'sp2', title: 'Other show' })} data-testid="join-other">
        join other
      </button>
      <button onClick={leave} data-testid="leave">
        leave
      </button>
      <button
        onClick={() => setHost({ handle: 'claimer.bsky.social', displayName: 'Claimer', avatarUrl: null, planBadge: null })}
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
      <button onClick={() => setLastOnStage(true)} data-testid="set-last-on-stage">
        set last on stage
      </button>
      <button onClick={demoteToAudience} data-testid="demote">
        demote to audience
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

/** Stands in for whichever header is on screen (SiteHeader or NocturneShell). */
function LogoHarness(): ReactElement {
  const { motion } = useHeaderLogoMotion();
  return <p data-testid="logo-motion">{motion ?? 'none'}</p>;
}

beforeEach(() => {
  boundary.reset();
  pathname = '/stations';
  routerPush.mockClear();
  mediaSessionHandlers.clear();
  fakeMediaSession.metadata = null;
  fakeMediaSession.playbackState = 'none';
  fakeMediaSession.setActionHandler.mockClear();
  window.localStorage.clear();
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

  it('disconnects the previous room when joining a different show as a listener (no gate)', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join-audience'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));
    const first = boundary.instances[0];

    fireEvent.click(screen.getByTestId('join-other'));
    await waitFor(() => expect(boundary.instances).toHaveLength(2));

    expect(first.disconnect).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('session').textContent).toContain('"spaceId":"sp2"');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  // issue #418: a host joining a different show would otherwise be dropped
  // from their own in silence — the webhook takes it off air a few seconds
  // later with nobody told. Gated in join() itself, the one place every path
  // that swaps rooms goes through.
  describe('leaving a hosted show to join another', () => {
    it('asks instead of swapping immediately, and keeps the hosted room connected', async () => {
      renderHarness();
      fireEvent.click(screen.getByTestId('join'));
      await waitFor(() => expect(boundary.instances).toHaveLength(1));
      const first = boundary.instances[0];

      fireEvent.click(screen.getByTestId('join-other'));

      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(boundary.instances).toHaveLength(1);
      expect(first.disconnect).not.toHaveBeenCalled();
      expect(screen.getByTestId('session').textContent).toContain('"spaceId":"sp1"');
    });

    it('says the show stays open when another speaker remains on stage', () => {
      renderHarness();
      fireEvent.click(screen.getByTestId('join'));
      fireEvent.click(screen.getByTestId('join-other'));

      expect(screen.getByRole('dialog')).toHaveTextContent(
        "Joining Other show means leaving this show. It stays open, and you can come back from your shows list."
      );
    });

    it('warns it will end the show when the host is alone on stage', () => {
      renderHarness();
      fireEvent.click(screen.getByTestId('join'));
      fireEvent.click(screen.getByTestId('set-last-on-stage'));
      fireEvent.click(screen.getByTestId('join-other'));

      expect(screen.getByRole('dialog')).toHaveTextContent(
        "You're the last one on stage. Joining Other show will end this show."
      );
    });

    it('"Stay" cancels the join, leaves the hosted room connected, and returns to it', async () => {
      renderHarness();
      fireEvent.click(screen.getByTestId('join'));
      await waitFor(() => expect(boundary.instances).toHaveLength(1));
      const first = boundary.instances[0];

      fireEvent.click(screen.getByTestId('join-other'));
      fireEvent.click(screen.getByTestId('switch-show-stay'));

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(boundary.instances).toHaveLength(1);
      expect(first.disconnect).not.toHaveBeenCalled();
      expect(routerPush).toHaveBeenCalledWith('/show/sp1');
    });

    it('closes on Escape the same way as "Stay"', async () => {
      renderHarness();
      fireEvent.click(screen.getByTestId('join'));
      await waitFor(() => expect(boundary.instances).toHaveLength(1));

      fireEvent.click(screen.getByTestId('join-other'));
      fireEvent.keyDown(document.body, { key: 'Escape' });

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(routerPush).toHaveBeenCalledWith('/show/sp1');
    });

    it('"Join" disconnects the hosted room and connects the new one', async () => {
      renderHarness();
      fireEvent.click(screen.getByTestId('join'));
      await waitFor(() => expect(boundary.instances).toHaveLength(1));
      const first = boundary.instances[0];

      fireEvent.click(screen.getByTestId('join-other'));
      fireEvent.click(screen.getByTestId('switch-show-join'));

      await waitFor(() => expect(boundary.instances).toHaveLength(2));
      expect(first.disconnect).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('session').textContent).toContain('"spaceId":"sp2"');
      expect(screen.queryByRole('dialog')).toBeNull();
    });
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

  // issue #352: the header logo repeats `signal-in` for as long as `connecting`
  // is true — the one allowed repeat, because it is a loading state that ends.
  it('is connecting from join until the room connects', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));
    expect(screen.getByTestId('connecting').textContent).toBe('true');

    act(() => boundary.instances[0].emitConnected());
    expect(screen.getByTestId('connecting').textContent).toBe('false');
  });

  // Review round 1 (reviewer, t10): the connecting repeat just stops the
  // instant `connecting` goes false, which can cut the loop off mid-cycle
  // instead of the arcs "coming in and settling" DESIGN.md describes. A
  // successful connect fires one more `in` echo so the header plays a full,
  // clean landing pass rather than snapping to rest wherever the loop was.
  it('echoes a one-shot `in` landing pass when the room connects', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));
    expect(screen.getByTestId('echo').textContent).toBe('none');

    act(() => boundary.instances[0].emitConnected());
    expect(screen.getByTestId('echo').textContent).toBe('in:1');
  });

  it('stops connecting when the connect attempt fails', async () => {
    boundary.failNextConnect();
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));

    await waitFor(() => expect(screen.getByTestId('error').textContent).toBe('bad token'));
    expect(screen.getByTestId('connecting').textContent).toBe('false');
    expect(screen.getByTestId('echo').textContent).toBe('none');
  });

  it('stops connecting on leave', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));

    fireEvent.click(screen.getByTestId('leave'));
    expect(screen.getByTestId('connecting').textContent).toBe('false');
  });

  // issue #352: StartShowButton and the on-air toggle have no connecting
  // phase of their own, so they tell the header to echo the motion directly.
  it('signalEcho sets echo to the given motion, bumping the key each call so a replay restarts the animation', () => {
    renderHarness();
    expect(screen.getByTestId('echo').textContent).toBe('none');

    fireEvent.click(screen.getByTestId('signal-echo-out'));
    expect(screen.getByTestId('echo').textContent).toBe('out:1');

    fireEvent.click(screen.getByTestId('signal-echo-out'));
    expect(screen.getByTestId('echo').textContent).toBe('out:2');
  });

  // issue #352, design-system review round 1 (t5): an echo already set
  // before a header mounts (SiteHeader unmounting mid-connect, NocturneShell
  // taking over — or simply a later page's SiteHeader mounting fresh) is not
  // a new action; only an echo that arrives after mount is.
  it("useHeaderLogoMotion doesn't replay a stale echo on a later mount, but does play a new one", () => {
    const { rerender } = render(
      <ActiveRoomProvider>
        <Harness />
      </ActiveRoomProvider>
    );
    fireEvent.click(screen.getByTestId('signal-echo-out'));
    expect(screen.getByTestId('echo').textContent).toBe('out:1');

    rerender(
      <ActiveRoomProvider>
        <Harness />
        <LogoHarness />
      </ActiveRoomProvider>
    );
    expect(screen.getByTestId('logo-motion').textContent).toBe('none');

    fireEvent.click(screen.getByTestId('signal-echo-out'));
    expect(screen.getByTestId('logo-motion').textContent).toBe('out');
  });

  // issue #443: a saved microphone device is passed to the Room so the host
  // isn't switched to whatever device happens to be the OS default.
  it('passes a saved mic deviceId as audioCaptureDefaults when joining', async () => {
    window.localStorage.setItem(MIC_STORAGE_KEY, JSON.stringify({ enabled: true, deviceId: 'mic-42' }));
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));

    await waitFor(() => expect(boundary.instances).toHaveLength(1));
    expect(boundary.instances[0].options.audioCaptureDefaults).toEqual({ deviceId: 'mic-42' });
  });

  it('omits audioCaptureDefaults with no saved mic preference', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));

    await waitFor(() => expect(boundary.instances).toHaveLength(1));
    expect(boundary.instances[0].options.audioCaptureDefaults).toBeUndefined();
  });

  describe('demoteToAudience (issue #814)', () => {
    it('drops a host session to the audience when the server removes the co-host', async () => {
      renderHarness();
      fireEvent.click(screen.getByTestId('join'));
      await waitFor(() => expect(boundary.instances).toHaveLength(1));

      // A joined host starts as a host.
      expect(screen.getByTestId('session').textContent).toContain('"isHost":true');
      expect(screen.getByTestId('session').textContent).toContain('"role":"host"');

      fireEvent.click(screen.getByTestId('demote'));

      const sessionText = screen.getByTestId('session').textContent;
      expect(sessionText).toContain('"isHost":false');
      expect(sessionText).toContain('"role":"audience"');
    });

    it('is a no-op for a session that was never a host', async () => {
      renderHarness();
      fireEvent.click(screen.getByTestId('join-audience'));
      await waitFor(() => expect(boundary.instances).toHaveLength(1));

      fireEvent.click(screen.getByTestId('demote'));

      // Still an audience member, unchanged.
      expect(screen.getByTestId('session').textContent).toContain('"role":"audience"');
      expect(screen.getByTestId('session').textContent).toContain('"isHost":false');
    });

    it('is a no-op with no active session', () => {
      renderHarness();
      // Must not throw when there is nothing to demote.
      expect(() => fireEvent.click(screen.getByTestId('demote'))).not.toThrow();
      expect(screen.getByTestId('session').textContent).toBe('none');
    });
  });
});
