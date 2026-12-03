// src/lib/mic-preference.ts
//
// The host's microphone choice, persisted locally so joining a show doesn't
// prompt for the microphone every time (issue #443). Same shape as
// ThemeToggle's `rabble-theme` key: a plain localStorage value, read at join
// time and written whenever the host deliberately mutes or unmutes.

export const MIC_STORAGE_KEY = 'rabble-mic';

export interface MicPreference {
  /** False once the host has deliberately muted; true (the default) otherwise. */
  enabled: boolean;
  /** The input device last used, if known. A stale id is a harmless "ideal"
   * constraint: the browser falls back to the default device on its own. */
  deviceId?: string;
}

const DEFAULT_PREFERENCE: MicPreference = { enabled: true };

export function readMicPreference(): MicPreference {
  try {
    const raw = window.localStorage.getItem(MIC_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCE;
    const parsed = JSON.parse(raw) as Partial<MicPreference>;
    return {
      enabled: parsed.enabled !== false,
      deviceId: typeof parsed.deviceId === 'string' ? parsed.deviceId : undefined,
    };
  } catch {
    return DEFAULT_PREFERENCE;
  }
}

export function writeMicPreference(pref: MicPreference): void {
  try {
    window.localStorage.setItem(MIC_STORAGE_KEY, JSON.stringify(pref));
  } catch {
    /* private mode: the choice lasts for this session only */
  }
}
