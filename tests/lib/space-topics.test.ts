// tests/lib/space-topics.test.ts
//
// A show's effective topic labels: the union of the slugs its recordings were
// classified with, minus the slugs the host removed, as display category names.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockRecordingFindMany } = vi.hoisted(() => ({
  mockRecordingFindMany: vi.fn(),
}));

vi.mock('@/lib/db', () => ({
  prisma: {
    recording: {
      findMany: mockRecordingFindMany,
    },
  },
}));

import {
  getTopicSlugsBySpace,
  getTopicLabelsBySpace,
  parseSlugList,
} from '@/lib/space-topics';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('parseSlugList', () => {
  it('parses a clean JSON array of slugs', () => {
    expect(parseSlugList('["gaming","music"]')).toEqual(['gaming', 'music']);
  });

  it('returns [] for null, empty, malformed or non-array values', () => {
    expect(parseSlugList(null)).toEqual([]);
    expect(parseSlugList(undefined)).toEqual([]);
    expect(parseSlugList('')).toEqual([]);
    expect(parseSlugList('not json')).toEqual([]);
    expect(parseSlugList('"just a string"')).toEqual([]);
    expect(parseSlugList('{"a":1}')).toEqual([]);
  });

  it('drops non-string entries', () => {
    expect(parseSlugList('["gaming", 42, null, "music"]')).toEqual([
      'gaming',
      'music',
    ]);
  });
});

describe('getTopicSlugsBySpace', () => {
  it('returns an empty map without querying for no ids', async () => {
    await expect(getTopicSlugsBySpace([])).resolves.toEqual(new Map());
    expect(mockRecordingFindMany).not.toHaveBeenCalled();
  });

  it('unions the slugs of every recording a space has, de-duplicated', async () => {
    mockRecordingFindMany.mockResolvedValue([
      { spaceId: 'sp1', topics: JSON.stringify(['gaming', 'music']) },
      { spaceId: 'sp1', topics: JSON.stringify(['music', 'sports']) },
      { spaceId: 'sp2', topics: JSON.stringify(['comedy']) },
    ]);
    const out = await getTopicSlugsBySpace(['sp1', 'sp2', 'sp3']);
    expect(out.get('sp1')).toEqual(['gaming', 'music', 'sports']);
    expect(out.get('sp2')).toEqual(['comedy']);
    expect(out.has('sp3')).toBe(false);
  });

  it('tolerates a malformed topics column on one recording', async () => {
    mockRecordingFindMany.mockResolvedValue([
      { spaceId: 'sp1', topics: 'not-json' },
      { spaceId: 'sp1', topics: JSON.stringify(['gaming']) },
    ]);
    const out = await getTopicSlugsBySpace(['sp1']);
    expect(out.get('sp1')).toEqual(['gaming']);
  });

  it('queries in chunks under the bind limit', async () => {
    mockRecordingFindMany.mockResolvedValue([]);
    const ids = Array.from({ length: 250 }, (_, i) => `sp${i}`);
    await getTopicSlugsBySpace(ids);
    expect(mockRecordingFindMany).toHaveBeenCalledTimes(3);
    const firstWhere = mockRecordingFindMany.mock.calls[0][0].where;
    expect(firstWhere.spaceId.in).toHaveLength(90);
  });
});

describe('getTopicLabelsBySpace', () => {
  it('maps classified slugs to category names in category order', async () => {
    mockRecordingFindMany.mockResolvedValue([
      { spaceId: 'sp1', topics: JSON.stringify(['music', 'gaming']) },
    ]);
    const out = await getTopicLabelsBySpace([
      { id: 'sp1', excludedTopics: null },
    ]);
    // Gaming sorts before Music in the category list.
    expect(out.get('sp1')).toEqual(['Gaming', 'Music']);
  });

  it('drops the slugs the host removed from the show', async () => {
    mockRecordingFindMany.mockResolvedValue([
      { spaceId: 'sp1', topics: JSON.stringify(['gaming', 'music']) },
    ]);
    const out = await getTopicLabelsBySpace([
      { id: 'sp1', excludedTopics: JSON.stringify(['gaming']) },
    ]);
    expect(out.get('sp1')).toEqual(['Music']);
  });

  it('omits spaces whose labels are all excluded', async () => {
    mockRecordingFindMany.mockResolvedValue([
      { spaceId: 'sp1', topics: JSON.stringify(['gaming']) },
    ]);
    const out = await getTopicLabelsBySpace([
      { id: 'sp1', excludedTopics: JSON.stringify(['gaming']) },
    ]);
    expect(out.has('sp1')).toBe(false);
  });

  it('ignores unknown slugs and malformed exclusion lists', async () => {
    mockRecordingFindMany.mockResolvedValue([
      { spaceId: 'sp1', topics: JSON.stringify(['gaming', 'not-a-slug']) },
    ]);
    const out = await getTopicLabelsBySpace([
      { id: 'sp1', excludedTopics: 'not-json' },
    ]);
    expect(out.get('sp1')).toEqual(['Gaming']);
  });

  it('returns an empty map for no spaces without querying', async () => {
    await expect(getTopicLabelsBySpace([])).resolves.toEqual(new Map());
    expect(mockRecordingFindMany).not.toHaveBeenCalled();
  });
});
