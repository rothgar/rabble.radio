// tests/components/speaker-card.test.tsx

import { describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach } from 'vitest';
import { SpeakerCard } from '@/components/SpeakerCard';

afterEach(cleanup);

function baseProps() {
  return {
    identity: 'did:plc:guest',
    name: 'Guest',
    isMuted: false,
    isSpeaking: false,
  };
}

describe('<SpeakerCard /> report action', () => {
  it('only shows the menu (and Report) for a host viewing a remote speaker', () => {
    render(<SpeakerCard {...baseProps()} onReport={vi.fn()} />);
    expect(screen.queryByTestId('speaker-menu-trigger-did:plc:guest')).not.toBeInTheDocument();

    cleanup();
    render(<SpeakerCard {...baseProps()} isHostCard onReport={vi.fn()} />);
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    expect(screen.getByTestId('speaker-report-did:plc:guest')).toBeInTheDocument();
  });

  it('does not render Report without an onReport handler', () => {
    render(<SpeakerCard {...baseProps()} isHostCard />);
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    expect(screen.queryByTestId('speaker-report-did:plc:guest')).not.toBeInTheDocument();
  });

  it('opens a reason dialog, requires non-empty text, and reports the trimmed reason', () => {
    const onReport = vi.fn();
    render(<SpeakerCard {...baseProps()} isHostCard onReport={onReport} />);
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    fireEvent.click(screen.getByTestId('speaker-report-did:plc:guest'));

    const dialog = screen.getByTestId('report-dialog-did:plc:guest');
    expect(dialog).toBeInTheDocument();
    const submit = screen.getByTestId('report-dialog-submit-did:plc:guest');
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByTestId('report-dialog-reason-did:plc:guest'), {
      target: { value: '  Shouted slurs on air  ' },
    });
    expect(submit).not.toBeDisabled();
    fireEvent.click(submit);

    expect(onReport).toHaveBeenCalledWith('Shouted slurs on air');
    expect(screen.queryByTestId('report-dialog-did:plc:guest')).not.toBeInTheDocument();
  });

  it('cancel closes the dialog without reporting', () => {
    const onReport = vi.fn();
    render(<SpeakerCard {...baseProps()} isHostCard onReport={onReport} />);
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    fireEvent.click(screen.getByTestId('speaker-report-did:plc:guest'));
    fireEvent.change(screen.getByTestId('report-dialog-reason-did:plc:guest'), {
      target: { value: 'bad behavior' },
    });
    fireEvent.click(screen.getByTestId('report-dialog-cancel-did:plc:guest'));
    expect(screen.queryByTestId('report-dialog-did:plc:guest')).not.toBeInTheDocument();
    expect(onReport).not.toHaveBeenCalled();
  });

  it('closes on Escape fired outside the dialog, since it never moves focus into itself', () => {
    render(<SpeakerCard {...baseProps()} isHostCard onReport={vi.fn()} />);
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    fireEvent.click(screen.getByTestId('speaker-report-did:plc:guest'));
    expect(screen.getByTestId('report-dialog-did:plc:guest')).toBeInTheDocument();
    // The dialog never calls .focus() on open, so a real user's Escape
    // press reaches it as an event outside its own subtree — a listener
    // on the dialog's own root would never see this.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByTestId('report-dialog-did:plc:guest')).not.toBeInTheDocument();
  });

  it('gives the name/handle wrapper a full width instead of centering by content, so truncate can clip (issue #213)', () => {
    render(<SpeakerCard {...baseProps()} />);
    const nameSpan = screen.getByTestId('speaker-name-did:plc:guest');
    const wrapper = nameSpan.parentElement!.parentElement!;
    expect(wrapper.className).toContain('w-full');
    expect(wrapper.className).not.toContain('items-center');
    expect(nameSpan.className).toContain('min-w-0');
  });
});

describe('<SpeakerCard /> block dialog (issue #748)', () => {
  it('opens a scope dialog from the menu instead of blocking immediately', () => {
    const onBlock = vi.fn();
    render(<SpeakerCard {...baseProps()} isHostCard onBlock={onBlock} />);
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    fireEvent.click(screen.getByTestId('speaker-block-did:plc:guest'));

    expect(screen.getByTestId('block-dialog-did:plc:guest')).toBeInTheDocument();
    // Picking a scope is a deliberate second step, not the menu tap itself.
    expect(onBlock).not.toHaveBeenCalled();
  });

  it('sends the scope the host picked, and no block at all when they cancel', () => {
    const onBlock = vi.fn();
    render(<SpeakerCard {...baseProps()} isHostCard onBlock={onBlock} />);
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    fireEvent.click(screen.getByTestId('speaker-block-did:plc:guest'));
    fireEvent.click(screen.getByTestId('block-dialog-show-did:plc:guest'));
    expect(onBlock).toHaveBeenCalledWith('show');
    expect(screen.queryByTestId('block-dialog-did:plc:guest')).not.toBeInTheDocument();

    // Reopen and pick the network-wide scope: the two buttons must not be
    // interchangeable, a network block writes a Bluesky record.
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    fireEvent.click(screen.getByTestId('speaker-block-did:plc:guest'));
    fireEvent.click(screen.getByTestId('block-dialog-network-did:plc:guest'));
    expect(onBlock).toHaveBeenLastCalledWith('network');
    expect(onBlock).toHaveBeenCalledTimes(2);

    // Cancel leaves the dialog closed without calling onBlock a third time.
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    fireEvent.click(screen.getByTestId('speaker-block-did:plc:guest'));
    fireEvent.click(screen.getByTestId('block-dialog-cancel-did:plc:guest'));
    expect(onBlock).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId('block-dialog-did:plc:guest')).not.toBeInTheDocument();
  });

  it('closes on Escape fired outside the dialog, since it never moves focus into itself', () => {
    render(<SpeakerCard {...baseProps()} isHostCard onBlock={vi.fn()} />);
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    fireEvent.click(screen.getByTestId('speaker-block-did:plc:guest'));
    expect(screen.getByTestId('block-dialog-did:plc:guest')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByTestId('block-dialog-did:plc:guest')).not.toBeInTheDocument();
  });

  it('does not render a block menu item without an onBlock handler', () => {
    render(<SpeakerCard {...baseProps()} isHostCard />);
    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    expect(screen.queryByTestId('speaker-block-did:plc:guest')).not.toBeInTheDocument();
  });
});

describe('<SpeakerCard /> host avatar follow toggle (issue #615)', () => {
  function stubFollowFetch(): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ following: true }),
    }));
    vi.stubGlobal('fetch', fetchMock as unknown as typeof fetch);
    return fetchMock;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders the host avatar as a follow toggle for a non-host viewer', () => {
    stubFollowFetch();
    render(
      <SpeakerCard
        {...baseProps()}
        followHost={{ hostDid: 'did:plc:guest', hostName: 'Host', following: false }}
      />
    );
    const button = screen.getByTestId('speaker-follow-host-did:plc:guest');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(button).toHaveAttribute('aria-label', 'Follow Host');
  });

  it('posts to the host follow endpoint and flips state when tapped', async () => {
    const fetchMock = stubFollowFetch();
    render(
      <SpeakerCard
        {...baseProps()}
        followHost={{ hostDid: 'did:plc:guest', hostName: 'Host', following: false }}
      />
    );
    fireEvent.click(screen.getByTestId('speaker-follow-host-did:plc:guest'));

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/hosts/did%3Aplc%3Aguest/follow',
      expect.objectContaining({ method: 'POST' })
    );
    const button = await screen.findByTestId('speaker-follow-host-did:plc:guest');
    expect(await screen.findByLabelText('Following Host. Tap to unfollow.')).toBe(button);
  });

  it('does not render a menu or a follow toggle together: the kebab menu wins for a host managing another speaker', () => {
    render(
      <SpeakerCard
        {...baseProps()}
        isHostCard
        followHost={{ hostDid: 'did:plc:guest', hostName: 'Host', following: false }}
      />
    );
    expect(screen.getByTestId('speaker-menu-trigger-did:plc:guest')).toBeInTheDocument();
    expect(screen.queryByTestId('speaker-follow-host-did:plc:guest')).not.toBeInTheDocument();
  });

  it('is a plain, non-interactive avatar without followHost', () => {
    render(<SpeakerCard {...baseProps()} />);
    expect(screen.queryByTestId('speaker-follow-host-did:plc:guest')).not.toBeInTheDocument();
  });
});

describe('<SpeakerCard /> host self-mute avatar (issue #631)', () => {
  it('renders the host\'s own avatar as a self-mute toggle', () => {
    const onSelfMuteToggle = vi.fn();
    render(<SpeakerCard {...baseProps()} isMuted={false} onSelfMuteToggle={onSelfMuteToggle} />);
    const button = screen.getByTestId('speaker-self-mute-did:plc:guest');
    expect(button).toHaveAttribute('aria-label', 'Mute mic');

    fireEvent.click(button);
    expect(onSelfMuteToggle).toHaveBeenCalledTimes(1);
  });

  it('labels the toggle for unmuting once muted', () => {
    render(<SpeakerCard {...baseProps()} isMuted onSelfMuteToggle={vi.fn()} />);
    expect(screen.getByTestId('speaker-self-mute-did:plc:guest')).toHaveAttribute(
      'aria-label',
      'Unmute mic'
    );
  });

  it('does not render the self-mute toggle without onSelfMuteToggle', () => {
    render(<SpeakerCard {...baseProps()} />);
    expect(screen.queryByTestId('speaker-self-mute-did:plc:guest')).not.toBeInTheDocument();
  });

  it('prefers the kebab menu over the self-mute toggle when both apply', () => {
    render(<SpeakerCard {...baseProps()} isHostCard onSelfMuteToggle={vi.fn()} />);
    expect(screen.getByTestId('speaker-menu-trigger-did:plc:guest')).toBeInTheDocument();
    expect(screen.queryByTestId('speaker-self-mute-did:plc:guest')).not.toBeInTheDocument();
  });
});

// Issue #585: on the stage the plan ring has to coexist with the speaking
// ring, which is the one people read live.
describe('<SpeakerCard /> plan ring', () => {
  it('rings a paid speaker without touching the speaking ring', () => {
    render(<SpeakerCard {...baseProps()} planBadge="dj" isSpeaking />);
    const ring = screen.getByTestId('plan-ring').firstElementChild as HTMLElement;
    expect(ring).toHaveAttribute('data-plan-badge', 'dj');
    // Drawn outside the 3px speaking ring, not over it.
    expect(ring.style.getPropertyValue('--plan-ring-inset')).toBe('3px');
    // The speaking ring itself is untouched.
    expect(screen.getByTestId('speaker-avatar-did:plc:guest')).toHaveAttribute(
      'data-speaking',
      'true'
    );
  });

  it('sits outside the idle ring when the speaker is quiet', () => {
    render(<SpeakerCard {...baseProps()} planBadge="producer" />);
    // The idle ring is the 1.5px quiet hairline, so the plan ring sits just
    // outside it.
    expect(
      (screen.getByTestId('plan-ring').firstElementChild as HTMLElement).style.getPropertyValue(
        '--plan-ring-inset'
      )
    ).toBe('1.5px');
  });

  it('does not resize the tile when the speaker starts talking', () => {
    // `isSpeaking` is LiveKit's live voice-activity flag, and `speakers-grid`
    // stretches its row to the tallest card: a well that tracked the inset
    // would raise every tile in the row — and push the page below it down —
    // for the length of a conversation.
    const { rerender } = render(<SpeakerCard {...baseProps()} planBadge="dj" />);
    const idle = (screen.getByTestId('plan-ring') as HTMLElement).style.padding;
    rerender(<SpeakerCard {...baseProps()} planBadge="dj" isSpeaking />);
    expect((screen.getByTestId('plan-ring') as HTMLElement).style.padding).toBe(idle);
  });

  it('keeps the well, and the muted badge on it, for a Pirate', () => {
    render(<SpeakerCard {...baseProps()} isMuted />);
    const ring = screen.getByTestId('plan-ring').firstElementChild as HTMLElement;
    expect(ring).not.toHaveAttribute('data-plan-badge');
    expect(screen.getByTestId('speaker-muted-badge-did:plc:guest')).toBeInTheDocument();
  });
});

describe('<SpeakerCard /> profile link (issue #680)', () => {
  it('links the host\'s own card to their Rabble host page, not out to Bluesky', () => {
    render(<SpeakerCard {...baseProps()} handle="alice.bsky.social" isHostCard onReport={vi.fn()} />);
    const handleLink = screen.getByTestId('speaker-handle-did:plc:guest');
    expect(handleLink.getAttribute('href')).toBe('/hosts/alice.bsky.social');
    expect(handleLink).not.toHaveAttribute('target');

    fireEvent.click(screen.getByTestId('speaker-menu-trigger-did:plc:guest'));
    expect(screen.getByTestId('speaker-profile-did:plc:guest').getAttribute('href')).toBe(
      '/hosts/alice.bsky.social'
    );
  });

  it('still links a non-host speaker out to Bluesky', () => {
    render(<SpeakerCard {...baseProps()} handle="bob.bsky.social" />);
    const handleLink = screen.getByTestId('speaker-handle-did:plc:guest');
    expect(handleLink.getAttribute('href')).toBe('https://bsky.app/profile/bob.bsky.social');
    expect(handleLink).toHaveAttribute('target', '_blank');
  });
});
