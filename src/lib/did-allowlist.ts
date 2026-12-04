// Comma-separated DID allowlists from the environment (ADMIN_DIDS and
// friends). Matching is by DID only: a Bluesky handle can be released and
// claimed by someone else, so a handle in the list would hand that someone
// the role at their next login. An entry that isn't a DID is dropped and
// logged, since it can never match and would otherwise fail silently.

import { logger } from '@/lib/logger';

export function didAllowlist(raw: string | undefined): Set<string> {
  const entries = (raw ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.length > 0);
  for (const entry of entries) {
    if (!entry.startsWith('did:')) {
      logger.warn('did_allowlist.dropped_entry', { entry });
    }
  }
  return new Set(entries.filter((s) => s.startsWith('did:')));
}

export function isAllowlisted(
  user: { did: string } | null | undefined,
  allow: Set<string>
): boolean {
  return Boolean(user) && allow.has((user as { did: string }).did.toLowerCase());
}
