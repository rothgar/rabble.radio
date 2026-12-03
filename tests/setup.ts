import '@testing-library/jest-dom/vitest';
import { expect, vi } from 'vitest';
import { toHaveNoViolations } from 'jest-axe';

expect.extend(toHaveNoViolations);

// ActiveRoomProvider (mounted in the root layout, so present under almost
// every component under test) calls next/navigation's useRouter — real in
// the app, but there's no App Router context in happy-dom. A test file that
// drives navigation mocks next/navigation itself, which overrides this.
vi.mock('next/navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('next/navigation')>();
  return { ...actual, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) };
});
