// tests/app/terms-page.test.tsx

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import TermsPage from '@/app/terms/page';
import en from '../../messages/en.json';
import ja from '../../messages/ja.json';

vi.mock('@/components/SiteHeaderServer', () => ({ SiteHeader: () => null }));

describe('/terms', () => {
  it('covers use, plans, cancelling, refunds, changes and warranty', () => {
    render(<TermsPage />);
    for (const id of ['using', 'plans', 'cancelling', 'refunds', 'changes', 'warranty']) {
      expect(screen.getByTestId(`terms-${id}`)).toBeInTheDocument();
    }
  });

  it('says a cancelled plan runs to the end of the paid period and partial months are not refunded', () => {
    render(<TermsPage />);
    expect(screen.getByTestId('terms-cancelling').textContent).toMatch(/end of the period you've already paid for/);
    expect(screen.getByTestId('terms-refunds').textContent).toMatch(/aren't refunded for partial months/);
  });

  it('links to the plans page from the plans and cancelling sections', () => {
    render(<TermsPage />);
    expect(screen.getByTestId('terms-plans-plans-link').getAttribute('href')).toBe('/plans');
    expect(screen.getByTestId('terms-cancelling-plans-link').getAttribute('href')).toBe('/plans');
    expect(screen.getByTestId('terms-cancelling-plans-link').className).toContain('min-h-touch');
  });

  it('names the support address and links back to itself from the footer', () => {
    render(<TermsPage />);
    expect(screen.getByTestId('terms-contact-email').getAttribute('href')).toBe('mailto:admin@rabble.radio');
    expect(screen.getByTestId('footer-terms-link').getAttribute('href')).toBe('/terms');
  });

  it('has a Japanese translation for every key', () => {
    expect(Object.keys(ja.TermsPage).sort()).toEqual(Object.keys(en.TermsPage).sort());
    expect(ja.Footer.terms).toBeTruthy();
  });
});
