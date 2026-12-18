// src/lib/space-topics.ts
//
// A show's effective topic labels (issue #1029): the union of the slugs its
// recordings were auto-classified with (issue #1026), minus the slugs the
// host removed from the show, mapped to their display category names. This is
// what the stations listing, the per-station pages and the search match
// alongside the host's manual tags.

import { prisma } from '@/lib/db';
import { BIND_CHUNK_SIZE, chunk } from '@/lib/bind-limit';
import { categoryForSlug } from '@/lib/show-topics';
import { YOUTUBE_CATEGORIES } from '@/lib/tags';

/** A space's id plus its exclusion list; all this module needs of a space. */
export interface SpaceTopicSource {
  id: string;
  /** JSON array of slugs the host removed, or null (issue #1029). */
  excludedTopics?: string | null;
}

/**
 * Tolerant parse of a JSON-array-of-slugs column (the Recording.topics and
 * Space.excludedTopics columns): anything that is not a clean array of
 * strings yields [].
 */
export function parseSlugList(value: string | null | undefined): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((s): s is string => typeof s === 'string' && s.length > 0);
  } catch {
    return [];
  }
}

/**
 * The union of the topic slugs each of these spaces' recordings were
 * classified with, keyed by space id. Spaces with no classified recording
 * are absent from the map.
 */
export async function getTopicSlugsBySpace(
  spaceIds: readonly string[]
): Promise<Map<string, string[]>> {
  const ids = [...new Set(spaceIds)];
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  for (const idsChunk of chunk(ids, BIND_CHUNK_SIZE)) {
    const rows = await prisma.recording.findMany({
      where: { spaceId: { in: idsChunk } },
      select: { spaceId: true, topics: true },
    });
    for (const row of rows) {
      const slugs = parseSlugList(row.topics);
      if (slugs.length === 0) continue;
      const seen = out.get(row.spaceId);
      if (!seen) {
        out.set(row.spaceId, [...slugs]);
      } else {
        for (const slug of slugs) {
          if (!seen.includes(slug)) seen.push(slug);
        }
      }
    }
  }
  return out;
}

const CATEGORY_ORDER = new Map(YOUTUBE_CATEGORIES.map((category, i) => [category, i]));

/**
 * Each of these spaces' effective topic labels: the category names of the
 * slugs its recordings were classified with, minus the slugs the host
 * removed, in the canonical category order. Spaces with no effective label
 * are absent from the map.
 */
export async function getTopicLabelsBySpace(
  spaces: readonly SpaceTopicSource[]
): Promise<Map<string, string[]>> {
  if (spaces.length === 0) return new Map();
  const slugsBySpace = await getTopicSlugsBySpace(spaces.map((s) => s.id));
  const out = new Map<string, string[]>();
  for (const space of spaces) {
    const excluded = new Set(parseSlugList(space.excludedTopics ?? null));
    const labels = [
      ...new Set(slugsBySpace.get(space.id) ?? []),
    ]
      .filter((slug) => !excluded.has(slug))
      .map((slug) => categoryForSlug(slug))
      .filter((category): category is string => category !== null)
      .sort((a, b) => (CATEGORY_ORDER.get(a) ?? 0) - (CATEGORY_ORDER.get(b) ?? 0));
    if (labels.length > 0) out.set(space.id, labels);
  }
  return out;
}
