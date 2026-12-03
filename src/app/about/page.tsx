// src/app/about/page.tsx
//
// What the site is, how hosts/stations/shows work, the owner's bio, and
// how to reach support. FeedbackButton here is not decoration — SiteHeader's
// copy is `hidden sm:inline-flex`, so this page is the only route to
// feedback at phone width. No data of its own (#211), but SiteHeader reads
// the session cookie (#359), so this renders per request, not at build time.

import type { Metadata } from 'next';
import type { ReactElement } from 'react';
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

export default function AboutPage(): ReactElement {
  return (
    <div className="flex min-h-screen flex-col">
      <SiteHeader />
      <PageLayout className="max-w-xl">
        <header className="flex flex-col gap-2">
          <h1 className="text-display">About</h1>
          <p className="text-body text-[var(--color-text-secondary)]">
            Rabble Radio is live audio shows: sign in with your account, and
            listen to anyone on air right now — no account needed to tune in.
          </p>
        </header>

        <Card data-testid="about-how-it-works">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">How it works</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              A <strong>host</strong> is an account that creates a{' '}
              <strong>station</strong> — the durable place a show comes back
              to, like a radio station&apos;s call sign. A <strong>show</strong>{' '}
              is one live run of that station: the host and anyone they bring
              on stage, talking live, with everyone else listening in.
            </p>
          </div>
        </Card>

        <Card data-testid="about-justin">
          <div className="flex flex-col gap-2">
            <h2 className="text-heading">Who&apos;s behind it</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              Justin serves as Field CTO at Sidero Labs and hosts the Fork
              Around and Find Out podcast. He has been called the Steven
              Spielberg of Cloud Native and the Bill Nye of tech. His career
              includes contributions to Oscar-winning films, the Disney+
              streaming platform, and Amazon EKS. In his free time, Justin
              enjoys building modern-retro computers and watching Moana.
            </p>
            <a
              href="https://justingarrison.com"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-touch w-fit items-center text-[var(--color-accent-2-700)] hover:underline"
              data-testid="about-justin-link"
            >
              JustinGarrison.com
            </a>
            <a
              href="https://ko-fi.com/jgarr"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-touch w-fit items-center text-[var(--color-accent-2-700)] hover:underline"
              data-testid="about-kofi-link"
            >
              Support on Ko-fi
            </a>
          </div>
        </Card>

        <Card data-testid="about-contact">
          <div className="flex flex-col gap-3">
            <h2 className="text-heading">Get in touch</h2>
            <p className="text-body text-[var(--color-text-secondary)]">
              Questions or support: email{' '}
              <a
                href={`mailto:${SUPPORT_EMAIL}`}
                className="text-[var(--color-accent-2-700)] hover:underline"
                data-testid="about-contact-email"
              >
                {SUPPORT_EMAIL}
              </a>
              . Found a bug or have an idea? Send it straight from here.
            </p>
            <FeedbackButton variant="text" className="w-fit" />
          </div>
        </Card>
      </PageLayout>
      <Footer />
    </div>
  );
}
