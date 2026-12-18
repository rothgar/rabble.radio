'use client';

// src/lib/use-speaker-timeline-reporter.ts
//
// Client half of issue #1030. While a user is in a room, this hook watches
// the set of active speakers (LiveKit's speaking participants) and reports it
// to the server whenever it changes, building the per-show speaker timeline
// the transcript is later aligned to.
//
// Only signed-in participants are reported: their LiveKit identity is their
// DID, which is what the transcript is attributed to. Anonymous participants
// have no DID, so they are left out (their speech is simply not attributable
// to a DID, which the transcript records as an unknown speaker).

import { useEffect, useMemo } from 'react';
import { useSpeakingParticipants } from '@livekit/components-react';
import { postJson } from '@/lib/post-json';

/**
 * Report the current set of signed-in active speakers to the server whenever
 * it changes. Must be mounted inside the room context (it reads the ambient
 * room through {@link useSpeakingParticipants}) and only while a show is
 * live: the server ignores reports once the recording has ended.
 */
export function useSpeakerTimelineReporter(spaceId: string): void {
  const speakers = useSpeakingParticipants();

  // The signed-in (DID) identities currently on air, sorted so the same set
  // always yields the same key regardless of participant order.
  const didKey = useMemo(
    () =>
      speakers
        .map((p) => p.identity)
        .filter((id) => id.startsWith('did:'))
        .sort()
        .join('\u0000'),
    [speakers]
  );

  useEffect(() => {
    // Debounce so a flurry of speaker changes coalesces into one report once
    // the set has settled, rather than one request per flicker.
    const timer = window.setTimeout(() => {
      const speakers = didKey ? didKey.split('\u0000') : [];
      void postJson(`/api/spaces/${spaceId}/active-speakers`, { speakers }).catch(
        // Best-effort: a failed report (offline, show just ended, ...) must
        // never surface to the user.
        () => {}
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [didKey, spaceId]);
}
