'use client';

// src/components/ShowFollowButton.tsx
//
// "Follow this show" — notified only when this exact named show goes live
// as its host, not the host's other shows or guest appearances elsewhere.
// Signed in it toggles a show follow through POST /api/spaces/[id]/follow;
// signed out it links to login. When a follow is turned on we also ask the
// browser for notification permission so the ReminderToasts poller (and
// the push the host's go-live triggers) can raise a system notification.

import type { ReactElement } from 'react';
import { BellSimple, BellSimpleRinging } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import { FollowToggleButton } from '@/components/FollowToggleButton';

export interface ShowFollowButtonProps {
  spaceId: string;
  showTitle: string;
  isAuthenticated: boolean;
  following: boolean;
  size?: 'sm' | 'md' | 'lg';
  /** Where to send a signed-out visitor back to after they log in. */
  loginNext?: string;
  /** Full radius, matching the show page's round join/follow row. */
  pill?: boolean;
  /** Whether to render the helper line under the button. */
  showHint?: boolean;
  onChange?: (following: boolean) => void;
}

export function ShowFollowButton({
  spaceId,
  showTitle,
  isAuthenticated,
  following,
  size = 'md',
  loginNext,
  pill = false,
  showHint = true,
  onChange,
}: ShowFollowButtonProps): ReactElement {
  const t = useTranslations('ShowFollowButton');
  return (
    <FollowToggleButton
      endpoint={`/api/spaces/${encodeURIComponent(spaceId)}/follow`}
      responseKey="following"
      isAuthenticated={isAuthenticated}
      active={following}
      signInHref={loginNext ? `/login?next=${encodeURIComponent(loginNext)}` : '/login'}
      size={size}
      pill={pill}
      showHint={showHint}
      onChange={onChange}
      icons={{ off: BellSimple, on: BellSimpleRinging }}
      testIdPrefix="follow-show"
      labels={{
        signIn: t('signIn', { title: showTitle }),
        on: t('on', { title: showTitle }),
        off: t('off', { title: showTitle }),
        hintOn: t('hintOn', { title: showTitle }),
        hintOff: t('hintOff', { title: showTitle }),
        errorFallback: t('errorFallback'),
      }}
    />
  );
}

export default ShowFollowButton;
