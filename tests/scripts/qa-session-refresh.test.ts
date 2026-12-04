// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { renewedCookie } from '../../scripts/qa-session-refresh.mjs';

// scripts/qa-session-refresh.mjs: picking the renewed session cookie out of
// /api/me's Set-Cookie headers.

describe('renewedCookie', () => {
  it('returns the new bs_spaces_session value', () => {
    expect(
      renewedCookie([
        'other=1; Path=/',
        'bs_spaces_session=Fe26.2*1*abc~2; Path=/; Max-Age=2591940; HttpOnly; Secure; SameSite=Lax',
      ]),
    ).toBe('Fe26.2*1*abc~2');
  });

  it('is null when the app sent no new cookie', () => {
    expect(renewedCookie([])).toBeNull();
    expect(renewedCookie(undefined)).toBeNull();
    expect(renewedCookie(['bs_spaces_session_other=x; Path=/'])).toBeNull();
  });

  it('is null for a deletion, so a sign-out never overwrites the stored cookie', () => {
    expect(renewedCookie(['bs_spaces_session=; Path=/; Max-Age=0'])).toBeNull();
    expect(renewedCookie(['bs_spaces_session=Fe26.2*x; Path=/; max-age=0'])).toBeNull();
  });
});
