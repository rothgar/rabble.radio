'use client';

// src/components/CreateSpaceForm.tsx
//
// The "Start a show" form: every Start a show button opens it. Title
// (optional when starting now: the server names the show after the host),
// up to three topics, when (now, or scheduled), and who can join. POSTs
// JSON to /api/spaces and, on success, either opens the studio (start now)
// or goes back to the stations list (scheduled).
//
// Scheduling and restricting who can join need a paid plan
// (src/lib/paid-features.ts). Without `paidFeatures` both stay on screen,
// tagged "Paid"; picking one explains that instead of selecting it. The
// API refuses them on its own either way.

import {
  useCallback,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import type { PublicSpace } from '@/types';
import { isValidTag, MAX_TAGS_PER_SHOW, YOUTUBE_CATEGORIES } from '@/lib/tags';
import { formatLocalDateTime } from '@/lib/format';
import { AudiencePicker, type AudienceInvitee } from '@/components/AudiencePicker';
import { HandleInput } from '@/components/HandleInput';
import type { ActorSuggestion } from '@/lib/bluesky-typeahead';
import { audienceHasMode, SPACE_AUDIENCE } from '@/lib/audience';
import { PaidTag } from '@/components/PaidTag';
import { useActiveRoomOptional } from '@/components/ActiveRoomProvider';
import { usePrefersReducedMotion } from '@/components/usePrefersReducedMotion';
import { SIGNAL_OUT_MS, SignalMark, type SignalMotion } from '@/components/ui/SignalMark';

/**
 * Co-host cap for the create form (issue #682). Mirrors MAX_SHOW_COHOSTS in
 * src/lib/cohosts.ts; kept local (rather than imported) so the server-only
 * cohosts module — which pulls in Prisma — is never bundled into the client.
 */
const MAX_COHOSTS = 3;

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

export interface WeeklyShowUsageView {
  /** The host's plan allowance; null is unlimited. */
  limit: number | null;
  /** Shows aired in the last 7 days. */
  used: number;
  /** ISO timestamp when the oldest counted show leaves the window. */
  resetsAt: string | null;
}

export interface CreateSpaceFormProps {
  /** The host has a paid plan: scheduling and restricted audiences unlock. */
  paidFeatures?: boolean;
  /** Weekly show allowance (issue #479): how many of the host's plan's
   * shows-per-week they've used, so they see it before starting or
   * scheduling one rather than finding out after pressing Go live.
   * Undefined or a null `limit` shows nothing (unlimited). */
  weeklyShowUsage?: WeeklyShowUsageView;
  /** The title a Start-now show gets when the host leaves the title blank
   * (`defaultShowTitle`), shown as that field's placeholder (issue #674) so
   * the host sees the name they'd get rather than a generic hint. */
  defaultTitle: string;
}

export function CreateSpaceForm({
  paidFeatures = false,
  weeklyShowUsage,
  defaultTitle,
}: CreateSpaceFormProps): ReactElement {
  const t = useTranslations('CreateSpaceForm');
  const router = useRouter();
  const searchParams = useSearchParams();
  const { signalEcho } = useActiveRoomOptional() ?? {};
  const reducedMotion = usePrefersReducedMotion();
  const pressedAt = useRef(0);
  const [submitAnim, setSubmitAnim] = useState<{ motion: Extract<SignalMotion, 'out'>; key: number } | null>(null);
  const [title, setTitle] = useState('');
  const [mode, setMode] = useState<Mode>('now');
  const [scheduleInput, setScheduleInput] = useState<string>(() =>
    computeDefaultSchedule()
  );
  const [scheduleLockedNote, setScheduleLockedNote] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audience, setAudience] = useState('public');
  const [invitees, setInvitees] = useState<AudienceInvitee[]>([]);
  // Co-hosts to invite with the new show (issue #682), picked by handle.
  const [coHosts, setCoHosts] = useState<AudienceInvitee[]>([]);
  const [coHostInput, setCoHostInput] = useState('');
  // Pre-select a tag passed via ?tag= (e.g. from a station suggestion card).
  const [tags, setTags] = useState<string[]>(() => {
    const tag = searchParams.get('tag');
    return tag && isValidTag(tag) ? [tag] : [];
  });

  const MODE_OPTIONS: Array<{ value: Mode; label: string; hint: string }> = [
    { value: 'now', label: t('startNow'), hint: t('modeNowHint') },
    { value: 'schedule', label: t('scheduleLater'), hint: t('modeScheduleHint') },
  ];

  const atWeeklyShowLimit =
    weeklyShowUsage !== undefined &&
    weeklyShowUsage.limit !== null &&
    weeklyShowUsage.used >= weeklyShowUsage.limit;
  const weeklyShowsLeft =
    weeklyShowUsage && weeklyShowUsage.limit !== null
      ? Math.max(0, weeklyShowUsage.limit - weeklyShowUsage.used)
      : null;

  const chooseMode = useCallback(
    (next: Mode) => {
      if (next === 'schedule' && !paidFeatures) {
        setScheduleLockedNote(true);
        return;
      }
      setScheduleLockedNote(false);
      setMode(next);
      if (next === 'schedule') {
        setScheduleInput((current) =>
          current && current.length > 0 ? current : computeDefaultSchedule()
        );
      }
    },
    [paidFeatures]
  );

  const toggleTag = useCallback((tag: string) => {
    setTags((prev) => {
      if (prev.includes(tag)) return prev.filter((t) => t !== tag);
      if (prev.length >= MAX_TAGS_PER_SHOW) return prev;
      return [...prev, tag];
    });
  }, []);

  // Add a co-host picked from the typeahead (issue #682). Capped at
  // MAX_COHOSTS; a repeat pick is a no-op.
  const addCoHost = useCallback((suggestion: ActorSuggestion) => {
    setCoHostInput('');
    setCoHosts((prev) => {
      if (prev.some((c) => c.did === suggestion.did)) return prev;
      if (prev.length >= MAX_COHOSTS) return prev;
      return [...prev, { did: suggestion.did, handle: suggestion.handle }];
    });
  }, []);

  const removeCoHost = useCallback((did: string) => {
    setCoHosts((prev) => prev.filter((c) => c.did !== did));
  }, []);

  const onSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (submitting) return;
      const trimmedTitle = title.trim();
      if (!trimmedTitle && mode === 'schedule') {
        setError(t('titleRequiredScheduled'));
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
        const payload: {
          title?: string;
          startNow?: true;
          scheduledAt?: string;
          tags: string[];
          audience?: string;
          inviteDids?: Array<{ did: string; handle?: string | null }>;
          coHostDids?: Array<{ did: string; handle?: string | null }>;
        } = { tags };
        if (trimmedTitle) {
          payload.title = trimmedTitle;
        }
        if (mode === 'now') {
          payload.startNow = true;
          // A restricted audience (issue #331) can only apply to a show
          // starting right now: scheduling one is rejected server-side, so
          // the picker is hidden while scheduling below. Always sent, even
          // "public": an untitled start reuses the host's default show,
          // which keeps whatever audience it had unless told otherwise.
          payload.audience = audience;
          if (audienceHasMode(audience, SPACE_AUDIENCE.INVITED)) {
            payload.inviteDids = invitees.map((i) => ({ did: i.did, handle: i.handle }));
          }
        } else {
          const trimmedSchedule = scheduleInput.trim();
          if (!trimmedSchedule) {
            setError(t('scheduleDateRequired'));
            setSubmitting(false);
            return;
          }
          // `<input type="datetime-local">` returns a local-time string
          // like "2025-01-31T19:00" with no timezone. Convert to an ISO
          // string so the server interprets the schedule in the user's
          // wall clock.
          const parsed = new Date(trimmedSchedule);
          if (Number.isNaN(parsed.getTime())) {
            setError(t('scheduleDateInvalid'));
            setSubmitting(false);
            return;
          }
          payload.scheduledAt = parsed.toISOString();
        }
        // Co-hosts are independent of the start/schedule mode (issue #682).
        if (coHosts.length > 0) {
          payload.coHostDids = coHosts.map((c) => ({ did: c.did, handle: c.handle }));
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
              t('createFailed', { status: res.status })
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
          err instanceof Error ? err.message : t('unexpectedError')
        );
      } finally {
        setSubmitting(false);
      }
    },
    [audience, coHosts, invitees, mode, reducedMotion, router, scheduleInput, signalEcho, submitting, t, tags, title]
  );

  const submitLabel = submitting
    ? t('creating')
    : mode === 'now'
      ? t('startNow')
      : t('schedule');

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      {weeklyShowsLeft !== null ? (
        <p
          role={atWeeklyShowLimit ? 'alert' : 'status'}
          className="text-xs text-[var(--color-text-secondary)]"
          data-testid="weekly-show-usage"
        >
          {atWeeklyShowLimit
            ? `${t('weeklyShowLimitMessage', { limit: weeklyShowUsage?.limit ?? 0 })}${
                weeklyShowUsage?.resetsAt
                  ? ` ${t('weeklyShowLimitNextSlot', { when: formatLocalDateTime(weeklyShowUsage.resetsAt) })}`
                  : ''
              }`
            : t('weeklyShowsLeft', { count: weeklyShowsLeft ?? 0 })}
        </p>
      ) : null}
      <div className="flex flex-col gap-1">
        <label htmlFor="title" className="text-sm font-medium text-[var(--color-text)]">
          {t('titleLabel')}{' '}
          {mode === 'now' ? <span className="text-[var(--color-text-tertiary)]">{t('optional')}</span> : null}
        </label>
        <input
          id="title"
          name="title"
          type="text"
          required={mode === 'schedule'}
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={mode === 'now' ? defaultTitle : t('titlePlaceholder')}
          className="rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent-2)] focus:outline-none"
          data-testid="title-input"
        />
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-[var(--color-text)]">
          {t('tagsLabel')} <span className="text-[var(--color-text-tertiary)]">{t('tagsLimit', { max: MAX_TAGS_PER_SHOW })}</span>
        </span>
        <div
          className="flex flex-wrap gap-2"
          data-testid="tag-picker"
          role="group"
          aria-label={t('tagsAriaLabel')}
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
          {t('tagsSelected', { count: tags.length, max: MAX_TAGS_PER_SHOW })}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium text-[var(--color-text)]">{t('whenLabel')}</span>
        <div className="flex flex-col gap-2" role="radiogroup" aria-label={t('whenLabel')} data-testid="mode-picker">
          {MODE_OPTIONS.map((opt) => {
            const selected = mode === opt.value;
            const optionLocked = opt.value === 'schedule' && !paidFeatures;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selected}
                aria-disabled={optionLocked || undefined}
                disabled={submitting}
                onClick={() => chooseMode(opt.value)}
                className={
                  'flex min-h-touch min-w-touch flex-col items-start rounded-md border px-3 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:opacity-40 ' +
                  (selected
                    ? 'border-[var(--color-accent)] bg-[var(--color-accent-muted)]'
                    : 'border-[var(--color-border)] bg-[var(--color-surface)] hover:bg-[var(--color-ink-muted)]')
                }
                data-testid={`mode-option-${opt.value}`}
              >
                <span className="flex items-center gap-2 text-sm font-medium text-[var(--color-text)]">
                  {opt.label}
                  {optionLocked ? <PaidTag /> : null}
                </span>
                <span className="text-xs text-[var(--color-text-tertiary)]">{opt.hint}</span>
              </button>
            );
          })}
        </div>
        {scheduleLockedNote ? (
          <p role="status" className="text-xs text-[var(--color-text-secondary)]" data-testid="schedule-locked-note">
            {t('scheduleLockedMessage')}{' '}
            <Link href="/plans" className="underline" data-testid="schedule-locked-note-plans">
              {t('seePlans')}
            </Link>
          </p>
        ) : null}
      </div>

      {mode === 'schedule' ? (
        <div className="flex flex-col gap-1">
          <label
            htmlFor="scheduleInput"
            className="text-sm font-medium text-[var(--color-text)]"
          >
            {t('scheduleLater')}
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
            {t('scheduleHint')}
          </p>
        </div>
      ) : null}

      {mode === 'now' ? (
        <AudiencePicker
          audience={audience}
          onAudienceChange={setAudience}
          invitees={invitees}
          onInviteesChange={setInvitees}
          disabled={submitting}
          locked={!paidFeatures}
        />
      ) : (
        <p className="text-xs text-[var(--color-text-tertiary)]">
          {t('scheduledAudienceNote')}
        </p>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-[var(--color-text)]">
            {t('coHostsLabel')}
          </span>
          {!paidFeatures ? <PaidTag /> : null}
        </div>
        <span className="text-xs text-[var(--color-text-tertiary)]">
          {t('coHostsHint', { max: MAX_COHOSTS })}
        </span>
        <HandleInput
          id="cohost-invite-input"
          testId="cohost-handle-input"
          value={coHostInput}
          onChange={setCoHostInput}
          onPick={addCoHost}
          disabled={submitting || !paidFeatures}
          required={false}
          placeholder={t('coHostSearchPlaceholder')}
        />
        {coHosts.length > 0 ? (
          <ul className="flex flex-wrap gap-2" data-testid="cohost-list">
            {coHosts.map((c) => (
              <li
                key={c.did}
                className="flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] py-1 pl-3 pr-1 text-xs text-[var(--color-text)]"
                data-testid="cohost-chip"
              >
                <span>{c.handle ? `@${c.handle}` : c.did}</span>
                <button
                  type="button"
                  onClick={() => removeCoHost(c.did)}
                  aria-label={t('removeCoHost', { name: c.handle ?? c.did })}
                  className="flex min-h-touch min-w-touch items-center justify-center rounded-full text-[var(--color-text-tertiary)] hover:text-[var(--color-text)]"
                  data-testid="cohost-remove"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-[var(--color-text-tertiary)]" data-testid="cohost-empty">
            {t('coHostNoneYet')}
          </p>
        )}
        {!paidFeatures ? (
          <p role="status" className="text-xs text-[var(--color-text-secondary)]" data-testid="cohost-locked-note">
            {t('coHostLockedMessage')}{' '}
            <Link href="/plans" className="underline" data-testid="cohost-locked-note-plans">
              {t('seePlans')}
            </Link>
          </p>
        ) : null}
      </div>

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
          className="inline-flex min-h-touch items-center rounded-md border border-[var(--color-border)] px-4 text-sm hover:bg-[var(--color-ink-muted)]"
        >
          {t('cancel')}
        </Link>
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex min-h-touch items-center gap-1.5 rounded-md bg-[var(--color-accent)] px-4 text-sm font-medium text-white pressable hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
          data-testid="submit-button"
        >
          {submitAnim ? <SignalMark size={16} motion={submitAnim.motion} playKey={submitAnim.key} /> : null}
          {submitLabel}
        </button>
      </div>
    </form>
  );
}

export default CreateSpaceForm;
