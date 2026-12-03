// tests/app/about-page.test.tsx

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import AboutPage from '@/app/about/page';

vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => null }));

describe('/about', () => {
  it('names the support email and links to JustinGarrison.com', () => {
    render(<AboutPage />);
    expect(screen.getByTestId('about-contact-email').getAttribute('href')).toBe(
      'mailto:support@rabble.radio'
    );
    expect(screen.getByTestId('about-justin-link').getAttribute('href')).toBe(
      'https://justingarrison.com'
    );
    expect(screen.getByTestId('about-kofi-link').getAttribute('href')).toBe(
      'https://ko-fi.com/jgarr'
    );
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
});
