// tests/components/audience-rows.test.tsx

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AudienceRows } from '@/components/AudienceRows';

afterEach(cleanup);

const audience = [
  { identity: 'did:plc:a', name: 'Ada', handle: 'ada.test', avatarUrl: null },
  { identity: 'did:plc:b', name: 'Bob', handle: 'bob.test', avatarUrl: null, handRaised: true },
  { identity: 'did:plc:c', name: 'Cy', handle: 'cy.test', avatarUrl: null, handRaised: true },
];

const shareProps = { shareableUrl: 'https://rabble.example/space/sp1', title: 'My Space' };

describe('AudienceRows', () => {
  it('groups raised hands first with their own heading and an invite button', () => {
    const onInvite = vi.fn();
    render(
      <AudienceRows
        audience={audience}
        invitedSet={new Set(['did:plc:c'])}
        onInvite={onInvite}
        {...shareProps}
      />
    );
    const raised = screen.getByTestId('raised-hands');
    expect(raised.getAttribute('data-count')).toBe('2');
    expect(raised.textContent).toContain('Raised hands · 2');
    expect(raised.querySelector('[data-testid="audience-row-did:plc:b"]')).not.toBeNull();
    expect(raised.querySelector('[data-testid="audience-row-did:plc:a"]')).toBeNull();
    expect(screen.getByTestId('audience-hand-did:plc:b')).toBeInTheDocument();
    expect(screen.queryByTestId('audience-hand-did:plc:a')).toBeNull();
    expect(screen.getByTestId('audience-invited-did:plc:c')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('audience-invite-did:plc:b'));
    expect(onInvite).toHaveBeenCalledWith('did:plc:b');
  });

  it('gives each row an avatar test id a reaction chip can anchor to (#383)', () => {
    render(
      <AudienceRows
        audience={audience}
        invitedSet={new Set()}
        onInvite={() => undefined}
        {...shareProps}
      />
    );
    for (const member of audience) {
      expect(screen.getByTestId(`audience-row-avatar-${member.identity}`)).toBeInTheDocument();
    }
  });

  it('omits the raised-hands group when nobody has a hand up', () => {
    render(
      <AudienceRows
        audience={[audience[0]]}
        invitedSet={new Set()}
        onInvite={() => undefined}
        {...shareProps}
      />
    );
    expect(screen.queryByTestId('raised-hands')).toBeNull();
    expect(screen.getByTestId('audience-rows').getAttribute('data-count')).toBe('1');
  });

  it('shows a share entry first, even with no listeners', () => {
    render(<AudienceRows audience={[]} invitedSet={new Set()} onInvite={() => undefined} {...shareProps} />);
    expect(screen.getByTestId('share-entry-row')).toBeInTheDocument();
    expect(screen.getByTestId('audience-rows-empty')).toBeInTheDocument();
  });

  it('shows music removed from the stage with its own Invite action, even with no other listeners', () => {
    const onInvite = vi.fn();
    render(
      <AudienceRows
        audience={[]}
        invitedSet={new Set()}
        onInvite={() => undefined}
        musicGuest={{ onInvite }}
        {...shareProps}
      />
    );
    expect(screen.queryByTestId('audience-rows-empty')).toBeNull();
    fireEvent.click(screen.getByTestId('audience-invite-music'));
    expect(onInvite).toHaveBeenCalled();
  });

  it('shows music alongside other listeners too', () => {
    render(
      <AudienceRows
        audience={[audience[0]]}
        invitedSet={new Set()}
        onInvite={() => undefined}
        musicGuest={{ onInvite: vi.fn() }}
        {...shareProps}
      />
    );
    expect(screen.getByTestId('audience-row-music')).toBeInTheDocument();
    expect(screen.getByTestId('audience-row-did:plc:a')).toBeInTheDocument();
  });
});

describe('AudienceRows invite button press/hover feedback (DESIGN.md Motion & Micro-interaction)', () => {
  it('gives the Invite button hover/press transition classes', () => {
    render(
      <AudienceRows
        audience={[audience[0]]}
        invitedSet={new Set()}
        onInvite={() => undefined}
        {...shareProps}
      />
    );
    const className = screen.getByTestId('audience-invite-did:plc:a').className;
    expect(className).toContain('transition-colors');
    expect(className).toContain('duration-150');
    expect(className).toContain('active:opacity-80');
  });
});
