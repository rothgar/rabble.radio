'use client';

// src/components/CoHostInviteCards.tsx
//
// The co-host invitations awaiting the signed-in user's answer (issue #682),
// rendered on the /me page. Each card lets the viewer accept or decline; a
// successful answer removes the card from the list.

import { useState, type ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Card } from '@/components/ui';

/** One pending co-host invitation, as returned by GET /api/me/shows. */
export interface CoHostInvite {
  spaceId: string;
  spaceTitle: string;
  hostDid: string;
  hostHandle: string;
  invitedAt: string;
}

export function CoHostInviteCards({ invites: initialInvites }: { invites: CoHostInvite[] }): ReactElement | null {
  const t = useTranslations('MePage');
  const [invites, setInvites] = useState(initialInvites);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (invites.length === 0) return null;

  const respond = async (spaceId: string, action: 'accept' | 'decline') => {
    setBusyId(spaceId);
    setError(null);
    try {
      const res = await fetch(`/api/spaces/${encodeURIComponent(spaceId)}/cohosts`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        message?: string;
      };
      if (!res.ok || !body.ok) {
        throw new Error(body.message || body.error || `HTTP ${res.status}`);
      }
      // The invite is answered: drop it from the list.
      setInvites((prev) => prev.filter((i) => i.spaceId !== spaceId));
    } catch (err) {
      setError(err instanceof Error ? err.message : t('coHostInviteError'));
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="flex flex-col gap-3" data-testid="me-cohost-invites">
      <h2 className="text-title font-semibold">{t('coHostInvitesTitle')}</h2>
      {error ? (
        <p role="alert" className="text-caption text-[var(--color-live-text)]" data-testid="cohost-invite-error">
          {error}
        </p>
      ) : null}
      <div className="flex flex-col gap-2">
        {invites.map((inv) => {
          const busy = busyId === inv.spaceId;
          return (
            <Card key={inv.spaceId} className="flex flex-col gap-2" data-testid={`cohost-invite-${inv.spaceId}`}>
              <p className="text-label text-[var(--color-text)]">
                {t('coHostInviteFrom', { host: inv.hostHandle, show: inv.spaceTitle })}
              </p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    void respond(inv.spaceId, 'accept');
                  }}
                  data-testid="cohost-invite-accept"
                >
                  {t('acceptInvite')}
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    void respond(inv.spaceId, 'decline');
                  }}
                  data-testid="cohost-invite-decline"
                >
                  {t('declineInvite')}
                </Button>
              </div>
            </Card>
          );
        })}
      </div>
    </section>
  );
}

export default CoHostInviteCards;
