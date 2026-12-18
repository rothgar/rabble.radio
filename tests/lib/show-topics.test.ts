// tests/lib/show-topics.test.ts
//
// Covers the transcript classifier: slug generation, mapping model output onto
// the allowed category list (dropping anything the model invented), and the
// Workers AI orchestration with a mocked WORKERS_AI binding.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const m = vi.hoisted(() => ({ getCloudflareContext: vi.fn() }));
vi.mock('@opennextjs/cloudflare', () => ({
  getCloudflareContext: m.getCloudflareContext,
}));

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
    expect(
      mapTopicsToSlugs(['music', 'science-technology', 'science-tech'])
    ).toEqual(['music', 'science-technology']);
    expect(mapTopicsToSlugs(['food', 'cooking', 'music'])).toEqual(['music']);
  });

  it('normalises case and surrounding whitespace', () => {
    expect(mapTopicsToSlugs(['  Music  ', 'GAMING'])).toEqual([
      'music',
      'gaming',
    ]);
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

  const aiRun = vi.fn();

  beforeEach(() => {
    vi.unstubAllEnvs();
    aiRun.mockReset();
    m.getCloudflareContext.mockReturnValue({
      env: { WORKERS_AI: { run: aiRun } },
    });
  });

  it('maps the model response onto the allowed slugs', async () => {
    aiRun.mockResolvedValue({
      response: '["autos-vehicles","entertainment"]',
    });
    const out = await classifyShowTopics(input);
    expect(out).toEqual(['autos-vehicles', 'entertainment']);
    expect(aiRun).toHaveBeenCalledTimes(1);
  });

  it('drops slugs the model invented', async () => {
    aiRun.mockResolvedValue({
      response: '["music","made-up-topic","gaming"]',
    });
    const out = await classifyShowTopics(input);
    expect(out).toEqual(['music', 'gaming']);
  });

  it('handles an array embedded in prose or code fences', async () => {
    aiRun.mockResolvedValue({
      response: 'Here are the topics:\n```json\n["music","gaming"]\n```',
    });
    const out = await classifyShowTopics(input);
    expect(out).toEqual(['music', 'gaming']);
  });

  it('returns [] when the model finds no fitting topic', async () => {
    aiRun.mockResolvedValue({ response: '[]' });
    const out = await classifyShowTopics(input);
    expect(out).toEqual([]);
  });

  it('returns [] without calling the model when the WORKERS_AI binding is absent', async () => {
    m.getCloudflareContext.mockReturnValue({ env: {} });
    const out = await classifyShowTopics(input);
    expect(out).toEqual([]);
    expect(aiRun).not.toHaveBeenCalled();
  });

  it('propagates a model failure', async () => {
    aiRun.mockRejectedValue(new Error('model down'));
    await expect(classifyShowTopics(input)).rejects.toThrow('model down');
  });

  it('sends the transcript, title and description in the prompt', async () => {
    aiRun.mockResolvedValue({ response: '["music"]' });
    await classifyShowTopics(input);
    const [model, params] = aiRun.mock.calls[0] as [
      string,
      { prompt: string; max_tokens: number },
    ];
    expect(typeof model).toBe('string');
    expect(model.length).toBeGreaterThan(0);
    expect(params.max_tokens).toBe(100);
    // The prompt must carry the show's content and constrain the model to the
    // allowed slug list.
    expect(params.prompt).toContain('Car Talk');
    expect(params.prompt).toContain('A show about cars');
    expect(params.prompt).toContain('electric cars and racing');
    expect(params.prompt).toContain('autos-vehicles');
    expect(params.prompt).toContain('science-technology');
  });

  it('honours the SHOW_TOPICS_MODEL and maxTokens overrides', async () => {
    vi.stubEnv('SHOW_TOPICS_MODEL', '@cf/test/model');
    aiRun.mockResolvedValue({ response: '[]' });
    await classifyShowTopics(input, { maxTokens: 42 });
    expect(aiRun).toHaveBeenCalledWith(
      '@cf/test/model',
      expect.objectContaining({ max_tokens: 42 })
    );
  });
});
