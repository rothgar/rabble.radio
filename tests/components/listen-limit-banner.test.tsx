// tests/components/listen-limit-banner.test.tsx

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { ListenLimitBanner } from '@/components/ListenLimitBanner';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ListenLimitBanner', () => {
  it('renders nothing when unlimited (no secondsLeft)', () => {
    render(<ListenLimitBanner secondsLeft={null} />);
    expect(screen.queryByTestId('listen-limit-countdown')).toBeNull();
  });

  it('renders nothing more than 10 minutes before the limit', () => {
    render(<ListenLimitBanner secondsLeft={11 * 60} />);
    expect(screen.queryByTestId('listen-limit-countdown')).toBeNull();
  });

  it('shows the countdown inside the last 10 minutes, as a status (not a warning)', () => {
    render(<ListenLimitBanner secondsLeft={9 * 60} />);
    const el = screen.getByTestId('listen-limit-countdown');
    expect(el.textContent).toContain('9:00');
    expect(el.getAttribute('role')).toBe('status');
  });

  it('switches to a warning inside the last 5 minutes', () => {
    render(<ListenLimitBanner secondsLeft={4 * 60} />);
    const el = screen.getByTestId('listen-limit-countdown');
    expect(el.textContent).toContain('4:00');
    expect(el.getAttribute('role')).toBe('alert');
  });

  it('counts down as time passes', () => {
    render(<ListenLimitBanner secondsLeft={5 * 60} />);
    expect(screen.getByTestId('listen-limit-countdown').textContent).toContain('5:00');
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByTestId('listen-limit-countdown').textContent).toContain('4:30');
  });

  it('calls onLimitReached exactly once when the countdown reaches zero', () => {
    const onLimitReached = vi.fn();
    render(<ListenLimitBanner secondsLeft={5} onLimitReached={onLimitReached} />);
    expect(onLimitReached).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(onLimitReached).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(onLimitReached).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('listen-limit-countdown').textContent).toBe("You've used your listening time this week.");
  });

  it('never calls onLimitReached when the plan is unlimited', () => {
    const onLimitReached = vi.fn();
    render(<ListenLimitBanner secondsLeft={null} onLimitReached={onLimitReached} />);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(onLimitReached).not.toHaveBeenCalled();
  });

  describe('anonymous variant (issue #865)', () => {
    it('counts down the five-minute budget with sign-in copy', () => {
      render(<ListenLimitBanner variant="anonymous" secondsLeft={4 * 60} />);
      const el = screen.getByTestId('listen-limit-countdown');
      expect(el.textContent).toBe(
        'You have 4:00 of anonymous listening left. Sign in to keep listening.'
      );
      // The whole anonymous budget fits inside the warning window.
      expect(el.getAttribute('role')).toBe('alert');
    });

    it('switches to the sign-in prompt and fires onLimitReached at zero', () => {
      const onLimitReached = vi.fn();
      render(
        <ListenLimitBanner variant="anonymous" secondsLeft={3} onLimitReached={onLimitReached} />
      );
      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      expect(onLimitReached).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('listen-limit-countdown').textContent).toBe(
        'Your anonymous listening time is up. Sign in to keep listening.'
      );
    });
  });
});
