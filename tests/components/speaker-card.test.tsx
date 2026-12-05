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
