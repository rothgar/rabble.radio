'use client';

/* PROTOTYPE ONLY — evidence for the issue #352 design comment. Not for merge.
   Every button below is copied from its real source with its real classes, so
   "today" is literally what ships on main and "proposed" is the one-line diff. */

import { useState, type ReactElement, type ReactNode } from 'react';
import { Broadcast, StopCircle } from '@phosphor-icons/react';

type Phase = 'idle' | 'out' | 'in' | 'off';

function SignalMark({ phase = 'idle', size = 16 }: { phase?: Phase; size?: number }): ReactElement {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      aria-hidden
      style={{ overflow: 'visible' }}
      className={`signal-mark signal-${phase}`}
    >
      <circle cx="12" cy="12" r="2.4" fill="currentColor" stroke="none" />
      <path className="arc arc-inner" d="M9 8.6 A 4.5 4.5 0 0 0 9 15.4" />
      <path className="arc arc-inner" d="M15 8.6 A 4.5 4.5 0 0 1 15 15.4" />
      <path className="arc arc-outer" d="M6 5.8 A 8.5 8.5 0 0 0 6 18.2" />
      <path className="arc arc-outer" d="M18 5.8 A 8.5 8.5 0 0 1 18 18.2" />
    </svg>
  );
}

function Frame({ anim, at, label }: { anim: 'out' | 'in' | 'off'; at: number; label: string }) {
  return (
    <div className="flex flex-col items-center gap-1">
      <div className={`strip-frame strip-${anim}`} style={{ ['--at' as string]: `${at}ms` }}>
        <SignalMark size={30} />
      </div>
      <span className="text-[10px] text-[var(--color-text-tertiary)]">{label}</span>
    </div>
  );
}

function Row({ title, note, today, proposed }: { title: string; note: string; today: ReactNode; proposed: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border-t border-[var(--color-divider)] pt-3 first:border-0 first:pt-0">
      <p className="text-label font-semibold">{title}</p>
      <p className="text-[11px] leading-snug text-[var(--color-text-secondary)]">{note}</p>
      <div className="grid grid-cols-[52px_1fr] items-center gap-x-2 gap-y-2">
        <span className="text-[10px] text-[var(--color-text-tertiary)]">today</span>
        <div className="flex flex-wrap items-center gap-2">{today}</div>
        <span className="text-[10px] text-[var(--color-text-tertiary)]">pressed</span>
        <div className="flex flex-wrap items-center gap-2 force-press">{proposed}</div>
        <span className="text-[10px] text-[var(--color-text-tertiary)]">proposed</span>
        <div className="flex flex-wrap items-center gap-2">{proposed}</div>
      </div>
    </div>
  );
}

const CSS = `
nextjs-portal { display: none !important; }
:root { --ease-spring: cubic-bezier(0.34, 1.8, 0.64, 1); }

.signal-mark, .signal-mark .arc { transform-box: view-box; transform-origin: center; }
.signal-mark .arc { animation: none; }

@keyframes signal-out { from { transform: scale(0.3); opacity: 0; } to { transform: scale(1); opacity: 1; } }
@keyframes signal-in  { from { transform: scale(1.5); opacity: 0; } to { transform: scale(1); opacity: 1; } }

@media (prefers-reduced-motion: no-preference) {
  .signal-out .arc-inner { animation: signal-out 520ms var(--ease-spring) both; }
  .signal-out .arc-outer { animation: signal-out 520ms var(--ease-spring) 90ms both; }
  .signal-in  .arc-outer { animation: signal-in 420ms cubic-bezier(0.2,0.8,0.3,1) both; }
  .signal-in  .arc-inner { animation: signal-in 420ms cubic-bezier(0.2,0.8,0.3,1) 80ms both; }
  .signal-off .arc       { animation: signal-out 240ms ease-in reverse both; }
}
.signal-off .arc { opacity: 0; }

.strip-frame .arc { animation-play-state: paused; animation-fill-mode: both; animation-delay: calc(-1 * var(--at)); }
.strip-out .arc { animation-name: signal-out; animation-duration: 520ms; animation-timing-function: var(--ease-spring); }
.strip-out .arc-outer { animation-delay: calc(90ms - var(--at)); }
.strip-in  .arc { animation-name: signal-in; animation-duration: 420ms; animation-timing-function: cubic-bezier(0.2,0.8,0.3,1); }
.strip-in  .arc-inner { animation-delay: calc(80ms - var(--at)); }
.strip-off .arc { animation-name: signal-out; animation-duration: 240ms; animation-timing-function: ease-in; animation-direction: reverse; }
.strip-frame { display:flex; align-items:center; justify-content:center; width:46px; height:46px;
  border:1.5px solid var(--color-border); border-radius: var(--radius-sm); color: var(--color-text); }

/* press travel: the proposed addition, and a way to show it in a still */
.press:active, .force-press .press { opacity: .8; transform: translateY(1px); }
`;

export default function ProtoMotion(): ReactElement {
  const [onAir, setOnAir] = useState(false);
  const [air, setAir] = useState<Phase>('idle');
  const [listen, setListen] = useState<Phase>('idle');
  const [join, setJoin] = useState<Phase>('idle');
  const [studio, setStudio] = useState<Phase>('idle');
  const [start, setStart] = useState<Phase>('idle');
  const bump = (set: (p: Phase) => void, p: Phase) => {
    set('idle');
    requestAnimationFrame(() => requestAnimationFrame(() => set(p)));
  };

  // real class strings from main
  const PRIMARY = 'inline-flex items-center justify-center rounded-sm font-semibold transition-colors duration-150 border border-[var(--color-border)] bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)] active:opacity-80 min-h-touch px-4 text-body gap-2';
  const DANGER = 'inline-flex items-center justify-center rounded-sm font-semibold transition-colors duration-150 border border-[var(--color-error)] bg-[var(--color-error-muted)] text-[var(--color-error-text)] active:opacity-80 min-h-touch px-4 text-body gap-2';
  const OUTLINE = 'gap-2 inline-flex min-h-touch items-center justify-center rounded-[var(--radius-md)] border border-[var(--color-border-strong)] px-4 text-sm font-medium text-[var(--color-text)] transition-colors duration-150 hover:bg-[var(--color-surface-raised)] active:opacity-80';
  const LISTEN = 'gap-2 inline-flex min-h-touch items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-accent)] px-4 text-sm font-semibold text-white transition-colors duration-150 hover:bg-[var(--color-accent-hover)] active:opacity-80';
  const CARD_LISTEN = 'inline-flex min-h-touch items-center justify-center gap-1.5 rounded-md px-3 text-sm font-semibold bg-[var(--color-live)] text-white transition-colors duration-150 active:opacity-80';
  const ACTION_BTN = 'inline-flex min-h-touch min-w-0 flex-1 items-center justify-center gap-2 rounded-full px-3 py-2 text-sm font-semibold transition-colors duration-150 active:opacity-80';

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-4 p-4">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      <h1 className="text-heading">#352 — button motion</h1>

      <section className="flex flex-col gap-3 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
        <h2 className="text-title">The vocabulary</h2>
        <p className="text-[11px] leading-snug text-[var(--color-text-secondary)]">
          One shape — the signal arc — in three directions. Out: you are transmitting.
          In: you are tuned in. Reverse: you stopped.
        </p>
        <p className="text-[11px] font-semibold">signal-out · 520ms · spring</p>
        <div className="flex justify-between gap-1">
          <Frame anim="out" at={0} label="0" />
          <Frame anim="out" at={60} label="60" />
          <Frame anim="out" at={130} label="130" />
          <Frame anim="out" at={250} label="250" />
          <Frame anim="out" at={520} label="520" />
        </div>
        <p className="text-[11px] font-semibold">signal-in · 420ms · ease-out</p>
        <div className="flex justify-between gap-1">
          <Frame anim="in" at={20} label="20" />
          <Frame anim="in" at={110} label="110" />
          <Frame anim="in" at={200} label="200" />
          <Frame anim="in" at={300} label="300" />
          <Frame anim="in" at={420} label="420" />
        </div>
        <p className="text-[11px] font-semibold">signal-out reversed · 240ms · going off air</p>
        <div className="flex justify-between gap-1">
          <Frame anim="off" at={0} label="0" />
          <Frame anim="off" at={60} label="60" />
          <Frame anim="off" at={120} label="120" />
          <Frame anim="off" at={180} label="180" />
          <Frame anim="off" at={240} label="240" />
        </div>
      </section>

      <section className="flex flex-col gap-3 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] p-3">
        <h2 className="text-title">Every affected control</h2>

        <Row
          title="Start a show — StartShowButton, CreateSpaceForm submit"
          note="signal-out: the show now exists and the studio is opening."
          today={<button type="button" className={PRIMARY}>Start a show</button>}
          proposed={
            <button type="button" className={`${PRIMARY} press`} onClick={() => bump(setStart, 'out')}>
              <SignalMark phase={start} />
              Start a show
            </button>
          }
        />

        <Row
          title="On air / Go off air — BottomControlBar"
          note="signal-out on going on air; the same keyframe reversed, 240ms, on going off."
          today={
            <button type="button" className={`${ACTION_BTN} bg-[var(--color-live)] text-white`}>
              <Broadcast size={16} weight="bold" />
              <span className="truncate">On air</span>
            </button>
          }
          proposed={
            <button
              type="button"
              className={`${ACTION_BTN} press ${onAir ? 'border border-[var(--color-live-border)] bg-[var(--color-live-muted)] text-[var(--color-live-text)]' : 'bg-[var(--color-live)] text-white'}`}
              onClick={() => {
                bump(setAir, onAir ? 'off' : 'out');
                setOnAir((v) => !v);
              }}
            >
              <SignalMark phase={air} />
              <span className="truncate">{onAir ? 'Go off air' : 'On air'}</span>
            </button>
          }
        />

        <Row
          title="Listen — SpacePageClient, anonymous"
          note="signal-in: the stream arrived."
          today={<button type="button" className={LISTEN}>Listen</button>}
          proposed={
            <button type="button" className={`${LISTEN} press`} onClick={() => bump(setListen, 'in')}>
              <SignalMark phase={listen} />
              Listen
            </button>
          }
        />

        <Row
          title="Join the show / Join — SpacePageClient"
          note="signal-in."
          today={<button type="button" className={OUTLINE}>Join the show</button>}
          proposed={
            <button type="button" className={`${OUTLINE} press`} onClick={() => bump(setJoin, 'in')}>
              <SignalMark phase={join} />
              Join the show
            </button>
          }
        />

        <Row
          title="Open the studio — SpacePageClient, host"
          note="signal-in."
          today={<button type="button" className={OUTLINE}>Open the studio</button>}
          proposed={
            <button type="button" className={`${OUTLINE} press`} onClick={() => bump(setStudio, 'in')}>
              <SignalMark phase={studio} />
              Open the studio
            </button>
          }
        />

        <Row
          title="Listen / Join / Replay / Notify me — ShowListCard"
          note="Press travel only. A list of ten cards firing ten marks is ambient motion; the row is a link, not the moment."
          today={<button type="button" className={CARD_LISTEN}>Listen</button>}
          proposed={<button type="button" className={`${CARD_LISTEN} press`}>Listen</button>}
        />

        <Row
          title="Close station — DeleteSpaceButton"
          note="Press travel only, deliberately. Destroying a station is not a moment to delight in."
          today={
            <button type="button" className={DANGER}>
              <StopCircle size={16} weight="fill" />
              Close station
            </button>
          }
          proposed={
            <button type="button" className={`${DANGER} press`}>
              <StopCircle size={16} weight="fill" />
              Close station
            </button>
          }
        />
      </section>
    </main>
  );
}
