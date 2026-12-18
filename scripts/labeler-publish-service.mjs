#!/usr/bin/env node
// scripts/labeler-publish-service.mjs
//
// Publishes the labeler's `app.bsky.labeler.service` record to its Bluesky
// account. The record lists the label values the labeler issues — Rabble's
// topic categories as slugs, read from src/lib/tags.ts so the two never drift —
// each with an English and a Japanese name, severity "inform", no blurs, and a
// "warn" default setting.
//
// Auth is an *app password* (not the account password), read from an env var:
//
//   ATPROPO_PASSWORD=... node scripts/labeler-publish-service.mjs
//
// Optional env:
//   ATPROPO_HANDLE  the account handle            (default: labeler.rabble.radio)
//   ATPROPO_PDS     the PDS base URL             (default: https://bsky.social)
//   ATPROPO_PASSWORD / BSKY_APP_PASSWORD         the app password (required)

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));

const PDS = (process.env.ATPROPO_PDS || 'https://bsky.social').replace(/\/+$/, '');
const HANDLE = process.env.ATPROPO_HANDLE || 'labeler.rabble.radio';
const PASSWORD = process.env.ATPROPO_PASSWORD || process.env.BSKY_APP_PASSWORD || '';

if (!PASSWORD) {
  console.error('Set ATPROPO_PASSWORD (or BSKY_APP_PASSWORD) to the account app password.');
  process.exit(1);
}

// --- Read the 15 categories from src/lib/tags.ts (single source of truth) ----
const tagsPath = join(HERE, '..', 'src', 'lib', 'tags.ts');
const tagsSrc = readFileSync(tagsPath, 'utf8');
const arrMatch = tagsSrc.match(/YOUTUBE_CATEGORIES[^[]*\[([\s\S]*?)\];/);
if (!arrMatch) {
  console.error('Could not find YOUTUBE_CATEGORIES in src/lib/tags.ts');
  process.exit(1);
}
const CATEGORIES = [...arrMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
if (CATEGORIES.length === 0) {
  console.error('No categories parsed from src/lib/tags.ts');
  process.exit(1);
}

// Japanese name for each category; the `en` name is the category itself.
const JA_NAMES = {
  'Autos & Vehicles': '自動車',
  Comedy: 'コメディ',
  Education: '教育',
  Entertainment: '娯楽',
  'Film & Animation': '映画・アニメーション',
  Gaming: 'ゲーム',
  'Howto & Style': 'ハウツー＆スタイル',
  Music: '音楽',
  'News & Politics': 'ニュース・政治',
  'Nonprofits & Activism': '非営利・活動',
  'People & Blogs': '人・ブログ',
  'Pets & Animals': 'ペット・動物',
  'Science & Technology': '科学・技術',
  Sports: 'スポーツ',
  'Travel & Events': '旅行・イベント',
};

// Label values must be lowercase ASCII with hyphens; this matches
// categoryToSlug in src/lib/show-topics.ts, which the classifier emits.
const slug = (cat) =>
  cat.toLowerCase().replace(/&/g, ' ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const record = {
  $type: 'app.bsky.labeler.service',
  policies: {
    labelValues: CATEGORIES.map(slug),
    labelValueDefinitions: CATEGORIES.map((cat) => ({
      identifier: slug(cat),
      severity: 'inform',
      blurs: 'none',
      defaultSetting: 'warn',
      adultOnly: false,
      locales: [
        { lang: 'en', name: cat, description: `Shows about ${cat}.` },
        { lang: 'ja', name: JA_NAMES[cat] ?? cat, description: `${JA_NAMES[cat] ?? cat}についての番組。` },
      ],
    })),
  },
  createdAt: new Date().toISOString(),
};

async function xrpc(method, body, token) {
  const res = await fetch(`${PDS}/xrpc/${method}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} failed (${res.status}): ${text}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function main() {
  // 1. Exchange the app password for an access JWT (and the account DID).
  const session = await xrpc('com.atproto.server.createSession', {
    identifier: HANDLE,
    password: PASSWORD,
  });
  const { did, accessJwt } = session;
  if (!accessJwt) throw new Error(`createSession did not return an accessJwt: ${JSON.stringify(session)}`);

  // 2. Upsert the service record at rkey "self".
  const put = await xrpc(
    'com.atproto.repo.putRecord',
    {
      repo: did,
      collection: 'app.bsky.labeler.service',
      rkey: 'self',
      record,
    },
    accessJwt,
  );

  const uri = put?.uri ?? put?.cid;
  console.log(`Published app.bsky.labeler.service for ${did} (${CATEGORIES.length} label values).`);
  if (uri) console.log(`Record: at://${did}/app.bsky.labeler.service/self (${uri})`);
}

main().catch((err) => {
  console.error(`labeler-publish-service failed: ${err.message}`);
  process.exit(1);
});
