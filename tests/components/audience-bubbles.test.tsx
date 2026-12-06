// tests/components/audience-bubbles.test.tsx

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { AudienceBubbles } from '@/components/AudienceBubbles';

afterEach(cleanup);

describe('AudienceBubbles', () => {
  it('shows the share entry as the first listener, before the local user', () => {
    render(
      <AudienceBubbles
        audience={[{ identity: 'did:plc:a', name: 'Ada', handle: 'ada.test', avatarUrl: null }]}
        localIdentity="did:plc:me"
        localName="Me"
        spaceId="sp1"
        shareableUrl="https://rabble.example/space/sp1"
        title="My Space"
      />
    );
    const bubbles = screen.getByTestId('audience-bubbles');
    const first = bubbles.firstElementChild;
    expect(first).not.toBeNull();
    expect(first?.getAttribute('data-testid')).toBe('share-entry-bubble');
  });

  it('shows music removed from the stage as a plain bubble, with no invite action', () => {
    render(
      <AudienceBubbles
        audience={[]}
        localIdentity="did:plc:me"
        localName="Me"
        spaceId="sp1"
        shareableUrl="https://rabble.example/space/sp1"
        title="My Space"
        musicGuest
      />
    );
    expect(screen.getByTestId('audience-bubble-music')).toBeInTheDocument();
    expect(screen.queryByTestId('audience-invite-music')).toBeNull();
  });

  it('omits the music bubble when nothing has been removed from the stage', () => {
    render(
      <AudienceBubbles
        audience={[]}
        localIdentity="did:plc:me"
        localName="Me"
        spaceId="sp1"
        shareableUrl="https://rabble.example/space/sp1"
        title="My Space"
      />
    );
    expect(screen.queryByTestId('audience-bubble-music')).toBeNull();
  });
});

// Issue #585: in the audience the ring has to coexist with the "you"
// highlight and the raised-hand badge.
describe('AudienceBubbles plan ring', () => {
  it('rings paid listeners and the local user, and leaves Pirates bare', () => {
    render(
      <AudienceBubbles
        audience={[
          { identity: 'did:plc:a', name: 'Ada', handle: 'ada.test', avatarUrl: null, planBadge: 'dj' },
          { identity: 'did:plc:b', name: 'Bo', handle: 'bo.test', avatarUrl: null },
        ]}
        localIdentity="did:plc:me"
        localName="Me"
        localPlanBadge="producer"
        spaceId="sp1"
        shareableUrl="https://rabble.example/space/sp1"
        title="My Space"
      />
    );
    const badges = screen
      .getAllByTestId('plan-ring')
      .map((r) => r.firstElementChild!.getAttribute('data-plan-badge'));
    // The share tile first — it carries the well with no ring in it, so it
    // keeps the `items-end` baseline with the avatars beside it (issue
    // #585) — then the local user, then the audience in order.
    expect(badges).toEqual([null, 'producer', 'dj', null]);
  });

  it('keeps the raised-hand badge on the well, clear of the ring', () => {
    render(
      <AudienceBubbles
        audience={[
          {
            identity: 'did:plc:a',
            name: 'Ada',
            handle: 'ada.test',
            avatarUrl: null,
            handRaised: true,
            planBadge: 'producer',
          },
        ]}
        localIdentity="did:plc:me"
        localName="Me"
        spaceId="sp1"
        shareableUrl="https://rabble.example/space/sp1"
        title="My Space"
      />
    );
    expect(screen.getByTestId('audience-bubble-hand-did:plc:a')).toBeInTheDocument();
  });
});
