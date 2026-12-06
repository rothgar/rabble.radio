'use client';

// src/components/MusicCard.tsx
//
// Pre-show music, rendered as a tile in the on-stage grid the same way a
// speaker shows up there (issue #69). It is not a LiveKit participant: each
// client plays the room's mood locally, so music never enters the mix or
// the recording. The host taps the tile to open the same action-menu
// pattern as a speaker card, pick a different mood (standing in for
// "invite a different guest"), or remove music from the stage. The caller
// decides what "remove" means: off air it clears the mood outright (passes
// null through); on air (issue #111) it instead moves music to the
// audience/listening list without losing the mood, the same way removing a
// speaker from the stage returns them to the audience.
//
// Browsers block audio that starts without a user gesture. Joining is a
// click, so this normally just plays; when it is blocked (auto-join from a
// link, say) a Play control is offered on the tile instead.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { Brain, Martini, MusicNotes, Play, Sparkle, SpeakerSimpleSlash, VinylRecord } from '@phosphor-icons/react';
import { PlanRing } from '@/components/ui';
import { attribution, getMood, guestName, MOODS, musicUrl, playlistFor } from '@/lib/music';

export const MUSIC_VOLUME = 0.35;

// One glyph per mood so a guest's tile is recognizable at a glance; moods
// without a listed icon (or no mood picked) fall back to MusicNotes.
const MOOD_ICONS: Record<string, typeof MusicNotes> = {
  lounge: Martini,
  upbeat: Sparkle,
  focus: Brain,
  groove: VinylRecord,
};

export interface MusicCardProps {
  spaceId: string;
  /** Pre-show music mood id (null for no music on stage). */
  moodId: string | null;
  /** Whether music should be audible right now. */
  active: boolean;
  isHost: boolean;
  /** Host only: persist a new mood (null removes music from the stage). */
  onMoodChange?: (mood: string | null) => Promise<void> | void;
  /** Whether the show is on air; only changes the menu's helper copy. */
  isLive?: boolean;
}

export function MusicCard({ spaceId, moodId, active, isHost, onMoodChange, isLive = false }: MusicCardProps): ReactElement {
  const t = useTranslations('MusicCard');
  const mood = getMood(moodId);
  const playlist = useMemo(() => (mood ? playlistFor(mood, spaceId) : []), [mood, spaceId]);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // The position is tied to the mood it was reached in, so a new mood
  // starts again from the room's first track without an effect.
  const [cursor, setCursor] = useState<{ mood: string | null; index: number }>({ mood: moodId, index: 0 });
  const index = cursor.mood === moodId ? cursor.index : 0;
  const [blocked, setBlocked] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const track = playlist.length > 0 ? playlist[index % playlist.length] : null;
  const playing = active && track !== null;

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!playing || !track) {
      audio.pause();
      return;
    }
    const src = musicUrl(track);
    if (!audio.src.endsWith(src)) {
      audio.src = src;
    }
    audio.volume = MUSIC_VOLUME;
    audio
      .play()
      .then(() => setBlocked(false))
      .catch(() => setBlocked(true));
  }, [playing, track]);

  useEffect(() => () => audioRef.current?.pause(), []);

  const next = useCallback(() => {
    if (playlist.length > 0) setCursor({ mood: moodId, index: (index + 1) % playlist.length });
  }, [index, moodId, playlist.length]);

  const resume = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio
      .play()
      .then(() => setBlocked(false))
      .catch(() => setBlocked(true));
  }, []);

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

  const canPick = isHost && Boolean(onMoodChange);

  const pick = useCallback(
    async (id: string | null) => {
      if (!onMoodChange || saving) return;
      setSaving(true);
      setError(null);
      try {
        await onMoodChange(id);
        setMenuOpen(false);
      } catch (err) {
        setError(err instanceof Error ? err.message : t('saveError'));
      } finally {
        setSaving(false);
      }
    },
    [onMoodChange, saving, t]
  );

  const toggleMenu = useCallback(
    (e?: React.MouseEvent) => {
      e?.stopPropagation();
      if (blocked) resume();
      setMenuOpen((v) => !v);
    },
    [blocked, resume]
  );

  const MoodIcon = mood ? (MOOD_ICONS[mood.id] ?? MusicNotes) : MusicNotes;

  const avatarInner = (
    <div
      className="flex h-16 w-16 items-center justify-center overflow-hidden rounded-full bg-[var(--color-ink)] sm:h-20 sm:w-20"
      style={{ boxShadow: '0 0 0 2px var(--color-neutral-800)' }}
      data-testid="music-avatar"
    >
      <MoodIcon size={28} weight="fill" className="text-[var(--color-text-on-ink)]" />
    </div>
  );

  // The same well the speakers beside it reserve (issue #585): this tile
  // shares the stage grid with them, the tiles are columns, and what has to
  // line up is the top of the circle. It holds no ring — a station is not a
  // person — only the space, which is what keeps the line straight.
  const welled = (
    <PlanRing badge={null} reserve={3}>
      {avatarInner}
    </PlanRing>
  );

  const avatar = (
    <div className="relative inline-flex" data-testid="music-avatar-wrap">
      {canPick ? (
        <button
          type="button"
          onClick={toggleMenu}
          className="cursor-pointer appearance-none rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          aria-label={t('musicActions')}
          aria-expanded={menuOpen}
          data-testid="music-menu-trigger"
        >
          {welled}
        </button>
      ) : blocked ? (
        <button
          type="button"
          onClick={resume}
          className="cursor-pointer appearance-none rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          aria-label={t('playMusic')}
          data-testid="music-card-play"
        >
          {welled}
        </button>
      ) : (
        welled
      )}
      {!playing ? (
        <span
          aria-hidden
          data-testid="music-muted-badge"
          className="pointer-events-none absolute bottom-1 right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--color-bg)] bg-[var(--color-error)] text-white"
        >
          <SpeakerSimpleSlash size={14} weight="fill" />
        </span>
      ) : blocked ? (
        <span
          aria-hidden
          data-testid="music-blocked-badge"
          className="pointer-events-none absolute bottom-1 right-1 flex h-6 w-6 items-center justify-center rounded-full border-2 border-[var(--color-bg)] bg-[var(--color-accent)] text-white"
        >
          <Play size={12} weight="fill" />
        </span>
      ) : null}
    </div>
  );

  return (
    <div
      className="relative flex min-w-0 flex-col items-center gap-3 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-3 sm:p-4"
      data-testid="music-card"
      data-playing={playing ? 'true' : 'false'}
      data-mood={mood?.id ?? ''}
    >
      {/* Instrumental background music picked by the host; no spoken
         content to caption. */}
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio ref={audioRef} preload="none" onEnded={next} data-testid="music-audio" />
      <div className="flex w-full flex-col items-center gap-2" data-testid="music-card-body">
        {avatar}
        <div className="flex w-full min-w-0 max-w-full flex-col text-center">
          <span className="truncate text-sm font-medium text-[var(--color-text)]" data-testid="music-name">
            {track ? guestName(track) : t('music')}
          </span>
          <span className="truncate text-xs text-[var(--color-text-secondary)]" data-testid="music-mood-label">
            {mood ? t(`moodLabel.${mood.id}`) : t('noMusic')}
          </span>
        </div>
      </div>
      {track && mood ? (
        <p className="text-center text-caption text-[var(--color-text-tertiary)]" data-testid="music-track">
          {playing ? t('nowPlaying') : t('nextUp')} —{' '}
          <a
            href={track.licenseUrl}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="underline-offset-2 hover:underline"
          >
            {track.license}
          </a>
        </p>
      ) : null}

      {menuOpen && canPick ? (
        <div
          className="absolute left-1/2 top-full z-20 mt-2 w-48 max-w-[calc(100vw-1rem)] -translate-x-1/2 rounded-[var(--radius-md)] border border-[var(--color-divider)] bg-[var(--color-surface)] p-2 text-sm shadow-lg"
          ref={menuRef}
          data-testid="music-menu-panel"
        >
          <p className="px-2 pb-1 text-xs text-[var(--color-text-tertiary)]">
            {isLive ? t('liveHelper') : t('preShowHelper')}
          </p>
          {MOODS.map((m) => {
            const selected = m.id === mood?.id;
            return (
              <button
                key={m.id}
                type="button"
                disabled={saving}
                onClick={() => void pick(m.id)}
                className={
                  'block w-full rounded-md px-2 py-1.5 text-left disabled:opacity-50 ' +
                  (selected
                    ? 'bg-[var(--color-accent-muted)] text-[var(--color-text)]'
                    : 'text-[var(--color-text)] hover:bg-[var(--color-ink-muted)]')
                }
                data-testid={`music-mood-${m.id}`}
              >
                {t(`moodLabel.${m.id}`)}
              </button>
            );
          })}
          {mood ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void pick(null)}
              className="w-full rounded-md px-2 py-1.5 text-left text-[var(--color-warning-text)] hover:bg-[var(--color-ink-muted)] disabled:opacity-50"
              data-testid="music-mood-remove"
            >
              {t('removeFromStage')}
            </button>
          ) : null}
          {error ? (
            <p role="alert" className="px-2 pt-1 text-xs text-[var(--color-live-text)]" data-testid="music-error">
              {error}
            </p>
          ) : null}
          {track ? (
            <p className="px-2 pt-1 text-xs text-[var(--color-text-tertiary)]" data-testid="music-copyright">
              {attribution(track)} —{' '}
              <a
                href={track.licenseUrl}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="underline-offset-2 hover:underline"
              >
                {t('licence')}
              </a>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default MusicCard;
