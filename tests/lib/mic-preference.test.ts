// tests/lib/mic-preference.test.ts

import { describe, it, expect, beforeEach } from 'vitest';
import { MIC_STORAGE_KEY, readMicPreference, writeMicPreference } from '@/lib/mic-preference';

beforeEach(() => {
  window.localStorage.clear();
});

describe('mic-preference', () => {
  it('defaults to enabled with no stored preference', () => {
    expect(readMicPreference()).toEqual({ enabled: true, deviceId: undefined });
  });

  it('round-trips a written preference', () => {
    writeMicPreference({ enabled: false, deviceId: 'mic-1' });
    expect(window.localStorage.getItem(MIC_STORAGE_KEY)).toBe(
      JSON.stringify({ enabled: false, deviceId: 'mic-1' })
    );
    expect(readMicPreference()).toEqual({ enabled: false, deviceId: 'mic-1' });
  });

  it('treats anything but an explicit `enabled: false` as enabled', () => {
    window.localStorage.setItem(MIC_STORAGE_KEY, JSON.stringify({ deviceId: 'mic-1' }));
    expect(readMicPreference()).toEqual({ enabled: true, deviceId: 'mic-1' });
  });

  it('falls back to the default on malformed JSON', () => {
    window.localStorage.setItem(MIC_STORAGE_KEY, 'not json');
    expect(readMicPreference()).toEqual({ enabled: true, deviceId: undefined });
  });

  it('drops a non-string deviceId instead of throwing', () => {
    window.localStorage.setItem(MIC_STORAGE_KEY, JSON.stringify({ enabled: true, deviceId: 42 }));
    expect(readMicPreference()).toEqual({ enabled: true, deviceId: undefined });
  });

  it('reading and writing degrade quietly in private mode (storage throws)', () => {
    const real = window.localStorage;
    const blocked: Storage = {
      ...real,
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    Object.defineProperty(window, 'localStorage', { value: blocked, configurable: true });

    try {
      expect(() => writeMicPreference({ enabled: false })).not.toThrow();
      expect(readMicPreference()).toEqual({ enabled: true, deviceId: undefined });
    } finally {
      Object.defineProperty(window, 'localStorage', { value: real, configurable: true });
    }
  });
});
