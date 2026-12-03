// tests/components/space-page-client-join-while-hosting.test.tsx
//
// A host who is on air in their own show and presses Join on someone else's
// show is dropped from their own room in silence: ActiveRoomProvider.join()
// disconnects the previous room straight away, and with the solo host gone
// from the stage the LiveKit webhook takes the show off air a few seconds
// later (src/app/api/livekit/webhook/route.ts). Nothing warns them.
//
// Same harness as tests/components/space-page-client.test.tsx: the real
// ActiveRoomProvider around the real SpacePageClient, with a fake Room so no
// RTCPeerConnection is made.

const boundary = vi.hoisted(() => {
  const instances: Array<{
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    once: ReturnType<typeof vi.fn>;
  }> = [];
  class FakeRoom {
    connect = vi.fn(async () => undefined);
    disconnect = vi.fn();
    once = vi.fn();
    constructor() {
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

vi.mock('@/components/SpaceRoom', () => ({
  SpaceRoom: () => <div data-testid="space-room">SpaceRoom</div>,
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

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ReactElement, ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SpacePageClient } from '@/components/SpacePageClient';
import { ActiveRoomProvider, useActiveRoom } from '@/components/ActiveRoomProvider';

/** The show the user hosts and is currently on air in. */
const MY_SHOW = 'sp-my-show';
/** Someone else's live show, the page on screen. */
const OTHER_SHOW = 'sp-other-show';

function Harness({ children }: { children: ReactNode }): ReactElement {
  const { session, join } = useActiveRoom();
  return (
    <div>
      <p data-testid="session">{session ? JSON.stringify(session) : 'none'}</p>
      <button
        type="button"
        data-testid="join-my-show"
        onClick={() =>
          join({
            spaceId: MY_SHOW,
            token: 'my-token',
            wsUrl: 'wss://livekit.example.com',
            role: 'host',
            identity: 'did:plc:me',
            isHost: true,
            handle: 'me.bsky.social',
            displayName: 'Me',
            anonymous: false,
            title: 'My live show',
            host: { handle: 'me.bsky.social', displayName: 'Me' },
            shareableUrl: 'https://rabble.example/show/sp-my-show',
            isLive: true,
          })
        }
      >
        join my show
      </button>
      {children}
    </div>
  );
}

function otherShowPage(): ReactElement {
  return (
    <SpacePageClient
      spaceId={OTHER_SHOW}
      isAuthenticated
      isHost={false}
      isLive
      status="live"
      title="Someone else's show"
      host={{ did: 'did:plc:them', handle: 'them.bsky.social' }}
      shareableUrl="https://rabble.example/show/sp-other-show"
      recording={null}
    />
  );
}

function renderPage(): ReturnType<typeof render> {
  return render(
    <ActiveRoomProvider>
      <Harness>{otherShowPage()}</Harness>
    </ActiveRoomProvider>
  );
}

/** Join the hosted show, then press Join on the other show's page. */
async function hostJoinsAnotherShow(): Promise<{
  myRoom: (typeof boundary.instances)[number];
}> {
  renderPage();
  fireEvent.click(screen.getByTestId('join-my-show'));
  await waitFor(() => expect(boundary.instances).toHaveLength(1));
  expect(screen.getByTestId('session').textContent).toContain(`"spaceId":"${MY_SHOW}"`);
  const myRoom = boundary.instances[0];

  fireEvent.click(await screen.findByTestId('join-button'));
  await waitFor(() => expect(global.fetch).toHaveBeenCalled());
  return { myRoom };
}

beforeEach(() => {
  boundary.reset();
  sessionStorage.clear();
  vi.clearAllMocks();
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({
      token: 'their-token',
      wsUrl: 'wss://livekit.example.com',
      roomName: 'space-other',
      role: 'audience',
      identity: 'did:plc:me',
      handle: 'me.bsky.social',
      onAir: true,
    }),
  }) as unknown as typeof fetch;
});

describe('a host joining someone else’s show', () => {
  it('asks whether they mean to leave their own show before joining', async () => {
    await hostJoinsAnotherShow();

    // Nothing is asked: the click goes straight through to ActiveRoomProvider.
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    expect(
      screen.getByText(/My live show/i, { selector: '[role="dialog"] *' })
    ).toBeInTheDocument();
  });

  it('keeps the hosted show connected until the host agrees to leave it', async () => {
    const { myRoom } = await hostJoinsAnotherShow();

    expect(myRoom.disconnect).not.toHaveBeenCalled();
  });
});
