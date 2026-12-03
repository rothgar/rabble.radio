'use client';

// src/components/CreateSpaceForm.tsx
//
// Controlled form for creating a new audio space. POSTs JSON to /api/spaces
// and, on success, either navigates to the new space (start-now mode) or
// back to the spaces list (schedule mode). The primary action is "Start
// now"; a caret button beside it opens a dropdown exposing "Schedule for
// later".

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import type { PublicSpace } from '@/types';
import { isValidTag, MAX_TAGS_PER_SHOW, YOUTUBE_CATEGORIES } from '@/lib/tags';
import { AudiencePicker, type AudienceInvitee } from '@/components/AudiencePicker';
import { useActiveRoomOptional } from '@/components/ActiveRoomProvider';
import { usePrefersReducedMotion } from '@/components/usePrefersReducedMotion';
import { SIGNAL_OUT_MS, SignalMark, type SignalMotion } from '@/components/ui/SignalMark';

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type Mode = 'now' | 'schedule';

interface StartNowJoinPayload {
  token: string;
  wsUrl: string;
  role: string;
  roomName: string;
  identity: string;
  handle: string;
  displayName?: string | null;
  avatarUrl?: string | null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatLocal(date: Date): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}` +
    `T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
  );
}

/**
 * Returns the next 15-minute local-time boundary strictly after `reference`.
 * The seconds and milliseconds are zeroed before rounding so the result is
 * always exactly on a quarter-hour mark.
 */
function nextLocalQuarterHour(reference: Date): Date {
  const candidate = new Date(reference);
  candidate.setSeconds(0, 0);
  const minutes = candidate.getMinutes();
  const add = minutes % 15 === 0 ? 15 : 15 - (minutes % 15);
  candidate.setMinutes(minutes + add);
  return candidate;
}

/**
 * Default value for the schedule input: next 15-minute boundary, clamped to
 * 30 days from now. If the candidate exceeds the 30-day cap, fall back to
 * the cap rounded down to the nearest 15-minute boundary.
 */
function computeDefaultSchedule(now: Date = new Date()): string {
  const max = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  const candidate = nextLocalQuarterHour(now);
  let result = candidate;
  if (result.getTime() > max.getTime()) {
    const clamped = new Date(max);
    clamped.setSeconds(0, 0);
    const minutes = clamped.getMinutes();
    clamped.setMinutes(minutes - (minutes % 15));
    result = clamped;
  }
  return formatLocal(result);
}

export function CreateSpaceForm(): ReactElement {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { signalEcho } = useActiveRoomOptional() ?? {};
  const reducedMotion = usePrefersReducedMotion();
  const pressedAt = useRef(0);
  const [submitAnim, setSubmitAnim] = useState<{ motion: Extract<SignalMotion, 'out'>; key: number } | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [mode, setMode] = useState<Mode>('now');
  const [scheduleInput, setScheduleInput] = useState<string>(() =>
    computeDefaultSchedule()
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audience, setAudience] = useState('public');
  const [invitees, setInvitees] = useState<AudienceInvitee[]>([]);
  // Pre-select a tag passed via ?tag= (e.g. from a station suggestion card).
  const [tags, setTags] = useState<string[]>(() => {
    const tag = searchParams.get('tag');
    return tag && isValidTag(tag) ? [tag] : [];
  });

  const menuRef = useRef<HTMLDivElement | null>(null);

  // Close the dropdown on outside click or Escape. The handler only runs
  // while the menu is open; it is detached as soon as the menu closes.
  useEffect(() => {
    if (!menuOpen) return;
    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        menuRef.current &&
        target &&
        !menuRef.current.contains(target)
      ) {
        setMenuOpen(false);
      }
    };
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handleMouseDown);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      document.removeEventListener('keydown', handleKey);
    };
  }, [menuOpen]);

  const chooseSchedule = useCallback(() => {
    setMode('schedule');
    setScheduleInput((current) =>
      current && current.length > 0 ? current : computeDefaultSchedule()
    );
    setMenuOpen(false);
  }, []);

  const toggleTag = useCallback((tag: string) => {
    setTags((prev) => {
      if (prev.includes(tag)) return prev.filter((t) => t !== tag);
      if (prev.length >= MAX_TAGS_PER_SHOW) return prev;
      return [...prev, tag];
    });
  }, []);

  const onSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (submitting) return;
      const trimmedTitle = title.trim();
      if (!trimmedTitle) {
        setError('Title is required.');
        return;
      }
      setSubmitting(true);
      setError(null);
      // Play the submit button's own arc from the moment of press (issue
      // #424) — only in start-now mode, which is the only one that opens a
      // studio to echo.
      if (mode === 'now' && !reducedMotion) {
        pressedAt.current = Date.now();
        setSubmitAnim((prev) => ({ motion: 'out', key: (prev?.key ?? 0) + 1 }));
      }
      try {
        const trimmedDescription = description.trim();
        const payload: {
          title: string;
          description?: string;
          startNow?: true;
          scheduledAt?: string;
          tags: string[];
          audience?: string;
          inviteDids?: Array<{ did: string; handle?: string | null }>;
        } = { title: trimmedTitle, tags };
        if (trimmedDescription) {
          payload.description = trimmedDescription;
        }
        if (mode === 'now') {
          payload.startNow = true;
          // A restricted audience (issue #331) can only apply to a show
          // starting right now: scheduling one is rejected server-side, so
          // the picker is hidden (and audience left "public") while
          // scheduling below.
          if (audience !== 'public') {
            payload.audience = audience;
            if (audience === 'invited') {
              payload.inviteDids = invitees.map((i) => ({ did: i.did, handle: i.handle }));
            }
          }
        } else {
          const trimmedSchedule = scheduleInput.trim();
          if (!trimmedSchedule) {
            setError('Schedule date is required.');
            setSubmitting(false);
            return;
          }
          // `<input type="datetime-local">` returns a local-time string
          // like "2025-01-31T19:00" with no timezone. Convert to an ISO
          // string so the server interprets the schedule in the user's
          // wall clock.
          const parsed = new Date(trimmedSchedule);
          if (Number.isNaN(parsed.getTime())) {
            setError('Schedule date is not valid.');
            setSubmitting(false);
            return;
          }
          payload.scheduledAt = parsed.toISOString();
        }
        const res = await fetch('/api/spaces', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const body = (await res.json().catch(() => ({}))) as {
          space?: PublicSpace;
          startNow?: boolean;
          token?: string;
          wsUrl?: string;
          role?: string;
          roomName?: string;
          identity?: string;
          handle?: string;
          displayName?: string | null;
          avatarUrl?: string | null;
          message?: string;
          error?: string;
        };
        if (!res.ok || !body.space) {
          setError(
            body.message ||
              body.error ||
              `Failed to create space (HTTP ${res.status}).`
          );
          return;
        }
        if (
          body.startNow === true &&
          body.token &&
          body.wsUrl &&
          body.role &&
          body.roomName &&
          body.identity &&
          body.handle
        ) {
          const join: StartNowJoinPayload = {
            token: body.token,
            wsUrl: body.wsUrl,
            role: body.role,
            roomName: body.roomName,
            identity: body.identity,
            handle: body.handle,
            displayName: body.displayName ?? null,
            avatarUrl: body.avatarUrl ?? null,
          };
          if (typeof window !== 'undefined') {
            window.sessionStorage.setItem(
              `rabble_join_${body.space.id}`,
              JSON.stringify(join)
            );
          }
          // The show exists and the studio is opening — the header logo
          // echoes `signal-out` once (issue #352). A scheduled show (below)
          // doesn't open a studio, so it doesn't echo.
          signalEcho?.('out');
          // Navigation waits only for the button's arc's remaining time,
          // capped at its own duration — not at all under reduced motion,
          // where no arc played to wait for (issue #424).
          if (!reducedMotion) {
            const elapsed = Date.now() - pressedAt.current;
            const remaining = Math.max(0, SIGNAL_OUT_MS - elapsed);
            if (remaining > 0) await wait(remaining);
          }
          router.push(`/show/${body.space.id}`);
          return;
        }
        router.push('/stations');
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Unexpected error creating space.'
        );
      } finally {
        setSubmitting(false);
      }
    },
    [audience, description, invitees, mode, reducedMotion, router, scheduleInput, signalEcho, submitting, tags, title]
  );

  const submitLabel = submitting
    ? 'Creating…'
    : mode === 'now'
      ? 'Start now'
      : 'Schedule';

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <label htmlFor="title" className="text-sm font-medium text-[var(--color-text)]">
          Title
        </label>
        <input
          id="title"
          name="title"
          type="text"
          required
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="e.g. Weekly Builders Roundup"
          className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent-2)] focus:outline-none"
          data-testid="title-input"
        />
      </div>
      <div className="flex flex-col gap-1">
        <label
          htmlFor="description"
          className="text-sm font-medium text-[var(--color-text)]"
        >
          Description <span className="text-[var(--color-text-tertiary)]">(optional)</span>
        </label>
        <textarea
          id="description"
          name="description"
          rows={4}
          maxLength={2000}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="What is this show about?"
          className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent-2)] focus:outline-none"
          data-testid="description-input"
        />
      </div>
      {mode === 'schedule' ? (
        <div className="flex flex-col gap-1">
          <label
            htmlFor="scheduleInput"
            className="text-sm font-medium text-[var(--color-text)]"
          >
            Schedule for later
          </label>
          <input
            id="scheduleInput"
            name="scheduleInput"
            type="datetime-local"
            step={900}
            value={scheduleInput}
            onChange={(e) => setScheduleInput(e.target.value)}
            className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent-2)] focus:outline-none"
            data-testid="schedule-input"
          />
          <p className="text-xs text-[var(--color-text-tertiary)]">
            15-minute increments, up to 30 days in the future.
          </p>
        </div>
      ) : null}

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-[var(--color-text)]">
          Tags <span className="text-[var(--color-text-tertiary)]">(pick up to {MAX_TAGS_PER_SHOW})</span>
        </span>
        <div
          className="flex flex-wrap gap-2"
          data-testid="tag-picker"
          role="group"
          aria-label="Category tags"
        >
          {YOUTUBE_CATEGORIES.map((tag) => {
            const selected = tags.includes(tag);
            const disabled = !selected && tags.length >= MAX_TAGS_PER_SHOW;
            return (
              <button
                key={tag}
                type="button"
                aria-pressed={selected}
                disabled={disabled}
                onClick={() => toggleTag(tag)}
                className={
                  'rounded-full border px-3 py-1.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ' +
                  (selected
                    ? 'border-[var(--color-accent)] bg-[var(--color-accent)] text-white'
                    : 'border-[var(--color-border)] bg-[var(--color-surface)] text-[var(--color-text-secondary)] hover:bg-[var(--color-ink-muted)] ' +
                      (disabled ? 'opacity-40' : ''))
                }
                data-testid={`tag-option-${tag}`}
              >
                {tag}
              </button>
            );
          })}
        </div>
        <p className="text-xs text-[var(--color-text-tertiary)]" data-testid="tag-count">
          {tags.length}/{MAX_TAGS_PER_SHOW} selected
        </p>
      </div>

      {mode === 'now' ? (
        <AudiencePicker
          audience={audience}
          onAudienceChange={setAudience}
          invitees={invitees}
          onInviteesChange={setInvitees}
          disabled={submitting}
        />
      ) : (
        <p className="text-xs text-[var(--color-text-tertiary)]">
          A scheduled show is open to everyone; restricting who can join is only available
          when you start now.
        </p>
      )}

      {error ? (
        <p
          role="alert"
          className="rounded-md border border-[var(--color-error)] bg-[var(--color-error-muted)] px-3 py-2 text-sm text-[var(--color-error-text)]"
          data-testid="form-error"
        >
          {error}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Link
          href="/stations"
          className="rounded-md border border-[var(--color-border)] px-4 py-2 text-sm hover:bg-[var(--color-ink-muted)]"
        >
          Cancel
        </Link>
        <div className="relative inline-flex" ref={menuRef}>
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center gap-1.5 rounded-l-md bg-[var(--color-accent)] px-4 py-2 text-sm font-medium text-white pressable hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
            data-testid="submit-button"
          >
            {submitAnim ? <SignalMark size={16} motion={submitAnim.motion} playKey={submitAnim.key} /> : null}
            {submitLabel}
          </button>
          <button
            type="button"
            onClick={() => setMenuOpen((open) => !open)}
            disabled={submitting}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="More create options"
            className="rounded-r-md border-l border-[var(--color-accent)] bg-[var(--color-accent)] px-2 text-sm font-medium text-white hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
            data-testid="caret-button"
          >
            <span aria-hidden="true">▾</span>
          </button>
          {menuOpen ? (
            <div
              role="menu"
              className="absolute right-0 top-full z-10 mt-1 min-w-[12rem] max-w-[calc(100vw-1rem)] rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] py-1 text-sm shadow-lg"
              data-testid="schedule-menu"
            >
              <button
                type="button"
                role="menuitem"
                onClick={chooseSchedule}
                className="block w-full px-3 py-2 text-left text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]"
                data-testid="schedule-menu-item"
              >
                Schedule for later
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </form>
  );
}

export default CreateSpaceForm;
