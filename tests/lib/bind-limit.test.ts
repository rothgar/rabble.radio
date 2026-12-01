// tests/lib/bind-limit.test.ts

import { describe, expect, it } from 'vitest';
import { chunk, BIND_CHUNK_SIZE } from '@/lib/bind-limit';

describe('chunk', () => {
  it('returns one group for a list at or under the default size', () => {
    expect(chunk([1, 2, 3])).toEqual([[1, 2, 3]]);
  });

  it('splits a list over the default size into groups of BIND_CHUNK_SIZE', () => {
    const items = Array.from({ length: BIND_CHUNK_SIZE + 10 }, (_, i) => i);
    const groups = chunk(items);
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveLength(BIND_CHUNK_SIZE);
    expect(groups[1]).toHaveLength(10);
    expect(groups.flat()).toEqual(items);
  });

  it('honours an explicit size', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });

  it('returns no groups for an empty list', () => {
    expect(chunk([])).toEqual([]);
  });

  it('keeps BIND_CHUNK_SIZE under D1’s 98-bind-parameter limit with headroom for a statement’s other params', () => {
    expect(BIND_CHUNK_SIZE).toBeLessThan(98);
  });
});
