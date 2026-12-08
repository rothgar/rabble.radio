'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactElement, RefObject } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { MicrophoneSlash } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import { Button, PlanRing } from '@/components/ui';
import { useFollowToggle } from '@/lib/use-follow-toggle';
import type { PlanBadge } from '@/lib/plan-badge';

export interface SpeakerCardProps {
  identity: string;
  name: string;
  handle?: string;
  avatarUrl?: string | null;
  /** This speaker's paid-plan ring (issue #585), or null for Pirate. */
  planBadge?: PlanBadge | null;
  isHostCard?: boolean;
  isHost?: boolean;
  isLocal?: boolean;
  isMuted: boolean;
  isSpeaking: boolean;
  onMuteToggle?: () => void;
  onRemoveFromStage?: () => void;
  /**
   * Block the speaker. `scope` is the host's choice from the block dialog
   * (issue #748): `'show'` blocks them from this show only, `'network'`
   * also blocks them on Bluesky / all AT apps.
   */
  onBlock?: (scope: 'show' | 'network') => void;
  onReport?: (reason: string) => void;
  avatarRef?: RefObject<HTMLDivElement | null>;
  /**
   * Present only on the host's own on-stage card, for a signed-in,
   * non-host viewer (issue #615): turns the avatar into a follow/unfollow
   * toggle, mirroring the mobile apps' `HostAvatarButton`.
   */
  followHost?: {
    hostDid: string;
    hostName: string;
    following: boolean;
    onChange?: (following: boolean) => void;
  };
  /**
   * Present only on the host's own on-stage card, for the host themself
   * (issue #631, mirroring Android's `HostSelfMicAvatarButton`): turns the
   * avatar into the self-mute toggle, alongside the room's explicit
   * mute/unmute button.
   */
  onSelfMuteToggle?: () => void;
}

function initialsFor(name: string): string {
  const trimmed = (name || '').trim();
  if (!trimmed) return '??';
  return trimmed.slice(0, 2).toUpperCase();
}

export function SpeakerCard({
  identity,
  name,
  handle,
  avatarUrl,
  planBadge = null,
  isHostCard = false,
  isHost = false,
  isLocal = false,
  isMuted,
  isSpeaking,
  onMuteToggle,
  onRemoveFromStage,
  onBlock,
  onReport,
  avatarRef,
  followHost,
  onSelfMuteToggle,
}: SpeakerCardProps): ReactElement {
  const t = useTranslations('SpeakerCard');
  const tBottomBar = useTranslations('BottomControlBar');
  const [menuOpen, setMenuOpen] = useState(false);
  const [avatarBroken, setAvatarBroken] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState('');
  const [blockOpen, setBlockOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const {
    active: followingHost,
    busy: followBusy,
    toggle: toggleFollowHost,
  } = useFollowToggle({
    endpoint: followHost ? `/api/hosts/${encodeURIComponent(followHost.hostDid)}/follow` : '',
    responseKey: 'following',
    initial: followHost?.following ?? false,
    errorFallback: 'Could not update the follow',
    onChange: followHost?.onChange,
  });

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  // The report and block dialogs never move focus into themselves (they
  // open from a tap), so a keydown handler on a dialog's own subtree would
  // never see an Escape pressed while focus is still on the trigger button.
  // Listen on the document instead, as the menu's own outside-click handler
  // above does.
  useEffect(() => {
    if (!reportOpen && !blockOpen) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      if (reportOpen) setReportOpen(false);
      if (blockOpen) setBlockOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [reportOpen, blockOpen]);

  // Hosts can act on remote speakers. The local user and plain audience
  // cards do not get the action menu.
  const showMenu = isHostCard && !isLocal;

  const toggleMenu = useCallback((e?: React.MouseEvent) => {
    e?.stopPropagation();
    setMenuOpen((v) => !v);
  }, []);

  // The host's own on-stage card links to their Rabble host page (issue
  // #680) instead of out to Bluesky; every other speaker still links out,
  // since a non-host speaker has no page of their own on this site.
  const internalProfileHref =
    isHostCard && handle ? `/hosts/${encodeURIComponent(handle)}` : undefined;
  const profileUrl = handle
    ? `https://bsky.app/profile/${encodeURIComponent(handle)}`
    : undefined;

  const avatarInner = (
    <div
      ref={avatarRef}
      className={
        'flex h-16 w-16 items-center justify-center overflow-hidden rounded-full sm:h-20 sm:w-20 ' +
        (isSpeaking
          ? 'bg-[var(--color-ink)]'
          : 'bg-[var(--color-ink)]')
      }
      style={{
        boxShadow: isSpeaking
          ? '0 0 0 3px var(--color-accent)'
          : '0 0 0 2px var(--color-neutral-800)',
      }}
      data-testid={`speaker-avatar-${identity}`}
      data-speaking={isSpeaking ? 'true' : 'false'}
      data-local={isLocal ? 'true' : 'false'}
      data-local-avatar={isLocal ? 'true' : undefined}
    >
      {avatarUrl && !avatarBroken ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={avatarUrl}
          alt=""
          className="h-full w-full object-cover"
          data-testid={`speaker-avatar-img-${identity}`}
          onError={() => setAvatarBroken(true)}
        />
      ) : (
        <span
          className="text-base font-medium text-[var(--color-text-on-ink)]"
          data-testid={`speaker-avatar-fallback-${identity}`}
        >
          {initialsFor(name)}
        </span>
      )}
    </div>
  );

  // The plan ring sits outside the speaking/idle ring avatarInner already
  // draws, so it needs that ring's width (issue #585) — which on this
  // surface is live, since `isSpeaking` is LiveKit's voice-activity flag.
  // The well is reserved against the deepest of the two (`reserve={3}`)
  // rather than the current one, or the tile would grow 2px every time this
  // person spoke and `speakers-grid`, which stretches its row to the tallest
  // card, would push the page below it down with them. The wrapper below no
  // longer pads: one element reserves the space, and it is the one that
  // knows how far the band reaches. Reserved for Pirates too, so tiles never
  // change size with the people in them.
  const ringed = (
    <PlanRing badge={planBadge} inset={isSpeaking ? 3 : 2} reserve={3}>
      {avatarInner}
    </PlanRing>
  );

  const avatar = (
    <div className="relative inline-flex" data-testid={`speaker-avatar-wrap-${identity}`}>
      {showMenu ? (
        <button
          type="button"
          onClick={toggleMenu}
          className="cursor-pointer appearance-none rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          aria-label={t('speakerActions')}
          aria-expanded={menuOpen}
          data-testid={`speaker-menu-trigger-${identity}`}
        >
          {ringed}
        </button>
      ) : followHost ? (
        <button
          type="button"
          onClick={() => {
            void toggleFollowHost();
          }}
          disabled={followBusy}
          aria-pressed={followingHost}
          aria-label={
            followingHost
              ? t('unfollowHost', { name: followHost.hostName })
              : t('followHost', { name: followHost.hostName })
          }
          className="cursor-pointer appearance-none rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)] disabled:opacity-50"
          data-testid={`speaker-follow-host-${identity}`}
        >
          {ringed}
        </button>
      ) : onSelfMuteToggle ? (
        <button
          type="button"
          onClick={onSelfMuteToggle}
          aria-label={isMuted ? tBottomBar('unmuteMic') : tBottomBar('muteMic')}
          className="cursor-pointer appearance-none rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          data-testid={`speaker-self-mute-${identity}`}
        >
          {ringed}
        </button>
      ) : (
        ringed
      )}
      {isMuted ? (
        <span
          aria-hidden
          data-testid={`speaker-muted-badge-${identity}`}
          className="pointer-events-none absolute bottom-1 right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--color-bg)] bg-[var(--color-error)] text-white"
        >
          <MicrophoneSlash size={14} weight="fill" />
        </span>
      ) : null}
    </div>
  );

  return (
    <div
      className="relative flex min-w-0 flex-col items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-3 sm:p-4"
      data-testid={`speaker-card-${identity}`}
      data-local={isLocal ? 'true' : 'false'}
      data-host={isHost ? 'true' : 'false'}
      data-speaking={isSpeaking ? 'true' : 'false'}
      data-muted={isMuted ? 'true' : 'false'}
    >
      <div
        className="flex w-full flex-col items-center gap-2"
        data-testid={`speaker-card-body-${identity}`}
      >
        {avatar}
        <div className="flex w-full min-w-0 max-w-full flex-col text-center">
          <div className="flex max-w-full items-center justify-center gap-1.5">
            <span
              className="min-w-0 truncate text-sm font-medium text-[var(--color-text)]"
              data-testid={`speaker-name-${identity}`}
              title={name}
            >
              {name}
              {isLocal ? (
                <span className="ml-1 text-xs text-[var(--color-text-secondary)]">
                  {t('you')}
                </span>
              ) : null}
            </span>
            {isHost ? (
              <span
                className="inline-flex shrink-0 items-center rounded-full bg-[var(--color-ink)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-text-on-ink)]"
                data-testid={`speaker-host-tag-${identity}`}
              >
                {t('host')}
              </span>
            ) : null}
          </div>
          {handle && internalProfileHref ? (
            <Link
              href={internalProfileHref}
              onClick={(e) => e.stopPropagation()}
              className="truncate text-xs text-[var(--color-accent-2-700)] hover:underline"
              data-testid={`speaker-handle-${identity}`}
              title={`@${handle}`}
            >
              @{handle}
            </Link>
          ) : handle ? (
            <a
              href={profileUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="truncate text-xs text-[var(--color-accent-2-700)] hover:underline"
              data-testid={`speaker-handle-${identity}`}
              title={`@${handle}`}
            >
              @{handle}
            </a>
          ) : null}
        </div>
      </div>

      {menuOpen && showMenu ? (
        <div
          className="absolute left-1/2 top-full z-20 mt-2 w-48 max-w-[calc(100vw-1rem)] -translate-x-1/2 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-2 text-sm shadow-lg"
          ref={menuRef}
          data-testid={`speaker-menu-panel-${identity}`}
        >
          {internalProfileHref ? (
            <Link
              href={internalProfileHref}
              className="block rounded-md px-2 py-1.5 text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]"
              data-testid={`speaker-profile-${identity}`}
              onClick={() => setMenuOpen(false)}
            >
              {t('goToProfile')}
            </Link>
          ) : null}
          {onMuteToggle ? (
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onMuteToggle();
              }}
              className="w-full rounded-md px-2 py-1.5 text-left text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]"
              data-testid={`speaker-mute-${identity}`}
            >
              {isMuted ? t('unmute') : t('mute')}
            </button>
          ) : null}
          {onRemoveFromStage ? (
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onRemoveFromStage();
              }}
              className="w-full rounded-md px-2 py-1.5 text-left text-[var(--color-warning-text)] hover:bg-[var(--color-ink-muted)]"
              data-testid={`speaker-remove-${identity}`}
            >
              {t('removeFromStage')}
            </button>
          ) : null}
          {onBlock ? (
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setBlockOpen(true);
              }}
              className="w-full rounded-md px-2 py-1.5 text-left text-[var(--color-error-text)] hover:bg-[var(--color-ink-muted)]"
              data-testid={`speaker-block-${identity}`}
            >
              {t('block')}
            </button>
          ) : null}
          {onReport ? (
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setReportReason('');
                setReportOpen(true);
              }}
              className="w-full rounded-md px-2 py-1.5 text-left text-[var(--color-warning-text)] hover:bg-[var(--color-ink-muted)]"
              data-testid={`speaker-report-${identity}`}
            >
              {t('report')}
            </button>
          ) : null}
        </div>
      ) : null}
      {reportOpen && onReport
        ? createPortal(
            // The backdrop's click-to-dismiss is a pointer convenience; the
            // document-level Escape listener above and the Cancel button
            // further down already give keyboard users the same control, so
            // the backdrop itself doesn't need a focusable interactive role
            // or its own keyboard handler.
            // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby={`report-dialog-title-${identity}`}
              className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--color-scrim)] p-4 sm:items-center"
              data-testid={`report-dialog-${identity}`}
              onClick={() => setReportOpen(false)}
            >
              {/* Stops a click on the dialog content from bubbling to the
                 backdrop's dismiss handler above; not a user interaction of
                 its own. */}
              {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
              <div
                className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-xl"
                onClick={(e) => e.stopPropagation()}
              >
                <h2
                  id={`report-dialog-title-${identity}`}
                  className="text-title font-semibold text-[var(--color-text)]"
                >
                  {t('reportTitle', { name })}
                </h2>
                <p className="text-body text-[var(--color-text-secondary)]">
                  {t('reportBody')}
                </p>
                <textarea
                  value={reportReason}
                  onChange={(e) => setReportReason(e.target.value)}
                  rows={4}
                  placeholder={t('reportPlaceholder')}
                  className="w-full rounded-md border border-[var(--color-divider)] bg-[var(--color-surface)] p-2 text-sm text-[var(--color-text)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
                  data-testid={`report-dialog-reason-${identity}`}
                />
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setReportOpen(false)}
                    data-testid={`report-dialog-cancel-${identity}`}
                  >
                    {t('cancel')}
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    disabled={!reportReason.trim()}
                    onClick={() => {
                      const reason = reportReason.trim();
                      setReportOpen(false);
                      onReport(reason);
                    }}
                    data-testid={`report-dialog-submit-${identity}`}
                  >
                    {t('submitReport')}
                  </Button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
      {blockOpen && onBlock
        ? createPortal(
            // The backdrop's click-to-dismiss is a pointer convenience; the
            // document-level Escape listener above and the Cancel button
            // below give keyboard users the same control, so the backdrop
            // needs no focusable interactive role or keyboard handler of its
            // own (same reasoning as the report dialog above).
            // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events
            <div
              role="dialog"
              aria-modal="true"
              aria-labelledby={`block-dialog-title-${identity}`}
              className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--color-scrim)] p-4 sm:items-center"
              data-testid={`block-dialog-${identity}`}
              onClick={() => setBlockOpen(false)}
            >
              {/* Stops a click on the dialog content from bubbling to the
                  backdrop's dismiss handler above; not a user interaction
                  of its own. */}
              {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
              <div
                className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-xl"
                onClick={(e) => e.stopPropagation()}
              >
                <h2
                  id={`block-dialog-title-${identity}`}
                  className="text-title font-semibold text-[var(--color-text)]"
                >
                  {t('blockTitle', { name })}
                </h2>
                <p className="text-body text-[var(--color-text-secondary)]">
                  {t('blockBody')}
                </p>
                <div className="flex flex-col gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    fullWidth
                    onClick={() => {
                      setBlockOpen(false);
                      onBlock('show');
                    }}
                    data-testid={`block-dialog-show-${identity}`}
                  >
                    {t('blockShowOnly')}
                  </Button>
                  <Button
                    type="button"
                    variant="danger"
                    fullWidth
                    onClick={() => {
                      setBlockOpen(false);
                      onBlock('network');
                    }}
                    data-testid={`block-dialog-network-${identity}`}
                  >
                    {t('blockNetwork')}
                  </Button>
                </div>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setBlockOpen(false)}
                    data-testid={`block-dialog-cancel-${identity}`}
                  >
                    {t('cancel')}
                  </Button>
                </div>
              </div>
            </div>,
            document.body
          )
        : null}
    </div>
  );
}

export default SpeakerCard;
