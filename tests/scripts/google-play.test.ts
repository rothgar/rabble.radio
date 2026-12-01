// tests/scripts/google-play.test.ts
//
// uploadBundle() from scripts/lib/google-play.mjs against a stubbed fetch:
// the token mint plus the four androidpublisher calls (edits insert, bundle
// upload, track update, commit) in order, with the right bodies, and that
// the service account's private key is never sent anywhere but the signed
// token assertion (never the literal key material).

import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { uploadBundle } from '../../scripts/lib/google-play.mjs';

const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const serviceAccountJson = JSON.stringify({ client_email: 'play@example.iam.gserviceaccount.com', private_key: privateKey });

let dir: string | null = null;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = null;
});

describe('uploadBundle', () => {
  it('walks token -> edits -> bundle -> track -> commit and never leaks the key', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'google-play-'));
    const aabPath = path.join(dir, 'app-release.aab');
    writeFileSync(aabPath, Buffer.from('fake-bundle-bytes'));

    const calls: { url: string; method: string; body?: string }[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      const body = typeof init.body === 'string' ? init.body : init.body instanceof Buffer ? '<binary>' : undefined;
      calls.push({ url, method: init.method ?? 'GET', body });
      if (url === 'https://oauth2.googleapis.com/token') {
        return new Response(JSON.stringify({ access_token: 'tok' }));
      }
      if (url.endsWith('/applications/radio.rabble.android/edits')) {
        return new Response(JSON.stringify({ id: 'edit1' }));
      }
      if (url.includes('/edits/edit1/bundles?uploadType=media')) {
        return new Response(JSON.stringify({ versionCode: 42 }));
      }
      if (url.endsWith('/edits/edit1/tracks/internal')) {
        return new Response(JSON.stringify({}));
      }
      if (url.endsWith('/edits/edit1:commit')) {
        return new Response(JSON.stringify({ id: 'edit1' }));
      }
      throw new Error(`unexpected call: ${init.method ?? 'GET'} ${url}`);
    });

    const result = await uploadBundle({ serviceAccountJson, packageName: 'radio.rabble.android', track: 'internal', aabPath, fetchImpl });

    expect(result).toEqual({ versionCode: 42, track: 'internal' });
    expect(calls).toHaveLength(5);
    expect(calls.map((c) => c.method)).toEqual(['POST', 'POST', 'POST', 'PUT', 'POST']);
    expect(calls[1].url).toBe('https://androidpublisher.googleapis.com/androidpublisher/v3/applications/radio.rabble.android/edits');
    expect(calls[2].url).toBe(
      'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/radio.rabble.android/edits/edit1/bundles?uploadType=media'
    );
    expect(calls[2].body).toBe('<binary>');
    expect(JSON.parse(calls[3].body!)).toEqual({ track: 'internal', releases: [{ versionCodes: ['42'], status: 'completed' }] });
    expect(calls[4].url).toBe('https://androidpublisher.googleapis.com/androidpublisher/v3/applications/radio.rabble.android/edits/edit1:commit');

    // The private key signs the token assertion; it never travels as itself.
    const keySnippet = privateKey.split('\n')[1];
    const transcript = JSON.stringify(calls);
    expect(transcript).not.toContain(keySnippet);
    expect(transcript).not.toContain(serviceAccountJson);
  });
});
