'use client';

// src/components/HostedShowCard.tsx
//
// One station the signed-in user hosts, with its lifetime numbers and the
// recordings it produced. Each finished recording has a publish toggle
// that adds it to (or removes it from) the host's podcast feed.

import { useCallback, useState, type ReactElement } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button, Card } from '@/components/ui';
import { PaidTag } from '@/components/PaidTag';
import { HandleInput } from '@/components/HandleInput';
import { StartShowButton } from '@/components/StartShowButton';
import { formatLocalDateTime, formatSize } from '@/lib/format';
import { PLAN_DISPLAY_NAMES } from '@/lib/plans';
import { isRestrictedAudience, SPACE_AUDIENCE } from '@/lib/audience';
import type { ActorSuggestion } from '@/lib/bluesky-typeahead';
import type { PublicSpace } from '@/types';

export interface HostedRecording {
  id: string;
  status: 'starting' | 'available' | 'failed' | 'expired';
  startedAt: string;
  endedAt: string | null;
  sizeBytes: number | null;
  published: boolean;
  publishedAt: string | null;
}

export interface HostedShowCardProps {
  space: PublicSpace;
  recordings: HostedRecording[];
  /** Whether this host's plan records shows into replays (src/lib/plans.ts). */
  canRecord?: boolean;
  /** Whether this host's plan can publish recordings to a podcast feed. */
  hasPodcastFeed?: boolean;
  /** True when the viewer is this show's owner (vs. a co-host), which decides
   *  whether the co-host manager offers invite/remove or just leave (#682). */
  isOwner?: boolean;
  /** The show's co-host roster, fetched server-side by the caller (#682). */
  coHosts?: CoHostView[];
}

export function formatHosted(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`;
}

function statusLabel(space: PublicSpace, t: (key: string) => string): { label: string; className: string } {
  if (space.isLive || space.status === 'live') {
    return { label: t('onAir'), className: 'bg-[var(--color-live-muted)] text-[var(--color-live-text)]' };
  }
  switch (space.status) {
    case 'scheduled':
      return { label: t('scheduled'), className: 'bg-[var(--color-accent-muted)] text-[var(--color-accent-2-700)]' };
    case 'active':
      return { label: t('offAir'), className: 'bg-[var(--color-success-muted)] text-[var(--color-success-text)]' };
    case 'expired':
    case 'ended':
      return { label: t('ended'), className: 'bg-[var(--color-surface-raised)] text-[var(--color-text-secondary)]' };
    default:
      return { label: space.status, className: 'bg-[var(--color-surface-raised)] text-[var(--color-text-secondary)]' };
  }
}

function RecordingRow({
  recording: initial,
  hasPodcastFeed,
  restricted,
  onDeleted,
  canManage,
}: {
  recording: HostedRecording;
  hasPodcastFeed: boolean;
  /** The show restricts who can join (issue #331): its recordings can never
   *  be published, and an episode published before it turned restricted is
   *  no longer in any feed (issue #679). */
  restricted: boolean;
  onDeleted: () => void;
  /** Whether the viewer may publish/unpublish and delete recordings (the
   *  show's owner). Co-hosts (issue #682) see the recording but not these
   *  owner-only actions. */
  canManage: boolean;
}): ReactElement {
  const t = useTranslations('HostedShowCard');
  const locale = useLocale();
  const [recording, setRecording] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/recordings/${encodeURIComponent(recording.id)}/publish`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ published: !recording.published }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        recording?: HostedRecording;
        error?: string;
        message?: string;
      };
      if (!res.ok || !body.recording) {
        setError(body.message || body.error || `HTTP ${res.status}`);
        return;
      }
      setRecording(body.recording);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('updateFailed'));
    } finally {
      setBusy(false);
    }
  }, [busy, recording.id, recording.published, t]);

  const remove = useCallback(async () => {
    if (busy) return;
    if (!window.confirm(t('deleteRecordingConfirm'))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/recordings/${encodeURIComponent(recording.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        onDeleted();
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      setError(body.message || body.error || `HTTP ${res.status}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('deleteRecordingFailed'));
    } finally {
      setBusy(false);
    }
  }, [busy, recording.id, onDeleted, t]);

  const playable = recording.status === 'available';
  // Publishing (not unpublishing) needs Pro: a lapsed Pro host can still take
  // an already-published episode down, just not add a new one (issue #481).
  // A restricted show's recording can never be published either (issue
  // #679): same locked shape, a different reason.
  const publishLocked = !recording.published && (restricted || !hasPodcastFeed);
  // Published before the show turned restricted: still "published", but the
  // feed queries now filter to public shows, so it's in no feed (issue #679).
  const noLongerInFeed = restricted && recording.published;
  const meta = [formatLocalDateTime(recording.startedAt, locale), formatSize(recording.sizeBytes)]
    .filter(Boolean)
    .join(' · ');

  return (
    <li
      className="flex flex-col gap-2 rounded-sm border border-[var(--color-border)] bg-[var(--color-bg)] p-3 sm:flex-row sm:items-center sm:justify-between"
      data-testid={`recording-${recording.id}`}
      data-published={recording.published ? 'true' : 'false'}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate text-body text-[var(--color-text)]">{meta || t('recordingFallback')}</span>
        <span className="text-caption text-[var(--color-text-tertiary)]">
          {recording.status === 'available'
            ? recording.published
              ? noLongerInFeed
                ? t('restrictedNotInFeed')
                : recording.publishedAt
                  ? t('publishedToFeedAt', { date: formatLocalDateTime(recording.publishedAt, locale) })
                  : t('publishedToFeed')
              : t('notPublished')
            : recording.status === 'starting'
              ? t('processing')
              : recording.status === 'failed'
                ? t('recordingFailed')
                : t('expired')}
        </span>
        {error ? (
          <span role="alert" className="text-caption text-[var(--color-live-text)]" data-testid="recording-error">
            {error}
          </span>
        ) : null}
        {publishLocked ? (
          <p className="text-caption text-[var(--color-text-secondary)]" data-testid="recording-publish-locked-note">
            {restricted ? t('restrictedPublishLockedMessage') : t('publishLockedMessage', { plan: PLAN_DISPLAY_NAMES.pro })}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap shrink-0 items-center gap-2">
        {playable ? (
          <Button
            href={`/api/recordings/${encodeURIComponent(recording.id)}/audio`}
            variant="ghost"
            size="sm"
            data-testid="recording-download"
          >
            {t('download')}
          </Button>
        ) : null}
        {publishLocked && !restricted ? <PaidTag /> : null}
        {canManage ? (
          <Button
            type="button"
            variant={recording.published ? 'secondary' : 'primary'}
            size="sm"
            disabled={!playable || busy || publishLocked}
            onClick={() => {
              void toggle();
            }}
            aria-pressed={recording.published}
            data-testid="recording-publish-toggle"
          >
            {busy ? t('working') : recording.published ? t('unpublish') : t('publishEpisode')}
          </Button>
        ) : null}
        {canManage ? (
          <Button
            type="button"
            variant="danger"
            size="sm"
            disabled={busy}
            onClick={() => {
              void remove();
            }}
            data-testid="recording-delete"
          >
            {t('deleteRecording')}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

/** A URL with a copy button; this is what hosts share. */
function ShareLine({
  url,
  testId = 'hosted-show-share',
  urlTestId = 'hosted-show-share-url',
  copyTestId = 'hosted-show-copy',
}: {
  url: string;
  testId?: string;
  urlTestId?: string;
  copyTestId?: string;
}): ReactElement {
  const t = useTranslations('HostedShowCard');
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the URL is selectable text right there.
    }
  }, [url]);
  return (
    <div
      className="flex items-center gap-2 rounded-sm border border-[var(--color-border)] bg-[var(--color-bg)] px-3 py-2"
      data-testid={testId}
    >
      <a
        href={url}
        className="min-w-0 flex-1 truncate text-caption text-[var(--color-accent-2-700)] hover:underline"
        data-testid={urlTestId}
      >
        {url}
      </a>
      <Button type="button" variant="ghost" size="sm" onClick={() => void copy()} data-testid={copyTestId}>
        {copied ? t('copied') : t('copyLink')}
      </Button>
    </div>
  );
}

/** Toggle to turn a show's own podcast feed, scoped to just its episodes, on or off. */
function PodcastFeedToggle({ spaceId, enabled: initialEnabled, feedUrl: initialFeedUrl, restricted }: {
  spaceId: string;
  enabled: boolean;
  feedUrl: string | null;
  /** The show restricts who can join (issue #331): its own feed query now
   *  filters to public shows, so turning it on gets nothing into any feed,
   *  and an already-enabled feed from before the show turned restricted has
   *  nothing to share (issue #679). */
  restricted: boolean;
}): ReactElement {
  const t = useTranslations('HostedShowCard');
  const [enabled, setEnabled] = useState(initialEnabled);
  const [feedUrl, setFeedUrl] = useState(initialFeedUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ podcastFeedEnabled: !enabled }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        space?: { podcastFeedEnabled: boolean; podcastFeedUrl: string | null };
        error?: string;
        message?: string;
      };
      if (!res.ok || !body.space) {
        setError(body.message || body.error || `HTTP ${res.status}`);
        return;
      }
      setEnabled(body.space.podcastFeedEnabled);
      setFeedUrl(body.space.podcastFeedUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('feedUpdateFailed'));
    } finally {
      setBusy(false);
    }
  }, [busy, enabled, spaceId, t]);

  return (
    <div
      className="flex flex-col gap-2 rounded-sm border border-[var(--color-border)] bg-[var(--color-bg)] p-3"
      data-testid="hosted-show-podcast-feed"
      data-enabled={enabled ? 'true' : 'false'}
    >
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-label font-semibold text-[var(--color-text)]">{t('feedTitle')}</span>
          <span className="text-caption text-[var(--color-text-tertiary)]">
            {restricted ? t('feedRestrictedMessage') : enabled ? t('feedOn') : t('feedOff')}
          </span>
        </div>
        <Button
          type="button"
          variant={enabled ? 'secondary' : 'primary'}
          size="sm"
          disabled={busy || (restricted && !enabled)}
          onClick={() => {
            void toggle();
          }}
          aria-pressed={enabled}
          data-testid="hosted-show-podcast-feed-toggle"
        >
          {busy ? t('working') : enabled ? t('turnOff') : t('turnOn')}
        </Button>
      </div>
      {error ? (
        <span role="alert" className="text-caption text-[var(--color-live-text)]" data-testid="hosted-show-podcast-feed-error">
          {error}
        </span>
      ) : null}
      {enabled && feedUrl && !restricted ? (
        <ShareLine
          url={feedUrl}
          testId="hosted-show-podcast-feed-share"
          urlTestId="hosted-show-podcast-feed-url"
          copyTestId="hosted-show-podcast-feed-copy"
        />
      ) : null}
    </div>
  );
}

/** Deletes the whole show (its recordings too); reloads the page on success
 *  since the card itself, and the list it belongs to, live in the server
 *  component above it. */
function DeleteShowButton({ spaceId }: { spaceId: string }): ReactElement {
  const t = useTranslations('HostedShowCard');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = useCallback(async () => {
    if (busy) return;
    if (!window.confirm(t('deleteShowConfirm'))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}`, { method: 'DELETE' });
      if (res.ok) {
        window.location.reload();
        return;
      }
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      setError(body.message || body.error || `HTTP ${res.status}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('deleteShowFailed'));
    } finally {
      setBusy(false);
    }
  }, [busy, spaceId, t]);

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="danger"
        size="sm"
        disabled={busy}
        onClick={() => {
          void remove();
        }}
        data-testid="hosted-show-delete"
      >
        {busy ? t('working') : t('deleteShow')}
      </Button>
      {error ? (
        <span role="alert" className="text-caption text-[var(--color-live-text)]" data-testid="hosted-show-delete-error">
          {error}
        </span>
      ) : null}
    </div>
  );
}

/** One co-host row as returned by GET /api/spaces/[id]/cohosts (issue #682). */
interface CoHostView {
  did: string;
  handle: string | null;
  status: string;
  invitedBy?: string;
  createdAt?: string;
}

/**
 * Manage a show's co-hosts (issue #682). The owner invites and removes
 * co-hosts; a co-host who isn't the owner can only see the (accepted) roster
 * and leave. The roster is passed in by the /me page (fetched server-side for
 * all hosted shows in one query) rather than fetched per card, so this card
 * stays presentational and makes no request of its own on mount.
 */
function CoHostManager({
  spaceId,
  isOwner,
  coHosts,
}: {
  spaceId: string;
  isOwner: boolean;
  coHosts: CoHostView[];
}): ReactElement {
  const t = useTranslations('HostedShowCard');
  const [roster, setRoster] = useState<CoHostView[]>(coHosts);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const invite = useCallback(
    async (suggestion: ActorSuggestion) => {
      setInput('');
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}/cohosts`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'invite', did: suggestion.did, handle: suggestion.handle }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          coHosts?: CoHostView[];
          error?: string;
          message?: string;
        };
        if (!res.ok || !body.ok) {
          setError(body.message || body.error || t('coHostInviteFailed'));
          return;
        }
        setRoster(body.coHosts ?? []);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('coHostInviteFailed'));
      } finally {
        setBusy(false);
      }
    },
    [spaceId, t]
  );

  const remove = useCallback(
    async (did: string, name: string) => {
      if (!window.confirm(t('removeCoHostConfirm', { name }))) return;
      setBusy(true);
      setError(null);
      try {
        const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}/cohosts`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ action: 'remove', did }),
        });
        const body = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          coHosts?: CoHostView[];
          error?: string;
          message?: string;
        };
        if (!res.ok || !body.ok) {
          setError(body.message || body.error || t('coHostRemoveFailed'));
          return;
        }
        setRoster(body.coHosts ?? []);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('coHostRemoveFailed'));
      } finally {
        setBusy(false);
      }
    },
    [spaceId, t]
  );

  const leave = useCallback(async () => {
    if (!window.confirm(t('leaveConfirm'))) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}/cohosts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'leave' }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
      };
      if (!res.ok || !body.ok) {
        setError(body.message || body.error || t('leaveFailed'));
        setBusy(false);
        return;
      }
      // Leaving drops this show from the viewer's hosted list; reload to
      // reflect that without a bespoke client-side removal.
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : t('leaveFailed'));
      setBusy(false);
    }
  }, [spaceId, t]);

  const statusLabel = (status: string): string => {
    if (status === 'pending') return t('coHostPending');
    if (status === 'declined') return t('coHostDeclined');
    return t('coHostAccepted');
  };

  return (
    <div
      className="flex flex-col gap-2 rounded-sm border border-[var(--color-border)] bg-[var(--color-bg)] p-3"
      data-testid="hosted-show-cohosts"
    >
      <div className="flex flex-col gap-0.5">
        <span className="text-label font-semibold text-[var(--color-text)]">{t('coHostsTitle')}</span>
        <span className="text-caption text-[var(--color-text-tertiary)]">{t('coHostsHint')}</span>
      </div>

      {roster.length === 0 ? (
        <p className="text-caption text-[var(--color-text-tertiary)]" data-testid="cohost-empty">
          {t('noCoHosts')}
        </p>
      ) : (
        <ul className="flex flex-col gap-1" data-testid="cohost-list">
          {roster.map((c) => (
            <li
              key={c.did}
              className="flex items-center justify-between gap-2"
              data-testid={`cohost-${c.status}`}
            >
              <span className="min-w-0 flex-1 truncate text-caption text-[var(--color-text)]">
                {c.handle ? `@${c.handle}` : c.did}
                <span className="ml-2 text-caption text-[var(--color-text-tertiary)]">
                  {statusLabel(c.status)}
                </span>
              </span>
              {isOwner ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    void remove(c.did, c.handle ?? c.did);
                  }}
                  data-testid="cohost-remove"
                >
                  {t('removeCoHost')}
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {isOwner ? (
        <HandleInput
          id="cohost-invite-input"
          value={input}
          onChange={setInput}
          onPick={(s) => {
            void invite(s);
          }}
          disabled={busy}
          required={false}
          placeholder={t('coHostSearchPlaceholder')}
        />
      ) : (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={busy}
          onClick={() => {
            void leave();
          }}
          data-testid="cohost-leave"
        >
          {t('leaveShow')}
        </Button>
      )}

      {error ? (
        <span role="alert" className="text-caption text-[var(--color-live-text)]" data-testid="cohost-error">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export function HostedShowCard({
  space,
  recordings: initialRecordings,
  canRecord = true,
  hasPodcastFeed = true,
  isOwner = false,
  coHosts = [],
}: HostedShowCardProps): ReactElement {
  const t = useTranslations('HostedShowCard');
  const restricted = isRestrictedAudience(space.audience ?? SPACE_AUDIENCE.PUBLIC);
  const [recordings, setRecordings] = useState(initialRecordings);
  const badge = statusLabel(space, (key) => t(key));
  const stats = [
    `${space.sessionCount} ${space.sessionCount === 1 ? t('show') : t('shows')}`,
    `${space.totalListeners} ${space.totalListeners === 1 ? t('listener') : t('listeners')}`,
    `${space.likeCount} ${space.likeCount === 1 ? t('like') : t('likes')}`,
    t('onAirTime', { duration: formatHosted(space.hostedSeconds) }),
  ].join(' · ');

  return (
    <Card className="flex flex-col gap-3" data-testid={`hosted-show-${space.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="truncate text-title font-semibold text-[var(--color-text)]">{space.title}</h3>
          <p className="text-caption text-[var(--color-text-secondary)]" data-testid="hosted-show-stats">
            {stats}
          </p>
          {space.tags.length > 0 ? (
            <p className="text-caption text-[var(--color-text-tertiary)]">{space.tags.join(' · ')}</p>
          ) : null}
        </div>
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-caption font-medium ${badge.className}`}
          data-testid="hosted-show-status"
        >
          {badge.label}
        </span>
      </div>

      {recordings.length > 0 ? (
        <ul className="flex flex-col gap-2" data-testid="hosted-show-recordings">
          {recordings.map((r) => (
            <RecordingRow
              key={r.id}
              recording={r}
              hasPodcastFeed={hasPodcastFeed}
              restricted={restricted}
              onDeleted={() => setRecordings((prev) => prev.filter((x) => x.id !== r.id))}
              canManage={isOwner}
            />
          ))}
        </ul>
      ) : canRecord ? (
        <p className="text-caption text-[var(--color-text-tertiary)]">{t('noRecordings')}</p>
      ) : (
        <p className="flex items-center gap-2 text-caption text-[var(--color-text-tertiary)]" data-testid="no-recording-upgrade-note">
          <PaidTag />
          {t('noRecordingUpgradeMessage', {
            freePlan: PLAN_DISPLAY_NAMES.free,
            plusPlan: PLAN_DISPLAY_NAMES.plus,
            proPlan: PLAN_DISPLAY_NAMES.pro,
          })}
        </p>
      )}

      <ShareLine url={space.shareableUrl} />

      {isOwner ? (
        <PodcastFeedToggle
          spaceId={space.id}
          enabled={space.podcastFeedEnabled}
          feedUrl={space.podcastFeedUrl}
          restricted={restricted}
        />
      ) : null}

      <CoHostManager spaceId={space.id} isOwner={isOwner} coHosts={coHosts} />

      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {space.isLive ? null : (
            <StartShowButton spaceId={space.id} size="sm" />
          )}
          <Button href={`/show/${encodeURIComponent(space.id)}`} variant="secondary" size="sm" data-testid="hosted-show-open">
            {space.isLive ? t('backToRoom') : t('showPage')}
          </Button>
        </div>
        {isOwner ? <DeleteShowButton spaceId={space.id} /> : null}
      </div>
    </Card>
  );
}

export default HostedShowCard;
