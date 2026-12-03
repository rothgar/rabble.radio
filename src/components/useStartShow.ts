'use client';

// src/components/useStartShow.ts
//
// Shared "start a show" call: creates (or reopens, with a spaceId) an
// off-air show, hands the host token to the show page through
// sessionStorage exactly like CreateSpaceForm's "Start now", and navigates
// there. Used by StartShowButton.

import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useActiveRoomOptional } from '@/components/ActiveRoomProvider';
import { usePrefersReducedMotion } from '@/components/usePrefersReducedMotion';
import { SIGNAL_OUT_MS, type SignalMotion } from '@/components/ui/SignalMark';

interface StartResponse {
  space?: { id: string };
  startNow?: boolean;
  token?: string;
  wsUrl?: string;
  role?: string;
  roomName?: string;
  identity?: string;
  handle?: string;
  displayName?: string | null;
  avatarUrl?: string | null;
  error?: string;
  message?: string;
}

export interface UseStartShow {
  busy: boolean;
  error: string | null;
  /** The button's own one-shot arc (issue #424): `signal-out` from the moment of press. */
  anim: { motion: Extract<SignalMotion, 'out'>; key: number } | null;
  start: (spaceId?: string) => Promise<void>;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function useStartShow(): UseStartShow {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [anim, setAnim] = useState<UseStartShow['anim']>(null);
  const { signalEcho } = useActiveRoomOptional() ?? {};
  const reducedMotion = usePrefersReducedMotion();
  const pressedAt = useRef(0);

  const start = useCallback(
    async (spaceId?: string) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      // Play the button's own arc from the moment of press, not once the
      // request resolves — issue #424's whole point is that waiting for a
      // network round trip before any motion starts is indistinguishable
      // from the button doing nothing.
      if (!reducedMotion) {
        pressedAt.current = Date.now();
        setAnim((prev) => ({ motion: 'out', key: (prev?.key ?? 0) + 1 }));
      }
      try {
        const res = await fetch('/api/spaces', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(spaceId ? { startNow: true, spaceId } : { startNow: true }),
        });
        const body = (await res.json().catch(() => ({}))) as StartResponse;
        if (res.status === 401) {
          router.push('/login?next=%2Fme');
          return;
        }
        if (!res.ok || !body.space?.id) {
          setError(body.message || body.error || `Could not start a show (HTTP ${res.status}).`);
          return;
        }
        if (body.token && body.wsUrl && body.roomName && body.identity && body.handle) {
          window.sessionStorage.setItem(
            `rabble_join_${body.space.id}`,
            JSON.stringify({
              token: body.token,
              wsUrl: body.wsUrl,
              role: body.role ?? 'host',
              roomName: body.roomName,
              identity: body.identity,
              handle: body.handle,
              displayName: body.displayName ?? null,
              avatarUrl: body.avatarUrl ?? null,
            })
          );
        }
        // The show exists and the studio is opening — the header logo
        // echoes `signal-out` once (issue #352).
        signalEcho?.('out');
        // Navigation waits only for the arc's remaining time, capped at its
        // own duration — never longer than the motion itself, and not at
        // all under reduced motion, where no arc played to wait for
        // (issue #424).
        if (!reducedMotion) {
          const elapsed = Date.now() - pressedAt.current;
          const remaining = Math.max(0, SIGNAL_OUT_MS - elapsed);
          if (remaining > 0) await wait(remaining);
        }
        router.push(`/show/${encodeURIComponent(body.space.id)}`);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not start a show.');
      } finally {
        setBusy(false);
      }
    },
    [busy, reducedMotion, router, signalEcho]
  );

  return { busy, error, anim, start };
}
