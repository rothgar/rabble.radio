// tests/app/about-page.test.tsx

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import AboutPage from '@/app/about/page';

vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => null }));

const atprotoSource = readFileSync(
  join(__dirname, '..', '..', 'src', 'lib', 'atproto.ts'),
  'utf8'
);
const recordingSource = readFileSync(
  join(__dirname, '..', '..', 'src', 'lib', 'recording-pds.ts'),
  'utf8'
);

/**
 * Every collection NSID src/lib/atproto.ts writes to: the `*_COLLECTION`
 * constants plus any inline `collection: '…'` literal.
 */
function collectionNsis(source: string): string[] {
  const nsids = new Set<string>();
  for (const m of source.matchAll(/const\s+[A-Z0-9_]*COLLECTION[A-Z0-9_]*\s*=\s*'([^']+)'/g)) {
    nsids.add(m[1]);
  }
  for (const m of source.matchAll(/collection:\s*'([^']+)'/g)) {
    nsids.add(m[1]);
  }
  return [...nsids];
}

/** The `*_NSID` record constants src/lib/recording-pds.ts writes to. */
function recordingNsis(source: string): string[] {
  const nsids = new Set<string>();
  for (const m of source.matchAll(/const\s+[A-Z0-9_]*NSID[A-Z0-9_]*\s*=\s*'([^']+)'/g)) {
    nsids.add(m[1]);
  }
  return [...nsids];
}

describe('/about', () => {
  it('names the support email and links to JustinGarrison.com', () => {
    render(<AboutPage />);
    expect(screen.getByTestId('about-contact-email').getAttribute('href')).toBe(
      'mailto:support@rabble.radio'
    );
    expect(screen.getByTestId('about-justin-link').getAttribute('href')).toBe(
      'https://justingarrison.com'
    );
    expect(screen.queryByTestId('about-kofi-link')).not.toBeInTheDocument();
  });

  it('covers how hosts, stations and shows work', () => {
    render(<AboutPage />);
    expect(screen.getByTestId('about-how-it-works')).toBeInTheDocument();
    expect(screen.getByTestId('about-justin')).toBeInTheDocument();
    expect(screen.getByTestId('about-contact')).toBeInTheDocument();
  });

  it('renders the feedback button for the mobile width that hides it in the header', () => {
    render(<AboutPage />);
    expect(screen.getByTestId('feedback-button')).toBeInTheDocument();
  });

  it('links back to itself from the footer', () => {
    render(<AboutPage />);
    expect(screen.getByTestId('footer-about-link').getAttribute('href')).toBe('/about');
  });

  describe('PDS record coverage', () => {
    const nsids = [
      ...collectionNsis(atprotoSource),
      ...recordingNsis(recordingSource),
    ];

    it('finds record NSIDs in the PDS writers', () => {
      // Guards the extractors themselves: a regex that matches nothing would
      // make the coverage test below pass vacuously.
      expect(nsids.length).toBeGreaterThan(0);
    });

    it('lists every record NSID the PDS writers use', () => {
      render(<AboutPage />);
      for (const nsid of nsids) {
        expect(
          screen.getAllByRole('link', { name: nsid }).length,
          `${nsid} is missing from the about page`
        ).toBeGreaterThan(0);
      }
    });
  });
});
