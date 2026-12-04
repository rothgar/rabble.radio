'use client';

import { useEffect, useRef, useState, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { Hand, SignOut } from '@phosphor-icons/react';
import { ReactionBar } from '@/components/ReactionBar';
import { SignalMark, SIGNAL_OFF_MS, type SignalMotion } from '@/components/ui/SignalMark';
import { useActiveRoomOptional } from '@/components/ActiveRoomProvider';

export type BottomControlRole = 'host' | 'speaker' | 'audience';

export interface BottomControlBarProps {
  role: BottomControlRole;
  /** Anonymous listeners cannot raise a hand; they get a sign-in link instead. */
  anonymous?: boolean;
  /** Where the sign-in link should go (defaults to /login). */
  signInHref?: string;
  micOn: boolean;
  onMicToggle: () => void;
  onLeave: () => void;
  onStepDown?: () => void;
  onReact: (emoji: string) => void;
  handRaised?: boolean;
  onToggleHand?: () => void;
  /**
   * Host only: whether the show is currently on air, and the toggle that
   * starts or stops the broadcast. Off air, only the stage hears itself.
   */
  onAir?: boolean;
  onToggleOnAir?: () => void;
  onAirBusy?: boolean;
  /**
   * Host or speaker only: true when this is the only participant left on
   * stage, so leaving ends the show — live or off air after airing before,
   * it leaves the home page right away rather than waiting out the cron
   * sweep (issue #462). Changes the "Leave the show?" dialog copy to warn
   * about it instead of saying the show stays open.
   */
  lastOnStage?: boolean;
  /**
   * Host only: true when this show has never been on air and the host is
   * the last one in the room, so leaving deletes it instead of leaving it
   * open to come back to (issue #429). Takes precedence over `lastOnStage`.
   */
  deletesShowOnLeave?: boolean;
}

/**
 * Shared action-button classes. Every control button is `flex-1 min-w-0` so
 * all buttons in a row are the same width and shape regardless of label
 * length, with centered, truncated text so nothing misaligns on mobile.
 */
const ACTION_BTN =
  'inline-flex min-h-touch min-w-0 flex-1 items-center justify-center gap-2 rounded-full px-3 py-2 text-sm font-semibold pressable focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]';

const ACTION_BTN_SECONDARY =
  'border border-[var(--color-divider)] bg-[var(--color-surface)] text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]';

export function BottomControlBar({
  role,
  anonymous = false,
  signInHref = '/login',
  micOn,
  onMicToggle,
  onLeave,
  onStepDown,
  onReact,
  handRaised = false,
  onToggleHand,
  onAir = false,
  onToggleOnAir,
  onAirBusy = false,
  lastOnStage = false,
  deletesShowOnLeave = false,
}: BottomControlBarProps): ReactElement {
  const t = useTranslations('BottomControlBar');
  // issue #352: the on-air toggle plays `signal-out` going on air, reversed
  // and faster going off — neither on the first render (no motion on page
  // load or while idle), only on a real on-air transition. The header logo
  // echoes going on air only (the owner's addition names that case, not
  // going off); the toggle's own mark plays both directions.
  const { signalEcho } = useActiveRoomOptional() ?? {};
  const [onAirAnim, setOnAirAnim] = useState<{ motion: SignalMotion; key: number } | null>(null);
  const wasOnAir = useRef(onAir);
  useEffect(() => {
    if (wasOnAir.current === onAir) return;
    wasOnAir.current = onAir;
    const motion: Extract<SignalMotion, 'out' | 'off'> = onAir ? 'out' : 'off';
    setOnAirAnim((prev) => ({ motion, key: (prev?.key ?? 0) + 1 }));
    if (onAir) signalEcho?.('out');
  }, [onAir, signalEcho]);
  // `signal-out` reversed (`off`) is a one-shot retraction, not a rest
  // state: it ends at opacity 0/scale 0.3 (a bare dot) and, with no reset,
  // holds that frame forever (`animation-fill-mode: both`). Drop back to a
  // motion-less render once the animation's own budget has elapsed, so the
  // mark settles at its full, static state like every other rest moment.
  useEffect(() => {
    if (onAirAnim?.motion !== 'off') return;
    const timer = setTimeout(() => {
      setOnAirAnim((prev) => (prev?.motion === 'off' ? null : prev));
    }, SIGNAL_OFF_MS);
    return () => clearTimeout(timer);
  }, [onAirAnim]);

  // Leaving is one tap on a bar people are already tapping, so it asks first.
  const [confirmLeave, setConfirmLeave] = useState(false);
  const askLeave = (): void => setConfirmLeave(true);
  // The dialog never moves focus into itself (it opens from a tap, and
  // grabbing focus on a touch interaction is its own trap), so a keydown
  // handler on the dialog's own subtree would never see an Escape pressed
  // while focus is still on the trigger button. Listen on the document
  // instead, as FeedbackButton and CreateSpaceForm's dropdown already do.
  useEffect(() => {
    if (!confirmLeave) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setConfirmLeave(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [confirmLeave]);
  // Portaled to document.body: the footer it's triggered from has
  // backdrop-blur, which creates a containing block that would resolve
  // this dialog's `fixed inset-0` against the footer's rect instead of
  // the viewport.
  const confirmDialog = confirmLeave
    ? createPortal(
        // The backdrop's click-to-dismiss is a pointer convenience; the
        // document-level Escape listener above and the Stay/Leave buttons
        // further down already give keyboard users the same control, so the
        // backdrop itself doesn't need a focusable interactive role or its
        // own keyboard handler.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions, jsx-a11y/click-events-have-key-events
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="leave-dialog-title"
          className="fixed inset-0 z-50 flex items-end justify-center bg-[var(--color-scrim)] p-4 sm:items-center"
          data-testid="leave-dialog"
          onClick={() => setConfirmLeave(false)}
        >
          {/* Stops a click on the dialog content from bubbling to the
             backdrop's dismiss handler above; not a user interaction of
             its own. */}
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
          <div
            className="flex w-full max-w-sm flex-col gap-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 id="leave-dialog-title" className="text-title font-semibold text-[var(--color-text)]">
              {t('leaveDialog.title')}
            </h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {role === 'audience'
                ? t('leaveDialog.audience')
                : deletesShowOnLeave
                  ? t('leaveDialog.deletesShow')
                  : lastOnStage
                    ? t('leaveDialog.lastOnStage')
                    : t('leaveDialog.staysOpen')}
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmLeave(false)}
                className={`${ACTION_BTN} ${ACTION_BTN_SECONDARY} flex-none`}
                data-testid="leave-dialog-stay"
              >
                {t('leaveDialog.stay')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmLeave(false);
                  onLeave();
                }}
                className={`${ACTION_BTN} flex-none bg-[var(--color-live)] text-white hover:opacity-90`}
                data-testid="leave-dialog-confirm"
              >
                {t('leaveDialog.confirm')}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )
    : null;

  const renderActions = (): ReactElement => {
    if (role === 'audience') {
      return (
        <div className="flex w-full items-center gap-2" data-testid="bottom-bar-audience">
          {anonymous ? (
            <a
              href={signInHref}
              className={`${ACTION_BTN} bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)]`}
              data-testid="bottom-bar-signin"
            >
              <span className="truncate">{t('signInToSpeak')}</span>
            </a>
          ) : (
          <button
            type="button"
            onClick={() => onToggleHand?.()}
            aria-pressed={handRaised}
            className={
              ACTION_BTN +
              ' ' +
              (handRaised
                ? 'border border-[var(--color-accent)] bg-[var(--color-ink)] text-[var(--color-text-on-ink)] hover:bg-[var(--color-accent-hover)]'
                : 'bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)]')
            }
            data-testid="bottom-bar-raise-hand"
          >
            <Hand size={16} weight="bold" />
            <span className="truncate">
              {handRaised ? (
                t('handRaised')
              ) : (
                <>
                  <span className="hidden sm:inline">{t('raiseHandToSpeak')}</span>
                  <span className="sm:hidden">{t('raiseHand')}</span>
                </>
              )}
            </span>
          </button>
          )}
          <button
            type="button"
            onClick={askLeave}
            className={`${ACTION_BTN} ${ACTION_BTN_SECONDARY}`}
            data-testid="bottom-bar-leave"
          >
            <SignOut size={16} weight="bold" />
            <span className="truncate">{t('leave')}</span>
          </button>
        </div>
      );
    }

    // host + speaker share mic toggle + leave; the host also gets on air.
    return (
      <div className="flex w-full items-center gap-2" data-testid="bottom-bar-speaker">
        {role === 'host' && onToggleOnAir ? (
          <button
            type="button"
            onClick={onToggleOnAir}
            disabled={onAirBusy}
            aria-pressed={onAir}
            className={
              ACTION_BTN +
              ' disabled:opacity-50 ' +
              (onAir
                ? 'border border-[var(--color-live-border)] bg-[var(--color-live-muted)] text-[var(--color-live-text)] hover:bg-[var(--color-live-border)]'
                : 'bg-[var(--color-live)] text-white hover:opacity-90')
            }
            data-testid="bottom-bar-on-air"
            data-on-air={onAir ? 'true' : 'false'}
          >
            <SignalMark size={16} motion={onAirAnim?.motion} playKey={onAirAnim?.key} />
            <span className="truncate">
              {onAirBusy ? t('working') : onAir ? t('goOffAir') : t('onAir')}
            </span>
          </button>
        ) : null}
        <button
          type="button"
          onClick={onMicToggle}
          aria-pressed={micOn}
          className={
            ACTION_BTN +
            ' ' +
            (micOn
              ? ACTION_BTN_SECONDARY
              : 'bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)]')
          }
          data-testid="bottom-bar-mic-toggle"
        >
          <span className="truncate">{micOn ? t('muteMic') : t('unmuteMic')}</span>
        </button>
        {role === 'speaker' && onStepDown ? (
          <button
            type="button"
            onClick={onStepDown}
            className={`${ACTION_BTN} ${ACTION_BTN_SECONDARY}`}
            data-testid="bottom-bar-step-down"
          >
            <span className="truncate">{t('stepDown')}</span>
          </button>
        ) : null}
        <button
          type="button"
          onClick={askLeave}
          className={`${ACTION_BTN} ${ACTION_BTN_SECONDARY}`}
          data-testid="bottom-bar-leave"
        >
          <SignOut size={16} weight="bold" />
          <span className="truncate">{t('leave')}</span>
        </button>
      </div>
    );
  };

  return (
    <div
      className="mx-auto flex w-full max-w-[1180px] flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between"
      data-testid="bottom-control-bar"
      data-role={role}
      data-anonymous={anonymous ? 'true' : 'false'}
      data-on-air={onAir ? 'true' : 'false'}
    >
      <div className="flex items-center justify-center gap-3 sm:justify-start">
        <ReactionBar onReact={onReact} />
        <span
          aria-hidden
          className="mx-1 hidden h-6 w-px bg-[var(--color-divider)] sm:block"
        />
      </div>
      <div className="flex w-full min-w-0 flex-1 items-center gap-2 sm:w-auto">
        {renderActions()}
      </div>
      {confirmDialog}
    </div>
  );
}

export default BottomControlBar;
