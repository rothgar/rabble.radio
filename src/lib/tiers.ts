// src/lib/tiers.ts
//
// The four tiers of a live show, from highest to lowest privilege. Every
// permission check and metric that sorts people into a tier must classify
// them with these definitions (issue #864), so a co-host is never miscounted
// as a guest or a listener.
//
//   owner     the Space's owner (Space.hostId)
//   host      an accepted co-host (an accepted ShowHost row)
//   guest     on stage via a StageSpeaker seat, invited from the audience
//   listener  everyone else in the room, signed in or anonymous
//
// A tier is a person's relationship to the show, not their momentary
// on/off-stage state: a co-host is a "host" whether or not they are on the
// stage right now, and a "guest" is someone who reached the stage without
// being a host.

export type Tier = 'owner' | 'host' | 'guest' | 'listener';

export interface TierInput {
  /** The participant is the Space's owner (Space.hostId). */
  isOwner: boolean;
  /** The participant is an accepted co-host (an accepted ShowHost row). */
  isCoHost: boolean;
  /** The participant reached the stage this session (a StageSpeaker seat). */
  onStage: boolean;
}

/**
 * Classify a participant into one of the four show tiers.
 *
 * Precedence: owner > co-host > on-stage guest > listener. A co-host is a
 * "host" even while off stage; a non-host who reached the stage is a
 * "guest"; everyone else is a "listener".
 */
export function classifyTier({ isOwner, isCoHost, onStage }: TierInput): Tier {
  if (isOwner) return 'owner';
  if (isCoHost) return 'host';
  if (onStage) return 'guest';
  return 'listener';
}

/**
 * The two host tiers: the owner and the co-hosts. These are the people a
 * show's metrics must leave out of its listener and guest counts (issue
 * #864) — a co-host's time on a show they co-host is hosting, not guesting.
 */
export function isHostTier(tier: Tier): boolean {
  return tier === 'owner' || tier === 'host';
}
