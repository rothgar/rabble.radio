// tests/components/footer.test.tsx
//
// The site footer carries the privacy policy link required by Play
// Console's Data safety form and an App Store Connect listing (#95).

import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Footer } from '@/components/Footer';

describe('<Footer />', () => {
  it('links to the privacy policy', () => {
    render(<Footer />);
    expect(screen.getByTestId('footer-privacy-link').getAttribute('href')).toBe('/privacy');
  });

  it('links to the about page', () => {
    render(<Footer />);
    expect(screen.getByTestId('footer-about-link').getAttribute('href')).toBe('/about');
  });

  it('links to the terms of service', () => {
    render(<Footer />);
    expect(screen.getByTestId('footer-terms-link').getAttribute('href')).toBe('/terms');
    expect(screen.getByTestId('footer-terms-link').className).toContain('min-h-touch');
  });

  it('keeps the privacy and about links at a 44px touch target', () => {
    render(<Footer />);
    expect(screen.getByTestId('footer-privacy-link').className).toContain('min-h-touch');
    expect(screen.getByTestId('footer-about-link').className).toContain('min-h-touch');
  });
});
