// tests/components/search-box.test.tsx

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SearchBox, SEARCH_DEBOUNCE_MS } from '@/components/SearchBox';
import type { PublicSpace } from '@/types';

function show(overrides: Partial<PublicSpace>): PublicSpace {
  return {
    id: 'sp1', slug: 'sp1', title: 'Friday jazz hour', description: null, isLive: true, status: 'live',
    scheduledAt: null, expiresAt: null, listenerCount: 3, speakerCount: 1, reactionCount: 0,
    tunedInCount: 3, likeCount: 0, sessionCount: 0, totalListeners: 0, hostedSeconds: 0, lastLiveAt: null,
    tags: ['Music'], createdAt: '', updatedAt: '', shareableUrl: '',
    host: { did: 'did:h', handle: 'host.test', displayName: 'Host', avatarUrl: null, planBadge: null },
    onStageHosts: [{ did: 'did:h', handle: 'host.test', displayName: 'Host', avatarUrl: null, planBadge: null }],
    replay: null, reminded: false, isNamedShow: true, podcastFeedEnabled: false, podcastFeedUrl: null, tipsEnabled: false,
    ...overrides,
  };
}

const fetchMock = vi.hoisted(() => vi.fn());

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function type(text: string): Promise<void> {
  fireEvent.change(screen.getByTestId('home-search-input'), { target: { value: text } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SEARCH_DEBOUNCE_MS + 1);
  });
}

describe('SearchBox', () => {
  it('shows no results section until a query is typed', () => {
    render(<SearchBox />);
    expect(screen.queryByTestId('home-search-results')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('debounces typing into one request and renders matches', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ query: 'jazz', spaces: [show({})] }) });
    render(<SearchBox />);
    fireEvent.change(screen.getByTestId('home-search-input'), { target: { value: 'j' } });
    fireEvent.change(screen.getByTestId('home-search-input'), { target: { value: 'ja' } });
    await type('jazz');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe('/api/search?q=jazz');
    expect(screen.getByTestId('show-list-card-sp1')).toBeTruthy();
  });

  it('shows an empty state when nothing matches', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ query: 'nope', spaces: [] }) });
    render(<SearchBox />);
    await type('nope');
    expect(screen.getByTestId('home-search-empty').textContent).toMatch(/nope/);
  });

  it('clears the query and results', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ query: 'jazz', spaces: [show({})] }) });
    render(<SearchBox />);
    await type('jazz');
    expect(screen.getByTestId('home-search-results')).toBeTruthy();

    fireEvent.click(screen.getByTestId('home-search-clear'));
    expect(screen.queryByTestId('home-search-results')).toBeNull();
    expect((screen.getByTestId('home-search-input') as HTMLInputElement).value).toBe('');
  });

  it('treats a failed request as no results rather than throwing', async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 500, json: async () => ({}) });
    render(<SearchBox />);
    await type('jazz');
    expect(screen.getByTestId('home-search-empty')).toBeTruthy();
  });
});
