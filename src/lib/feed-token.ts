// src/lib/feed-token.ts
//
// Capability token for a listener's aggregated "shows I follow" podcast
// feed (issue #241): long enough to be unguessable without being a
// password, minted lazily the first time it's needed — most users never
// visit /me — rather than for every signup.

import { prisma } from '@/lib/db';

const TOKEN_BYTES = 32;

function generateToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(TOKEN_BYTES));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The listener's feed token, minting and persisting one if they don't have
 * one yet. The mint is an atomic "claim if still null" (see REVIEW.md on
 * this file): D1 has no real transactions, so a plain read-then-write here
 * would let two concurrent first-visits each mint a token and have the
 * second silently overwrite the first's, handing out a URL that 404s.
 */
export async function getOrCreateFollowingFeedToken(did: string): Promise<string> {
  const existing = await prisma.user.findUnique({
    where: { did },
    select: { followingFeedToken: true },
  });
  if (existing?.followingFeedToken) return existing.followingFeedToken;

  const token = generateToken();
  const claimed = await prisma.user.updateMany({
    where: { did, followingFeedToken: null },
    data: { followingFeedToken: token },
  });
  if (claimed.count > 0) return token;

  // Someone else's mint won the race: read back what they wrote.
  const winner = await prisma.user.findUnique({
    where: { did },
    select: { followingFeedToken: true },
  });
  return winner?.followingFeedToken ?? token;
}
