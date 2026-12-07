// tests/components/ui/button.test.tsx

import { afterEach, describe, expect, it } from 'vitest';
import { axe } from 'jest-axe';
import { cleanup, render } from '@testing-library/react';
import { Button } from '@/components/ui';

afterEach(cleanup);

describe('<Button />', () => {
  it('has no accessibility violations', async () => {
    const { container } = render(<Button>Sign in</Button>);
    expect(await axe(container)).toHaveNoViolations();
  });

  it('flags an icon-only button with no accessible name', async () => {
    const { container } = render(
      <Button>
        <span aria-hidden="true">→</span>
      </Button>,
    );
    const results = await axe(container);
    expect(results.violations.some((v) => v.id === 'button-name')).toBe(true);
  });

  it('switches to a full radius when pill is set, rounded-sm by default (issue #678)', () => {
    const { rerender, getByRole } = render(<Button>Sign in</Button>);
    expect(getByRole('button').className).toContain('rounded-sm');
    expect(getByRole('button').className).not.toContain('rounded-full');

    rerender(<Button pill>Join</Button>);
    expect(getByRole('button').className).toContain('rounded-full');
    expect(getByRole('button').className).not.toContain('rounded-sm');
  });
});
