'use client';

// src/lib/use-follow-toggle.ts
//
// The POST-and-flip-a-boolean logic behind every follow/notify toggle
// (FollowToggleButton and, for the avatar quick-toggle, HostAvatarButton):
// optimistic update, push-subscription registration once turned on, and a
// surfaced server error. Pulled out of FollowToggleButton so two different
// controls for the same follow (the button and the avatar) can share one
// implementation and report through the same `onChange`.

import { useCallback, useState } from 'react';
import { postJson } from '@/lib/post-json';
import { ensurePushSubscription, type PushStatus } from '@/lib/push-client';

export interface UseFollowToggleOptions {
  /** Full URL to POST `{ on }` to; the response carries the new state under `responseKey`. */
  endpoint: string;
  responseKey: string;
  initial: boolean;
  /** Prefix for the error shown when the server gives no message. */
  errorFallback: string;
  onChange?: (active: boolean) => void;
}

export interface UseFollowToggleResult {
  active: boolean;
  busy: boolean;
  error: string | null;
  push: PushStatus | null;
  toggle: () => Promise<void>;
}

export function useFollowToggle({
  endpoint,
  responseKey,
  initial,
  errorFallback,
  onChange,
}: UseFollowToggleOptions): UseFollowToggleResult {
  const [active, setActive] = useState(initial);
  const [prevInitial, setPrevInitial] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [push, setPush] = useState<PushStatus | null>(null);

  // Lets a sibling control (the avatar quick-toggle alongside the full
  // button) push its own successful change down into this one: adjust state
  // during render rather than in an effect (react.dev/learn/you-might-not-need-an-effect).
  if (initial !== prevInitial) {
    setPrevInitial(initial);
    setActive(initial);
  }

  const toggle = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const next = !active;
    try {
      const body = await postJson<Record<string, unknown>>(endpoint, { on: next }, errorFallback);
      const value = Boolean(body[responseKey]);
      setActive(value);
      onChange?.(value);
      if (value) {
        // Register this browser for push so the alert arrives with the site closed.
        setPush(await ensurePushSubscription(true));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `${errorFallback}.`);
    } finally {
      setBusy(false);
    }
  }, [active, busy, endpoint, errorFallback, onChange, responseKey]);

  return { active, busy, error, push, toggle };
}
