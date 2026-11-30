// tests/components/reaction-bar.test.tsx

import { afterEach, describe, expect, it, vi } from 'vitest';
import { axe } from 'jest-axe';
import { cleanup, render } from '@testing-library/react';
import { ReactionBar } from '@/components/ReactionBar';

afterEach(cleanup);

describe('<ReactionBar />', () => {
  it('has no accessibility violations', async () => {
    const { container } = render(<ReactionBar onReact={vi.fn()} />);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('flags an icon button with no accessible name', async () => {
    const { container } = render(
      <button type="button">
        <span aria-hidden="true">♥</span>
      </button>,
    );
    const results = await axe(container);
    expect(results.violations.some((v) => v.id === 'button-name')).toBe(true);
  });
});
