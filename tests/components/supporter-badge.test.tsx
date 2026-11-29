// tests/components/supporter-badge.test.tsx

import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { SupporterBadge } from '@/components/SupporterBadge';

afterEach(cleanup);

describe('<SupporterBadge />', () => {
  it('renders a labelled pill', () => {
    render(<SupporterBadge />);
    const badge = screen.getByTestId('supporter-badge');
    expect(badge).toHaveTextContent('Supporter');
    expect(badge).toHaveAttribute('title', 'Has received listener tips');
  });
});
