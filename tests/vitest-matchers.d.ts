import 'vitest';

declare module 'vitest' {
  // Matches @testing-library/jest-dom's own vitest augmentation
  // (node_modules/@testing-library/jest-dom/types/vitest.d.ts): `T`'s
  // default has to be `any` to merge with vitest's own `Assertion<T = any>`.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  interface Assertion<T = any> {
    toHaveNoViolations(): T;
  }
}
