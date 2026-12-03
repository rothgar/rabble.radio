// tests/app/home-metadata.test.ts
//
// The home page is what a link preview shows for rabble.radio, so it needs
// its own preview metadata: copy long enough for the preview surfaces to
// render a real title and description (the root layout's 'Rabble' / one-line
// description is the fallback for utility pages, not the front door), and the
// branded feature artwork, served from `public/` at the size it declares.

import { describe, it, expect, vi } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

vi.mock('@/lib/session', () => ({ getCurrentUser: vi.fn(async () => null) }));
vi.mock('@/lib/spaces', () => ({ getSpacesForUser: vi.fn(async () => []), toPublicSpace: (s: unknown) => s }));
vi.mock('@/lib/space-extras', () => ({ decoratePublicSpaces: vi.fn(async (s: unknown[]) => s) }));
vi.mock('@/lib/hosts', () => ({ getTopHosts: vi.fn(async () => []) }));
vi.mock('@/lib/blocks', () => ({ getBlockedDids: vi.fn(async () => new Set()) }));
vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => null }));
vi.mock('@/components/StartShowButton', () => ({ StartShowButton: () => null }));
vi.mock('@/components/SearchBox', () => ({ SearchBox: () => null }));

process.env.NEXT_PUBLIC_APP_URL = 'https://rabble.radio';

const root = join(__dirname, '..', '..');

/** IHDR width/height from the PNG's own bytes, the way a crawler reads them. */
function pngSize(file: string): { width: number; height: number } {
  const bytes = readFileSync(join(root, file));
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe('home page link preview metadata', () => {
  it('carries its own title and description, not the root layout fallback', async () => {
    const { metadata } = await import('@/app/page');
    const openGraph = metadata?.openGraph as { title?: string; description?: string } | undefined;

    // A preview headline reads as a sentence, not a wordmark: the root
    // layout's 'Rabble' renders as a bare six-character title.
    expect(typeof metadata?.title).toBe('string');
    expect((metadata?.title as string).length).toBeGreaterThanOrEqual(20);
    expect((metadata?.title as string)).toMatch(/Rabble/);

    // The preview description needs to say what the product is; the
    // fallback is a single clause that the renderers truncate to noise.
    expect((metadata?.description as string).length).toBeGreaterThanOrEqual(70);
    expect((openGraph?.title as string).length).toBeGreaterThanOrEqual(20);
    expect((openGraph?.description as string).length).toBeGreaterThanOrEqual(70);
  });

  it('previews with the branded feature artwork, served at the size it declares', async () => {
    const { metadata } = await import('@/app/page');
    const openGraph = metadata?.openGraph as { images?: Array<{ url: string; width: number; height: number }> };
    const [image] = openGraph?.images ?? [];

    expect(image).toBeDefined();
    expect(image.url).toMatch(/play-feature/);

    // `android/store/` is a Play Console folder, not a served directory:
    // the artwork has to be copied into `public/` to be reachable by a crawler.
    const servedAt = image.url.startsWith('/') ? image.url.slice(1) : image.url;
    expect(existsSync(join(root, 'public', servedAt))).toBe(true);

    const declared = { width: image.width, height: image.height };
    expect(declared).toEqual(pngSize(join('public', servedAt)));
  });
});
