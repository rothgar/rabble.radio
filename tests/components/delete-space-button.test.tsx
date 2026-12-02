// tests/components/delete-space-button.test.tsx

import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DeleteSpaceButton } from '@/components/DeleteSpaceButton';

describe('DeleteSpaceButton press/hover feedback (DESIGN.md Motion & Micro-interaction)', () => {
  it('gives the "Close station" button hover/press transition classes', () => {
    render(<DeleteSpaceButton spaceId="sp1" />);
    const className = screen.getByTestId('delete-space-button').className;
    expect(className).toContain('transition-colors');
    expect(className).toContain('duration-150');
    expect(className).toContain('active:opacity-80');
  });
});
