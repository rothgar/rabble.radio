'use client';

import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';

export interface ReactionBarProps {
  onReact: (emoji: string) => void;
}

const EMOJIS: readonly string[] = ['👍', '❤️', '😂', '🎉', '👏'];

export function ReactionBar({ onReact }: ReactionBarProps): ReactElement {
  const t = useTranslations('ReactionBar');
  return (
    <div
      className="flex items-center gap-1"
      data-testid="reaction-bar"
      role="toolbar"
      aria-label={t('sendReaction')}
    >
      {EMOJIS.map((emoji) => (
        <button
          key={emoji}
          type="button"
          onClick={() => onReact(emoji)}
          aria-label={t('reactWith', { emoji })}
          className="flex min-h-touch min-w-touch items-center justify-center rounded-full bg-[var(--color-surface)] text-base transition-colors hover:bg-[var(--color-ink-muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          data-testid={`reaction-${emoji}`}
        >
          <span aria-hidden>{emoji}</span>
        </button>
      ))}
    </div>
  );
}

export default ReactionBar;
