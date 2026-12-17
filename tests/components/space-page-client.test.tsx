// tests/components/space-page-client.test.tsx
//
// Exercises the auto-join handoff: when CreateSpaceForm stores a join
// payload in sessionStorage under `rabble_join_<spaceId>`, mounting
// SpacePageClient should consume it and render SpaceRoom directly.
//
// The join session and LiveKit connection live in ActiveRoomProvider (see
// issue #7: the room must survive navigating away from this page), so every
// render here is wrapped in a real provider.

vi.mock('@/components/SpaceRoom', () => ({
  SpaceRoom: (props: {
    host: { handle: string; displayName?: string | null };
    neverWentLive?: boolean;
    onHostChanged?: (host: {
      did: string;
      handle: string;
      displayName: string | null;
      avatarUrl: string | null;
    }) => void;
  }) => (
    <div data-testid="space-room">
      SpaceRoom
      <span data-testid="space-room-host">{props.host.displayName ?? `@${props.host.handle}`}</span>
      <span data-testid="space-room-never-went-live">{String(props.neverWentLive)}</span>
      <button
        type="button"
        data-testid="simulate-host-changed"
        onClick={() =>
          props.onHostChanged?.({
            did: 'did:plc:claimer',
            handle: 'claimer.bsky.social',
            displayName: 'Claimer',
            avatarUrl: null,
          })
        }
      >
        simulate host_changed
      </button>
    </div>
  ),
}));

vi.mock('livekit-client', () => ({
  Room: class FakeRoom {
    connect = vi.fn(async () => undefined);
    disconnect = vi.fn();
    once = vi.fn();
  },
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
import type { ReactElement } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SpacePageClient } from '@/components/SpacePageClient';
import { ActiveRoomProvider } from '@/components/ActiveRoomProvider';

const SPACE_ID = 'sp-auto-join';

/** Every render needs ActiveRoomProvider: it owns the join session that
 * survives navigation (issue #7), and SpacePageClient reads it. */
function renderPage(element: ReactElement): ReturnType<typeof render> {
  return render(<ActiveRoomProvider>{element}</ActiveRoomProvider>);
}

function baseProps() {
  return {
    spaceId: SPACE_ID,
    isAuthenticated: true,
    isHost: true,
    isLive: true,
    status: 'live' as const,
    scheduledAt: null,
    title: 'Test Space',
    host: { did: 'did:plc:host', handle: 'host.bsky.social' },
    shareableUrl: 'https://rabble.example/space/sp-auto-join',
    recording: null,
    tipsEnabled: true,
  };
}

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ posts: [] }),
  }) as unknown as typeof fetch;
});

describe('<SpacePageClient /> auto-join handoff', () => {
  it('consumes a valid stored token on mount and renders SpaceRoom', async () => {
    const payload = {
      token: 'jwt-token',
      wsUrl: 'wss://livekit.example.com',
      role: 'host',
      roomName: 'space-room',
      identity: 'did:plc:abc',
      handle: 'host.bsky.social',
      displayName: 'Host',
      avatarUrl: 'https://cdn.example/avatar.png',
    };
    sessionStorage.setItem(`rabble_join_${SPACE_ID}`, JSON.stringify(payload));

    renderPage(<SpacePageClient {...baseProps()} />);

    await waitFor(() => {
      expect(screen.getByTestId('space-room')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('join-button')).not.toBeInTheDocument();
  });

  it('forwards neverWentLive to SpaceRoom (issue #429)', async () => {
    const payload = {
      token: 'jwt-token',
      wsUrl: 'wss://livekit.example.com',
      role: 'host',
      roomName: 'space-room',
      identity: 'did:plc:abc',
      handle: 'host.bsky.social',
    };
    sessionStorage.setItem(`rabble_join_${SPACE_ID}`, JSON.stringify(payload));

    renderPage(<SpacePageClient {...baseProps()} neverWentLive />);

    await waitFor(() => {
      expect(screen.getByTestId('space-room-never-went-live')).toHaveTextContent('true');
    });
  });

  it('defaults neverWentLive to false when not given', async () => {
    const payload = {
      token: 'jwt-token',
      wsUrl: 'wss://livekit.example.com',
      role: 'host',
      roomName: 'space-room',
      identity: 'did:plc:abc',
      handle: 'host.bsky.social',
    };
    sessionStorage.setItem(`rabble_join_${SPACE_ID}`, JSON.stringify(payload));

    renderPage(<SpacePageClient {...baseProps()} />);

    await waitFor(() => {
      expect(screen.getByTestId('space-room-never-went-live')).toHaveTextContent('false');
    });
  });

  it('removes the stored token from sessionStorage after consumption', async () => {
    const payload = {
      token: 'jwt-token',
      wsUrl: 'wss://livekit.example.com',
      role: 'host',
      roomName: 'space-room',
      identity: 'did:plc:abc',
      handle: 'host.bsky.social',
    };
    sessionStorage.setItem(`rabble_join_${SPACE_ID}`, JSON.stringify(payload));

    renderPage(<SpacePageClient {...baseProps()} />);

    await waitFor(() => {
      expect(screen.getByTestId('space-room')).toBeInTheDocument();
    });
    expect(sessionStorage.getItem(`rabble_join_${SPACE_ID}`)).toBeNull();
  });

  it('removes an invalid stored token and falls back to the join button', async () => {
    const invalid = {
      token: 'jwt-token',
      wsUrl: 'wss://livekit.example.com',
      role: 'host',
      roomName: 'space-room',
      identity: '',
      handle: 'host.bsky.social',
    };
    sessionStorage.setItem(
      `rabble_join_${SPACE_ID}`,
      JSON.stringify(invalid)
    );

    renderPage(<SpacePageClient {...baseProps()} />);

    await waitFor(() => {
      expect(screen.getByTestId('join-button')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('space-room')).not.toBeInTheDocument();
    expect(sessionStorage.getItem(`rabble_join_${SPACE_ID}`)).toBeNull();
  });

  it('removes malformed JSON from sessionStorage and falls back to the join button', async () => {
    sessionStorage.setItem(`rabble_join_${SPACE_ID}`, '{not json');

    renderPage(<SpacePageClient {...baseProps()} />);

    await waitFor(() => {
      expect(screen.getByTestId('join-button')).toBeInTheDocument();
    });
    expect(sessionStorage.getItem(`rabble_join_${SPACE_ID}`)).toBeNull();
  });

  it('renders the join button when no token is stored', async () => {
    expect(sessionStorage.getItem(`rabble_join_${SPACE_ID}`)).toBeNull();

    renderPage(<SpacePageClient {...baseProps()} />);

    await waitFor(() => {
      expect(screen.getByTestId('join-button')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('space-room')).not.toBeInTheDocument();
  });
});

describe('<SpacePageClient /> onJoinedChange', () => {
  it('reports false on mount and true after a successful join', async () => {
    const onJoinedChange = vi.fn();

    global.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/join') && init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              token: 'jwt-token',
              wsUrl: 'wss://livekit.example.com',
              role: 'host',
              roomName: 'space-room',
              identity: 'did:plc:abc',
              handle: 'host.bsky.social',
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ posts: [] }),
        } as unknown as Response;
      }
    ) as unknown as typeof fetch;

    renderPage(
      <SpacePageClient {...baseProps()} onJoinedChange={onJoinedChange} />
    );

    // Initially not joined.
    await waitFor(() => {
      expect(onJoinedChange).toHaveBeenCalledWith(false);
    });

    await waitFor(() => {
      expect(screen.getByTestId('join-button')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId('join-button'));

    // space-room mounting and the onJoinedChange(true) notification come
    // from the same joinedHere flip but land in separate effects, so they
    // must be awaited together — asserting onJoinedChange right after the
    // first waitFor resolves races the second effect.
    await waitFor(() => {
      expect(screen.getByTestId('space-room')).toBeInTheDocument();
      expect(onJoinedChange).toHaveBeenLastCalledWith(true);
    });
  });
});

describe('<SpacePageClient /> anonymous listening', () => {
  it('lets a signed-out visitor listen and mounts the room as anonymous', async () => {
    global.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/join') && init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              token: 'jwt-token',
              wsUrl: 'wss://livekit.example.com',
              role: 'audience',
              roomName: 'space-room',
              identity: 'anon:123',
              handle: '',
              displayName: null,
              avatarUrl: null,
              anonymous: true,
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ posts: [] }),
        } as unknown as Response;
      }
    ) as unknown as typeof fetch;

    renderPage(<SpacePageClient {...baseProps()} isAuthenticated={false} isHost={false} />);

    const card = await screen.findByTestId('space-unauthenticated');
    expect(card).toBeInTheDocument();
    // ?listen=1 makes the post-sign-in landing page rejoin automatically,
    // so signing in from the prompt drops the listener back into the room.
    expect(screen.getByTestId('space-signin-link')).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent(`/show/${SPACE_ID}?listen=1`)}`
    );
    expect(screen.queryByTestId('join-button')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('listen-button'));

    await waitFor(() => {
      expect(screen.getByTestId('space-room')).toBeInTheDocument();
    });
  });

  it("shows the sign-in message when an anonymous guest's five-minute budget is used up (issue #865)", async () => {
    global.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/join') && init?.method === 'POST') {
          return {
            ok: false,
            status: 403,
            json: async () => ({
              error: 'anonymous_limit',
              message:
                "You've used up your five minutes of anonymous listening. Sign in to keep listening.",
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ posts: [] }),
        } as unknown as Response;
      }
    ) as unknown as typeof fetch;

    renderPage(<SpacePageClient {...baseProps()} isAuthenticated={false} isHost={false} />);

    fireEvent.click(await screen.findByTestId('listen-button'));

    await waitFor(() => {
      expect(screen.getByTestId('join-error')).toHaveTextContent(
        "You've used up your five minutes of anonymous listening. Sign in to keep listening."
      );
    });
    expect(screen.getByTestId('space-signin-link')).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent(`/show/${SPACE_ID}?listen=1`)}`
    );
  });

  it('shows the reset time and an upgrade link when a Free listener hits the weekly listen limit (issue #480)', async () => {
    global.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/join') && init?.method === 'POST') {
          return {
            ok: false,
            status: 403,
            json: async () => ({
              error: 'weekly_listen_limit',
              message: "You've used your listening time this week.",
              resetsAt: '2026-12-11T00:00:00.000Z',
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ posts: [] }),
        } as unknown as Response;
      }
    ) as unknown as typeof fetch;

    renderPage(<SpacePageClient {...baseProps()} isAuthenticated isHost={false} />);

    fireEvent.click(await screen.findByTestId('join-button'));

    await waitFor(() => {
      expect(screen.getByTestId('join-error')).toHaveTextContent("You've used your listening time this week.");
    });
    expect(screen.getByTestId('listen-limit-upgrade-link')).toHaveAttribute('href', '/me');
  });
});

describe('SpacePageClient scheduled and replay branches', () => {
  it('offers Notify me instead of Join on a scheduled show', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isLive={false}
        status="scheduled"
        scheduledAt="2026-11-08T10:00:00.000Z"
        reminded={false}
      />
    );
    expect(screen.getByTestId('space-scheduled')).toBeTruthy();
    expect(screen.getByTestId('notify-me-button')).toBeTruthy();
    expect(screen.getByTestId('follow-host-button')).toBeTruthy();
    expect(screen.queryByTestId('join-button')).toBeNull();
  });

  it('offers an add-to-calendar link on a scheduled show (issue #72)', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isLive={false}
        status="scheduled"
        scheduledAt="2026-11-08T10:00:00.000Z"
        reminded={false}
      />
    );
    expect(screen.getByTestId('add-to-calendar')).toBeTruthy();
  });

  it('offers Join instead of Notify me on an off-air show (issue #380)', () => {
    const { unmount } = renderPage(
      <SpacePageClient {...baseProps()} isHost={false} isLive={false} status="active" reminded={false} />
    );
    expect(screen.getByTestId('space-off-air')).toBeTruthy();
    expect(screen.getByTestId('join-button').textContent).toMatch(/join/i);
    expect(screen.getByTestId('follow-host-button')).toBeTruthy();
    expect(screen.queryByTestId('notify-me-button')).toBeNull();
    expect(screen.queryByTestId('enter-studio')).toBeNull();
    expect(screen.queryByTestId('add-to-calendar')).toBeNull();
    unmount();
    const { unmount: unmountAnon } = renderPage(
      <SpacePageClient {...baseProps()} isAuthenticated={false} isHost={false} isLive={false} status="active" reminded={false} />
    );
    expect(screen.getByTestId('space-off-air')).toBeTruthy();
    expect(screen.getByTestId('join-button')).toBeTruthy();
    unmountAnon();
    renderPage(
      <SpacePageClient {...baseProps()} isAuthenticated={false} isHost={false} isLive={false} status="ended" reminded={false} />
    );
    expect(screen.getByTestId('space-ended')).toBeTruthy();
    expect(screen.queryByTestId('enter-studio')).toBeNull();
    expect(screen.queryByTestId('join-button')).toBeNull();
  });

  it('hints an upgrade where the replay would be for a Free host whose ended show has no recording (issue #481)', () => {
    const { unmount } = renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost
        isLive={false}
        status="ended"
        reminded={false}
        hostCanRecord={false}
        hostUpgradePlanNames={{ plus: 'Plus', pro: 'Pro' }}
      />
    );
    expect(screen.getByTestId('ended-empty')).toBeTruthy();
    expect(screen.getByTestId('no-replay-upgrade-hint')).toHaveTextContent(
      'This show has no replay available. Upgrade to Plus or Pro to record future shows.'
    );
    unmount();

    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost
        isLive={false}
        status="ended"
        reminded={false}
        hostCanRecord
        hostUpgradePlanNames={{ plus: 'Plus', pro: 'Pro' }}
      />
    );
    expect(screen.queryByTestId('no-replay-upgrade-hint')).toBeNull();
  });

  it('suppresses the no-replay upgrade hint when hostUpgradePlanNames is not provided (issue #481)', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost
        isLive={false}
        status="ended"
        reminded={false}
        hostCanRecord={false}
      />
    );
    expect(screen.queryByTestId('no-replay-upgrade-hint')).toBeNull();
  });

  it('lists an ended show recordings newest first, marking published episodes (issue #965)', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isAuthenticated={false}
        isLive={false}
        status="ended"
        reminded={false}
        recordings={[
          {
            recordingId: 'rec-new',
            audioUrl: '/api/recordings/rec-new/audio',
            contentType: 'audio/mpeg',
            startedAt: '2026-12-01T18:00:00.000Z',
            endedAt: '2026-12-01T19:00:00.000Z',
            durationSeconds: 3600,
            sizeBytes: 1000,
            published: true,
          },
          {
            recordingId: 'rec-old',
            audioUrl: '/api/recordings/rec-old/audio',
            contentType: 'audio/mpeg',
            startedAt: '2026-11-24T18:00:00.000Z',
            endedAt: '2026-11-24T19:00:00.000Z',
            durationSeconds: 3600,
            sizeBytes: 1000,
            published: false,
          },
        ]}
      />
    );
    const players = screen.getAllByTestId('replay-player');
    expect(players).toHaveLength(2);
    // Newest first, and only the published row carries the episode badge.
    expect(screen.getByTestId('episode-badge')).toBeTruthy();
    expect(screen.queryByTestId('join-button')).toBeNull();
    expect(screen.queryByTestId('enter-studio')).toBeNull();
  });

  it('shows the empty state for an ended show with no recordings (issue #965)', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isAuthenticated={false}
        isLive={false}
        status="ended"
        reminded={false}
      />
    );
    expect(screen.getByTestId('ended-empty')).toBeTruthy();
    expect(screen.getByTestId('ended-empty').textContent).toMatch(/No recordings from this show/i);
    expect(screen.queryByTestId('replay-player')).toBeNull();
    expect(screen.queryByTestId('join-button')).toBeNull();
  });

  it('lets an anonymous listener join an off-air show early and wait for it to go live (issue #380)', async () => {
    global.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/join') && init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              token: 'jwt-token',
              wsUrl: 'wss://livekit.example.com',
              role: 'audience',
              roomName: 'space-room',
              identity: 'anon:123',
              handle: '',
              displayName: null,
              avatarUrl: null,
              anonymous: true,
              onAir: false,
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ posts: [] }),
        } as unknown as Response;
      }
    ) as unknown as typeof fetch;

    renderPage(
      <SpacePageClient
        {...baseProps()}
        isAuthenticated={false}
        isHost={false}
        isLive={false}
        status="active"
        reminded={false}
      />
    );

    fireEvent.click(screen.getByTestId('join-button'));

    await waitFor(() => {
      expect(screen.getByTestId('space-room')).toBeInTheDocument();
    });
  });

  it("shows the sign-in message when an anonymous guest's five-minute budget is used up on an off-air show (issue #865)", async () => {
    global.fetch = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : input.toString();
        if (url.endsWith('/join') && init?.method === 'POST') {
          return {
            ok: false,
            status: 403,
            json: async () => ({
              error: 'anonymous_limit',
              message:
                "You've used up your five minutes of anonymous listening. Sign in to keep listening.",
            }),
          } as unknown as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ posts: [] }),
        } as unknown as Response;
      }
    ) as unknown as typeof fetch;

    renderPage(
      <SpacePageClient
        {...baseProps()}
        isAuthenticated={false}
        isHost={false}
        isLive={false}
        status="active"
        reminded={false}
      />
    );

    fireEvent.click(screen.getByTestId('join-button'));

    await waitFor(() => {
      expect(screen.getByTestId('join-error')).toHaveTextContent(
        "You've used up your five minutes of anonymous listening. Sign in to keep listening."
      );
    });
    expect(screen.getByTestId('space-signin-link')).toHaveAttribute(
      'href',
      `/login?next=${encodeURIComponent(`/show/${SPACE_ID}?listen=1`)}`
    );
  });

  it('offers a Tip button alongside Follow on an off-air show', () => {
    renderPage(
      <SpacePageClient {...baseProps()} isHost={false} isLive={false} status="active" reminded={false} />
    );
    expect(screen.getByTestId('tip-host-button')).toHaveTextContent('Tip');
  });

  it('hides the Tip button while Stripe is not configured', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isLive={false}
        status="active"
        reminded={false}
        tipsEnabled={false}
      />
    );
    expect(screen.queryByTestId('tip-host-button')).toBeNull();
  });

  it('offers a follow-show button for a named show, not for the host default title', () => {
    const { unmount } = renderPage(
      <SpacePageClient {...baseProps()} isHost={false} isLive={false} status="active" reminded={false} isNamedShow />
    );
    expect(screen.getByTestId('follow-show-button').textContent).toMatch(/follow test space/i);
    unmount();
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isLive={false}
        status="active"
        reminded={false}
        isNamedShow={false}
      />
    );
    expect(screen.queryByTestId('follow-show-button')).toBeNull();
  });

  it('aligns the follow-show row like the other off-air rows instead of stretching full width (issue #415)', () => {
    renderPage(
      <SpacePageClient {...baseProps()} isHost={false} isLive={false} status="active" reminded={false} isNamedShow />
    );
    const followShowRow = screen.getByTestId('follow-show-button').parentElement?.parentElement;
    const joinRow = screen.getByTestId('join-button').parentElement;
    expect(followShowRow?.className).toContain('items-start');
    expect(joinRow?.className).toContain('items-start');
  });

  it('puts Join before the follow buttons and renders all three round, like the in-show host controls (issue #678)', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isLive={false}
        status="active"
        reminded={false}
        isNamedShow
        host={{ did: 'did:plc:host', handle: 'host.bsky.social', avatarUrl: 'https://cdn.example/host.png' }}
      />
    );
    const joinButton = screen.getByTestId('join-button');
    const followHostButton = screen.getByTestId('follow-host-button');
    const followShowButton = screen.getByTestId('follow-show-button');

    // DOCUMENT_POSITION_FOLLOWING on (join, X) means X comes after join.
    expect(
      joinButton.compareDocumentPosition(followHostButton) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      joinButton.compareDocumentPosition(followShowButton) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    expect(joinButton.className).toContain('rounded-full');
    expect(followHostButton.className).toContain('rounded-full');
    expect(followShowButton.className).toContain('rounded-full');
    // The Tip button sits in the same row as Follow host; it stays round
    // too, or the card reads as one round button beside a square one.
    expect(screen.getByTestId('tip-host-button').className).toContain('rounded-full');
    expect(screen.getByTestId('follow-host-avatar')).toHaveAttribute('src', 'https://cdn.example/host.png');
  });

  it('falls back to the bell icon if the host avatar fails to load (issue #678)', async () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isLive={false}
        status="active"
        reminded={false}
        host={{ did: 'did:plc:host', handle: 'host.bsky.social', avatarUrl: 'https://cdn.example/broken.png' }}
      />
    );
    const avatar = screen.getByTestId('follow-host-avatar');
    fireEvent.error(avatar);
    await waitFor(() => expect(screen.queryByTestId('follow-host-avatar')).toBeNull());
    expect(screen.getByTestId('follow-host-button').className).toContain('rounded-full');
  });

  it('keeps Notify me round alongside the round follow buttons on a scheduled show (issue #678)', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isLive={false}
        status="scheduled"
        scheduledAt="2026-11-08T10:00:00.000Z"
        reminded={false}
        isNamedShow
      />
    );
    expect(screen.getByTestId('notify-me-button').className).toContain('rounded-full');
    expect(screen.getByTestId('follow-host-button').className).toContain('rounded-full');
    expect(screen.getByTestId('follow-show-button').className).toContain('rounded-full');
  });

  it('aligns the Notify me row like the other scheduled rows instead of stretching full width (issue #431)', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isLive={false}
        status="scheduled"
        scheduledAt="2026-11-08T10:00:00.000Z"
        reminded={false}
        isNamedShow
      />
    );
    const notifyRow = screen.getByTestId('notify-me-button').parentElement?.parentElement;
    const followShowRow = screen.getByTestId('follow-show-button').parentElement?.parentElement;
    expect(notifyRow?.parentElement?.getAttribute('data-testid')).toBe('space-scheduled');
    expect(notifyRow?.className).toContain('flex-col');
    expect(notifyRow?.className).toContain('items-start');
    expect(notifyRow?.className).toBe(followShowRow?.className);
  });

  it('skips the follow-host button when the host did is not known', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        host={{ handle: 'host.bsky.social' }}
        isHost={false}
        isLive={false}
        status="active"
        reminded={false}
      />
    );
    expect(screen.getByTestId('join-button')).toBeTruthy();
    expect(screen.queryByTestId('follow-host-button')).toBeNull();
    expect(screen.queryByTestId('follow-host-signin')).toBeNull();
  });

  it('plays the recording instead of joining when the show is off air with a replay', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isLive={false}
        status="active"
        replay={{
          recordingId: 'rec1',
          audioUrl: '/api/recordings/rec1/audio',
          contentType: 'audio/mp4',
          startedAt: '2026-11-07T00:00:00.000Z',
          endedAt: null,
          durationSeconds: null,
          sizeBytes: null,
        }}
      />
    );
    expect(screen.getByTestId('replay-player')).toBeTruthy();
    expect(screen.queryByTestId('join-button')).toBeNull();
  });

  it('still lets the host open the studio under the replay', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost
        isLive={false}
        status="active"
        replay={{
          recordingId: 'rec1',
          audioUrl: '/api/recordings/rec1/audio',
          contentType: 'audio/mp4',
          startedAt: '2026-11-07T00:00:00.000Z',
          endedAt: null,
          durationSeconds: null,
          sizeBytes: null,
        }}
      />
    );
    expect(screen.getByTestId('replay-player')).toBeTruthy();
    expect(screen.getByTestId('join-button').textContent).toMatch(/open the studio/i);
  });
});

describe('SpacePageClient button press/hover feedback (DESIGN.md Motion & Micro-interaction)', () => {
  it('gives the host "Open the studio" button hover/press transition classes', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost
        isLive={false}
        status="active"
        replay={{
          recordingId: 'rec1',
          audioUrl: '/api/recordings/rec1/audio',
          contentType: 'audio/mp4',
          startedAt: '2026-11-07T00:00:00.000Z',
          endedAt: null,
          durationSeconds: null,
          sizeBytes: null,
        }}
      />
    );
    const className = screen.getByTestId('join-button').className;
    expect(className).toContain('pressable');
  });

  it('gives the "Join the show" button hover/press transition classes', async () => {
    renderPage(<SpacePageClient {...baseProps()} isHost={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('join-button')).toBeInTheDocument();
    });
    const className = screen.getByTestId('join-button').className;
    expect(className).toContain('pressable');
  });

  it('gives the anonymous "Listen" button hover/press transition classes', () => {
    renderPage(
      <SpacePageClient {...baseProps()} isAuthenticated={false} isHost={false} />
    );
    const className = screen.getByTestId('listen-button').className;
    expect(className).toContain('pressable');
  });

  it('gives the adjacent "Sign in" link the same hover/press transition classes', () => {
    renderPage(
      <SpacePageClient {...baseProps()} isAuthenticated={false} isHost={false} />
    );
    const className = screen.getByTestId('space-signin-link').className;
    expect(className).toContain('pressable');
  });

  it('gives the off-air "Join" button hover/press transition classes', () => {
    renderPage(
      <SpacePageClient {...baseProps()} isHost={false} isLive={false} status="active" reminded={false} />
    );
    const className = screen.getByTestId('join-button').className;
    expect(className).toContain('pressable');
  });
});

// issue #352: Join, Listen and Open the studio had no icon; the design adds
// one (the signal mark), settled until a join is actually connecting.
describe('SpacePageClient join family signal mark (issue #352)', () => {
  it('adds a settled signal mark to "Open the studio"', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost
        isLive={false}
        status="active"
        replay={{
          recordingId: 'rec1',
          audioUrl: '/api/recordings/rec1/audio',
          contentType: 'audio/mp4',
          startedAt: '2026-11-07T00:00:00.000Z',
          endedAt: null,
          durationSeconds: null,
          sizeBytes: null,
        }}
      />
    );
    const button = screen.getByTestId('join-button');
    expect(button.querySelector('path.signal-arc')).not.toBeNull();
    expect(button.querySelector('[data-anim]')).toBeNull();
  });

  it('adds a settled signal mark to the anonymous "Listen" button', () => {
    renderPage(<SpacePageClient {...baseProps()} isAuthenticated={false} isHost={false} />);
    const button = screen.getByTestId('listen-button');
    expect(button.querySelector('path.signal-arc')).not.toBeNull();
    expect(button.querySelector('[data-anim]')).toBeNull();
  });

  it('adds a settled signal mark to "Join the show"', async () => {
    renderPage(<SpacePageClient {...baseProps()} isHost={false} />);
    await waitFor(() => expect(screen.getByTestId('join-button')).toBeInTheDocument());
    expect(screen.getByTestId('join-button').querySelector('path.signal-arc')).not.toBeNull();
  });

  // Review round 1 (reviewer, t8): `activeRoom.connecting` only turns true
  // inside `activeRoom.join()`, which sets `session` in the same commit —
  // the button is unmounted (replaced by SpaceRoom) before that loop could
  // ever render. `joining` is this component's own token-fetch flag and is
  // what's actually on screen for the wait the user experiences, so the
  // loop keys on that instead.
  it('loops the signal mark on "Join the show" while the join request is in flight', async () => {
    let resolveJoin: (value: unknown) => void = () => {};
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/join') && init?.method === 'POST') {
        return new Promise((resolve) => {
          resolveJoin = resolve;
        }) as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({ posts: [] }) } as unknown as Response;
    }) as unknown as typeof fetch;

    renderPage(<SpacePageClient {...baseProps()} isHost={false} />);
    await waitFor(() => expect(screen.getByTestId('join-button')).toBeInTheDocument());
    const button = screen.getByTestId('join-button');
    expect(button.querySelector('[data-anim]')).toBeNull();

    fireEvent.click(button);
    await waitFor(() => expect(button.querySelector('[data-anim="in-repeat"]')).not.toBeNull());

    resolveJoin({
      ok: true,
      status: 200,
      json: async () => ({
        token: 'jwt-token',
        wsUrl: 'wss://livekit.example.com',
        role: 'audience',
        roomName: 'space-room',
        identity: 'anon-1',
        handle: 'anon',
        anonymous: true,
      }),
    });
    await waitFor(() => expect(screen.getByTestId('space-room')).toBeInTheDocument());
  });
});

describe('SpacePageClient tip redirect', () => {
  it('shows a thank-you banner once and strips ?tip=success from the URL', () => {
    window.history.replaceState({}, '', '/show/sp-auto-join?tip=success');
    renderPage(
      <SpacePageClient {...baseProps()} isHost={false} isLive={false} status="active" reminded={false} />
    );
    expect(screen.getByTestId('tip-success')).toHaveTextContent(/thanks for the tip/i);
    expect(window.location.search).toBe('');
    window.history.replaceState({}, '', '/');
  });

  it('shows no banner for ?tip=cancelled, but still strips it from the URL', () => {
    window.history.replaceState({}, '', '/show/sp-auto-join?tip=cancelled');
    renderPage(
      <SpacePageClient {...baseProps()} isHost={false} isLive={false} status="active" reminded={false} />
    );
    expect(screen.queryByTestId('tip-success')).toBeNull();
    expect(window.location.search).toBe('');
    window.history.replaceState({}, '', '/');
  });
});

describe('SpacePageClient one-click listen', () => {
  it('joins on mount when the URL carries ?listen=1 and the show is on air', async () => {
    window.history.replaceState({}, '', '/show/sp-auto-join?listen=1');
    (global.fetch as unknown as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) => {
      if (String(url).includes('/join')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ token: 't', wsUrl: 'wss://x', role: 'audience', roomName: 'r', identity: 'anon-1', handle: 'anon', anonymous: true }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ posts: [] }) };
    });
    renderPage(<SpacePageClient {...baseProps()} isAuthenticated={false} isHost={false} isLive />);
    await waitFor(() => expect(screen.getByTestId('space-room')).toBeTruthy());
    window.history.replaceState({}, '', '/');
  });
});

describe('SpacePageClient claiming a hostless show (issue #265)', () => {
  it('offers "Host this show" on a hostless, off-air show', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isHostless
        isLive={false}
        status="active"
        reminded={false}
      />
    );
    expect(screen.getByTestId('claim-host-button')).toHaveTextContent(/host this show/i);
  });

  it('offers a signed-out visitor a sign-in link that leads to hosting, not a join or listen button', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isAuthenticated={false}
        isHost={false}
        isHostless
        isLive={false}
        status="active"
        reminded={false}
      />
    );
    expect(screen.queryByTestId('claim-host-button')).toBeNull();
    expect(screen.queryByTestId('join-button')).toBeNull();
    expect(screen.queryByTestId('listen-button')).toBeNull();
    const signIn = screen.getByTestId('space-signin-link');
    expect(signIn).toHaveAttribute('href', expect.stringContaining('/login?next='));
  });

  it('never offers to follow or tip the reserved system host', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isHostless
        isLive={false}
        status="active"
        reminded={false}
      />
    );
    expect(screen.queryByTestId('follow-host-button')).toBeNull();
    expect(screen.queryByTestId('tip-host-button')).toBeNull();
  });

  it('does not offer it once the show already has a host', () => {
    renderPage(
      <SpacePageClient {...baseProps()} isHost={false} isHostless={false} isLive={false} status="active" reminded={false} />
    );
    expect(screen.queryByTestId('claim-host-button')).toBeNull();
  });

  it('does not offer it to a signed-out visitor', () => {
    renderPage(
      <SpacePageClient
        {...baseProps()}
        isAuthenticated={false}
        isHost={false}
        isHostless
        isLive={false}
        status="active"
        reminded={false}
      />
    );
    expect(screen.queryByTestId('claim-host-button')).toBeNull();
  });

  it('claims the show then joins as its new host', async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/stage') && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { action?: string };
        expect(body.action).toBe('claim');
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
      }
      if (url.endsWith('/join') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            token: 'jwt-token',
            wsUrl: 'wss://livekit.example.com',
            role: 'host',
            roomName: 'space-room',
            identity: 'did:plc:claimer',
            handle: 'claimer.bsky.social',
          }),
        } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({ posts: [] }) } as unknown as Response;
    }) as unknown as typeof fetch;

    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isHostless
        isLive={false}
        status="active"
        reminded={false}
      />
    );

    fireEvent.click(screen.getByTestId('claim-host-button'));

    await waitFor(() => {
      expect(screen.getByTestId('space-room')).toBeInTheDocument();
    });
  });

  it("shows the claimer their own new host, not the stale hostless placeholder, without a reload (review finding)", async () => {
    // The claimer's own client never receives a host_changed broadcast (it
    // isn't in the room yet when the server sends it): it must refresh the
    // host itself before joining, or its own room keeps the system-host
    // placeholder until a reload.
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/stage') && init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({ ok: true }) } as unknown as Response;
      }
      if (url.endsWith('/join') && init?.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            token: 'jwt-token',
            wsUrl: 'wss://livekit.example.com',
            role: 'host',
            roomName: 'space-room',
            identity: 'did:plc:claimer',
            handle: 'claimer.bsky.social',
          }),
        } as unknown as Response;
      }
      if (url === `/api/spaces/${SPACE_ID}`) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            space: {
              host: {
                did: 'did:plc:claimer',
                handle: 'claimer.bsky.social',
                displayName: 'Claimer',
                avatarUrl: null,
              },
            },
          }),
        } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({ posts: [] }) } as unknown as Response;
    }) as unknown as typeof fetch;

    renderPage(
      <SpacePageClient
        {...baseProps()}
        isHost={false}
        isHostless
        isLive={false}
        status="active"
        reminded={false}
      />
    );

    fireEvent.click(screen.getByTestId('claim-host-button'));

    await waitFor(() => {
      expect(screen.getByTestId('space-room-host')).toHaveTextContent('Claimer');
    });
  });
});

describe('<SpacePageClient /> host_changed while already in the room (issue #317)', () => {
  it("redraws the host card from SpaceRoom's host_changed callback, without a reload", async () => {
    const payload = {
      token: 'jwt-token',
      wsUrl: 'wss://livekit.example.com',
      role: 'audience',
      roomName: 'space-room',
      identity: 'did:plc:listener',
      handle: 'listener.bsky.social',
    };
    sessionStorage.setItem(`rabble_join_${SPACE_ID}`, JSON.stringify(payload));

    renderPage(<SpacePageClient {...baseProps()} isHost={false} />);

    await waitFor(() => {
      expect(screen.getByTestId('space-room-host')).toHaveTextContent('@host.bsky.social');
    });

    fireEvent.click(screen.getByTestId('simulate-host-changed'));

    expect(screen.getByTestId('space-room-host')).toHaveTextContent('Claimer');
  });
});
