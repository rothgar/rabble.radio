import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stripJsonComments } from '../helpers/jsonc';

// Wrangler only *warns* on an unrecognised or misspelt config field, so a
// broken Workers AI binding would not fail typecheck, lint or any other test
// — it would surface at deploy time as a missing env.WORKERS_AI. Pin the
// binding in both environments: wrangler does not inherit top-level bindings
// into named environments.
describe('wrangler.jsonc Workers AI binding', () => {
  const config = JSON.parse(
    stripJsonComments(readFileSync(join(__dirname, '..', '..', 'wrangler.jsonc'), 'utf8'))
  ) as {
    ai?: { binding?: string };
    env?: { production?: { ai?: { binding?: string } } };
  };

  it('binds WORKERS_AI in the top-level (development) environment', () => {
    expect(config.ai?.binding).toBe('WORKERS_AI');
  });

  it('binds WORKERS_AI in the production environment', () => {
    expect(config.env?.production?.ai?.binding).toBe('WORKERS_AI');
  });
});
