#!/usr/bin/env node
// scripts/seed-demo.mjs
//
// Seed (or remove) demo hosts and shows so the apps have something to browse
// and join. The hosts are invented accounts with `did:plc:demo…` DIDs and
// `*.demo.rabble.rodeo` handles, so they are easy to recognise and to wipe.
//
//   node scripts/seed-demo.mjs            # seed the remote D1 (rabble.rodeo)
//   node scripts/seed-demo.mjs --local    # seed the local D1 used by next dev
//   node scripts/seed-demo.mjs --remove   # delete every demo row
//
// Demo shows are kept alive by setting `emptySince` far in the future so the
// empty-room sweep never expires them, and `expiresAt` a year out. Nobody is
// in their LiveKit rooms, so joining shows an empty stage with no audio; the
// sweep also resets listener/speaker counts to the real (zero) occupancy.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = new Set(process.argv.slice(2));
const target = args.has('--local') ? '--local' : '--remote';
const removeOnly = args.has('--remove');

const q = (v) => (v === null || v === undefined ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`);
const iso = (d) => d.toISOString().replace('Z', '+00:00');
const now = new Date();
const plus = (ms) => new Date(now.getTime() + ms);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const FAR_FUTURE = iso(new Date('2100-01-01T00:00:00Z'));
const NEXT_YEAR = iso(plus(365 * DAY));

const avatar = (seed) => `https://api.dicebear.com/9.x/adventurer/png?size=160&seed=${encodeURIComponent(seed)}`;

const HOSTS = [
  { n: 1, handle: 'marisol.demo.rabble.rodeo', displayName: 'Marisol Vega' },
  { n: 2, handle: 'theo.demo.rabble.rodeo', displayName: 'Theo Okafor' },
  { n: 3, handle: 'priya.demo.rabble.rodeo', displayName: 'Priya Natarajan' },
  { n: 4, handle: 'lars.demo.rabble.rodeo', displayName: 'Lars Lindqvist' },
  { n: 5, handle: 'amara.demo.rabble.rodeo', displayName: 'Amara Diallo' },
  { n: 6, handle: 'kenji.demo.rabble.rodeo', displayName: 'Kenji Morita' },
].map((h) => ({ ...h, did: `did:plc:demo${String(h.n).padStart(20, '0')}`, id: `demo_user_${h.n}` }));

const SHOWS = [
  {
    host: 1, slug: 'demo-morning-news-roundup', title: 'Morning News Roundup',
    description: 'Three stories you need before coffee, with call-ins from the audience.',
    status: 'live', musicMood: 'focus', tags: ['News & Politics'], listeners: 42, speakers: 2, reactions: 318, startedAgo: 25 * MIN,
  },
  {
    host: 2, slug: 'demo-late-night-synths', title: 'Late Night Synths',
    description: 'Live modular jam and listener requests. Bring headphones.',
    status: 'live', musicMood: 'groove', tags: ['Music', 'Entertainment'], listeners: 128, speakers: 1, reactions: 2041, startedAgo: 70 * MIN,
  },
  {
    host: 3, slug: 'demo-ship-it-friday', title: 'Ship It Friday: what we broke this week',
    description: 'Engineers swap postmortems. Guests welcome on stage.',
    status: 'live', musicMood: 'upbeat', tags: ['Science & Technology', 'Education'], listeners: 17, speakers: 3, reactions: 96, startedAgo: 8 * MIN,
  },
  {
    host: 4, slug: 'demo-fjord-to-table', title: 'Fjord to Table',
    description: 'Cooking the Nordic pantry, one ingredient at a time. Starting shortly.',
    status: 'active', musicMood: 'lounge', tags: ['Howto & Style'], listeners: 0, speakers: 0, reactions: 12,
  },
  {
    host: 5, slug: 'demo-the-long-game', title: 'The Long Game',
    description: 'Football tactics for people who like spreadsheets.',
    status: 'active', musicMood: 'upbeat', tags: ['Sports'], listeners: 0, speakers: 0, reactions: 54,
  },
  {
    host: 6, slug: 'demo-roguelike-radio', title: 'Roguelike Radio',
    description: 'Permadeath, procedural generation and the games that got it right.',
    status: 'active', musicMood: 'groove', tags: ['Gaming', 'Entertainment'], listeners: 0, speakers: 0, reactions: 7,
  },
  {
    host: 1, slug: 'demo-the-weekend-desk', title: 'The Weekend Desk',
    description: 'A slower look at the week. Scheduled, starts in a moment.',
    status: 'scheduled', tags: ['News & Politics', 'People & Blogs'], listeners: 0, speakers: 0, reactions: 0, scheduledAgo: 10 * MIN,
  },
  // Japanese-language shows so ja-locale viewers (and the ja UI tests) have
  // content in their own language; the en shows above cover the default locale.
  {
    host: 6, slug: 'demo-tokyo-midnight-jazz', title: '東京ミッドナイトジャズ',
    description: '深夜のジャズとジャズ・ヴォーカル。ヘッドフォンをおすすめします。',
    status: 'live', musicMood: 'groove', tags: ['Music'], lang: 'ja',
    listeners: 24, speakers: 1, reactions: 156, startedAgo: 45 * MIN,
  },
  {
    host: 6, slug: 'demo-kyoto-morning-briefing', title: '京都モーニングブリーフィング',
    description: '朝のニュースと天気予報。一日の始まりを一緒に。',
    status: 'active', musicMood: 'lounge', tags: ['News & Politics'], lang: 'ja',
    listeners: 0, speakers: 0, reactions: 18,
  },
].map((s, i) => ({ ...s, id: `demo_space_${i + 1}` }));

const sql = [];
sql.push(`DELETE FROM "SpaceTag" WHERE "spaceId" IN (SELECT "id" FROM "Space" WHERE "hostId" LIKE 'did:plc:demo%');`);
sql.push(`DELETE FROM "Space" WHERE "hostId" LIKE 'did:plc:demo%';`);
sql.push(`DELETE FROM "User" WHERE "did" LIKE 'did:plc:demo%';`);

if (!removeOnly) {
  for (const h of HOSTS) {
    sql.push(
      `INSERT INTO "User" ("id","did","handle","displayName","avatarUrl","createdAt","updatedAt") VALUES (${q(h.id)},${q(h.did)},${q(h.handle)},${q(h.displayName)},${q(avatar(h.handle))},${q(iso(plus(-30 * DAY)))},${q(iso(now))});`
    );
  }
  for (const s of SHOWS) {
    const host = HOSTS.find((h) => h.n === s.host);
    const isLive = s.status === 'live';
    const createdAt = iso(plus(-(s.startedAgo ?? s.scheduledAgo ?? 2 * HOUR) - 5 * MIN));
    const scheduledAt = s.status === 'scheduled' ? iso(plus(-s.scheduledAgo)) : null;
    const lastLiveAt = isLive ? iso(plus(-s.startedAgo)) : null;
    sql.push(
      `INSERT INTO "Space" ("id","slug","title","description","hostId","isLive","scheduledAt","expiresAt","emptySince","status","language","listenerCount","speakerCount","reactionCount","likeCount","sessionCount","totalListeners","hostedSeconds","lastLiveAt","musicMood","createdAt","updatedAt") VALUES (` +
        [
          q(s.id), q(s.slug), q(s.title), q(s.description), q(host.did), isLive ? 1 : 0, q(scheduledAt),
          q(s.status === 'scheduled' ? null : NEXT_YEAR), q(FAR_FUTURE), q(s.status), q(s.lang ?? 'en'),
          s.listeners, s.speakers, s.reactions, Math.round(s.reactions / 9), isLive ? 4 : 3,
          s.listeners * 6 + 40, (isLive ? 4 : 3) * 55 * 60, q(lastLiveAt), q(s.musicMood ?? null), q(createdAt), q(iso(now)),
        ].join(',') +
        `);`
    );
    for (const tag of s.tags) {
      sql.push(`INSERT INTO "SpaceTag" ("spaceId","tag") VALUES (${q(s.id)},${q(tag)});`);
    }
  }

  // Past (ended) ShowSession + ShowParticipation rows so /admin's per-user
  // hosting/listening stats and leaderboards (issue #477) have something to
  // show: every host gets a session 3 days ago (in the 7d and 30d windows)
  // and one 20 days ago (30d and all only); the first host also gets one 60
  // days ago so the "all time" tab differs from "30d". Every session is
  // already closed (endedAt set, no open stageSince/listenSince stretch) so
  // the numbers stay the same regardless of when the box's clock reads this.
  let sessionN = 0;
  for (const host of HOSTS) {
    const space = SHOWS.find((s) => s.host === host.n);
    const ages = host.n === 1 ? [3 * DAY, 20 * DAY, 60 * DAY] : [3 * DAY, 20 * DAY];
    for (const age of ages) {
      sessionN += 1;
      const sessionId = `demo_session_${sessionN}`;
      const durationSeconds = 1800 + host.n * 300 + (age > 10 * DAY ? 900 : 0);
      const startedAt = plus(-age - durationSeconds * 1000);
      const endedAt = plus(-age);

      sql.push(
        `INSERT INTO "ShowSession" ("id","spaceId","hostDid","startedAt","endedAt","durationSeconds","peakListeners","uniqueListeners","guestCount","reactionCount","likeCount","createdAt","updatedAt") VALUES (` +
          [q(sessionId), q(space.id), q(host.did), q(iso(startedAt)), q(iso(endedAt)), durationSeconds, 5, 5, 1, 20, 4, q(iso(startedAt)), q(iso(endedAt))].join(',') +
          `);`
      );
      for (const tag of space.tags) {
        sql.push(`INSERT INTO "ShowSessionTag" ("sessionId","tag") VALUES (${q(sessionId)},${q(tag)});`);
      }

      const guestHost = HOSTS[(host.n) % HOSTS.length]; // the next host in the list, on stage as a guest
      const listenerHost = HOSTS[(host.n + 1) % HOSTS.length]; // another host, listening only
      const stageSeconds = Math.round(durationSeconds * 0.4);
      const participants = [
        {
          id: `${sessionId}_p1`,
          identity: guestHost.did,
          anonymous: 0,
          role: 'speaker',
          stageSeconds,
          listenSeconds: durationSeconds - stageSeconds,
        },
        {
          id: `${sessionId}_p2`,
          identity: listenerHost.did,
          anonymous: 0,
          role: 'listener',
          stageSeconds: 0,
          listenSeconds: durationSeconds,
        },
        {
          id: `${sessionId}_p3`,
          identity: `anon:demo-${sessionId}-1`,
          anonymous: 1,
          role: 'listener',
          stageSeconds: 0,
          listenSeconds: Math.round(durationSeconds * 0.8),
        },
        {
          id: `${sessionId}_p4`,
          identity: `anon:demo-${sessionId}-2`,
          anonymous: 1,
          role: 'listener',
          stageSeconds: 0,
          listenSeconds: Math.round(durationSeconds * 0.5),
        },
      ];
      for (const p of participants) {
        sql.push(
          `INSERT INTO "ShowParticipation" ("id","sessionId","spaceId","identity","anonymous","role","joinedAt","leftAt","stageSeconds","stageSince","listenSeconds","listenSince") VALUES (` +
            [
              q(p.id), q(sessionId), q(space.id), q(p.identity), p.anonymous, q(p.role),
              q(iso(startedAt)), q(iso(endedAt)), p.stageSeconds, q(null), p.listenSeconds, q(null),
            ].join(',') +
            `);`
        );
      }
    }
  }
}

const dir = mkdtempSync(join(tmpdir(), 'rabble-seed-'));
const file = join(dir, 'seed.sql');
writeFileSync(file, sql.join('\n') + '\n');
execFileSync('pnpm', ['exec', 'wrangler', 'd1', 'execute', 'rabble-dev', target, '--file', file], { stdio: 'inherit' });
console.log(removeOnly ? 'removed demo hosts and shows' : `seeded ${HOSTS.length} demo hosts and ${SHOWS.length} shows (${target})`);
