// src/app/podcast/[handle]/show/[id]/artwork/route.tsx
//
// GET /podcast/[handle]/show/[id]/artwork
//
// The generated cover art for a show that has no uploaded album art (issue
// #857). Rendered with satori (next/og) to a 1400x1400 PNG: cream paper, a
// teal outline inset, the monogram, the wordmark and the show's title in
// Fraunces. Solid fill, no alpha channel — a podcast cover must be an opaque
// square, not a transparent sticker.
//
// Same satori constraints as src/app/show/[id]/opengraph-image.tsx: literal
// brand hex (satori resolves no CSS variables), path data from
// src/lib/brand-mark.ts, the font fetched from public/ rather than read off
// disk, and the show fetched over HTTP from GET /api/spaces/[id] so this
// route stays Prisma-free. Every fetch is wrapped so a failure degrades to
// branding-only instead of a 500.

import { ImageResponse } from 'next/og';
import {
  MONOGRAM_LETTER_PATH,
  MONOGRAM_VIEW_BOX,
  MONOGRAM_WAVE_ARCS,
  MONOGRAM_WAVE_DOT,
} from '@/lib/brand-mark';

export const runtime = 'nodejs';
export const alt = 'rabble radio';
export const size = { width: 1400, height: 1400 };
export const contentType = 'image/png';

// Brand palette, literal hex: satori renders to a static PNG outside the
// browser, so CSS custom properties never resolve here.
const CREAM = '#F1FAEE';
const TEAL = '#073B4C';
const RED = '#E32231';

/** Mirrors resolveAppOrigin in opengraph-image.tsx: avoid pulling the Prisma
 * client (or anything heavy) into this route's module graph. */
function resolveAppOrigin(): string {
  const raw = process.env.NEXT_PUBLIC_APP_URL || process.env.PUBLIC_URL;
  if (!raw) return 'https://rabble.invalid';
  try {
    return new URL(raw).origin;
  } catch {
    return 'https://rabble.invalid';
  }
}

async function fetchShowTitle(id: string): Promise<string | null> {
  try {
    const res = await fetch(`${resolveAppOrigin()}/api/spaces/${encodeURIComponent(id)}`, {
      cache: 'no-store',
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => ({}))) as { space?: { title?: string } };
    return body.space?.title ?? null;
  } catch {
    return null;
  }
}

/** Best-effort: satori needs at least one registered font whenever the tree
 * has text, but omitting `fonts` entirely falls back to next/og's bundled
 * default face — so a failed fetch still renders, just not in Fraunces. */
async function fetchFrauncesFont(origin: string): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(`${origin}/fonts/fraunces-black.ttf`);
    if (!res.ok) return null;
    return await res.arrayBuffer();
  } catch {
    return null;
  }
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ handle: string; id: string }> }
): Promise<ImageResponse> {
  const { id } = await params;
  const origin = resolveAppOrigin();
  const [fraunces, title] = await Promise.all([fetchFrauncesFont(origin), fetchShowTitle(id)]);

  const showTitle = title ?? 'Rabble Radio';

  const image = new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: CREAM,
        }}
      >
        {/* Teal outline inset: a frame set in from the edges. */}
        <div
          style={{
            width: 1240,
            height: 1240,
            boxSizing: 'border-box',
            border: `12px solid ${TEAL}`,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 56,
            padding: 80,
          }}
        >
          <svg width="280" height="280" viewBox={MONOGRAM_VIEW_BOX}>
            <path fill={TEAL} d={MONOGRAM_LETTER_PATH} />
            <circle
              cx={MONOGRAM_WAVE_DOT.cx}
              cy={MONOGRAM_WAVE_DOT.cy}
              r={MONOGRAM_WAVE_DOT.r}
              fill={RED}
            />
            {MONOGRAM_WAVE_ARCS.map((d) => (
              <path key={d} d={d} fill="none" stroke={RED} strokeWidth={58.5} strokeLinecap="round" />
            ))}
          </svg>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 28,
            }}
          >
            <span style={{ fontFamily: 'Fraunces', fontSize: 64, color: TEAL, letterSpacing: 4 }}>
              rabble
            </span>
            <span style={{ fontFamily: 'Fraunces', fontSize: 64, color: TEAL, letterSpacing: 4 }}>
              radio
            </span>
          </div>
          <div
            style={{
              fontFamily: 'Fraunces',
              fontSize: 96,
              color: TEAL,
              textAlign: 'center',
              lineHeight: 1.1,
              maxWidth: 1040,
            }}
          >
            {showTitle}
          </div>
        </div>
      </div>
    ),
    {
      width: size.width,
      height: size.height,
      ...(fraunces
        ? { fonts: [{ name: 'Fraunces', data: fraunces, weight: 900, style: 'normal' as const }] }
        : {}),
    }
  );

  // The cover is stable for a given show; let clients cache it a day.
  image.headers.set('cache-control', 'public, max-age=86400');
  return image;
}
