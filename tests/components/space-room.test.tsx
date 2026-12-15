// tests/components/space-room.test.tsx
//
// Joining a show as a listener must not request the microphone: the browser
// permission prompt belongs to joining (or being invited to) the stage.
//
// SpaceRoom no longer owns the LiveKit connection (ActiveRoomProvider does,
// so it survives navigating away from the page — see issue #7); it only
// consumes the ambient room via `useRoomContext()`. The mic-on-join contract
// now lives entirely in `HostAutoUnmute`, which enables the microphone once
// per mount when (and only when) the role is 'host'. These tests mount
// SpaceRoom against a fake LiveKit boundary and record what the local
// participant is asked to do.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, act, fireEvent } from '@testing-library/react';

/**
 * Everything the mocked LiveKit boundary needs, hoisted so the `vi.mock`
 * factories (which lift above the imports) can close over it.
 */
const boundary = vi.hoisted(() => {
  /** Every `setMicrophoneEnabled(enabled)` call, in order. */
  const micCalls: boolean[] = [];
  /** How many times the local client was told to drop its host state (#814). */
  let demoteCalls = 0;
  const demoteToAudience = (): void => {
    demoteCalls += 1;
  };

  interface FakeHandler {
    (...args: unknown[]): void;
  }

  /** Minimal stand-in for livekit-client's Room, already "connected". */
  class FakeRoom {
    readonly localParticipant = {
      identity: '',
      isMicrophoneEnabled: false,
      isSpeaking: false,
      setMicrophoneEnabled: async (enabled: boolean): Promise<void> => {
        micCalls.push(enabled);
      },
      setAttributes: async (): Promise<void> => {},
    };
    private readonly handlers = new Map<string, Set<FakeHandler>>();

    on(event: string, handler: FakeHandler): this {
      const set = this.handlers.get(event) ?? new Set<FakeHandler>();
      set.add(handler);
      this.handlers.set(event, set);
      return this;
    }

    off(event: string, handler: FakeHandler): this {
      this.handlers.get(event)?.delete(handler);
      return this;
    }

    /** Fire every handler registered for `event`, as the real Room would. */
    emit(event: string, ...args: unknown[]): void {
      for (const handler of this.handlers.get(event) ?? []) handler(...args);
    }

    disconnect(): void {
      /* test double */
    }
  }

  return {
    FakeRoom,
    micCalls,
    demoteToAudience,
    demoteCount: (): number => demoteCalls,
    reset: (): void => {
      micCalls.length = 0;
      demoteCalls = 0;
    },
  };
});

vi.mock('livekit-client', () => ({
  RoomEvent: {
    Connected: 'connected',
    Disconnected: 'disconnected',
    Reconnecting: 'reconnecting',
    Reconnected: 'reconnected',
    DataReceived: 'dataReceived',
    ParticipantPermissionsChanged: 'participantPermissionsChanged',
    ParticipantAttributesChanged: 'participantAttributesChanged',
  },
  Track: {
    Source: {
      Microphone: 'microphone',
      Camera: 'camera',
      ScreenShare: 'screen_share',
      Unknown: 'unknown',
    },
  },
}));

/** The instance type of the hoisted FakeRoom class. */
type FakeRoom = InstanceType<typeof boundary.FakeRoom>;

/** Set by each test before rendering, read by the mocked hooks below. */
let activeFakeRoom: FakeRoom | null = null;

/** Mic tracks the room currently has published; set per test. */
let activeMicTracks: unknown[] = [];

/** Remote participants `useParticipants()` returns; set per test. */
let activeParticipants: unknown[] = [];

vi.mock('@livekit/components-react', () => ({
  useRoomContext: (): FakeRoom => {
    if (!activeFakeRoom) throw new Error('No room provided in this test.');
    return activeFakeRoom;
  },
  useLocalParticipant: (): { localParticipant: unknown } => ({
    localParticipant: activeFakeRoom?.localParticipant ?? null,
  }),
  useParticipants: (): unknown[] => activeParticipants,
  useTracks: (): unknown[] => activeMicTracks,
}));

vi.mock('@/components/ActiveRoomProvider', async () => {
  const actual = await vi.importActual<typeof import('@/components/ActiveRoomProvider')>(
    '@/components/ActiveRoomProvider'
  );
  return {
    ...actual,
    useActiveRoom: () => ({
      session: null,
      connectionError: null,
      join: vi.fn(),
      leave: vi.fn(),
      setLive: vi.fn(),
      setTitle: vi.fn(),
      setLastOnStage: vi.fn(),
      demoteToAudience: boundary.demoteToAudience,
    }),
  };
});

import { SpaceRoom } from '@/components/SpaceRoom';
import type { SpaceRoomProps } from '@/components/SpaceRoom';
import { MIC_STORAGE_KEY } from '@/lib/mic-preference';

function baseProps(overrides: Partial<SpaceRoomProps> = {}): SpaceRoomProps {
  return {
    role: 'audience',
    identity: 'did:plc:listener1',
    title: 'Test show',
    host: { did: 'did:plc:host1', handle: 'host.bsky.social' },
    shareableUrl: 'https://rabble.example/show/sp1',
    isLive: true,
    onLiveChange: () => {},
    spaceId: 'sp1',
    ...overrides,
  };
}

/**
 * Make GET /stage report a pending invite, so the polling fallback agrees with
 * a `stage_invite` data message the way a real server would (otherwise the
 * poll's empty response clobbers the state the data message just set).
 */
function stubPendingInviteStageEndpoint(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) => {
      if (String(input).includes('/api/spaces/sp1/stage')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pendingInvite: { hostDid: 'did:plc:host1', createdAt: 1 } }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }) as unknown as typeof fetch
  );
}

beforeEach(() => {
  boundary.reset();
  activeFakeRoom = new boundary.FakeRoom();
  activeMicTracks = [];
  activeParticipants = [];
  window.localStorage.clear();
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({}),
    })) as unknown as typeof fetch
  );
});

describe('<SpaceRoom /> microphone on join', () => {
  it('never enables the microphone when a listener joins', async () => {
    render(<SpaceRoom {...baseProps({ role: 'audience' })} />);

    // Let effects settle (HostAutoUnmute only acts for the host, so a
    // listener's local participant should never be told to unmute).
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(boundary.micCalls).not.toContain(true);
  });

  it('enables the microphone when the host joins', async () => {
    render(<SpaceRoom {...baseProps({ role: 'host', isHost: true })} />);

    await waitFor(() => {
      expect(boundary.micCalls).toContain(true);
    });
  });

  it('does not re-enable a muted host\'s microphone on remount of the same room', async () => {
    // The room survives navigating away from the studio page (issue #7);
    // SpaceRoom itself does not. Reusing the same `activeFakeRoom` across
    // an unmount/remount mirrors a host leaving and returning while still
    // connected.
    const { unmount } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true })} />
    );
    await waitFor(() => expect(boundary.micCalls).toContain(true));

    // The host deliberately muted before navigating away; only the call
    // count is reset so the assertion below is about the remount, not the
    // first mount.
    boundary.reset();
    unmount();

    render(<SpaceRoom {...baseProps({ role: 'host', isHost: true })} />);
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(boundary.micCalls).not.toContain(true);
  });
});

describe('<SpaceRoom /> saved mic preference (issue #443)', () => {
  it("does not auto-unmute the host when a saved preference says stay muted", async () => {
    window.localStorage.setItem(MIC_STORAGE_KEY, JSON.stringify({ enabled: false }));

    render(<SpaceRoom {...baseProps({ role: 'host', isHost: true })} />);

    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    });

    expect(boundary.micCalls).not.toContain(true);
  });

  it('still auto-unmutes the host with no saved preference (default stays enabled)', async () => {
    render(<SpaceRoom {...baseProps({ role: 'host', isHost: true })} />);

    await waitFor(() => {
      expect(boundary.micCalls).toContain(true);
    });
  });

  it('saves the preference when the host mutes', async () => {
    const { getByTestId } = render(<SpaceRoom {...baseProps({ role: 'host', isHost: true })} />);
    await waitFor(() => expect(boundary.micCalls).toContain(true));
    activeFakeRoom!.localParticipant.isMicrophoneEnabled = true;

    fireEvent.click(getByTestId('bottom-bar-mic-toggle'));

    await waitFor(() => {
      expect(window.localStorage.getItem(MIC_STORAGE_KEY)).toBe(
        JSON.stringify({ enabled: false })
      );
    });
  });

  it('saves the preference when the host unmutes again', async () => {
    window.localStorage.setItem(MIC_STORAGE_KEY, JSON.stringify({ enabled: false }));
    const { getByTestId } = render(<SpaceRoom {...baseProps({ role: 'host', isHost: true })} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(boundary.micCalls).not.toContain(true);
    activeFakeRoom!.localParticipant.isMicrophoneEnabled = false;

    fireEvent.click(getByTestId('bottom-bar-mic-toggle'));

    await waitFor(() => {
      expect(window.localStorage.getItem(MIC_STORAGE_KEY)).toBe(
        JSON.stringify({ enabled: true })
      );
    });
  });
});

describe('<SpaceRoom /> microphone error banner (issue #443)', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'permissions');
  });

  it("reports a blocked permission in terms the host can act on, not the browser's own text", async () => {
    Object.defineProperty(navigator, 'permissions', {
      value: { query: vi.fn(async () => ({ state: 'denied' })) },
      configurable: true,
    });
    activeFakeRoom!.localParticipant.setMicrophoneEnabled = async () => {
      throw new Error('Permission denied');
    };

    const { findByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true })} />
    );

    const banner = await findByTestId('space-room-error');
    expect(banner.textContent).toMatch(/allow it in your browser settings/i);
    expect(banner.textContent).not.toBe('Permission denied');
  });

  it('falls back to the raw error when the Permissions API has nothing to say', async () => {
    activeFakeRoom!.localParticipant.setMicrophoneEnabled = async () => {
      throw new Error('NotFoundError: no audio device found');
    };

    const { findByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true })} />
    );

    const banner = await findByTestId('space-room-error');
    expect(banner.textContent).toBe('NotFoundError: no audio device found');
  });
});

describe('<SpaceRoom /> a speaker stepping down', () => {
  /** Every request the room makes, as `[url, body]`. */
  let requests: Array<[string, string | undefined]> = [];

  function stubFetch(): void {
    requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: { body?: unknown }) => {
        requests.push([String(input), typeof init?.body === 'string' ? init.body : undefined]);
        return { ok: true, status: 200, json: async () => ({}) };
      }) as unknown as typeof fetch
    );
  }

  /** The local participant as the room sees it after an invite: publish rights. */
  function localOnStage(): void {
    if (!activeFakeRoom) throw new Error('No room provided in this test.');
    (activeFakeRoom.localParticipant as unknown as { permissions: { canPublish: boolean } }).permissions = {
      canPublish: true,
    };
  }

  it('asks the server to move the speaker back to the audience', async () => {
    stubFetch();
    localOnStage();

    const { getByTestId } = render(<SpaceRoom {...baseProps({ role: 'audience' })} />);

    fireEvent.click(getByTestId('bottom-bar-step-down'));

    await waitFor(() => {
      const call = requests.find(([url, body]) => url.includes('/api/spaces/sp1/stage') && body);
      expect(call).toBeDefined();
      expect(JSON.parse(call?.[1] ?? '{}')).toMatchObject({ action: 'leave' });
    });
  });
});

describe('<SpaceRoom /> avatars for everyone in the room', () => {
  it('resolves the other participants, not only the viewer', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        asked.push(url);
        if (url.startsWith('/api/users')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              users: [
                { did: 'did:plc:host1', handle: 'host.bsky.social', displayName: 'Host', avatarUrl: 'https://cdn.example/host1.png' },
                { did: 'did:plc:peer', handle: 'peer.bsky.social', displayName: 'Peer', avatarUrl: 'https://cdn.example/peer.png' },
              ],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }) as unknown as typeof fetch
    );

    activeParticipants = [
      { identity: 'did:plc:host1', isLocal: false, name: 'host.bsky.social', permissions: { canPublish: true } },
      { identity: 'did:plc:peer', isLocal: false, name: 'peer.bsky.social', permissions: { canPublish: false } },
    ];

    const { container } = render(<SpaceRoom {...baseProps({ role: 'audience' })} />);

    // The host tile and the audience row both need the profile the room
    // never asks for: /api/users is called for the local DID only.
    await waitFor(() => {
      expect(container.querySelector('img[src="https://cdn.example/host1.png"]')).toBeInTheDocument();
    });
    expect(container.querySelector('img[src="https://cdn.example/peer.png"]')).toBeInTheDocument();
    // The identities list is URL-encoded (`:` and `,` become %3A/%2C).
    expect(
      asked.some((u) => {
        const decoded = decodeURIComponent(u);
        return decoded.includes('did:plc:host1') && decoded.includes('did:plc:peer');
      })
    ).toBe(true);
  });
});

describe('<SpaceRoom /> studio box outline carries on-air state (issue #639)', () => {
  it('gives the stage section the live outline while on air', () => {
    render(<SpaceRoom {...baseProps({ isLive: true })} />);
    const studio = document.querySelector('[data-testid="on-stage-section"]');
    expect(studio?.getAttribute('data-on-air')).toBe('true');
    expect(studio?.className).toContain('border-2');
    expect(studio?.className).toContain('border-[var(--color-live-border)]');
  });

  it('gives the stage section the ordinary card outline off air', () => {
    render(<SpaceRoom {...baseProps({ isLive: false })} />);
    const studio = document.querySelector('[data-testid="on-stage-section"]');
    expect(studio?.getAttribute('data-on-air')).toBe('false');
    expect(studio?.className).toContain('border-[var(--color-border)]');
    expect(studio?.className).not.toContain('border-2');
  });
});

describe('<SpaceRoom /> stage invite accept/decline (issue #238)', () => {
  /** Every request the room makes, as `[url, body]`. */
  let requests: Array<[string, string | undefined]> = [];

  function stubFetch(): void {
    requests = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown, init?: { body?: unknown }) => {
        requests.push([String(input), typeof init?.body === 'string' ? init.body : undefined]);
        return { ok: true, status: 200, json: async () => ({}) };
      }) as unknown as typeof fetch
    );
  }

  function emitData(payload: Record<string, unknown>): void {
    if (!activeFakeRoom) throw new Error('No room provided in this test.');
    activeFakeRoom.emit('dataReceived', new TextEncoder().encode(JSON.stringify(payload)));
  }

  it('shows a prompt on a stage_invite addressed to us, and posts accept', async () => {
    stubFetch();
    const { getByTestId, queryByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', identity: 'did:plc:listener1' })} />
    );

    expect(queryByTestId('stage-invite-prompt')).not.toBeInTheDocument();

    act(() => {
      emitData({ type: 'stage_invite', spaceId: 'sp1', identity: 'did:plc:listener1' });
    });

    expect(getByTestId('stage-invite-prompt')).toHaveTextContent('invited you to the stage');

    fireEvent.click(getByTestId('stage-invite-accept'));

    await waitFor(() => {
      const call = requests.find(([url, body]) => url.includes('/api/spaces/sp1/stage') && body);
      expect(call).toBeDefined();
      expect(JSON.parse(call?.[1] ?? '{}')).toMatchObject({ action: 'accept' });
    });
    await waitFor(() => {
      expect(queryByTestId('stage-invite-prompt')).not.toBeInTheDocument();
    });
  });

  it('ignores a stage_invite addressed to someone else', async () => {
    stubFetch();
    const { queryByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', identity: 'did:plc:listener1' })} />
    );

    act(() => {
      emitData({ type: 'stage_invite', spaceId: 'sp1', identity: 'did:plc:someone-else' });
    });

    expect(queryByTestId('stage-invite-prompt')).not.toBeInTheDocument();
  });

  it('posts decline and dismisses the prompt', async () => {
    stubFetch();
    const { getByTestId, queryByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', identity: 'did:plc:listener1' })} />
    );

    act(() => {
      emitData({ type: 'stage_invite', spaceId: 'sp1', identity: 'did:plc:listener1' });
    });
    fireEvent.click(getByTestId('stage-invite-decline'));

    await waitFor(() => {
      const call = requests.find(([url, body]) => url.includes('/api/spaces/sp1/stage') && body);
      expect(call).toBeDefined();
      expect(JSON.parse(call?.[1] ?? '{}')).toMatchObject({ action: 'decline' });
    });
    expect(queryByTestId('stage-invite-prompt')).not.toBeInTheDocument();
  });

  it("clears the host's Invited tag once the invite resolves", async () => {
    stubFetch();
    activeParticipants = [
      { identity: 'did:plc:guest1', isLocal: false, name: 'guest1', permissions: { canPublish: false } },
    ];

    const { getByTestId, queryByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          hostActions: { onInvite: () => Promise.resolve() },
        })}
      />
    );

    fireEvent.click(getByTestId('audience-invite-did:plc:guest1'));
    await waitFor(() => {
      expect(getByTestId('audience-invited-did:plc:guest1')).toBeInTheDocument();
    });

    act(() => {
      emitData({ type: 'stage_invite_declined', spaceId: 'sp1', identity: 'did:plc:guest1' });
    });

    await waitFor(() => {
      expect(queryByTestId('audience-invited-did:plc:guest1')).not.toBeInTheDocument();
    });
  });

  it('shows the prompt from the polling fallback if the data message was missed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const url = String(input);
        if (url.includes('/api/spaces/sp1/stage')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pendingInvite: { hostDid: 'did:plc:host1', createdAt: 1 } }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }) as unknown as typeof fetch
    );

    const { findByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', identity: 'did:plc:listener1' })} />
    );

    // No stage_invite data message was ever emitted: the prompt came only
    // from polling GET /api/spaces/sp1/stage's pendingInvite.
    expect(await findByTestId('stage-invite-prompt')).toBeInTheDocument();
  });

  it('does not poll the stage endpoint for the host', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        asked.push(String(input));
        return { ok: true, status: 200, json: async () => ({}) };
      }) as unknown as typeof fetch
    );

    render(<SpaceRoom {...baseProps({ role: 'host', isHost: true })} />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(asked.some((u) => u.includes('/api/spaces/sp1/stage'))).toBe(false);
  });

  it('does not poll the stage endpoint once the local participant is on stage', async () => {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        asked.push(String(input));
        return { ok: true, status: 200, json: async () => ({}) };
      }) as unknown as typeof fetch
    );
    if (!activeFakeRoom) throw new Error('No room provided in this test.');
    (activeFakeRoom.localParticipant as unknown as { permissions: { canPublish: boolean } }).permissions = {
      canPublish: true,
    };

    render(<SpaceRoom {...baseProps({ role: 'audience', identity: 'did:plc:listener1' })} />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(asked.some((u) => u.includes('/api/spaces/sp1/stage'))).toBe(false);
  });
});

describe('<SpaceRoom /> leave dialog warns the last one on stage', () => {
  it('warns a solo live host that leaving will end the show', async () => {
    activeParticipants = [];

    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: true })} />
    );

    fireEvent.click(getByTestId('bottom-bar-leave'));
    expect(getByTestId('leave-dialog')).toHaveTextContent(
      "You're the last one on stage. Leaving will end the show."
    );
  });

  it('does not warn a live host when a co-host is still on stage', async () => {
    activeParticipants = [
      {
        identity: 'did:plc:cohost',
        isLocal: false,
        permissions: { canPublish: true },
      },
    ];

    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: true })} />
    );

    fireEvent.click(getByTestId('bottom-bar-leave'));
    expect(getByTestId('leave-dialog')).toHaveTextContent(
      'The show stays open and you can come back from your shows list.'
    );
  });

  it('warns a solo off-air host, aired before, that leaving will end the show (issue #462)', async () => {
    activeParticipants = [];

    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: false })} />
    );

    fireEvent.click(getByTestId('bottom-bar-leave'));
    expect(getByTestId('leave-dialog')).toHaveTextContent(
      "You're the last one on stage. Leaving will end the show."
    );
  });

  it('does not warn a solo host previewing a scheduled show that leaving ends it (issue #462)', async () => {
    // The webhook never auto-ends or deletes a scheduled show (issue #429),
    // so a host previewing one before its start time should not be told
    // leaving will end it, even though they're alone on stage.
    activeParticipants = [];

    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: false, scheduled: true })} />
    );

    fireEvent.click(getByTestId('bottom-bar-leave'));
    expect(getByTestId('leave-dialog')).toHaveTextContent(
      'The show stays open and you can come back from your shows list.'
    );
  });

  it('warns a solo host that leaving deletes a show that never went on air (issue #429)', async () => {
    activeParticipants = [];

    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({ role: 'host', isHost: true, isLive: false, neverWentLive: true })}
      />
    );

    fireEvent.click(getByTestId('bottom-bar-leave'));
    expect(getByTestId('leave-dialog')).toHaveTextContent(
      "This show never went on air and you're the last one here. Leaving will delete it."
    );
  });

  it('warns about deletion even with a listener still in the never-aired room, once the stage is empty (issue #462)', async () => {
    activeParticipants = [
      {
        identity: 'did:plc:other-listener',
        isLocal: false,
        permissions: { canPublish: false },
      },
    ];

    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({ role: 'host', isHost: true, isLive: false, neverWentLive: true })}
      />
    );

    fireEvent.click(getByTestId('bottom-bar-leave'));
    expect(getByTestId('leave-dialog')).toHaveTextContent(
      "This show never went on air and you're the last one here. Leaving will delete it."
    );
  });

  it('does not warn about deletion while a co-host is still on stage in the never-aired room', async () => {
    activeParticipants = [
      {
        identity: 'did:plc:cohost',
        isLocal: false,
        permissions: { canPublish: true },
      },
    ];

    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({ role: 'host', isHost: true, isLive: false, neverWentLive: true })}
      />
    );

    fireEvent.click(getByTestId('bottom-bar-leave'));
    expect(getByTestId('leave-dialog')).toHaveTextContent(
      'The show stays open and you can come back from your shows list.'
    );
  });
});

describe('<SpaceRoom /> music tile follows on-air state', () => {
  it("mutes a solo host's own pre-show music the moment their mic goes live (issue #5)", async () => {
    // Only the local participant (the host) is publishing a mic track; the
    // music must stop on this device too, not just for remote listeners.
    activeMicTracks = [{ publication: {}, participant: { isLocal: true } }];

    const { findByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: true, musicMood: 'lounge' })} />
    );

    const music = await findByTestId('music-card');
    expect(music.getAttribute('data-playing')).toBe('false');
  });

  it('keeps the demo-show mood playing while live if nobody is actually publishing audio', async () => {
    activeMicTracks = [];

    const { findByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', isHost: false, isLive: true, musicMood: 'lounge' })} />
    );

    const music = await findByTestId('music-card');
    expect(music.getAttribute('data-playing')).toBe('true');
  });

  it('resumes the selected mood automatically once the show goes back off air', async () => {
    activeMicTracks = [{ publication: {}, participant: { isLocal: true } }];

    const { findByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: false, musicMood: 'lounge' })} />
    );

    const music = await findByTestId('music-card');
    expect(music.getAttribute('data-playing')).toBe('true');
  });

  it('shows no music tile to a listener while live with no mood set', () => {
    const { queryByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', isHost: false, isLive: true, musicMood: null })} />
    );

    expect(queryByTestId('music-card')).toBeNull();
  });

  it("gives the host a picker tile pre-show even before a mood is chosen", () => {
    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          isLive: false,
          musicMood: null,
          onMusicMoodChange: vi.fn(),
        })}
      />
    );

    expect(getByTestId('music-card')).toBeTruthy();
    expect(getByTestId('music-menu-trigger')).toBeTruthy();
  });

  it("gives the host the mood-change menu while live too (issue #111)", () => {
    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          isLive: true,
          musicMood: 'lounge',
          onMusicMoodChange: vi.fn(),
          onMusicOnStageChange: vi.fn(),
        })}
      />
    );

    expect(getByTestId('music-card')).toBeTruthy();
    expect(getByTestId('music-menu-trigger')).toBeTruthy();
  });

  it('moves music to the audience list instead of clearing the mood when removed while live (issue #111)', async () => {
    const onMusicOnStageChange = vi.fn().mockResolvedValue(undefined);
    const onMusicMoodChange = vi.fn().mockResolvedValue(undefined);
    const props = {
      role: 'host' as const,
      isHost: true,
      isLive: true,
      musicMood: 'lounge',
      onMusicMoodChange,
      onMusicOnStageChange,
    };
    const { getByTestId, queryByTestId, rerender } = render(
      <SpaceRoom {...baseProps({ ...props, musicOnStage: true })} />
    );

    fireEvent.click(getByTestId('music-menu-trigger'));
    fireEvent.click(getByTestId('music-mood-remove'));
    await waitFor(() => expect(onMusicOnStageChange).toHaveBeenCalledWith(false));
    // The mood itself is untouched: only onMusicOnStageChange is called.
    expect(onMusicMoodChange).not.toHaveBeenCalled();

    // Once the server reports musicOnStage: false, the tile leaves the
    // stage grid and a host-only "Invite" row for music appears instead.
    rerender(<SpaceRoom {...baseProps({ ...props, musicOnStage: false })} />);
    expect(queryByTestId('music-card')).toBeNull();
    expect(getByTestId('audience-row-music')).toBeTruthy();

    fireEvent.click(getByTestId('audience-invite-music'));
    await waitFor(() => expect(onMusicOnStageChange).toHaveBeenLastCalledWith(true));
  });

  it('shows the removed-while-live music to a listener too, without an invite action', () => {
    const { getByTestId, queryByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'audience',
          isHost: false,
          isLive: true,
          musicMood: 'lounge',
          musicOnStage: false,
        })}
      />
    );
    expect(queryByTestId('music-card')).toBeNull();
    expect(getByTestId('audience-bubble-music')).toBeTruthy();
    expect(queryByTestId('audience-invite-music')).toBeNull();
  });

  it('keeps music on stage off air regardless of musicOnStage', () => {
    const { getByTestId, queryByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          isLive: false,
          musicMood: 'lounge',
          musicOnStage: false,
        })}
      />
    );
    expect(getByTestId('music-card')).toBeTruthy();
    expect(queryByTestId('audience-row-music')).toBeNull();
  });
});

describe('<SpaceRoom /> show-ended follow popup (issue #22)', () => {
  it('offers a listener who was in the room to follow the host once the show ends', () => {
    const { getByTestId, rerender } = render(
      <SpaceRoom {...baseProps({ role: 'audience', isLive: true })} />
    );

    expect(() => getByTestId('show-ended-follow-dialog')).toThrow();

    rerender(<SpaceRoom {...baseProps({ role: 'audience', isLive: false })} />);

    expect(getByTestId('show-ended-follow-dialog')).toHaveTextContent('host.bsky.social');
  });

  it('does not offer the popup to the host themselves', () => {
    const { getByTestId, rerender } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: true })} />
    );

    rerender(<SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: false })} />);

    expect(() => getByTestId('show-ended-follow-dialog')).toThrow();
  });

  it('does not show the popup to someone who joins a room that is already off air', () => {
    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', isLive: false })} />
    );

    expect(() => getByTestId('show-ended-follow-dialog')).toThrow();
  });

  it('lets the listener dismiss the popup', () => {
    const { getByTestId, rerender } = render(
      <SpaceRoom {...baseProps({ role: 'audience', isLive: true })} />
    );
    rerender(<SpaceRoom {...baseProps({ role: 'audience', isLive: false })} />);
    expect(getByTestId('show-ended-follow-dialog')).toBeTruthy();

    fireEvent.click(getByTestId('show-ended-follow-close'));
    expect(() => getByTestId('show-ended-follow-dialog')).toThrow();
  });
});

describe('<SpaceRoom /> show details editing (issue #53, #676)', () => {
  it('hides the editable show details from the host once the show is live', () => {
    const { queryByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: true })} />
    );

    expect(queryByTestId('show-details-form')).toBeNull();
  });

  it('also hides it before the show goes live: title, topics and audience are fixed at creation', () => {
    const { queryByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: false })} />
    );

    expect(queryByTestId('show-details-form')).toBeNull();
  });
});

describe('<SpaceRoom /> host_changed while already in the room (issue #317)', () => {
  function emitData(payload: Record<string, unknown>, sender?: unknown, participantIdentity?: string): void {
    if (!activeFakeRoom) throw new Error('No room provided in this test.');
    activeFakeRoom.emit(
      'dataReceived',
      new TextEncoder().encode(JSON.stringify(payload)),
      sender,
      'KIND_NORMAL',
      undefined,
      undefined,
      participantIdentity
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('tells the caller and floats a toast when another participant claims a hostless show', () => {
    const onHostChanged = vi.fn();
    const { getByTestId, queryByTestId } = render(
      <SpaceRoom {...baseProps({ onHostChanged })} />
    );

    expect(queryByTestId('host-changed-toast')).not.toBeInTheDocument();

    act(() => {
      emitData({
        type: 'host_changed',
        spaceId: 'sp1',
        identity: 'did:plc:claimer',
        host: {
          did: 'did:plc:claimer',
          handle: 'claimer.bsky.social',
          displayName: 'Claimer',
          avatarUrl: null,
        },
      });
    });

    expect(onHostChanged).toHaveBeenCalledWith({
      did: 'did:plc:claimer',
      handle: 'claimer.bsky.social',
      displayName: 'Claimer',
      avatarUrl: null,
      // The broadcast carried no badge, so the redraw gets none (issue #585).
      planBadge: null,
      isSupporter: undefined,
      isSystem: undefined,
    });
    expect(getByTestId('host-changed-toast')).toHaveTextContent('Claimer is now hosting this show.');
  });

  it('falls back to the handle when the new host has no display name', () => {
    const { getByTestId } = render(<SpaceRoom {...baseProps()} />);

    act(() => {
      emitData({
        type: 'host_changed',
        spaceId: 'sp1',
        identity: 'did:plc:claimer',
        host: { did: 'did:plc:claimer', handle: 'claimer.bsky.social', displayName: null, avatarUrl: null },
      });
    });

    expect(getByTestId('host-changed-toast')).toHaveTextContent('@claimer.bsky.social is now hosting this show.');
  });

  it('dismisses the toast on its own after a few seconds', () => {
    const { getByTestId, queryByTestId } = render(<SpaceRoom {...baseProps()} />);

    act(() => {
      emitData({
        type: 'host_changed',
        spaceId: 'sp1',
        identity: 'did:plc:claimer',
        host: { did: 'did:plc:claimer', handle: 'claimer.bsky.social', displayName: 'Claimer', avatarUrl: null },
      });
    });
    expect(getByTestId('host-changed-toast')).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(queryByTestId('host-changed-toast')).not.toBeInTheDocument();
  });

  it('ignores a host_changed message for a different space', () => {
    const { queryByTestId } = render(<SpaceRoom {...baseProps()} />);

    act(() => {
      emitData({
        type: 'host_changed',
        spaceId: 'sp-other',
        identity: 'did:plc:claimer',
        host: { did: 'did:plc:claimer', handle: 'claimer.bsky.social', displayName: 'Claimer', avatarUrl: null },
      });
    });

    expect(queryByTestId('host-changed-toast')).not.toBeInTheDocument();
  });

  it('rejects a host_changed message published by a participant, not the server (issue #317 security)', () => {
    // Both host and speaker hold canPublishData (src/lib/livekit.ts), so a
    // speaker could otherwise forge this message to repaint the host card,
    // and whatever Tip/Follow button reads it, as themselves. The server's
    // own broadcastRoomData carries no sending participant; only a message
    // a participant's own client published directly does.
    const onHostChanged = vi.fn();
    const { queryByTestId } = render(<SpaceRoom {...baseProps({ onHostChanged })} />);

    act(() => {
      emitData(
        {
          type: 'host_changed',
          spaceId: 'sp1',
          identity: 'did:plc:attacker',
          host: { did: 'did:plc:attacker', handle: 'attacker.bsky.social', displayName: 'Attacker', avatarUrl: null },
        },
        { identity: 'did:plc:attacker' },
        'did:plc:attacker'
      );
    });

    expect(onHostChanged).not.toHaveBeenCalled();
    expect(queryByTestId('host-changed-toast')).not.toBeInTheDocument();
  });

  it('ignores a host_changed whose packet names a participant identity, even when the sender is absent (issue #510)', () => {
    // livekit-client's `sender` argument is also `undefined` for a message
    // from a participant the client doesn't currently have resolved in its
    // `remoteParticipants` map (a speaker who published then left, a
    // receiver mid-resync), not only for the server's own broadcast — so
    // the reliable signal is the packet's own `participantIdentity` (the
    // data event's 6th argument), which a server broadcast never carries.
    const onHostChanged = vi.fn();
    const { queryByTestId } = render(<SpaceRoom {...baseProps({ onHostChanged })} />);

    act(() => {
      emitData(
        {
          type: 'host_changed',
          spaceId: 'sp1',
          identity: 'did:plc:attacker',
          host: { did: 'did:plc:attacker', handle: 'attacker.bsky.social', displayName: 'Attacker', avatarUrl: null },
        },
        undefined,
        'did:plc:attacker'
      );
    });

    expect(onHostChanged).not.toHaveBeenCalled();
    expect(queryByTestId('host-changed-toast')).not.toBeInTheDocument();
  });
});

describe('<SpaceRoom /> show duration cap (issue #476)', () => {
  function emitData(payload: Record<string, unknown>, sender?: unknown, participantIdentity?: string): void {
    if (!activeFakeRoom) throw new Error('No room provided in this test.');
    activeFakeRoom.emit(
      'dataReceived',
      new TextEncoder().encode(JSON.stringify(payload)),
      sender,
      'KIND_NORMAL',
      undefined,
      undefined,
      participantIdentity
    );
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the countdown in the last 10 minutes, for host and listener alike', () => {
    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'audience',
          isLive: true,
          endsAt: new Date('2026-12-04T12:04:00Z').toISOString(),
        })}
      />
    );
    const el = getByTestId('show-duration-countdown');
    expect(el.textContent).toContain('4:00');
    expect(el.getAttribute('role')).toBe('alert');
  });

  it('renders nothing when off air, even with a stale endsAt', () => {
    const { queryByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'audience',
          isLive: false,
          endsAt: new Date('2026-12-04T12:04:00Z').toISOString(),
        })}
      />
    );
    expect(queryByTestId('show-duration-countdown')).not.toBeInTheDocument();
  });

  it("the host's client ends the show itself once the countdown reaches zero", async () => {
    const onLiveChange = vi.fn();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, space: {}, endsAt: null, maxShowMinutes: null }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          isLive: true,
          onLiveChange,
          endsAt: new Date('2026-12-04T12:00:05Z').toISOString(),
          maxShowMinutes: 75,
        })}
      />
    );

    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/spaces/sp1/live',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ action: 'end', reason: 'duration_limit' }),
      })
    );
    expect(onLiveChange).toHaveBeenCalledWith(false);
  });

  it("trusts the server's own isLive rather than blindly flipping, when a start comes back off air (issue #560)", async () => {
    // A concurrent "end" can land while a "start" is still publishing its
    // go-live status; the server then backs off and reports the show as
    // still off air (200/ok, space.isLive: false) instead of reopening it.
    // The host's own client must not optimistically flip to on-air just
    // because the request it sent was a "start".
    const onLiveChange = vi.fn();
    const onEndsAtChange = vi.fn();
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        space: { isLive: false },
        endsAt: null,
        maxShowMinutes: null,
      }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          isLive: false,
          onLiveChange,
          onEndsAtChange,
        })}
      />
    );

    await act(async () => {
      fireEvent.click(getByTestId('bottom-bar-on-air'));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/spaces/sp1/live',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ action: 'start' }) })
    );
    expect(onLiveChange).toHaveBeenCalledWith(false);
    expect(onEndsAtChange).not.toHaveBeenCalled();
  });

  it('never auto-ends the show for a listener, only shows the countdown', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);

    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'audience',
          isHost: false,
          isLive: true,
          endsAt: new Date('2026-12-04T12:00:05Z').toISOString(),
        })}
      />
    );

    await act(async () => {
      vi.advanceTimersByTime(5_000);
      await Promise.resolve();
    });

    expect(fetchMock).not.toHaveBeenCalledWith('/api/spaces/sp1/live', expect.anything());
    expect(getByTestId('show-duration-countdown').textContent).toBe('This show has reached its time limit.');
  });

  it('shows the host a message naming the limit once a duration-limit end is reported', () => {
    const { getByTestId, queryByTestId, rerender } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          isLive: true,
          endsAt: new Date('2026-12-04T13:15:00Z').toISOString(),
          maxShowMinutes: 75,
        })}
      />
    );
    expect(queryByTestId('show-limit-reached')).not.toBeInTheDocument();

    // The server broadcasts this on_air_changed with a reason whichever
    // client (or the cron backstop) actually ended the show, so this client
    // learns why even when it wasn't the one that triggered the end.
    act(() => {
      emitData({ type: 'on_air_changed', spaceId: 'sp1', onAir: false, reason: 'duration_limit' });
    });
    rerender(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          isLive: false,
          endsAt: new Date('2026-12-04T13:15:00Z').toISOString(),
          maxShowMinutes: 75,
        })}
      />
    );

    expect(getByTestId('show-limit-reached').textContent).toBe('Your show reached its 75-minute limit.');
  });

  it('clears the limit-reached message once the show goes live again', () => {
    const { getByTestId, queryByTestId, rerender } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: true, maxShowMinutes: 75 })} />
    );
    act(() => {
      emitData({ type: 'on_air_changed', spaceId: 'sp1', onAir: false, reason: 'duration_limit' });
    });
    rerender(<SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: false, maxShowMinutes: 75 })} />);
    expect(getByTestId('show-limit-reached')).toBeTruthy();

    rerender(<SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: true, maxShowMinutes: 75 })} />);
    rerender(<SpaceRoom {...baseProps({ role: 'host', isHost: true, isLive: false, maxShowMinutes: 75 })} />);
    expect(queryByTestId('show-limit-reached')).not.toBeInTheDocument();
  });

  it('reports the fresh endsAt/maxShowMinutes from the on_air_changed broadcast when the show goes on air (issue #503)', () => {
    const onEndsAtChange = vi.fn();
    render(
      <SpaceRoom
        {...baseProps({
          role: 'audience',
          isLive: false,
          endsAt: new Date('2026-12-04T11:00:00Z').toISOString(),
          onEndsAtChange,
        })}
      />
    );

    act(() => {
      emitData({
        type: 'on_air_changed',
        spaceId: 'sp1',
        onAir: true,
        endsAt: new Date('2026-12-04T13:15:00Z').toISOString(),
        maxShowMinutes: 75,
      });
    });

    expect(onEndsAtChange).toHaveBeenCalledWith(new Date('2026-12-04T13:15:00Z').toISOString(), 75);
  });

  it('clears endsAt via onEndsAtChange when the on_air_changed broadcast reports off air (issue #503)', () => {
    const onEndsAtChange = vi.fn();
    render(
      <SpaceRoom
        {...baseProps({
          role: 'audience',
          isLive: true,
          endsAt: new Date('2026-12-04T13:15:00Z').toISOString(),
          onEndsAtChange,
        })}
      />
    );

    act(() => {
      emitData({ type: 'on_air_changed', spaceId: 'sp1', onAir: false, endsAt: null, maxShowMinutes: null });
    });

    expect(onEndsAtChange).toHaveBeenCalledWith(null, null);
  });

  it("a listener who stays through an off-air -> on-air cycle sees the new segment's own countdown, not a stale time-limit message (issue #503)", () => {
    const onEndsAtChange = vi.fn();
    const { getByTestId, queryByTestId, rerender } = render(
      <SpaceRoom
        {...baseProps({
          role: 'audience',
          isLive: false,
          // Stale deadline already in the past, left over from the segment
          // before this listener's view last updated.
          endsAt: new Date('2026-12-04T11:00:00Z').toISOString(),
          onEndsAtChange,
        })}
      />
    );
    expect(queryByTestId('show-duration-countdown')).not.toBeInTheDocument();

    act(() => {
      emitData({
        type: 'on_air_changed',
        spaceId: 'sp1',
        onAir: true,
        endsAt: new Date('2026-12-04T12:04:00Z').toISOString(),
        maxShowMinutes: 75,
      });
    });
    expect(onEndsAtChange).toHaveBeenCalledWith(new Date('2026-12-04T12:04:00Z').toISOString(), 75);

    // The parent (SpacePageClient) adopts the fresh deadline the same way it
    // adopts `onAir`, re-rendering with the new segment's own `endsAt`.
    rerender(
      <SpaceRoom
        {...baseProps({
          role: 'audience',
          isLive: true,
          endsAt: new Date('2026-12-04T12:04:00Z').toISOString(),
          onEndsAtChange,
        })}
      />
    );

    const el = getByTestId('show-duration-countdown');
    expect(el.textContent).toContain('4:00');
    expect(el.textContent).not.toContain('reached its time limit');
  });

  it('ignores endsAt/maxShowMinutes on an on_air_changed message with a sender, since a stage speaker can publish one too (issue #503)', () => {
    const onEndsAtChange = vi.fn();
    render(
      <SpaceRoom
        {...baseProps({
          role: 'audience',
          isLive: true,
          endsAt: new Date('2026-12-04T13:15:00Z').toISOString(),
          onEndsAtChange,
        })}
      />
    );

    act(() => {
      // Only a real server broadcast carries no packet `participantIdentity`;
      // a participant's own canPublishData grant (every speaker, not just the
      // host — src/lib/livekit.ts's videoGrantForRole) lets them publish
      // this same message type with an attacker-chosen endsAt.
      emitData(
        {
          type: 'on_air_changed',
          spaceId: 'sp1',
          onAir: true,
          endsAt: new Date('2026-12-04T12:00:01Z').toISOString(),
          maxShowMinutes: 75,
        },
        { identity: 'did:plc:speaker' },
        'did:plc:speaker'
      );
    });

    expect(onEndsAtChange).not.toHaveBeenCalled();
  });

  it('ignores endsAt/maxShowMinutes whose packet names a participant identity, even when the sender is absent (issue #510)', () => {
    // Same race as host_changed: livekit-client's `sender` argument is also
    // `undefined` for a message from a participant the client doesn't
    // currently have resolved in its `remoteParticipants` map, not only for
    // the server's own broadcast — so the reliable signal is the packet's
    // own `participantIdentity`, which a server broadcast never carries.
    const onEndsAtChange = vi.fn();
    render(
      <SpaceRoom
        {...baseProps({
          role: 'audience',
          isLive: true,
          endsAt: new Date('2026-12-04T13:15:00Z').toISOString(),
          onEndsAtChange,
        })}
      />
    );

    act(() => {
      emitData(
        {
          type: 'on_air_changed',
          spaceId: 'sp1',
          onAir: true,
          endsAt: new Date('2026-12-04T12:00:01Z').toISOString(),
          maxShowMinutes: 75,
        },
        undefined,
        'did:plc:speaker'
      );
    });

    expect(onEndsAtChange).not.toHaveBeenCalled();
  });
});

describe('<SpaceRoom /> stage size cap (issue #485)', () => {
  it("disables Invite and shows the stage-cap banner once the host's stage reaches the plan's cap", () => {
    // The host (local participant) plus one connected speaker already
    // fill a cap of 2; a third listener is still in the audience.
    activeParticipants = [
      { identity: 'did:plc:speaker1', isLocal: false, name: 'speaker1', permissions: { canPublish: true } },
      { identity: 'did:plc:guest1', isLocal: false, name: 'guest1', permissions: { canPublish: false } },
    ];

    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          maxStageSize: 2,
          hostPlan: 'free',
        })}
      />
    );

    expect(getByTestId('stage-cap-banner')).toBeInTheDocument();
    expect(getByTestId('audience-invite-did:plc:guest1')).toBeDisabled();
  });

  it('leaves Invite enabled and shows no banner under the cap', () => {
    activeParticipants = [
      { identity: 'did:plc:guest1', isLocal: false, name: 'guest1', permissions: { canPublish: false } },
    ];

    const { getByTestId, queryByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          maxStageSize: 3,
          hostPlan: 'free',
        })}
      />
    );

    expect(queryByTestId('stage-cap-banner')).not.toBeInTheDocument();
    expect(getByTestId('audience-invite-did:plc:guest1')).not.toBeDisabled();
  });

  it('never shows the banner when the plan has no stage cap (an admin host)', () => {
    activeParticipants = [
      { identity: 'did:plc:speaker1', isLocal: false, name: 'speaker1', permissions: { canPublish: true } },
      { identity: 'did:plc:guest1', isLocal: false, name: 'guest1', permissions: { canPublish: false } },
    ];

    const { queryByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          maxStageSize: null,
          hostPlan: 'admin',
        })}
      />
    );

    expect(queryByTestId('stage-cap-banner')).not.toBeInTheDocument();
  });

  it("omits the upgrade hint for a Plus/Pro host, who'd see the same cap either way", () => {
    activeParticipants = [
      { identity: 'did:plc:guest1', isLocal: false, name: 'guest1', permissions: { canPublish: false } },
    ];

    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          maxStageSize: 1,
          hostPlan: 'plus',
        })}
      />
    );

    const banner = getByTestId('stage-cap-banner');
    expect(banner.textContent).toContain('Stage is full');
    expect(banner.textContent).not.toContain('Upgrade your plan');
  });
});

describe('<SpaceRoom /> host avatar follow toggle (issue #615)', () => {
  beforeEach(() => {
    activeParticipants = [
      { identity: 'did:plc:host1', isLocal: false, name: 'host.bsky.social', permissions: { canPublish: true } },
    ];
  });

  it('is a follow toggle on the host avatar for a signed-in, non-host viewer', () => {
    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', identity: 'did:plc:listener1' })} />
    );
    expect(getByTestId('speaker-follow-host-did:plc:host1')).toBeInTheDocument();
  });

  it('stays a plain avatar for an anonymous listener', () => {
    const { queryByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', identity: 'anon:1', anonymous: true })} />
    );
    expect(queryByTestId('speaker-follow-host-did:plc:host1')).not.toBeInTheDocument();
  });

  it("stays a plain avatar on the host's own view of their card", () => {
    const { queryByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, identity: 'did:plc:host1' })} />
    );
    expect(queryByTestId('speaker-follow-host-did:plc:host1')).not.toBeInTheDocument();
  });
});

describe('<SpaceRoom /> on-stage share and invite tiles (issue #616)', () => {
  it('shows the share tile in the on-stage grid for a listener', () => {
    activeParticipants = [
      { identity: 'did:plc:host1', isLocal: false, name: 'host1', permissions: { canPublish: true } },
    ];

    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', identity: 'did:plc:listener1' })} />
    );

    expect(getByTestId('speakers-grid')).toContainElement(getByTestId('share-entry-stage'));
    expect(() => getByTestId('stage-invite-entry')).toThrow();
  });

  it('shows the share and invite tiles in the on-stage grid for the host, under the cap', () => {
    activeParticipants = [
      { identity: 'did:plc:guest1', isLocal: false, name: 'guest1', permissions: { canPublish: false } },
    ];

    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          maxStageSize: 5,
          hostPlan: 'free',
          hostActions: { onInvite: () => Promise.resolve() },
        })}
      />
    );

    expect(getByTestId('speakers-grid')).toContainElement(getByTestId('share-entry-stage'));
    expect(getByTestId('speakers-grid')).toContainElement(getByTestId('stage-invite-entry'));

    fireEvent.click(getByTestId('stage-invite-trigger'));
    expect(getByTestId('stage-invite-option-did:plc:guest1')).toHaveTextContent('guest1');
  });

  it('hides the invite tile once the stage reaches the cap, until it clears again', () => {
    activeParticipants = [
      { identity: 'did:plc:speaker1', isLocal: false, name: 'speaker1', permissions: { canPublish: true } },
      { identity: 'did:plc:guest1', isLocal: false, name: 'guest1', permissions: { canPublish: false } },
    ];

    const { getByTestId, queryByTestId, rerender } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          maxStageSize: 2,
          hostPlan: 'free',
        })}
      />
    );

    expect(queryByTestId('stage-invite-entry')).not.toBeInTheDocument();
    expect(getByTestId('speakers-grid')).toContainElement(getByTestId('share-entry-stage'));

    activeParticipants = [
      { identity: 'did:plc:guest1', isLocal: false, name: 'guest1', permissions: { canPublish: false } },
    ];
    rerender(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          maxStageSize: 2,
          hostPlan: 'free',
        })}
      />
    );

    expect(getByTestId('stage-invite-entry')).toBeInTheDocument();
  });

  it("invites a listener chosen from the on-stage invite tile", async () => {
    activeParticipants = [
      { identity: 'did:plc:guest1', isLocal: false, name: 'guest1', permissions: { canPublish: false } },
    ];
    const onInvite = vi.fn().mockResolvedValue(undefined);

    const { getByTestId } = render(
      <SpaceRoom
        {...baseProps({
          role: 'host',
          isHost: true,
          hostActions: { onInvite },
        })}
      />
    );

    fireEvent.click(getByTestId('stage-invite-trigger'));
    fireEvent.click(getByTestId('stage-invite-option-did:plc:guest1'));

    expect(onInvite).toHaveBeenCalledWith('did:plc:guest1');
    await waitFor(() => {
      expect(getByTestId('audience-invited-did:plc:guest1')).toBeInTheDocument();
    });
  });
});

describe('<SpaceRoom /> host self-mute avatar (issue #631)', () => {
  beforeEach(() => {
    activeParticipants = [];
  });

  it("wires the host's own on-stage avatar to the same mic toggle as the bottom bar", async () => {
    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, identity: 'did:plc:host1' })} />
    );
    await waitFor(() => expect(boundary.micCalls).toContain(true));
    activeFakeRoom!.localParticipant.isMicrophoneEnabled = true;

    fireEvent.click(getByTestId('speaker-self-mute-did:plc:host1'));

    await waitFor(() => {
      expect(boundary.micCalls).toContain(false);
    });
  });
});

// Issue #585: the viewer's own ring is on their avatar everywhere else in
// the product, so it cannot stop at the door of the room. Found by driving
// the room, not by reading the diff: the room swaps SiteHeader for
// NocturneShell, and this avatar is the one the room draws itself.
describe('<SpaceRoom /> the viewer\'s own ring in the room nav', () => {
  function withUsers(users: Array<Record<string, unknown>>): string[] {
    const asked: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        if (String(input).startsWith('/api/users')) {
          asked.push(String(input));
          return { ok: true, status: 200, json: async () => ({ users }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }) as unknown as typeof fetch
    );
    return asked;
  }

  function navWell(getByTestId: (id: string) => HTMLElement): HTMLElement {
    return getByTestId('nav-avatar').querySelector(
      '[data-testid="plan-ring"]'
    ) as HTMLElement;
  }

  // The viewer's own badge reaches this avatar through the `planBadge`
  // *prop* — their own join response — and never through `/api/users`:
  // `seededProfiles` is non-empty for every signed-in viewer (SpacePageClient
  // always passes `handle`), and `mergedProfiles` spreads it last, so the
  // seeded object wins at `next[identity]`. Each test below therefore has
  // `/api/users` answer with the *opposite* badge to the prop, so a test that
  // went green off the bulk oracle instead would fail.
  it('rings the nav avatar from the viewer\'s own join response', async () => {
    withUsers([
      { did: 'did:plc:listener1', handle: 'me.bsky.social', displayName: 'Me', avatarUrl: null, planBadge: null },
    ]);

    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', handle: 'me.bsky.social', planBadge: 'producer' })} />
    );

    await waitFor(() => {
      expect(navWell(getByTestId).firstElementChild).toHaveAttribute(
        'data-plan-badge',
        'producer'
      );
    });
  });

  it('leaves it bare for a Pirate', async () => {
    withUsers([
      { did: 'did:plc:listener1', handle: 'me.bsky.social', displayName: 'Me', avatarUrl: null, planBadge: 'producer' },
    ]);

    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', handle: 'me.bsky.social', planBadge: null })} />
    );

    // A signed-in viewer's nav avatar is the account menu (issue #811), so the
    // ring now lives inside the menu's trigger rather than a bare nav tile.
    await waitFor(() => {
      expect(getByTestId('user-menu-trigger')).toBeInTheDocument();
    });
    const well = navWell(getByTestId);
    expect(well.firstElementChild).not.toHaveAttribute('data-plan-badge');
    // The well is still reserved, so the nav doesn't shift when it resolves.
    expect(well.style.padding).toBe('5.5px');
  });

  // The one case on this surface where a defect would show someone else's
  // paid tier rather than merely drop a ring, so it is asserted at the
  // request as well as at the pixel. `useResolvedProfiles` filters anonymous
  // identities out before the request is built (SpaceRoom.tsx, the
  // `isAnonymousIdentity` filter), which is what keeps an `anon:` key out of
  // `profiles` in the first place; `localResolved` is then an exact lookup on
  // `identity`. The badged rows in the stub are the point: against an empty
  // list "resolved nothing" and "resolved the wrong person" look identical,
  // and only the second is a leak. Drop the filter and the `anon:` row below
  // comes back and paints a ring this viewer never earned.
  it('leaves it bare for an anonymous listener, and never asks who they are', async () => {
    const asked = withUsers([
      { did: 'did:plc:someone-else', handle: 'paid.bsky.social', displayName: 'Someone Else', avatarUrl: null, planBadge: 'producer' },
      { did: 'anon:0f0f', handle: 'not-a-real-account', displayName: 'Anon', avatarUrl: null, planBadge: 'producer' },
    ]);

    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', identity: 'anon:0f0f', anonymous: true })} />
    );

    await waitFor(() => {
      expect(getByTestId('nav-avatar-tile')).toBeInTheDocument();
    });
    const well = navWell(getByTestId);
    expect(well.firstElementChild).not.toHaveAttribute('data-plan-badge');
    expect(well.style.padding).toBe('5.5px');
    // The identity never reaches the bulk oracle at all.
    expect(asked.filter((url) => url.includes('anon'))).toEqual([]);
  });
});

describe('<SpaceRoom /> the user menu in the room nav', () => {
  it('opens the user menu from the nav avatar', async () => {
    const utils = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true })} />
    );
    const trigger = await utils.findByTestId('user-menu-trigger');
    expect(utils.getByTestId('nav-avatar')).toContainElement(trigger);
    fireEvent.click(trigger);
    expect(utils.getByTestId('user-menu-panel')).toBeInTheDocument();
  });

  // The admin link is the whole reason isAdmin/isModerator are threaded into
  // the room (issue #811), so these guard that threading: if the
  // isAdmin={isAdmin} line drops from the UserMenu call in SpaceRoom.tsx, the
  // two positive cases below go red. Mirrors the site-header admin-link tests.

  it('offers no Admin item to a signed-in viewer who is neither admin nor moderator', async () => {
    const utils = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true })} />
    );
    const trigger = await utils.findByTestId('user-menu-trigger');
    fireEvent.click(trigger);
    expect(utils.getByTestId('user-menu-panel')).toBeInTheDocument();
    expect(utils.queryByTestId('user-menu-admin')).toBeNull();
  });

  it('offers an Admin link to a signed-in admin', async () => {
    const utils = render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, isAdmin: true })} />
    );
    const trigger = await utils.findByTestId('user-menu-trigger');
    fireEvent.click(trigger);
    expect(utils.getByTestId('user-menu-admin')).toHaveAttribute(
      'href',
      '/admin'
    );
  });

  it('offers an Admin link to a signed-in moderator', async () => {
    const utils = render(
      <SpaceRoom
        {...baseProps({ role: 'host', isHost: true, isModerator: true })}
      />
    );
    const trigger = await utils.findByTestId('user-menu-trigger');
    fireEvent.click(trigger);
    expect(utils.getByTestId('user-menu-admin')).toHaveAttribute(
      'href',
      '/admin'
    );
  });
});

describe('<SpaceRoom /> co-host removal signal (issue #814)', () => {
  function emitData(
    payload: Record<string, unknown>,
    sender?: unknown,
    participantIdentity?: string
  ): void {
    if (!activeFakeRoom) throw new Error('No room provided in this test.');
    activeFakeRoom.emit(
      'dataReceived',
      new TextEncoder().encode(JSON.stringify(payload)),
      sender,
      'KIND_NORMAL',
      undefined,
      undefined,
      participantIdentity
    );
  }

  it('drops its own host state on a server cohost_removed addressed to it', () => {
    render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, identity: 'did:plc:me' })} />
    );

    act(() => {
      emitData({ type: 'cohost_removed', spaceId: 'sp1', identity: 'did:plc:me' });
    });

    expect(boundary.demoteCount()).toBe(1);
  });

  it('ignores a cohost_removed addressed to a different identity', () => {
    render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, identity: 'did:plc:me' })} />
    );

    act(() => {
      emitData({ type: 'cohost_removed', spaceId: 'sp1', identity: 'did:plc:someone-else' });
    });

    expect(boundary.demoteCount()).toBe(0);
  });

  it('ignores a cohost_removed for a different space', () => {
    render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, identity: 'did:plc:me' })} />
    );

    act(() => {
      emitData({ type: 'cohost_removed', spaceId: 'sp-other', identity: 'did:plc:me' });
    });

    expect(boundary.demoteCount()).toBe(0);
  });

  it('rejects a cohost_removed published by a participant, not the server (issue #814 security)', () => {
    // A stage speaker holds canPublishData and could otherwise forge this
    // signal to nudge a co-host's UI. Only a server broadcast (no
    // participantIdentity) may demote, mirroring host_changed.
    render(
      <SpaceRoom {...baseProps({ role: 'host', isHost: true, identity: 'did:plc:me' })} />
    );

    act(() => {
      emitData(
        { type: 'cohost_removed', spaceId: 'sp1', identity: 'did:plc:me' },
        { identity: 'did:plc:attacker' },
        'did:plc:attacker'
      );
    });

    expect(boundary.demoteCount()).toBe(0);
  });
});

describe('<SpaceRoom /> PDS recording notice (issue #930)', () => {
  function emitData(payload: Record<string, unknown>): void {
    if (!activeFakeRoom) throw new Error('No room provided in this test.');
    activeFakeRoom.emit(
      'dataReceived',
      new TextEncoder().encode(JSON.stringify(payload)),
      undefined,
      'KIND_NORMAL',
      undefined,
      undefined,
      undefined
    );
  }

  it('shows the notice on stage when the host opted the show into a PDS copy', () => {
    const { getByTestId } = render(<SpaceRoom {...baseProps({ saveToPds: true, isLive: false })} />);
    expect(getByTestId('pds-notice')).toBeInTheDocument();
  });

  it('hides the notice when the host has not opted into a PDS copy', () => {
    const { queryByTestId } = render(<SpaceRoom {...baseProps({ saveToPds: false, isLive: false })} />);
    expect(queryByTestId('pds-notice')).not.toBeInTheDocument();
  });

  it('shows the notice to a guest on stage before the show went live', () => {
    // A guest took the stage during the pre-show hold; the host then opted
    // the show into a PDS copy while still off air. The guest should see the
    // notice before their audio is copied, even though the show is not live.
    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', saveToPds: true, isLive: false })} />
    );
    expect(getByTestId('pds-notice')).toBeInTheDocument();
  });

  it('shows the PDS notice in the stage invite prompt when the host opted in', async () => {
    // The polling fallback (GET /stage) must agree with the data message, as a
    // real server would: a pending invite is still pending.
    stubPendingInviteStageEndpoint();
    const { getByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', saveToPds: true, isLive: false })} />
    );

    act(() => {
      emitData({ type: 'stage_invite', spaceId: 'sp1', identity: 'did:plc:listener1' });
    });

    await waitFor(() => {
      expect(getByTestId('stage-invite-prompt')).toBeInTheDocument();
    });
    expect(getByTestId('stage-invite-pds-notice')).toBeInTheDocument();
  });

  it('omits the PDS notice from the stage invite prompt when the host did not opt in', async () => {
    stubPendingInviteStageEndpoint();
    const { getByTestId, queryByTestId } = render(
      <SpaceRoom {...baseProps({ role: 'audience', saveToPds: false, isLive: false })} />
    );

    act(() => {
      emitData({ type: 'stage_invite', spaceId: 'sp1', identity: 'did:plc:listener1' });
    });

    await waitFor(() => {
      expect(getByTestId('stage-invite-prompt')).toBeInTheDocument();
    });
    expect(queryByTestId('stage-invite-pds-notice')).not.toBeInTheDocument();
  });
});
