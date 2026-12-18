'use client';

// src/components/CreateSpaceForm.tsx
//
// The "Start a show" composer, modelled on the Bluesky composer: a top bar
// with Cancel and the two actions (Schedule, Go live), the host's avatar
// beside the title field, a "who can join" pill, and a bottom row of icon
// buttons that open sheets for tags and co-hosts. Scheduling and
// restricting who can join need a paid plan (src/lib/paid-features.ts);
// without `paidFeatures` the sheets explain that instead.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { CaretDown, Tag, UsersThree, X } from '@phosphor-icons/react';
import type { PublicSpace } from '@/types';
import { isValidTag, MAX_TAGS_PER_SHOW, YOUTUBE_CATEGORIES } from '@/lib/tags';
import { formatLocalDateTime } from '@/lib/format';
import { AudiencePicker, type AudienceInvitee } from '@/components/AudiencePicker';
import { HandleInput } from '@/components/HandleInput';
import type { ActorSuggestion } from '@/lib/bluesky-typeahead';
import { audienceHasMode, audienceModes, SPACE_AUDIENCE } from '@/lib/audience';
import { useActiveRoomOptional } from '@/components/ActiveRoomProvider';
import { usePrefersReducedMotion } from '@/components/usePrefersReducedMotion';
import { Avatar, Button, SignalMark, type SignalMotion } from '@/components/ui';
import { SIGNAL_OUT_MS } from '@/components/ui/SignalMark';

/**
 * Co-host cap for the create form. Mirrors MAX_SHOW_COHOSTS in
 * src/lib/cohosts.ts; kept local (rather than imported) so the server-only
 * cohosts module — which pulls in Prisma — is never bundled into the client.
 */
const MAX_COHOSTS = 3;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
  /** Weekly show allowance: how many of the host's plan's
   * shows-per-week they've used, so they see it before starting or
   * scheduling one rather than finding out after pressing Go live.
   * Undefined or a null `limit` shows nothing (unlimited). */
  weeklyShowUsage?: WeeklyShowUsageView;
  /** The title a Start-now show gets when the host leaves the title blank
   * (`defaultShowTitle`), shown as that field's placeholder so
   * the host sees the name they'd get rather than a generic hint. */
  defaultTitle: string;
  /** The host's avatar image, if any (initials fallback otherwise). */
  hostAvatar?: string | null;
  /** The host's display name, for the avatar's initials fallback. */
  hostName?: string;
}

type SheetKind = 'audience' | 'tags' | 'cohosts' | 'schedule';

/**
 * The sheet chrome shared by the audience, tags, co-host and schedule
 * sheets: a scrim, a bottom sheet on phones, a centred dialog from `sm:`
 * up, Escape-to-close, and a focus stop on open.
 */
function Sheet({
  title,
  closeLabel,
  testId,
  onClose,
  children,
}: {
  title: string;
  closeLabel: string;
  testId: string;
  onClose: () => void;
  children: ReactNode;
}): ReactElement {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    panelRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- the scrim is the sheet's tap-outside-to-close surface */}
      <div
        className="absolute inset-0 bg-[var(--color-scrim)]"
        data-testid={`${testId}-scrim`}
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${testId}-title`}
        tabIndex={-1}
        className="relative z-10 flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-t-xl border border-[var(--color-border-strong)] bg-[var(--color-surface-raised)] shadow-lg outline-none sm:rounded-xl"
        data-testid={testId}
      >
        <div className="flex items-center justify-between gap-2 border-b border-[var(--color-divider)] px-4 py-2">
          <h2
            id={`${testId}-title`}
            className="text-title font-semibold text-[var(--color-text)]"
          >
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="flex min-h-touch min-w-touch items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-ink-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
            data-testid={`${testId}-close`}
          >
            <X size={18} weight="bold" aria-hidden="true" />
          </button>
        </div>
        <div className="flex flex-col gap-3 overflow-y-auto px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">{children}</div>
      </div>
    </div>,
    document.body
  );
}

export function CreateSpaceForm({
  paidFeatures = false,
  weeklyShowUsage,
  defaultTitle,
  hostAvatar = null,
  hostName = '',
}: CreateSpaceFormProps): ReactElement {
  const t = useTranslations('CreateSpaceForm');
  const ta = useTranslations('AudiencePicker');
  const router = useRouter();
  const searchParams = useSearchParams();
  const { signalEcho } = useActiveRoomOptional() ?? {};
  const reducedMotion = usePrefersReducedMotion();
  const pressedAt = useRef(0);
  const [submitAnim, setSubmitAnim] = useState<{ motion: Extract<SignalMotion, 'out'>; key: number } | null>(null);
  const [title, setTitle] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [audience, setAudience] = useState('public');
  const [invitees, setInvitees] = useState<AudienceInvitee[]>([]);
  // Co-hosts to invite with the new show, picked by handle.
  const [coHosts, setCoHosts] = useState<AudienceInvitee[]>([]);
  const [coHostInput, setCoHostInput] = useState('');
  // Pre-select a tag passed via ?tag= (e.g. from a station suggestion card).
  const [tags, setTags] = useState<string[]>(() => {
    const tag = searchParams.get('tag');
    return tag && isValidTag(tag) ? [tag] : [];
  });

  // Which sheet is open; null means all are closed.
  const [openSheet, setOpenSheet] = useState<SheetKind | null>(null);
  // Sheet drafts: edited inside the sheet, committed on Save.
  const [draftAudience, setDraftAudience] = useState('public');
  const [draftInvitees, setDraftInvitees] = useState<AudienceInvitee[]>([]);
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [draftCoHosts, setDraftCoHosts] = useState<AudienceInvitee[]>([]);
  const [scheduleInput, setScheduleInput] = useState('');

  const atWeeklyShowLimit =
    weeklyShowUsage !== undefined &&
    weeklyShowUsage.limit !== null &&
    weeklyShowUsage.used >= weeklyShowUsage.limit;

  const openAudienceSheet = useCallback(() => {
    setDraftAudience(audience);
    setDraftInvitees(invitees);
    setOpenSheet('audience');
  }, [audience, invitees]);

  const openTagsSheet = useCallback(() => {
    setDraftTags(tags);
    setOpenSheet('tags');
  }, [tags]);

  const openCoHostsSheet = useCallback(() => {
    setDraftCoHosts(coHosts);
    setOpenSheet('cohosts');
  }, [coHosts]);

  const openScheduleSheet = useCallback(() => {
    setScheduleInput((current) => (current ? current : computeDefaultSchedule()));
    setOpenSheet('schedule');
  }, []);

  const closeSheet = useCallback(() => setOpenSheet(null), []);

  const saveAudience = useCallback(() => {
    setAudience(draftAudience);
    setInvitees(draftInvitees);
    setOpenSheet(null);
  }, [draftAudience, draftInvitees]);

  const saveTags = useCallback(() => {
    setTags(draftTags);
    setOpenSheet(null);
  }, [draftTags]);

  const saveCoHosts = useCallback(() => {
    setCoHosts(draftCoHosts);
    setOpenSheet(null);
  }, [draftCoHosts]);

  const toggleDraftTag = useCallback((tag: string) => {
    setDraftTags((prev) => {
      if (prev.includes(tag)) return prev.filter((t) => t !== tag);
      if (prev.length >= MAX_TAGS_PER_SHOW) return prev;
      return [...prev, tag];
    });
  }, []);

  // Add a co-host picked from the typeahead. Capped at MAX_COHOSTS; a
  // repeat pick is a no-op.
  const addDraftCoHost = useCallback((suggestion: ActorSuggestion) => {
    setCoHostInput('');
    setDraftCoHosts((prev) => {
      if (prev.some((c) => c.did === suggestion.did)) return prev;
      if (prev.length >= MAX_COHOSTS) return prev;
      return [...prev, { did: suggestion.did, handle: suggestion.handle }];
    });
  }, []);

  const removeDraftCoHost = useCallback((did: string) => {
    setDraftCoHosts((prev) => prev.filter((c) => c.did !== did));
  }, []);

  const postSpace = useCallback(
    async (payload: {
      title?: string;
      startNow?: true;
      scheduledAt?: string;
      tags: string[];
      audience?: string;
      inviteDids?: Array<{ did: string; handle?: string | null }>;
      coHostDids?: Array<{ did: string; handle?: string | null }>;
    }) => {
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
        throw new Error(body.message || body.error || t('createFailed', { status: res.status }));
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
          window.sessionStorage.setItem(`rabble_join_${body.space.id}`, JSON.stringify(join));
        }
        // The show exists and the studio is opening — the header logo
        // echoes `signal-out` once. A scheduled show doesn't open a
        // studio, so it doesn't echo.
        signalEcho?.('out');
        // Navigation waits only for the button's arc's remaining time,
        // capped at its own duration — not at all under reduced motion,
        // where no arc played to wait for.
        if (!reducedMotion) {
          const elapsed = Date.now() - pressedAt.current;
          const remaining = Math.max(0, SIGNAL_OUT_MS - elapsed);
          if (remaining > 0) await wait(remaining);
        }
        router.push(`/show/${body.space.id}`);
      } else {
        router.push('/stations');
      }
    },
    [reducedMotion, router, signalEcho, t]
  );

  const onSubmit = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (submitting) return;
      setSubmitting(true);
      setError(null);
      // Play the submit button's own arc from the moment of press.
      if (!reducedMotion) {
        pressedAt.current = Date.now();
        setSubmitAnim((prev) => ({ motion: 'out', key: (prev?.key ?? 0) + 1 }));
      }
      try {
        const trimmedTitle = title.trim();
        const payload: {
          title?: string;
          startNow: true;
          audience: string;
          tags: string[];
          inviteDids?: Array<{ did: string; handle?: string | null }>;
          coHostDids?: Array<{ did: string; handle?: string | null }>;
        } = {
          startNow: true,
          audience,
          tags,
        };
        if (trimmedTitle) {
          payload.title = trimmedTitle;
        }
        // A restricted audience is only meaningful for a show starting
        // right now; always sent, even "public", because an untitled
        // start reuses the host's default show, which keeps whatever
        // audience it had unless told otherwise.
        if (audienceHasMode(audience, SPACE_AUDIENCE.INVITED)) {
          payload.inviteDids = invitees.map((i) => ({ did: i.did, handle: i.handle }));
        }
        if (coHosts.length > 0) {
          payload.coHostDids = coHosts.map((c) => ({ did: c.did, handle: c.handle }));
        }
        await postSpace(payload);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('unexpectedError'));
      } finally {
        setSubmitting(false);
      }
    },
    [audience, coHosts, invitees, postSpace, reducedMotion, submitting, tags, t, title]
  );

  const confirmSchedule = useCallback(async () => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setError(t('titleRequiredScheduled'));
      setOpenSheet(null);
      return;
    }
    const trimmed = scheduleInput.trim();
    if (!trimmed) {
      setError(t('scheduleDateRequired'));
      // Close the sheet so the error, rendered on the form behind it, is
      // visible instead of hidden under the scrim.
      setOpenSheet(null);
      return;
    }
    // `<input type="datetime-local">` returns a local-time string like
    // "2025-01-31T19:00" with no timezone. Convert to an ISO string so the
    // server interprets the schedule in the user's wall clock.
    const parsed = new Date(trimmed);
    if (Number.isNaN(parsed.getTime())) {
      setError(t('scheduleDateInvalid'));
      setOpenSheet(null);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const payload: {
        title: string;
        scheduledAt: string;
        tags: string[];
        coHostDids?: Array<{ did: string; handle?: string | null }>;
      } = {
        title: trimmedTitle,
        scheduledAt: parsed.toISOString(),
        tags,
      };
      if (coHosts.length > 0) {
        payload.coHostDids = coHosts.map((c) => ({ did: c.did, handle: c.handle }));
      }
      await postSpace(payload);
      setOpenSheet(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('unexpectedError'));
    } finally {
      setSubmitting(false);
    }
  }, [coHosts, postSpace, scheduleInput, tags, t, title]);

  const submitLabel = submitting ? t('creating') : t('goLive');

  // The pill's label: "Anyone can join" for a public show, otherwise the
  // picked audience options joined by commas.
  const audiencePillLabel =
    audience === SPACE_AUDIENCE.PUBLIC
      ? ta('everyoneHint')
      : audienceModes(audience)
          .map((mode) =>
            mode === SPACE_AUDIENCE.FOLLOWERS
              ? ta('followers')
              : mode === SPACE_AUDIENCE.FOLLOWING
                ? ta('following')
                : ta('invited')
          )
          .join(', ');

  // While a sheet is open its icon badge tracks the draft being edited;
  // otherwise it shows the committed selection.
  const tagsCount = openSheet === 'tags' ? draftTags.length : tags.length;
  const coHostsCount = openSheet === 'cohosts' ? draftCoHosts.length : coHosts.length;

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-2">
        <Button variant="ghost" size="sm" href="/stations" data-testid="cancel-link">
          {t('cancel')}
        </Button>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={openScheduleSheet}
            disabled={submitting}
            data-testid="schedule-button"
          >
            {t('schedule')}
          </Button>
          <Button type="submit" disabled={submitting} data-testid="submit-button">
            {submitAnim ? (
              <SignalMark size={16} motion={submitAnim.motion} playKey={submitAnim.key} />
            ) : null}
            {submitLabel}
          </Button>
        </div>
      </div>

      {atWeeklyShowLimit ? (
        <p
          role="alert"
          className="text-xs text-[var(--color-text-secondary)]"
          data-testid="weekly-show-usage"
        >
          {t('weeklyShowLimitMessage', { limit: weeklyShowUsage?.limit ?? 0 })}
          {weeklyShowUsage?.resetsAt
            ? ` ${t('weeklyShowLimitNextSlot', { when: formatLocalDateTime(weeklyShowUsage.resetsAt) })}`
            : ''}
        </p>
      ) : null}

      <div className="flex items-center gap-3">
        <Avatar
          size={44}
          name={hostName}
          url={hostAvatar}
          ring="none"
          tone="surface"
          className="shrink-0"
          data-testid="host-avatar"
        />
        <input
          id="title"
          name="title"
          type="text"
          maxLength={200}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={defaultTitle}
          aria-label={t('titleLabel')}
          className="min-w-0 flex-1 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)] placeholder-[var(--color-text-tertiary)] focus:border-[var(--color-accent-2)] focus:outline-none"
          data-testid="title-input"
        />
      </div>

      <Button
        variant="secondary"
        size="sm"
        fullWidth
        type="button"
        onClick={openAudienceSheet}
        aria-haspopup="dialog"
        data-testid="audience-pill"
      >
        <span className="flex w-full items-center justify-between gap-2">
          <span className="truncate">{audiencePillLabel}</span>
          <CaretDown size={16} weight="bold" aria-hidden="true" className="shrink-0" />
        </span>
      </Button>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={openTagsSheet}
          aria-label={t('tagsLabel')}
          className="relative flex min-h-touch min-w-touch items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-ink-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          data-testid="tags-button"
        >
          <Tag size={22} weight="bold" aria-hidden="true" />
          {tagsCount > 0 ? (
            <span
              className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--color-accent)] px-1 text-caption font-semibold text-white"
              data-testid="tags-count"
            >
              {tagsCount}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          onClick={openCoHostsSheet}
          aria-label={t('coHostsLabel')}
          className="relative flex min-h-touch min-w-touch items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-ink-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          data-testid="cohosts-button"
        >
          <UsersThree size={22} weight="bold" aria-hidden="true" />
          {coHostsCount > 0 ? (
            <span
              className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--color-accent)] px-1 text-caption font-semibold text-white"
              data-testid="cohosts-count"
            >
              {coHostsCount}
            </span>
          ) : null}
        </button>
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

      {openSheet === 'audience' ? (
        <Sheet
          title={ta('whoCanJoin')}
          closeLabel={t('close')}
          testId="audience-sheet"
          onClose={closeSheet}
        >
          <AudiencePicker
            audience={draftAudience}
            onAudienceChange={setDraftAudience}
            invitees={draftInvitees}
            onInviteesChange={setDraftInvitees}
            locked={!paidFeatures}
            showHeader={false}
          />
          <Button type="button" onClick={saveAudience} data-testid="audience-save" fullWidth>
            {t('save')}
          </Button>
        </Sheet>
      ) : null}

      {openSheet === 'tags' ? (
        <Sheet
          title={t('tagsLabel')}
          closeLabel={t('close')}
          testId="tags-sheet"
          onClose={closeSheet}
        >
          <div
            className="flex flex-wrap gap-2"
            role="group"
            aria-label={t('tagsAriaLabel')}
            data-testid="tag-picker"
          >
            {YOUTUBE_CATEGORIES.map((tag) => {
              const selected = draftTags.includes(tag);
              const disabled = !selected && draftTags.length >= MAX_TAGS_PER_SHOW;
              return (
                <button
                  key={tag}
                  type="button"
                  aria-pressed={selected}
                  disabled={disabled}
                  onClick={() => toggleDraftTag(tag)}
                  className={
                    'min-h-touch rounded-full border px-3 py-1.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] ' +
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
          <Button type="button" onClick={saveTags} data-testid="tags-save" fullWidth>
            {t('save')}
          </Button>
        </Sheet>
      ) : null}

      {openSheet === 'cohosts' ? (
        <Sheet
          title={t('coHostsLabel')}
          closeLabel={t('close')}
          testId="cohosts-sheet"
          onClose={closeSheet}
        >
          {paidFeatures ? (
            <>
              <HandleInput
                id="cohost-invite-input"
                testId="cohost-handle-input"
                value={coHostInput}
                onChange={setCoHostInput}
                onPick={addDraftCoHost}
                required={false}
                placeholder={t('coHostSearchPlaceholder')}
              />
              {draftCoHosts.length > 0 ? (
                <ul className="flex flex-wrap gap-2" data-testid="cohost-list">
                  {draftCoHosts.map((c) => (
                    <li
                      key={c.did}
                      className="flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] py-1 pl-3 pr-1 text-xs text-[var(--color-text)]"
                      data-testid="cohost-chip"
                    >
                      <span>{c.handle ? `@${c.handle}` : c.did}</span>
                      <button
                        type="button"
                        onClick={() => removeDraftCoHost(c.did)}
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
              <Button type="button" onClick={saveCoHosts} data-testid="cohosts-save" fullWidth>
                {t('save')}
              </Button>
            </>
          ) : (
            <p
              role="status"
              className="text-xs text-[var(--color-text-secondary)]"
              data-testid="cohost-locked-note"
            >
              {t('coHostLockedMessage')}{' '}
              <Link href="/plans" className="underline" data-testid="cohost-locked-note-plans">
                {t('seePlans')}
              </Link>
            </p>
          )}
        </Sheet>
      ) : null}

      {openSheet === 'schedule' ? (
        <Sheet
          title={t('schedule')}
          closeLabel={t('close')}
          testId="schedule-sheet"
          onClose={closeSheet}
        >
          {paidFeatures ? (
            <>
              <input
                id="scheduleInput"
                type="datetime-local"
                step={900}
                value={scheduleInput}
                onChange={(e) => setScheduleInput(e.target.value)}
                aria-label={t('scheduleWhen')}
                className="w-full rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] px-3 py-2 text-sm text-[var(--color-text)] focus:border-[var(--color-accent-2)] focus:outline-none"
                data-testid="schedule-input"
              />
              <Button
                type="button"
                onClick={confirmSchedule}
                disabled={submitting}
                data-testid="schedule-confirm"
                fullWidth
              >
                {t('schedule')}
              </Button>
            </>
          ) : (
            <p
              role="status"
              className="text-xs text-[var(--color-text-secondary)]"
              data-testid="schedule-locked-note"
            >
              {t('scheduleLockedMessage')}{' '}
              <Link href="/plans" className="underline" data-testid="schedule-locked-note-plans">
                {t('seePlans')}
              </Link>
            </p>
          )}
        </Sheet>
      ) : null}
    </form>
  );
}

export default CreateSpaceForm;
