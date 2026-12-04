'use client';

// src/components/FollowHostButton.tsx
//
// "Follow this host" for every show they go live on, not just the one the
// viewer happens to be looking at. Signed in it toggles a host follow
// through POST /api/hosts/[did]/follow; signed out it links to login. When
// a follow is turned on we also ask the browser for notification
// permission so the ReminderToasts poller (and the push the host's go-live
// triggers) can raise a system notification.

import type { ReactElement } from 'react';
import { BellSimple, BellSimpleRinging } from '@phosphor-icons/react';
import { useTranslations } from 'next-intl';
import { FollowToggleButton } from '@/components/FollowToggleButton';

export interface FollowHostButtonProps {
  hostDid: string;
  hostName: string;
  isAuthenticated: boolean;
  following: boolean;
  size?: 'sm' | 'md' | 'lg';
  /** Where to send a signed-out visitor back to after they log in. */
  loginNext?: string;
  onChange?: (following: boolean) => void;
}

export function FollowHostButton({
  hostDid,
  hostName,
  isAuthenticated,
  following,
  size = 'md',
  loginNext,
  onChange,
}: FollowHostButtonProps): ReactElement {
  const t = useTranslations('FollowHostButton');
  return (
    <FollowToggleButton
      endpoint={`/api/hosts/${encodeURIComponent(hostDid)}/follow`}
      responseKey="following"
      isAuthenticated={isAuthenticated}
      active={following}
      signInHref={loginNext ? `/login?next=${encodeURIComponent(loginNext)}` : '/login'}
      size={size}
      onChange={onChange}
      icons={{ off: BellSimple, on: BellSimpleRinging }}
      testIdPrefix="follow-host"
      labels={{
        signIn: t('signIn', { name: hostName }),
        on: t('on', { name: hostName }),
        off: t('off', { name: hostName }),
        hintOn: t('hintOn', { name: hostName }),
        hintOff: t('hintOff', { name: hostName }),
        errorFallback: t('errorFallback'),
      }}
    />
  );
}

export default FollowHostButton;
