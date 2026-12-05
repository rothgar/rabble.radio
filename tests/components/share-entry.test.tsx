// tests/components/share-entry.test.tsx

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ShareEntry } from '@/components/ShareEntry';

const spaceId = 'sp1';
const shareableUrl = 'https://rabble.example/space/sp1';
const title = 'My Space';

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

describe('<ShareEntry />', () => {
  it('opens a popover with Bluesky share and copy-link actions', () => {
    render(<ShareEntry variant="bubble" spaceId={spaceId} shareableUrl={shareableUrl} title={title} />);
    expect(screen.queryByTestId('share-entry-menu')).toBeNull();
    fireEvent.click(screen.getByTestId('share-entry-trigger'));
    const bsky = screen.getByTestId('share-entry-bluesky');
    expect(bsky.getAttribute('href') ?? '').toContain('https://bsky.app/intent/compose?text=');
    expect(screen.getByTestId('share-entry-copy')).toBeInTheDocument();
  });

  it('beacons a share tap for Bluesky', () => {
    render(<ShareEntry variant="bubble" spaceId={spaceId} shareableUrl={shareableUrl} title={title} />);
    fireEvent.click(screen.getByTestId('share-entry-trigger'));
    const bsky = screen.getByTestId('share-entry-bluesky');
    // Stop happy-dom from actually following the bsky.app link; the onClick
    // beacon still fires since this only suppresses the anchor's default
    // navigation, not event propagation.
    bsky.addEventListener('click', (e) => e.preventDefault());
    fireEvent.click(bsky);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/spaces/sp1/shares',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ kind: 'intent' }) })
    );
  });

  it('copies the shareable link to the clipboard and shows feedback before closing', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<ShareEntry variant="row" spaceId={spaceId} shareableUrl={shareableUrl} title={title} />);
    fireEvent.click(screen.getByTestId('share-entry-trigger'));
    fireEvent.click(screen.getByTestId('share-entry-copy'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(shareableUrl));
    expect(screen.getByTestId('share-entry-copy')).toHaveTextContent('Copied!');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/spaces/sp1/shares',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ kind: 'copy_link' }) })
    );
    expect(screen.getByTestId('share-entry-menu')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId('share-entry-menu')).toBeNull(), { timeout: 2000 });
  });

  it('renders a stage tile that opens the same share popover', () => {
    render(<ShareEntry variant="stage" spaceId={spaceId} shareableUrl={shareableUrl} title={title} />);
    expect(screen.getByTestId('share-entry-stage')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('share-entry-trigger-stage'));
    expect(screen.getByTestId('share-entry-bluesky')).toBeInTheDocument();
    expect(screen.getByTestId('share-entry-copy')).toBeInTheDocument();
  });

  it('closes the popover on an outside click', () => {
    render(
      <div>
        <ShareEntry variant="row" spaceId={spaceId} shareableUrl={shareableUrl} title={title} />
        <button data-testid="outside">outside</button>
      </div>
    );
    fireEvent.click(screen.getByTestId('share-entry-trigger'));
    expect(screen.getByTestId('share-entry-menu')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByTestId('outside'));
    expect(screen.queryByTestId('share-entry-menu')).toBeNull();
  });
});
