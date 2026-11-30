// jest-axe@11 ships no types, and @types/jest-axe stopped at 3.5.9 (predates
// v11), so the matcher and axe() result are declared here, scoped to what
// this repo's tests use.

declare module 'jest-axe' {
  export interface AxeResults {
    violations: ReadonlyArray<{
      id: string;
      impact?: string;
      description: string;
      help: string;
      helpUrl: string;
      nodes: ReadonlyArray<{ html: string; target: string[] }>;
    }>;
  }

  export function axe(html: Element | string): Promise<AxeResults>;
  export function configureAxe(options?: Record<string, unknown>): typeof axe;
  export const toHaveNoViolations: {
    toHaveNoViolations(results: AxeResults): { pass: boolean; message(): string };
  };
}
