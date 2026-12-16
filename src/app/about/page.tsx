// src/app/about/page.tsx
//
// What the site is, how hosts/stations/shows work, what rabble stores in the
// user's PDS, the owner's bio, and how to reach support. FeedbackButton here
// is not decoration — SiteHeader's copy is `hidden sm:inline-flex`, so this
// page is the only route to feedback at phone width. No data of its own
// (#211), but SiteHeader reads the session cookie (#359), so this renders per
// request, not at build time.

import type { Metadata } from 'next';
import type { ReactElement } from 'react';
import { useTranslations } from 'next-intl';
import { SiteHeader } from '@/components/SiteHeaderServer';
import { Footer } from '@/components/Footer';
import { FeedbackButton } from '@/components/FeedbackButton';
import { Card, PageLayout } from '@/components/ui';

const ABOUT_TITLE = 'About — Rabble';
const ABOUT_DESCRIPTION = 'What rabble.radio is, how it works, and how to reach us.';
const SUPPORT_EMAIL = 'support@rabble.radio';

export const metadata: Metadata = {
  title: ABOUT_TITLE,
  description: ABOUT_DESCRIPTION,
};

// Records rabble writes to the user's own PDS, in the order they are met in a
// show's life. `href` points at the record type on a PDS browser; for rabble's
// own lexicons it points at the lexicon JSON in this repository instead.
type PdsRecord = {
  links: { nsid: string; href: string }[];
  whatKey: string;
  whenKey: string;
};

const PDS_RECORDS: PdsRecord[] = [
  {
    links: [
      {
        nsid: 'app.bsky.actor.status',
        href: 'https://pdsls.dev/lexicon/app.bsky.actor.status',
      },
    ],
    whatKey: 'actorStatusWhat',
    whenKey: 'actorStatusWhen',
  },
  {
    links: [
      {
        nsid: 'community.lexicon.calendar.event',
        href: 'https://pdsls.dev/lexicon/community.lexicon.calendar.event',
      },
    ],
    whatKey: 'calendarEventWhat',
    whenKey: 'calendarEventWhen',
  },
  {
    links: [
      {
        nsid: 'radio.rabble.show.recording',
        href: 'https://github.com/rothgar/rabble.radio/blob/main/lexicons/radio.rabble.show.recording.json',
      },
      {
        nsid: 'community.lexicon.media.audio.recording',
        href: 'https://github.com/rothgar/rabble.radio/blob/main/lexicons/community.lexicon.media.audio.recording.json',
      },
    ],
    whatKey: 'recordingWhat',
    whenKey: 'recordingWhen',
  },
  {
    links: [
      {
        nsid: 'app.bsky.graph.block',
        href: 'https://pdsls.dev/lexicon/app.bsky.graph.block',
      },
    ],
    whatKey: 'blockWhat',
    whenKey: 'blockWhen',
  },
];

// Standalone links in the record list get a full touch target; the inline
// links inside the "rabble's own account" sentence stay plain inline text.
const NSID_LINK_CLASS =
  'inline-flex min-h-touch items-center break-words text-[var(--color-accent-2-700)] hover:underline';
const NSID_INLINE_LINK_CLASS =
  'break-words text-[var(--color-accent-2-700)] hover:underline';

export default function AboutPage(): ReactElement {
  const t = useTranslations('AboutPage');
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <PageLayout className="max-w-xl">
        <header className="flex flex-col gap-2">
          <h1 className="text-display">{t('title')}</h1>
          <p className="text-body text-[var(--color-text-secondary)]">{t('intro')}</p>
        </header>

        <Card data-testid="about-how-it-works">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">{t('howItWorksTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t.rich('howItWorks', {
                strong: (chunks) => <strong>{chunks}</strong>,
              })}
            </p>
          </div>
        </Card>

        <Card data-testid="about-pds-records">
          <div className="flex flex-col gap-3">
            <h2 className="text-heading">{t('pdsTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('pdsIntro')}
            </p>
            <ul className="flex flex-col gap-3">
              {PDS_RECORDS.map((record) => (
                <li key={record.links[0].nsid} className="flex flex-col gap-1">
                  <p className="flex flex-wrap gap-x-3">
                    {record.links.map((link) => (
                      <a
                        key={link.nsid}
                        href={link.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={NSID_LINK_CLASS}
                        data-testid={`about-pds-nsid-${link.nsid.replace(/[^a-zA-Z0-9]/g, '-')}`}
                      >
                        {link.nsid}
                      </a>
                    ))}
                  </p>
                  <p className="text-body text-[var(--color-text-secondary)]">
                    {t(record.whatKey)}
                  </p>
                  <p className="text-body text-[var(--color-text-secondary)]">
                    {t(record.whenKey)}
                  </p>
                </li>
              ))}
            </ul>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t.rich('rabbleOwn', {
                appProfile: (chunks) => (
                  <a
                    href="https://pdsls.dev/lexicon/community.lexicon.app.profile"
                    target="_blank"
                    rel="noopener noreferrer"
                    className={NSID_INLINE_LINK_CLASS}
                  >
                    {chunks}
                  </a>
                ),
                feedPost: (chunks) => (
                  <a
                    href="https://pdsls.dev/lexicon/app.bsky.feed.post"
                    target="_blank"
                    rel="noopener noreferrer"
                    className={NSID_INLINE_LINK_CLASS}
                  >
                    {chunks}
                  </a>
                ),
              })}
            </p>
            <h2 className="text-heading">{t('notStoredTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('notStored')}
            </p>
          </div>
        </Card>

        <Card data-testid="about-justin">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">{t('whoBehindTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('whoBehindBio')}
            </p>
            <a
              href="https://justingarrison.com"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-touch w-fit items-center text-[var(--color-accent-2-700)] hover:underline"
              data-testid="about-justin-link"
            >
              {t('justinLink')}
            </a>
          </div>
        </Card>

        <Card data-testid="about-contact">
          <div className="flex flex-col gap-3">
            <h2 className="text-heading">{t('contactTitle')}</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              {t('contactLead')}
              <a
                href={`mailto:${SUPPORT_EMAIL}`}
                className="text-[var(--color-accent-2-700)] hover:underline"
                data-testid="about-contact-email"
              >
                {SUPPORT_EMAIL}
              </a>
              {t('contactTail')}
            </p>
            <FeedbackButton variant="text" className="w-fit" />
          </div>
        </Card>
      </PageLayout>
      <Footer />
    </div>
  );
}
