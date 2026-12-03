// tests/components/nocturne-shell.test.tsx
//
// Guards the mobile layout of the live-room shell: the body must stack
// vertically on phones (and only become the two-column grid at md:), the
// header links back to /stations, and the sticky footer renders.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { NocturneShell } from '@/components/NocturneShell';

// issue #352: this is the only header on screen for the whole connecting
// window (src/app/show/[id]/page.tsx unmounts SiteHeader the moment the
// room takes over), so its own Wordmark has to echo the signal-arc
// vocabulary too.
const activeRoom = vi.hoisted(() => ({ connecting: false, echo: null as { motion: 'out' | 'off'; key: number } | null }));
vi.mock('@/components/ActiveRoomProvider', () => ({
  useHeaderLogoMotion: () => ({
    motion: activeRoom.connecting ? 'in-repeat' : activeRoom.echo?.motion,
    playKey: activeRoom.echo?.key,
  }),
}));

beforeEach(() => {
  activeRoom.connecting = false;
  activeRoom.echo = null;
});

function renderShell() {
  return render(
    <NocturneShell
      navAvatar={<div>avatar</div>}
      header={<div>header</div>}
      main={<div>main</div>}
      sidebar={<div>sidebar</div>}
      bottomBar={<div>bottom</div>}
    />
  );
}

describe('<NocturneShell />', () => {
  it('stacks the body vertically on mobile and grids at md:', () => {
    renderShell();
    const main = screen.getByTestId('nocturne-main');
    const sidebar = screen.getByTestId('nocturne-sidebar');
    const body = main.parentElement;
    expect(body).not.toBeNull();
    expect(body).toContainElement(sidebar);
    expect(body!.className).toContain('flex-col');
    expect(body!.className).toContain('md:grid');
  });

  it('header links to /stations and keeps the avatar slot', () => {
    renderShell();
    const nav = screen.getByTestId('nocturne-nav');
    const link = within(nav).getByRole('link', { name: /rabble radio/i });
    expect(link).toHaveAttribute('href', '/stations');
    expect(screen.getByTestId('nocturne-nav-avatar')).toBeInTheDocument();
  });

  it('plays no motion on the logo on mount, repeats signal-in while connecting', () => {
    const { container, rerender } = renderShell();
    expect(container.querySelector('[data-anim]')).toBeNull();

    activeRoom.connecting = true;
    rerender(
      <NocturneShell
        navAvatar={<div>avatar</div>}
        header={<div>header</div>}
        main={<div>main</div>}
        sidebar={<div>sidebar</div>}
        bottomBar={<div>bottom</div>}
      />
    );
    expect(container.querySelector('[data-anim="in-repeat"]')).not.toBeNull();
  });

  it('keeps the brand link at a 44px touch target', () => {
    renderShell();
    const nav = screen.getByTestId('nocturne-nav');
    const link = within(nav).getByRole('link', { name: /rabble radio/i });
    expect(link.className).toContain('min-h-touch');
    expect(link.className).toContain('min-w-touch');
  });

  it('renders the sticky footer', () => {
    renderShell();
    expect(screen.getByTestId('nocturne-footer')).toBeInTheDocument();
  });

  // Mirrors tests/components/site-header.test.tsx: NocturneShell's brand
  // link uses the same `Wordmark compact` and hits the same bug on phones.
  it('names the brand link on phones, where the wordmark text is visually hidden', () => {
    renderShell();
    const nav = screen.getByTestId('nocturne-nav');
    const text = within(nav).getByText('rabble radio');
    expect(text.className).toContain('sr-only');
    expect(text.className).not.toContain('hidden');
  });
});
