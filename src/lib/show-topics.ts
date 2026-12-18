// src/lib/show-topics.ts
//
// Classify a show's recorded content into 0-3 topic slugs drawn from the fixed
// YouTube-category list (src/lib/tags.ts). A small Workers AI model is asked to
// pick slugs from the transcript plus the show's title/description; its output
// is then mapped back onto the allowed slug list so the model can never invent
// a topic (issue #1026, part of #1022).

import { logger } from '@/lib/logger';
import { MAX_TAGS_PER_SHOW, YOUTUBE_CATEGORIES } from '@/lib/tags';

/**
 * Convert a category name to its slug form, e.g. "Science & Technology" ->
 * "science-technology". Lowercase, hyphen-separated, [a-z0-9-] only.
 */
export function categoryToSlug(category: string): string {
  return category
    .toLowerCase()
    .replace(/&/g, ' ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Every valid topic slug, derived from the fixed category list. */
export const TOPIC_SLUGS: readonly string[] = YOUTUBE_CATEGORIES.map(categoryToSlug);

/**
 * Inverse of {@link categoryToSlug}: every topic slug mapped back to its
 * category name. The category list has unique slugs, so this is one-to-one.
 */
export const SLUG_TO_CATEGORY: ReadonlyMap<string, string> = new Map(
  YOUTUBE_CATEGORIES.map((category) => [categoryToSlug(category), category])
);

/** The category name for a topic slug, or null for an unknown slug. */
export function categoryForSlug(slug: string): string | null {
  return SLUG_TO_CATEGORY.get(slug) ?? null;
}

const VALID_SLUGS: ReadonlySet<string> = new Set(TOPIC_SLUGS);

/**
 * Map raw model output onto the allowed topic slugs.
 *
 * Accepts whatever shape the model returned (an array of slugs, a single
 * slug, a JSON string, ...) and returns only the values that are real
 * category slugs: de-duplicated, capped at MAX_TAGS_PER_SHOW, in first-seen
 * order. Anything the model invented, or that is not in the fixed list, is
 * dropped — the model can never introduce a topic that is not a real
 * category.
 */
export function mapTopicsToSlugs(modelOutput: unknown): string[] {
  const items = Array.isArray(modelOutput) ? modelOutput : [modelOutput];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of items) {
    if (out.length >= MAX_TAGS_PER_SHOW) break;
    if (typeof raw !== 'string') continue;
    const slug = raw.trim().toLowerCase();
    if (!slug || !VALID_SLUGS.has(slug) || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
  }
  return out;
}

export interface ClassifyInput {
  /** The show's transcript (the primary signal). */
  transcript: string;
  /** The show's title, when known. */
  title?: string | null;
  /** The show's description, when known. */
  description?: string | null;
}

export interface ClassifyOptions {
  /** Injectable fetch (defaults to the global fetch); used by tests. */
  fetchImpl?: typeof fetch;
  /** Workers AI model id (defaults to a small instruct model). */
  model?: string;
  /** Cloudflare account id (defaults to CLOUDFLARE_ACCOUNT_ID). */
  accountId?: string;
  /** Cloudflare API token (defaults to CLOUDFLARE_API_TOKEN). */
  apiToken?: string;
  /** Max completion tokens to request (default 100 — plenty for a few slugs). */
  maxTokens?: number;
}

/** Small, cheap instruct model: enough to pick a few labels, cheap to run. */
const DEFAULT_MODEL = '@cf/meta/llama-3.2-3b-instruct';

function buildPrompt(input: ClassifyInput): string {
  const lines: string[] = [
    'Pick 0 to 3 topics for this radio show. Choose ONLY from this exact list of slugs:',
    TOPIC_SLUGS.join(', '),
    '',
    'Rules:',
    '- Reply with a JSON array of 0 to 3 slugs, e.g. ["music","gaming"].',
    '- Use only slugs exactly as listed. Never invent, translate, or modify a slug.',
    '- If nothing fits, return [].',
    '',
  ];
  if (input.title) lines.push(`Show title: ${input.title}`);
  if (input.description) lines.push(`Show description: ${input.description}`);
  lines.push(`Transcript:\n${input.transcript}`);
  return lines.join('\n');
}

/**
 * Best-effort extraction of the model's slug list from its raw text response.
 * Handles a bare JSON array, an object wrapping one, an array embedded in
 * prose/code fences, or (as a last resort) loose comma/space-separated tokens.
 * Whatever it returns is still filtered by mapTopicsToSlugs, so a sloppy
 * response can never yield an invalid slug.
 */
function extractSlugCandidates(raw: string): unknown {
  const text = raw.trim();
  if (!text) return [];

  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) return parsed;
    if (parsed && typeof parsed === 'object') {
      const arr = Object.values(parsed).find(Array.isArray);
      if (Array.isArray(arr)) return arr;
    }
    return parsed;
  } catch {
    // Not pure JSON — fall through to the embedded-array search below.
  }

  const match = text.match(/\[[^\[\]]*\]/);
  if (match) {
    try {
      const parsed: unknown = JSON.parse(match[0]);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Not valid JSON after all; fall through.
    }
  }

  return text.split(/[\s,]+/).filter(Boolean);
}

/**
 * Classify a show into 0-3 topic slugs using a small Workers AI model.
 *
 * The model is constrained to the fixed category list both in the prompt and
 * by post-hoc validation (mapTopicsToSlugs), so it can only ever return slugs
 * that are real categories. Returns [] (rather than throwing) when no
 * credentials are configured; a failed HTTP call throws so a caller can decide
 * how to handle a real outage.
 */
export async function classifyShowTopics(
  input: ClassifyInput,
  options: ClassifyOptions = {}
): Promise<string[]> {
  const accountId = options.accountId ?? process.env.CLOUDFLARE_ACCOUNT_ID ?? '';
  const apiToken = options.apiToken ?? process.env.CLOUDFLARE_API_TOKEN ?? '';
  if (!accountId || !apiToken) {
    // A deployment without Cloudflare creds would otherwise classify nothing
    // and never say so; surface it so a misconfiguration is visible.
    logger.warn('show_topics.classify_skipped', {
      reason: !accountId ? 'missing_account_id' : 'missing_api_token',
    });
    return [];
  }

  const model = options.model ?? process.env.SHOW_TOPICS_MODEL ?? DEFAULT_MODEL;
  const doFetch = options.fetchImpl ?? globalThis.fetch?.bind(globalThis);
  if (!doFetch) throw new Error('No fetch implementation available for the Workers AI call');

  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(
    accountId
  )}/ai/run/${model}`;

  const res = await doFetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messages: [
        {
          role: 'system',
          content:
            'You classify radio shows into topics. Reply with a JSON array of slugs only — no prose, no markdown.',
        },
        { role: 'user', content: buildPrompt(input) },
      ],
      max_tokens: options.maxTokens ?? 100,
    }),
  });

  if (!res.ok) {
    throw new Error(`Workers AI request failed: HTTP ${res.status}`);
  }

  const data = (await res.json()) as { result?: { response?: string } };
  const raw = data?.result?.response ?? '';
  return mapTopicsToSlugs(extractSlugCandidates(raw));
}
