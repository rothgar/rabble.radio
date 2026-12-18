'use client';

// src/components/HostedShowCard.tsx
//
// One station the signed-in user hosts, with its lifetime numbers and the
// recordings it produced. Each finished recording has a publish toggle
// that adds it to (or removes it from) the host's podcast feed.

import { useCallback, useRef, useState, type ChangeEvent, type ReactElement } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { Button, Card } from '@/components/ui';
import { ShareLine } from '@/components/ShareLine';
import { PaidTag } from '@/components/PaidTag';
import { HandleInput } from '@/components/HandleInput';
import { StartShowButton } from '@/components/StartShowButton';
import { formatLocalDate, formatLocalDateTime, formatSize } from '@/lib/format';
import { PLAN_DISPLAY_NAMES } from '@/lib/plans';
import { isRestrictedAudience, SPACE_AUDIENCE } from '@/lib/audience';
import { categoryToSlug } from '@/lib/show-topics';
import type { ActorSuggestion } from '@/lib/bluesky-typeahead';
import type { PublicSpace } from '@/types';

// Shared field styling for the feed-customisation inputs (issue #857), matching
// the text inputs elsewhere in the app (see ShowDetailsForm).
const INPUT_CLASSES =
  'w-full rounded-sm border border-[var(--color-border-strong)] bg-[var(--color-bg)] px-3 py-2 text-body text-[var(--color-text)] placeholder:text-[var(--color-text-tertiary)] focus:border-[var(--color-accent)] focus:outline-none';

export interface HostedRecording {
  id: string;
  status: 'starting' | 'available' | 'failed' | 'expired';
  startedAt: string;
  endedAt: string | null;
  sizeBytes: number | null;
  published: boolean;
  publishedAt: string | null;
  /** Total downloads counted for this episode (feed + in-app). */
  downloadCount?: number;
}

export interface HostedShowCardProps {
  space: PublicSpace;
  recordings: HostedRecording[];
  /** Whether this host's plan records shows into replays (src/lib/plans.ts). */
  canRecord?: boolean;
  /** Whether this host's plan can publish recordings to a podcast feed. */
  hasPodcastFeed?: boolean;
  /** Total downloads across this show's published episodes. */
  downloadTotal?: number;
  /** True when the viewer is this show's owner (vs. a co-host), which decides
   *  what the co-host manager offers. */
  isOwner?: boolean;
  /** Auto-classified topic labels (category names) for this show (issue
   *  #1029). The owner can remove a wrong one. */
  topicLabels?: string[];
  /** The show's co-host roster, fetched server-side by the caller. */
  coHosts?: CoHostView[];
  /** The generated-cover URL, used to restore the cover when custom art is
   *  removed (issue #857). Computed by the caller, which knows the origin.
   *  Optional so tests that don't exercise the reset path can omit it. */
  generatedArtUrl?: string;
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
  /** The show restricts who can join: its recordings can never be
   *  published, and an episode published before it turned restricted is no
   *  longer in any feed. */
  restricted: boolean;
  onDeleted: () => void;
  /** Whether the viewer may publish/unpublish and delete recordings (the
   *  show's owner). Co-hosts see the recording but not these owner-only
   *  actions. */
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
  // an already-published episode down, just not add a new one. A restricted
  // show's recording can never be published either: same locked shape, a
  // different reason.
  const publishLocked = !recording.published && (restricted || !hasPodcastFeed);
  // Published before the show turned restricted: still "published", but the
  // feed queries now filter to public shows, so it's in no feed.
  const noLongerInFeed = restricted && recording.published;
  // Downloads are only counted for published episodes, so only they show a
  // count here; an unpublished recording has no feed to be downloaded from.
  const downloads = recording.published
    ? t('downloadsCount', { count: recording.downloadCount ?? 0 })
    : null;
  const meta = [
    formatLocalDateTime(recording.startedAt, locale),
    formatSize(recording.sizeBytes),
    downloads,
  ]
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

/**
 * Toggle a show's own podcast feed on/off, plus (for Pro hosts) customise its
 * title, description and cover art (issue #857). Turning the feed on/off is a
 * free action; tailoring it (title/description/art) is a paid feature, so the
 * customisation block is shown only to hosts on a plan that allows it.
 */
function PodcastFeedToggle({
  spaceId,
  enabled: initialEnabled,
  feedUrl: initialFeedUrl,
  restricted,
  hasPodcastFeed,
  title: initialTitle,
  description: initialDescription,
  artUrl: initialArtUrl,
  hasCustomArt: initialHasCustomArt,
  generatedArtUrl,
}: {
  spaceId: string;
  enabled: boolean;
  feedUrl: string | null;
  /** The show restricts who can join: its own feed query now filters to
   *  public shows, so turning it on gets nothing into any feed, and an
   *  already-enabled feed from before the show turned restricted has nothing
   *  to share. */
  restricted: boolean;
  /** Whether the host's plan allows customising the feed (issue #857). */
  hasPodcastFeed: boolean;
  /** Current effective feed <title> (override or derived default). */
  title: string;
  /** Current effective feed <description>. */
  description: string;
  /** Current cover art URL (uploaded art, else the generated cover). */
  artUrl: string;
  /** Whether the current cover art is an upload (vs. the generated cover). */
  hasCustomArt: boolean;
  /** The generated-cover URL, used to restore it when custom art is removed. */
  generatedArtUrl: string;
}): ReactElement {
  const t = useTranslations('HostedShowCard');
  const [enabled, setEnabled] = useState(initialEnabled);
  const [feedUrl, setFeedUrl] = useState(initialFeedUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Customisation state (issue #857). The inputs start from the show's current
  // effective values; saving PATCHes them as explicit overrides.
  const [title, setTitle] = useState(initialTitle);
  const [description, setDescription] = useState(initialDescription);
  const [artUrl, setArtUrl] = useState(initialArtUrl);
  const [hasCustomArt, setHasCustomArt] = useState(initialHasCustomArt);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [artError, setArtError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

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

  const saveCustomization = useCallback(async () => {
    if (saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ podcastTitle: title, podcastDescription: description }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        setSaveError(body.message || body.error || t('saveFailed'));
        return;
      }
      setSaved(true);
      window.setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('saveFailed'));
    } finally {
      setSaving(false);
    }
  }, [saving, spaceId, title, description, t]);

  const onArtFilePicked = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = ''; // allow re-selecting the same file
      if (!file) return;
      setUploading(true);
      setArtError(null);
      try {
        const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}/artwork`, {
          method: 'PUT',
          headers: { 'content-type': file.type },
          body: file,
        });
        const body = (await res.json().catch(() => ({}))) as {
          artUrl?: string;
          error?: string;
          message?: string;
        };
        if (!res.ok || !body.artUrl) {
          setArtError(body.message || body.error || t('uploadFailed'));
          return;
        }
        setArtUrl(body.artUrl);
        setHasCustomArt(true);
      } catch (err) {
        setArtError(err instanceof Error ? err.message : t('uploadFailed'));
      } finally {
        setUploading(false);
      }
    },
    [spaceId, t]
  );

  const resetArt = useCallback(async () => {
    if (uploading) return;
    setUploading(true);
    setArtError(null);
    try {
      const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}/artwork`, {
        method: 'DELETE',
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!res.ok) {
        setArtError(body.message || body.error || t('resetFailed'));
        return;
      }
      setArtUrl(generatedArtUrl);
      setHasCustomArt(false);
    } catch (err) {
      setArtError(err instanceof Error ? err.message : t('resetFailed'));
    } finally {
      setUploading(false);
    }
  }, [uploading, spaceId, generatedArtUrl, t]);

  return (
    <div
      className="flex flex-col gap-3 rounded-sm border border-[var(--color-border)] bg-[var(--color-bg)] p-3"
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

      {/* Customisation (issue #857): Pro-gated. Free hosts can still turn the
          feed on/off above, just not tailor its title, description or art. */}
      <div className="flex flex-col gap-2 border-t border-[var(--color-border)] pt-3">
        <span className="text-label font-semibold text-[var(--color-text)]">{t('customizeTitle')}</span>
        {hasPodcastFeed ? (
          <div className="flex flex-col gap-3" data-testid="podcast-customization">
            <div className="flex flex-col gap-1">
              <label htmlFor={`podcast-title-${spaceId}`} className="text-label text-[var(--color-text-secondary)]">
                {t('feedTitleLabel')}
              </label>
              <input
                id={`podcast-title-${spaceId}`}
                type="text"
                value={title}
                maxLength={200}
                onChange={(e) => setTitle(e.target.value)}
                className={INPUT_CLASSES}
                data-testid="podcast-title-input"
              />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={`podcast-desc-${spaceId}`} className="text-label text-[var(--color-text-secondary)]">
                {t('feedDescriptionLabel')}
              </label>
              <textarea
                id={`podcast-desc-${spaceId}`}
                value={description}
                maxLength={2000}
                rows={3}
                onChange={(e) => setDescription(e.target.value)}
                className={`${INPUT_CLASSES} min-h-20 resize-y`}
                data-testid="podcast-description-input"
              />
            </div>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={saving}
                onClick={() => {
                  void saveCustomization();
                }}
                data-testid="podcast-save-customization"
              >
                {saving ? t('saving') : t('saveChanges')}
              </Button>
              {saved ? (
                <span
                  className="text-caption text-[var(--color-success-text)]"
                  data-testid="podcast-saved"
                  aria-live="polite"
                >
                  {t('saved')}
                </span>
              ) : null}
            </div>
            {saveError ? (
              <span role="alert" className="text-caption text-[var(--color-live-text)]" data-testid="podcast-save-error">
                {saveError}
              </span>
            ) : null}

            <div className="flex flex-col gap-2">
              <span className="text-caption text-[var(--color-text-secondary)]">{t('coverArt')}</span>
              <div className="flex items-center gap-3">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={artUrl}
                  alt=""
                  className="h-16 w-16 rounded-sm object-cover"
                  data-testid="podcast-cover-preview"
                />
                <div className="flex flex-col gap-1">
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/png,image/jpeg"
                    className="hidden"
                    onChange={(e) => void onArtFilePicked(e)}
                    data-testid="podcast-art-file"
                  />
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={uploading}
                    onClick={() => fileRef.current?.click()}
                    data-testid="podcast-upload-art"
                  >
                    {uploading ? t('working') : t('uploadCover')}
                  </Button>
                  {hasCustomArt ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={uploading}
                      onClick={() => {
                        void resetArt();
                      }}
                      data-testid="podcast-reset-art"
                    >
                      {t('resetCover')}
                    </Button>
                  ) : null}
                </div>
              </div>
              {artError ? (
                <span role="alert" className="text-caption text-[var(--color-live-text)]" data-testid="podcast-art-error">
                  {artError}
                </span>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-2" data-testid="podcast-customization-locked">
            <p className="text-caption text-[var(--color-text-secondary)]">{t('upgradeToCustomize')}</p>
            <a
              href="/plans"
              className="text-caption text-[var(--color-accent-2-700)] hover:underline"
              data-testid="podcast-upgrade-link"
            >
              {t('seePlans')}
            </a>
          </div>
        )}
      </div>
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

/** One co-host row as returned by GET /api/spaces/[id]/cohosts. */
interface CoHostView {
  did: string;
  handle: string | null;
  status: string;
  invitedBy?: string;
  createdAt?: string;
}

/**
 * Manage a show's co-hosts. The owner invites and removes co-hosts; a
 * co-host who isn't the owner can only see the (accepted) roster and leave.
 * The roster is passed in by the /me page (fetched server-side for all
 * hosted shows in one query) rather than fetched per card, so this card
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
  downloadTotal = 0,
  isOwner = false,
  topicLabels = [],
  coHosts = [],
  generatedArtUrl = '',
}: HostedShowCardProps): ReactElement {
  const t = useTranslations('HostedShowCard');
  const locale = useLocale();
  const restricted = isRestrictedAudience(space.audience ?? SPACE_AUDIENCE.PUBLIC);
  const [recordings, setRecordings] = useState(initialRecordings);
  // Auto-classified topic labels (issue #1029), held in state so removing one
  // updates the card without a refetch.
  const [topics, setTopics] = useState<string[]>(topicLabels);
  const [topicError, setTopicError] = useState<string | null>(null);
  const [removingTopic, setRemovingTopic] = useState<string | null>(null);

  const removeTopic = useCallback(
    async (label: string) => {
      if (removingTopic) return;
      setRemovingTopic(label);
      setTopicError(null);
      try {
        const res = await fetch(
          `/api/spaces/${encodeURIComponent(space.id)}/topics/${encodeURIComponent(categoryToSlug(label))}`,
          { method: 'DELETE' }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setTopics((prev) => prev.filter((l) => l !== label));
      } catch {
        setTopicError(t('removeTopicFailed'));
      } finally {
        setRemovingTopic(null);
      }
    },
    [removingTopic, space.id, t]
  );
  const badge = statusLabel(space, (key) => t(key));
  // Newest episode's start, for the card's "last recorded" line (issue #993).
  const lastRecordedAt = recordings.reduce<string | null>((latest, r) => {
    const tMs = Date.parse(r.startedAt);
    if (Number.isNaN(tMs)) return latest;
    if (!latest) return r.startedAt;
    return tMs > Date.parse(latest) ? r.startedAt : latest;
  }, null);
  const statsParts = [
    `${space.sessionCount} ${space.sessionCount === 1 ? t('show') : t('shows')}`,
    `${space.totalListeners} ${space.totalListeners === 1 ? t('listener') : t('listeners')}`,
    `${space.likeCount} ${space.likeCount === 1 ? t('like') : t('likes')}`,
    t('onAirTime', { duration: formatHosted(space.hostedSeconds) }),
  ];
  // Only surface the download total once it means something: a zero total (no
  // published episodes, or none fetched yet) must not claim an audience that
  // does not exist, so the stat is dropped rather than shown as "0 downloads".
  if (downloadTotal > 0) {
    statsParts.push(t('downloadsCount', { count: downloadTotal }));
  }
  const stats = statsParts.join(' · ');

  return (
    <Card className="flex flex-col gap-3" data-testid={`hosted-show-${space.id}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <h3 className="truncate text-title font-semibold text-[var(--color-text)]">{space.title}</h3>
          <p className="text-caption text-[var(--color-text-secondary)]" data-testid="hosted-show-stats">
            {stats}
          </p>
          <p
            className="text-caption text-[var(--color-text-tertiary)]"
            data-testid="hosted-show-last-recorded"
          >
            {lastRecordedAt
              ? t('lastRecorded', { date: formatLocalDate(lastRecordedAt, locale) })
              : t('notRecordedYet')}
          </p>
          {space.tags.length > 0 ? (
            <p className="text-caption text-[var(--color-text-tertiary)]">{space.tags.join(' · ')}</p>
          ) : null}
          {topics.length > 0 ? (
            <ul className="flex flex-wrap gap-1" data-testid="hosted-show-topics">
              {topics.map((label) => (
                <li
                  key={label}
                  className="flex items-center gap-1 rounded-full border border-[var(--color-border)] bg-[var(--color-surface)] py-1 pl-3 pr-1 text-caption text-[var(--color-text-secondary)]"
                  data-testid={`hosted-show-topic-${categoryToSlug(label)}`}
                >
                  <span>{label}</span>
                  {isOwner ? (
                    <button
                      type="button"
                      onClick={() => {
                        void removeTopic(label);
                      }}
                      disabled={removingTopic !== null}
                      aria-label={t('removeTopicAria', { label })}
                      className="flex min-h-touch min-w-touch items-center justify-center rounded-full text-[var(--color-text-tertiary)] hover:text-[var(--color-text)]"
                      data-testid={`hosted-show-topic-remove-${categoryToSlug(label)}`}
                    >
                      ×
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {topicError ? (
            <span role="alert" className="text-caption text-[var(--color-live-text)]" data-testid="hosted-show-topic-error">
              {topicError}
            </span>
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
          hasPodcastFeed={hasPodcastFeed}
          title={space.podcastTitle ?? ''}
          description={space.podcastDescription ?? ''}
          artUrl={space.podcastArtUrl ?? ''}
          hasCustomArt={space.podcastHasCustomArt ?? false}
          generatedArtUrl={generatedArtUrl}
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
