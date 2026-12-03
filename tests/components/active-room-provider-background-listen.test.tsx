// tests/components/active-room-provider-background-listen.test.tsx
//
// A listener who switches browser tab or app while in a show must keep hearing
// it (issue #382). The provider is the only place a Room is built
// (ActiveRoomProvider.tsx:123), and livekit-client's own default
// `disconnectOnPageLeave: true` (node_modules/livekit-client/src/room/
// defaults.ts:43) wires `pagehide`/`beforeunload` straight to room.disconnect()
// (node_modules/livekit-client/src/room/Room.ts:1191-1199, 1395-1398). This
// fake reproduces that wiring from the options it is handed, so the test fails
// on behaviour — the room dropping when the page is hidden — not on a literal.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type { ReactElement } from 'react';
import {
  ActiveRoomProvider,
  useActiveRoom,
  type JoinPayload,
} from '@/components/ActiveRoomProvider';

const boundary = vi.hoisted(() => {
  const instances: Array<{
    options: Record<string, unknown>;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
  }> = [];

  class FakeRoom {
    options: Record<string, unknown>;
    connect = vi.fn(async () => {
      // Mirrors Room.connect in livekit-client/src/room/Room.ts:1191-1199,
      // including that the `freeze` hook is NOT behind the option.
      if (this.options.disconnectOnPageLeave !== false) {
        window.addEventListener('pagehide', this.onPageLeave);
        window.addEventListener('beforeunload', this.onPageLeave);
      }
      window.addEventListener('freeze', this.onPageLeave);
    });
    disconnect = vi.fn();
    once = vi.fn();
    private onPageLeave = (): void => {
      this.disconnect();
    };

    constructor(options: Record<string, unknown> = {}) {
      this.options = options;
      instances.push(this);
    }
  }

  return {
    FakeRoom,
    instances,
    reset: (): void => {
      instances.length = 0;
    },
  };
});

let pathname = '/stations';

vi.mock('next/navigation', () => ({
  usePathname: () => pathname,
  useRouter: () => ({ push: vi.fn() }),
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
    RoomAudioRenderer: () => null,
  };
});

const PAYLOAD: JoinPayload = {
  spaceId: 'sp1',
  token: 't1',
  wsUrl: 'wss://livekit.example.com',
  role: 'audience',
  identity: 'did:plc:listener1',
  isHost: false,
  handle: 'listener.bsky.social',
  displayName: 'Listener',
  avatarUrl: null,
  anonymous: true,
  title: 'Test show',
  host: { handle: 'host.bsky.social', displayName: 'Host' },
  shareableUrl: 'https://rabble.example/show/sp1',
  isLive: true,
};

function Harness(): ReactElement {
  const { session, join, leave } = useActiveRoom();
  return (
    <div>
      <p data-testid="session">{session ? JSON.stringify(session) : 'none'}</p>
      <button onClick={() => join(PAYLOAD)} data-testid="join">
        join
      </button>
      <button onClick={leave} data-testid="leave">
        leave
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
});

describe('listening with the tab in the background', () => {
  it('keeps the room connected when the page is hidden', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));
    const room = boundary.instances[0];
    await waitFor(() => expect(room.connect).toHaveBeenCalled());

    // Switching browser tab or app fires pagehide. It is not a leave.
    window.dispatchEvent(new Event('pagehide'));

    expect(room.disconnect).not.toHaveBeenCalled();
    expect(screen.getByTestId('session').textContent).toContain('"spaceId":"sp1"');
  });

  it('keeps the room connected when the browser freezes the background tab', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));
    const room = boundary.instances[0];
    await waitFor(() => expect(room.connect).toHaveBeenCalled());

    // Android Chrome freezes a background tab it wants the page to survive.
    // livekit-client registers this hook whatever disconnectOnPageLeave says,
    // so opting out of pagehide alone does not cover it.
    window.dispatchEvent(new Event('freeze'));

    expect(room.disconnect).not.toHaveBeenCalled();
  });

  it('still disconnects when the listener presses Leave', async () => {
    renderHarness();
    fireEvent.click(screen.getByTestId('join'));
    await waitFor(() => expect(boundary.instances).toHaveLength(1));

    fireEvent.click(screen.getByTestId('leave'));

    expect(boundary.instances[0].disconnect).toHaveBeenCalledTimes(1);
  });
});
