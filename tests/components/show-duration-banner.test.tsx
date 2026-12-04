// tests/components/show-duration-banner.test.tsx

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { ShowDurationBanner } from '@/components/ShowDurationBanner';

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ShowDurationBanner', () => {
  it('renders nothing when off air (no endsAt)', () => {
    render(<ShowDurationBanner endsAt={null} />);
    expect(screen.queryByTestId('show-duration-countdown')).toBeNull();
  });

  it('renders nothing more than 10 minutes before the deadline', () => {
    render(<ShowDurationBanner endsAt={new Date('2026-12-04T12:11:00Z').toISOString()} />);
    expect(screen.queryByTestId('show-duration-countdown')).toBeNull();
  });

  it('shows the countdown inside the last 10 minutes, as a status (not a warning)', () => {
    render(<ShowDurationBanner endsAt={new Date('2026-12-04T12:09:00Z').toISOString()} />);
    const el = screen.getByTestId('show-duration-countdown');
    expect(el.textContent).toContain('9:00');
    expect(el.getAttribute('role')).toBe('status');
  });

  it('switches to a warning inside the last 5 minutes', () => {
    render(<ShowDurationBanner endsAt={new Date('2026-12-04T12:04:00Z').toISOString()} />);
    const el = screen.getByTestId('show-duration-countdown');
    expect(el.textContent).toContain('4:00');
    expect(el.getAttribute('role')).toBe('alert');
  });

  it('counts down as time passes', () => {
    render(<ShowDurationBanner endsAt={new Date('2026-12-04T12:05:00Z').toISOString()} />);
    expect(screen.getByTestId('show-duration-countdown').textContent).toContain('5:00');
    act(() => {
      vi.advanceTimersByTime(30_000);
    });
    expect(screen.getByTestId('show-duration-countdown').textContent).toContain('4:30');
  });

  it('calls onLimitReached exactly once when the countdown reaches zero', () => {
    const onLimitReached = vi.fn();
    render(
      <ShowDurationBanner endsAt={new Date('2026-12-04T12:00:05Z').toISOString()} onLimitReached={onLimitReached} />
    );
    expect(onLimitReached).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(onLimitReached).toHaveBeenCalledTimes(1);
    act(() => {
      vi.advanceTimersByTime(5_000);
    });
    expect(onLimitReached).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('show-duration-countdown').textContent).toBe('This show has reached its time limit.');
  });

  it('never calls onLimitReached when there is no deadline', () => {
    const onLimitReached = vi.fn();
    render(<ShowDurationBanner endsAt={null} onLimitReached={onLimitReached} />);
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(onLimitReached).not.toHaveBeenCalled();
  });
});
