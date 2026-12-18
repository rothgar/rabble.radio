// tests/lib/show-topics.test.ts
//
// Covers the transcript classifier: slug generation, mapping model output onto
// the allowed category list (dropping anything the model invented), and the
// Workers AI orchestration with a mocked fetch.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  categoryToSlug,
  TOPIC_SLUGS,
  mapTopicsToSlugs,
  classifyShowTopics,
} from '@/lib/show-topics';
import { YOUTUBE_CATEGORIES } from '@/lib/tags';

describe('categoryToSlug', () => {
  it('converts a category name to a lowercase hyphenated slug', () => {
    expect(categoryToSlug('Science & Technology')).toBe('science-technology');
    expect(categoryToSlug('Autos & Vehicles')).toBe('autos-vehicles');
    expect(categoryToSlug('Howto & Style')).toBe('howto-style');
  });

  it('leaves single-word categories alone', () => {
    expect(categoryToSlug('Music')).toBe('music');
    expect(categoryToSlug('Gaming')).toBe('gaming');
  });
});

describe('TOPIC_SLUGS', () => {
  it('has one slug per category, all lowercase and hyphenated', () => {
    expect(TOPIC_SLUGS).toHaveLength(YOUTUBE_CATEGORIES.length);
    expect(TOPIC_SLUGS).toContain('science-technology');
    expect(TOPIC_SLUGS).toContain('autos-vehicles');
    for (const slug of TOPIC_SLUGS) {
      expect(slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    }
  });
});

describe('mapTopicsToSlugs', () => {
  it('keeps valid slugs in order', () => {
    expect(mapTopicsToSlugs(['music', 'gaming'])).toEqual(['music', 'gaming']);
  });

  it('drops slugs that are not in the allowed list', () => {
    expect(mapTopicsToSlugs(['music', 'bogus-topic', 'gaming'])).toEqual([
      'music',
      'gaming',
    ]);
  });

  it('drops invented slugs that merely look plausible', () => {
    expect(mapTopicsToSlugs(['music', 'science-technology', 'science-tech'])).toEqual([
      'music',
      'science-technology',
    ]);
    expect(mapTopicsToSlugs(['food', 'cooking', 'music'])).toEqual(['music']);
  });

  it('normalises case and surrounding whitespace', () => {
    expect(mapTopicsToSlugs(['  Music  ', 'GAMING'])).toEqual(['music', 'gaming']);
  });

  it('de-duplicates slugs', () => {
    expect(mapTopicsToSlugs(['music', 'music', 'MUSIC', 'gaming'])).toEqual([
      'music',
      'gaming',
    ]);
  });

  it('caps the result at the max tag count', () => {
    expect(
      mapTopicsToSlugs(['music', 'gaming', 'education', 'comedy', 'sports'])
    ).toEqual(['music', 'gaming', 'education']);
  });

  it('ignores non-string entries', () => {
    expect(mapTopicsToSlugs(['music', 42, null, undefined, 'gaming'])).toEqual([
      'music',
      'gaming',
    ]);
  });

  it('accepts a single slug (non-array) input', () => {
    expect(mapTopicsToSlugs('music')).toEqual(['music']);
    expect(mapTopicsToSlugs('not-a-real-slug')).toEqual([]);
  });

  it('returns [] for empty or non-iterable input', () => {
    expect(mapTopicsToSlugs([])).toEqual([]);
    expect(mapTopicsToSlugs(undefined)).toEqual([]);
    expect(mapTopicsToSlugs(null)).toEqual([]);
  });
});

describe('classifyShowTopics', () => {
  const input = {
    transcript: 'We are talking about electric cars and racing today.',
    title: 'Car Talk',
    description: 'A show about cars',
  };

  function mockFetch(responseBody: unknown, ok = true, status = 200) {
    const fn = vi.fn(async () => ({
      ok,
      status,
      json: async () => responseBody,
    }));
    return fn as unknown as typeof fetch;
  }

  const creds = { accountId: 'acct-123', apiToken: 'token-abc' };

  beforeEach(() => {
    vi.unstubAllEnvs();
  });

  it('maps the model response onto the allowed slugs', async () => {
    const fetchImpl = mockFetch({
      result: { response: '["autos-vehicles","entertainment"]' },
    });
    const out = await classifyShowTopics(input, {
      fetchImpl: fetchImpl as typeof fetch,
      ...creds,
    });
    expect(out).toEqual(['autos-vehicles', 'entertainment']);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('drops slugs the model invented', async () => {
    const fetchImpl = mockFetch({
      result: { response: '["music","made-up-topic","gaming"]' },
    });
    const out = await classifyShowTopics(input, {
      fetchImpl: fetchImpl as typeof fetch,
      ...creds,
    });
    expect(out).toEqual(['music', 'gaming']);
  });

  it('handles an array embedded in prose or code fences', async () => {
    const fetchImpl = mockFetch({
      result: { response: 'Here are the topics:\n```json\n["music","gaming"]\n```' },
    });
    const out = await classifyShowTopics(input, {
      fetchImpl: fetchImpl as typeof fetch,
      ...creds,
    });
    expect(out).toEqual(['music', 'gaming']);
  });

  it('returns [] when the model finds no fitting topic', async () => {
    const fetchImpl = mockFetch({ result: { response: '[]' } });
    const out = await classifyShowTopics(input, {
      fetchImpl: fetchImpl as typeof fetch,
      ...creds,
    });
    expect(out).toEqual([]);
  });

  it('returns [] when no credentials are configured, without calling fetch', async () => {
    const fetchImpl = mockFetch({ result: { response: '["music"]' } });
    const out = await classifyShowTopics(input, {
      fetchImpl: fetchImpl as typeof fetch,
      accountId: '',
      apiToken: '',
    });
    expect(out).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('throws when the API returns an error status', async () => {
    const fetchImpl = mockFetch({ error: 'boom' }, false, 500);
    await expect(
      classifyShowTopics(input, {
        fetchImpl: fetchImpl as typeof fetch,
        ...creds,
      })
    ).rejects.toThrow(/HTTP 500/);
  });

  it('sends the transcript, title and description in the request', async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ result: { response: '["music"]' } }),
    }));
    await classifyShowTopics(input, {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      ...creds,
    });
    const call = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock
      .calls[0] as [string, RequestInit];
    const body = JSON.parse(call[1].body as string);
    const userMessage = body.messages.find(
      (m: { role: string }) => m.role === 'user'
    ).content as string;
    expect(userMessage).toContain('Car Talk');
    expect(userMessage).toContain('A show about cars');
    expect(userMessage).toContain('electric cars and racing');
    // The prompt must constrain the model to the allowed slug list.
    expect(userMessage).toContain('autos-vehicles');
    expect(userMessage).toContain('science-technology');
  });
});
