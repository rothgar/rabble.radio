// tests/components/share-buttons.test.tsx
//
// Exercises the share buttons client component. Verifies that:
// - Bluesky link points at the bsky.app intent endpoint with the expected
//   encoded text body.
// - A Copy link button is also rendered for clipboard copying.

import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ShareButtons } from '@/components/ShareButtons';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({ shareCount: 1 }) });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('<ShareButtons />', () => {
  const spaceId = 'sp1';
  const shareableUrl = 'https://rabble.example/space/sp1';
  const title = 'My Space';

  it('renders the Bluesky share button and the Copy link button', () => {
    render(<ShareButtons spaceId={spaceId} shareableUrl={shareableUrl} title={title} />);
    expect(screen.getByTestId('share-bluesky-button')).toBeInTheDocument();
    expect(screen.getByTestId('share-copy-button')).toBeInTheDocument();
  });

  it('points at the bsky.app intent with the expected text', () => {
    render(<ShareButtons spaceId={spaceId} shareableUrl={shareableUrl} title={title} />);
    const link = screen.getByTestId('share-bluesky-button');
    const href = link.getAttribute('href') ?? '';
    expect(href.startsWith('https://bsky.app/intent/compose?text=')).toBe(true);
    const expected = `Tune in to my show on Rabble Radio: ${title}\n${shareableUrl}`;
    expect(href).toContain(encodeURIComponent(expected));
    expect(link.getAttribute('target')).toBe('_blank');
  });

  it('exposes shareableUrl on the Copy link button for tests', () => {
    render(<ShareButtons spaceId={spaceId} shareableUrl={shareableUrl} title={title} />);
    const btn = screen.getByTestId('share-copy-button');
    expect(btn.getAttribute('data-share-url')).toBe(shareableUrl);
  });

  it('beacons a share tap for Bluesky and for Copy link', () => {
    render(<ShareButtons spaceId={spaceId} shareableUrl={shareableUrl} title={title} />);
    const bskyLink = screen.getByTestId('share-bluesky-button');
    // Stop happy-dom from actually following the bsky.app link; the onClick
    // beacon still fires since this only suppresses the anchor's default
    // navigation, not event propagation.
    bskyLink.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(bskyLink);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/spaces/sp1/shares',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ kind: 'intent' }) })
    );
    fireEvent.click(screen.getByTestId('share-copy-button'));
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/spaces/sp1/shares',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ kind: 'copy_link' }) })
    );
  });
});
