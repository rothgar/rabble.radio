// scripts/lib/google-play.mjs
//
// Tiny Play Developer API client: a service-account JWT-bearer assertion
// (RS256, via jose — the same package auth.ts already depends on) traded for
// an OAuth2 access token, then the four androidpublisher/v3 calls that move a
// signed .aab onto a testing track (mirrors ios/scripts/asc.py, which
// hand-rolls the App Store Connect client for the same reason: no new
// dependency for one authenticated API).

import { readFileSync } from 'node:fs';
import { SignJWT, importPKCS8 } from 'jose';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3';
// Media uploads (the .aab bytes) go to Google's upload host; the plain API
// host parses every body as JSON and answers 400 "Unexpected token. PK".
const UPLOAD_API = 'https://androidpublisher.googleapis.com/upload/androidpublisher/v3';
const SCOPE = 'https://www.googleapis.com/auth/androidpublisher';

async function mintAccessToken(serviceAccountJson, fetchImpl) {
  const { client_email: clientEmail, private_key: privateKey } = JSON.parse(serviceAccountJson);
  const key = await importPKCS8(privateKey, 'RS256');
  const now = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ scope: SCOPE })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(clientEmail)
    .setSubject(clientEmail)
    .setAudience(TOKEN_URL)
    .setIssuedAt(now)
    .setExpirationTime(now + 3600)
    .sign(key);

  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Play token request failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  return JSON.parse(text).access_token;
}

async function call(fetchImpl, token, method, path, body) {
  const res = await fetchImpl(`${body instanceof Buffer ? UPLOAD_API : API}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body instanceof Buffer ? { 'content-type': 'application/octet-stream' } : body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body instanceof Buffer ? body : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Play API ${method} ${path} failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/**
 * Upload a signed .aab to one Play testing track.
 * `serviceAccountJson` is the service account key file's contents (a JSON
 * string), never written to disk and never logged. Returns the versionCode
 * and track Play recorded.
 */
export async function uploadBundle({ serviceAccountJson, packageName, track, aabPath, fetchImpl = fetch }) {
  const token = await mintAccessToken(serviceAccountJson, fetchImpl);
  const edit = await call(fetchImpl, token, 'POST', `/applications/${packageName}/edits`);
  const bundle = await call(
    fetchImpl,
    token,
    'POST',
    `/applications/${packageName}/edits/${edit.id}/bundles?uploadType=media`,
    readFileSync(aabPath)
  );
  await call(fetchImpl, token, 'PUT', `/applications/${packageName}/edits/${edit.id}/tracks/${track}`, {
    track,
    releases: [{ versionCodes: [String(bundle.versionCode)], status: 'completed' }],
  });
  await call(fetchImpl, token, 'POST', `/applications/${packageName}/edits/${edit.id}:commit`);
  return { versionCode: bundle.versionCode, track };
}
