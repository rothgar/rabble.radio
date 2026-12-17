// src/lib/suggested-shows.ts
//
// Automatic suggested shows (issue #1006): the cron keeps three hostless
// placeholder shows open per language, built from what is happening right
// now — Bluesky trends (en), Google Trends (ja), nearby sports games and a
// small evergreen fallback list. Unclaimed placeholders are expired after
// 60 minutes and replaced, so each language always offers three fresh
// suggestions a signed-in user can claim through the normal claim flow.
//
// Every external source is best-effort: a fetch failure is logged and
// skipped, it never breaks the cron (src/app/api/spaces/suggest).

import { prisma } from '@/lib/db';
import { logger } from '@/lib/logger';
import { endShowSession } from '@/lib/metrics';
import {
  createSpace,
  SPACE_STATUS,
  SUGGESTED_PLACEHOLDER_TTL_MS,
} from '@/lib/spaces';
import { ensureSystemHostUser, SYSTEM_HOST_DID } from '@/lib/system-host';
import type { Locale } from '@/lib/locale';

import enMessages from '../../messages/en.json';
import jaMessages from '../../messages/ja.json';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** How many suggested placeholders each language keeps open at all times. */
export const SUGGESTED_SHOWS_PER_LANGUAGE = 3;

/** A topic or game is not re-suggested within this window. */
const RECENT_SUGGESTION_WINDOW_MS = 6 * 60 * 60 * 1000;

/** "Pre-game" means the game starts within this many milliseconds. */
const PRE_GAME_WINDOW_MS = 2 * 60 * 60 * 1000;
/** "Post-game" means the game ended within this many milliseconds. */
const POST_GAME_WINDOW_MS = 60 * 60 * 1000;

/** Per-fetch timeout so one slow source cannot stall the whole cycle. */
const FETCH_TIMEOUT_MS = 10_000;

const BSKY_TRENDS_URL =
  'https://public.api.bsky.app/xrpc/app.bsky.unspecced.getTrends';
const GOOGLE_TRENDS_JP_RSS_URL = 'https://trends.google.com/trending/rss?geo=JP';
const ESPN_SCOREBOARD_URL =
  'https://site.api.espn.com/apis/site/v2/sports/%s/%s/scoreboard';

// ---------------------------------------------------------------------------
// Source data shapes
// ---------------------------------------------------------------------------

/** One entry of Bluesky's `app.bsky.unspecced.getTrends` response. */
export interface BskyTrend {
  /** Stable topic id, e.g. "ba77f5f17f19". */
  topic: string;
  displayName: string;
  /** "trending" | "saturating" | "cooling" | "stale". */
  status: string;
  /** e.g. "politics", "world", "science-tech", "sports", "entertainment". */
  category: string;
}

/** One game parsed from an ESPN scoreboard event. */
export interface EspnGame {
  id: string;
  startsAt: Date;
  /** "pre" | "in" | "post", from ESPN's status.type.state. */
  state: 'pre' | 'in' | 'post';
  completed: boolean;
  home: EspnTeam;
  away: EspnTeam;
}

export interface EspnTeam {
  /** ESPN's English display name, e.g. "Kawasaki Frontale". */
  displayName: string;
  /** Short form when ESPN provides one, e.g. "KAW". */
  shortName: string | null;
}

export interface EspnLeague {
  sport: string;
  league: string;
}

/** The subset of an ESPN scoreboard event we read (shape varies by league). */
interface EspnTeamRaw {
  displayName?: string;
  shortDisplayName?: string;
  name?: string;
}

interface EspnEventRaw {
  id?: string | number;
  date?: string;
  status?: { type?: { state?: string; completed?: boolean } };
  competitions?: Array<{
    id?: string | number;
    date?: string;
    competitors?: Array<{ homeAway?: string; team?: EspnTeamRaw }>;
  }>;
}

/** English leagues feeding the English sports slot. */
export const EN_SPORT_LEAGUES: EspnLeague[] = [
  { sport: 'football', league: 'nfl' },
  { sport: 'basketball', league: 'nba' },
  { sport: 'baseball', league: 'mlb' },
  { sport: 'hockey', league: 'nhl' },
  { sport: 'football', league: 'cfb' },
  { sport: 'soccer', league: 'eng.1' },
];

/** Japanese leagues feeding the Japanese sports slot. */
export const JA_SPORT_LEAGUES: EspnLeague[] = [
  { sport: 'soccer', league: 'jpn.1' },
  { sport: 'baseball', league: 'jpn.1' },
];

/**
 * Typical full length of a game per league, used to estimate when a
 * completed game ended (the scoreboard API reports the start time only).
 */
const LEAGUE_GAME_DURATION_MS: Record<string, number> = {
  'football/nfl': 3.5 * 3600_000,
  'football/cfb': 3.5 * 3600_000,
  'basketball/nba': 2.5 * 3600_000,
  'baseball/mlb': 3 * 3600_000,
  'hockey/nhl': 2.5 * 3600_000,
  'soccer/eng.1': 2 * 3600_000,
  'soccer/jpn.1': 2 * 3600_000,
  'baseball/jpn.1': 3 * 3600_000,
};

// ---------------------------------------------------------------------------
// Source fetchers (network). Each throws on failure; callers decide how to
// degrade. Kept separate from the pure selectors below so both can be
// tested without the network.
// ---------------------------------------------------------------------------

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  return res.json();
}

/** Fetch the current Bluesky trends (public, unauthenticated endpoint). */
export async function fetchBlueskyTrends(): Promise<BskyTrend[]> {
  const body = (await fetchJson(BSKY_TRENDS_URL)) as {
    trends?: Array<Partial<BskyTrend>>;
  };
  return (body.trends ?? [])
    .filter(
      (t): t is BskyTrend =>
        typeof t?.topic === 'string' && typeof t.displayName === 'string'
    )
    .map((t) => ({
      topic: t.topic,
      displayName: t.displayName,
      status: typeof t.status === 'string' ? t.status : '',
      category: typeof t.category === 'string' ? t.category : '',
    }));
}

/**
 * Fetch Google Trends' Japan RSS feed and return the search terms in rank
 * order. The feed is a plain RSS 2.0 document; only `<title>` is needed.
 */
export async function fetchGoogleTrendsJp(): Promise<string[]> {
  const res = await fetch(GOOGLE_TRENDS_JP_RSS_URL, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} from Google Trends`);
  return parseTrendTerms(await res.text());
}

/** Parse the `<title>` of every `<item>` in a Google Trends RSS document. */
export function parseTrendTerms(rss: string): string[] {
  const terms: string[] = [];
  for (const item of rss.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const title = item[1].match(/<title>([\s\S]*?)<\/title>/);
    if (title?.[1]) terms.push(decodeXmlEntities(title[1].trim()));
  }
  return terms;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, '&');
}

/** Fetch one ESPN scoreboard and parse its events into games. */
export async function fetchEspnScoreboard(
  sport: string,
  league: string
): Promise<EspnGame[]> {
  const body = (await fetchJson(
    ESPN_SCOREBOARD_URL.replace('%s/%s', `${sport}/${league}`)
  )) as { events?: EspnEventRaw[] };
  const games: EspnGame[] = [];
  for (const event of body.events ?? []) {
    const game = parseEspnGame(event);
    if (game) games.push(game);
  }
  return games;
}

function parseEspnGame(raw: EspnEventRaw): EspnGame | null {
  const competition = raw.competitions?.[0];
  const competitors = competition?.competitors ?? [];
  const home = competitors.find((c) => c?.homeAway === 'home');
  const away = competitors.find((c) => c?.homeAway === 'away');
  const homeTeam = home?.team;
  const awayTeam = away?.team;
  if (!homeTeam || !awayTeam) return null;

  const startValue = raw.date ?? competition?.date;
  if (!startValue) return null;
  const startsAt = new Date(startValue);
  if (Number.isNaN(startsAt.getTime())) return null;

  const state: EspnGame['state'] =
    raw.status?.type?.state === 'post'
      ? 'post'
      : raw.status?.type?.state === 'in'
        ? 'in'
        : 'pre';

  return {
    id: String(raw.id ?? competition?.id ?? ''),
    startsAt,
    state,
    completed: Boolean(raw.status?.type?.completed),
    home: teamRef(homeTeam),
    away: teamRef(awayTeam),
  };
}

function teamRef(team: EspnTeamRaw): EspnTeam {
  return {
    displayName: team.displayName ?? team.name ?? '',
    shortName: team.shortDisplayName ?? null,
  };
}

// ---------------------------------------------------------------------------
// Pure selectors (no I/O) — the heart of the source filters.
// ---------------------------------------------------------------------------

/** Trends that are still hot and not in the excluded category. */
export function eligibleTrends(trends: BskyTrend[]): BskyTrend[] {
  return trends.filter(
    (t) =>
      t.status !== 'cooling' &&
      t.status !== 'stale' &&
      t.category !== 'politics'
  );
}

/** The "global topic" slot: world or science/tech trends. */
export function globalTrends(trends: BskyTrend[]): BskyTrend[] {
  return eligibleTrends(trends).filter(
    (t) => t.category === 'world' || t.category === 'science-tech'
  );
}

/**
 * Japanese Google Trends terms that are safe to put on a public show card:
 * anything matching the blocklist (deaths, accidents, crime, disasters,
 * named-incident vocabulary) is dropped. When in doubt, the term is skipped.
 */
const JP_BLOCKED_TERMS = [
  '死亡',
  '心肺停止',
  '事故',
  '逮捕',
  '事件',
  '地震',
  '容疑',
];

export function filterJpTrends(terms: string[]): string[] {
  return terms.filter(
    (term) => !JP_BLOCKED_TERMS.some((word) => term.includes(word))
  );
}

/**
 * Classify a game for the sports slot:
 *  - "pregame":  starts within the next 2 hours
 *  - "postgame": ended within the last hour (end estimated from the
 *                league's typical game length, since the scoreboard only
 *                reports the start time)
 *  - null: not usable right now
 */
export function classifyGame(
  game: EspnGame,
  leagueKey: string,
  now: Date
): 'pregame' | 'postgame' | null {
  const nowMs = now.getTime();
  if (game.state === 'pre') {
    const untilStart = game.startsAt.getTime() - nowMs;
    return untilStart >= 0 && untilStart <= PRE_GAME_WINDOW_MS
      ? 'pregame'
      : null;
  }
  if (game.state === 'post' || game.completed) {
    const duration = LEAGUE_GAME_DURATION_MS[leagueKey] ?? 2.5 * 3600_000;
    const endedAgo = nowMs - (game.startsAt.getTime() + duration);
    return endedAgo >= 0 && endedAgo <= POST_GAME_WINDOW_MS ? 'postgame' : null;
  }
  return null; // in progress: neither pre- nor post-game
}

// ---------------------------------------------------------------------------
// Title templates and tags
// ---------------------------------------------------------------------------

interface SuggestedShowTemplates {
  letsTalk: string;
  preGame: string;
  postGame: string;
}

function templatesFor(locale: Locale): SuggestedShowTemplates {
  const messages = locale === 'ja' ? jaMessages : enMessages;
  return (messages as { SuggestedShows: SuggestedShowTemplates }).SuggestedShows;
}

function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => vars[key] ?? '');
}

/**
 * Map a Bluesky trend category onto the show-tag vocabulary (YouTube
 * categories, src/lib/tags.ts). Categories with no good fit stay untagged.
 */
const BSKY_CATEGORY_TO_TAG: Record<string, string> = {
  world: 'News & Politics',
  'science-tech': 'Science & Technology',
  technology: 'Science & Technology',
  sports: 'Sports',
  entertainment: 'Entertainment',
  gaming: 'Gaming',
  music: 'Music',
  automotive: 'Autos & Vehicles',
  food: 'Howto & Style',
};

/**
 * Fixed Japanese names for the clubs that can appear on the J-League and
 * NPB scoreboards, so Japanese titles read naturally instead of showing
 * ESPN's English names. Unknown clubs fall back to ESPN's English name.
 */
const JA_TEAM_NAMES: Record<string, string> = {
  // J.League
  'Avispa Fukuoka': 'アビスパ福岡',
  'FC Tokyo': 'FC東京',
  'Gamba Osaka': 'ガンバ大阪',
  'Kashiwa Reysol': '柏レイソル',
  'Kashima Antlers': '鹿島アントラーズ',
  'Kawasaki Frontale': '川崎フロンターレ',
  'Vissel Kobe': 'ヴィッセル神戸',
  'Kyoto Sanga': '京都サンガF.C.',
  'Machida Zelvia': 'FC町田ゼルビア',
  'V-Varen Nagasaki': 'V・ファーレン長崎',
  'Sanfrecce Hiroshima': 'サンフレッチェ広島',
  'Shonan Bellmare': '湘南ベルマーレ',
  'Urawa Red Diamonds': '浦和レッズ',
  'Yokohama F. Marinos': '横浜F・マリノス',
  'Sagan Tosu': 'サガン鳥栖',
  'Tokushima Vortis': '徳島ヴォルティス',
  'Vegalta Sendai': 'ベガルタ仙台',
  'Yokohama FC': '横浜FC',
  'JEF United Ichihara-Chiba': 'JEFユナイテッド市原・千葉',
  'Cerezo Osaka': 'セレッソ大阪',
  'Mito Hollyhock': '水戸ホーリーホック',
  'Shimizu S-Pulse': '清水エスパルス',
  'Nagoya Grampus': '名古屋グランパス',
  'Tokyo Verdy 1969': '東京ヴェルディ',
  'Fagiano Okayama': 'ファジアーノ岡山',
  // NPB
  'Hokkaido Nippon-Ham Fighters': '北海道日本ハムファイターズ',
  'Tohoku Rakuten Golden Eagles': '東北楽天ゴールデンイーグルス',
  'Fukuoka SoftBank Hawks': '福岡ソフトバンクホークス',
  'Saitama Seibu Lions': '埼玉西武ライオンズ',
  'Chiba Lotte Marines': '千葉ロッテマリーンズ',
  'Orix Buffaloes': 'オリックス・バファローズ',
  'Yokohama DeNA BayStars': '横浜DeNAベイスターズ',
  'Yomiuri Giants': '読売ジャイアンツ',
  'Chunichi Dragons': '中日ドラゴンズ',
  'Hanshin Tigers': '阪神タイガース',
  'Hiroshima Toyo Carp': '広島東洋カープ',
  'Tokyo Yakult Swallows': '東京ヤクルトスワローズ',
};

/**
 * Evergreen fallback topics per language, used only when every live source
 * is empty or has nothing left that hasn't been suggested in the last six
 * hours. Long enough to cover a full 6-hour dedupe window (3 new shows per
 * hour) without repeating a topic.
 */
const EVERGREEN_TOPICS: Record<Locale, string[]> = {
  en: [
    'Music',
    'Movies',
    'Video games',
    'Cooking and food',
    'Travel',
    'Books',
    'Fitness and health',
    'Parenting',
    'Cars and motorcycles',
    'Gardening',
    'Photography',
    'Fashion and style',
    'History',
    'Science',
    'Space and astronomy',
    'Art',
    'Coffee and tea',
    'Pets',
  ],
  ja: [
    '音楽',
    '映画',
    'ゲーム',
    '料理',
    '旅行',
    '本',
    '健康とフィットネス',
    '子育て',
    '車とバイク',
    'ガーデニング',
    '写真',
    'ファッション',
    '歴史',
    '科学',
    '宇宙',
    'アート',
    'コーヒーと紅茶',
    'ペット',
  ],
};

// ---------------------------------------------------------------------------
// Candidate building (pure)
// ---------------------------------------------------------------------------

export interface SuggestionCandidate {
  /** Stable key stored in Space.suggestedSource; also the 6h dedupe key. */
  key: string;
  title: string;
  tags: string[];
}

export interface SuggestionSources {
  /** Bluesky trends (en only). */
  bskyTrends?: BskyTrend[];
  /** Google Trends JP terms, already blocklist-filtered (ja only). */
  jpTrends?: string[];
  /** Games with their phase, already filtered to the locale's leagues. */
  games?: Array<{ game: EspnGame; phase: 'pregame' | 'postgame' }>;
}

function topicCandidate(key: string, topic: string, locale: Locale): SuggestionCandidate {
  const templates = templatesFor(locale);
  return {
    key,
    title: renderTemplate(templates.letsTalk, { topic }),
    tags: [],
  };
}

function gameCandidate(
  game: EspnGame,
  phase: 'pregame' | 'postgame',
  locale: Locale
): SuggestionCandidate {
  const templates = templatesFor(locale);
  const name = (team: EspnTeam) =>
    locale === 'ja'
      ? JA_TEAM_NAMES[team.displayName] ?? team.displayName
      : team.shortName ?? team.displayName;
  const vars = { away: name(game.away), home: name(game.home) };
  return {
    key: `espn:${game.id}`,
    title: renderTemplate(
      phase === 'postgame' ? templates.postGame : templates.preGame,
      vars
    ),
    tags: ['Sports'],
  };
}

function bskyTrendCandidate(t: BskyTrend, locale: Locale): SuggestionCandidate {
  return {
    key: `bsky:${t.topic}`,
    title: renderTemplate(templatesFor(locale).letsTalk, {
      topic: t.displayName,
    }),
    tags: bskyCategoryTags(t.category),
  };
}

function bskyCategoryTags(category: string): string[] {
  const tag = BSKY_CATEGORY_TO_TAG[category];
  return tag ? [tag] : [];
}

/**
 * The three per-slot source pools for one language, in slot order. Each
 * slot's own source comes first; a slot falls through to the later pools
 * (then the evergreen list) when its own source has nothing left.
 *
 *  - en: [any Bluesky trend] [global (world/sci-tech) trend] [sports]
 *  - ja: [JP Google trend] [JP Google trend] [sports]
 */
export function buildSlotPools(
  locale: Locale,
  sources: SuggestionSources
): SuggestionCandidate[][] {
  const games = (sources.games ?? []).map(({ game, phase }) =>
    gameCandidate(game, phase, locale)
  );

  if (locale === 'en') {
    const trends = sources.bskyTrends ?? [];
    return [
      eligibleTrends(trends).map((t) => bskyTrendCandidate(t, locale)),
      globalTrends(trends).map((t) => bskyTrendCandidate(t, locale)),
      games,
    ];
  }
  const jp = (sources.jpTrends ?? []).map(
    (term) => topicCandidate(`gtrend:${term}`, term, locale)
  );
  return [jp, jp, games];
}

/**
 * Fill the three slots. Slot i tries its own source pool first, then each
 * later pool, then the evergreen list — the first candidate not already
 * used (this run or within the six-hour window) wins. Returns up to three
 * candidates, one per slot.
 */
export function fillSlots(
  pools: SuggestionCandidate[][],
  evergreen: SuggestionCandidate[],
  usedKeys: ReadonlySet<string>
): SuggestionCandidate[] {
  const picked: SuggestionCandidate[] = [];
  const used = new Set(usedKeys);
  for (let slot = 0; slot < 3; slot++) {
    for (const pool of [...pools.slice(slot), evergreen]) {
      const candidate = pool.find((c) => !used.has(c.key));
      if (candidate) {
        picked.push(candidate);
        used.add(candidate.key);
        break;
      }
    }
  }
  return picked;
}

/** Convenience: build the pools and fill the slots in one call. */
export function buildSuggestions(
  locale: Locale,
  sources: SuggestionSources,
  usedKeys: ReadonlySet<string> = new Set()
): SuggestionCandidate[] {
  const pools = buildSlotPools(locale, sources);
  const evergreen = EVERGREEN_TOPICS[locale].map(
    (topic) => topicCandidate(`evergreen:${topic}`, topic, locale)
  );
  return fillSlots(pools, evergreen, usedKeys);
}

// ---------------------------------------------------------------------------
// Database operations
// ---------------------------------------------------------------------------

/** Keys already suggested within the dedupe window. */
async function recentSuggestedKeys(now: Date): Promise<Set<string>> {
  const rows = await prisma.space.findMany({
    where: {
      suggestedSource: { not: null },
      createdAt: { gte: new Date(now.getTime() - RECENT_SUGGESTION_WINDOW_MS) },
    },
    select: { suggestedSource: true },
  });
  return new Set(
    rows
      .map((r) => r.suggestedSource)
      .filter((k): k is string => typeof k === 'string' && k.length > 0)
  );
}

/** How many unclaimed suggested placeholders are open for one language. */
async function countOpenSuggested(locale: Locale): Promise<number> {
  return prisma.space.count({
    where: {
      suggestedSource: { not: null },
      hostId: SYSTEM_HOST_DID,
      language: locale,
      status: { in: [SPACE_STATUS.ACTIVE, SPACE_STATUS.LIVE] },
    },
  });
}

/**
 * End unclaimed suggested placeholders older than the TTL. Mirrors the
 * system-host pass of expireStaleSpaces (src/lib/spaces.ts): the conditional
 * update guards against a claim landing between the read and the update.
 */
async function expireStaleSuggested(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - SUGGESTED_PLACEHOLDER_TTL_MS);
  const stale = await prisma.space.findMany({
    where: {
      suggestedSource: { not: null },
      hostId: SYSTEM_HOST_DID,
      status: { in: [SPACE_STATUS.ACTIVE, SPACE_STATUS.LIVE] },
      createdAt: { lt: cutoff },
    },
    select: { id: true, status: true },
  });
  let expired = 0;
  for (const row of stale) {
    const result = await prisma.space.updateMany({
      where: {
        id: row.id,
        hostId: SYSTEM_HOST_DID,
        status: { in: [SPACE_STATUS.ACTIVE, SPACE_STATUS.LIVE] },
      },
      data: { isLive: false, status: SPACE_STATUS.EXPIRED },
    });
    if (result.count > 0) {
      expired += 1;
      if (row.status === SPACE_STATUS.LIVE) {
        await endShowSession({ spaceId: row.id });
      }
    }
  }
  return expired;
}

async function createSuggestedSpace(
  locale: Locale,
  candidate: SuggestionCandidate
): Promise<void> {
  await ensureSystemHostUser();
  await createSpace({
    title: candidate.title.slice(0, 200),
    hostId: SYSTEM_HOST_DID,
    language: locale,
    tags: candidate.tags,
    suggestedSource: candidate.key,
    ttlMs: SUGGESTED_PLACEHOLDER_TTL_MS,
  });
}

// ---------------------------------------------------------------------------
// Orchestration
// ---------------------------------------------------------------------------

export interface SuggestionCycleResult {
  expired: number;
  created: { en: number; ja: number };
  /** Human-readable notes on sources that failed this cycle. */
  sourceErrors: string[];
}

/**
 * One full suggestion cycle, driven by the Worker cron every five minutes:
 *  1. expire unclaimed placeholders older than 60 minutes,
 *  2. top each language back up to three open suggestions.
 * Source failures are logged and skipped; they never fail the cycle.
 */
export async function runSuggestionCycle(
  now: Date = new Date()
): Promise<SuggestionCycleResult> {
  const result: SuggestionCycleResult = {
    expired: 0,
    created: { en: 0, ja: 0 },
    sourceErrors: [],
  };

  try {
    result.expired = await expireStaleSuggested(now);
  } catch (err) {
    logger.error('suggested_shows.expire_failed', { err });
  }

  const usedKeys = await recentSuggestedKeys(now);

  for (const locale of ['en', 'ja'] as const) {
    const open = await countOpenSuggested(locale);
    const need = SUGGESTED_SHOWS_PER_LANGUAGE - open;
    if (need <= 0) continue;

    let candidates: SuggestionCandidate[];
    try {
      const sources = await fetchSourcesForLocale(locale, now, result.sourceErrors);
      candidates = buildSuggestions(locale, sources, usedKeys).slice(0, need);
    } catch (err) {
      logger.error('suggested_shows.build_failed', { err, locale });
      continue;
    }

    for (const candidate of candidates) {
      try {
        await createSuggestedSpace(locale, candidate);
        result.created[locale] += 1;
        usedKeys.add(candidate.key);
      } catch (err) {
        logger.error('suggested_shows.create_failed', {
          err,
          locale,
          key: candidate.key,
        });
      }
    }
  }

  return result;
}

/** Fetch every source for one language (failures logged, never thrown). */
async function fetchSourcesForLocale(
  locale: Locale,
  now: Date,
  sourceErrors: string[]
): Promise<SuggestionSources> {
  const leagues = locale === 'en' ? EN_SPORT_LEAGUES : JA_SPORT_LEAGUES;
  const [trendsResult, games] = await Promise.all([
    locale === 'en'
      ? fetchBlueskyTrends().catch((err) => {
          sourceErrors.push('bluesky-trends');
          logger.warn('suggested_shows.trends_failed', { err: String(err) });
          return [] as BskyTrend[];
        })
      : fetchGoogleTrendsJp().catch((err) => {
          sourceErrors.push('google-trends-jp');
          logger.warn('suggested_shows.trends_failed', { err: String(err) });
          return [] as string[];
        }),
    fetchSportsForLeagues(leagues, now, sourceErrors),
  ]);

  if (locale === 'en') {
    return { bskyTrends: trendsResult as BskyTrend[], games };
  }
  return { jpTrends: filterJpTrends(trendsResult as string[]), games };
}

async function fetchSportsForLeagues(
  leagues: EspnLeague[],
  now: Date,
  sourceErrors: string[]
): Promise<Array<{ game: EspnGame; phase: 'pregame' | 'postgame' }>> {
  const results = await Promise.allSettled(
    leagues.map(async (league) => {
      const games = await fetchEspnScoreboard(league.sport, league.league);
      const key = `${league.sport}/${league.league}`;
      return games.flatMap((game) => {
        const phase = classifyGame(game, key, now);
        return phase ? [{ game, phase }] : [];
      });
    })
  );
  const out: Array<{ game: EspnGame; phase: 'pregame' | 'postgame' }> = [];
  results.forEach((r, i) => {
    if (r.status === 'rejected') {
      const league = `${leagues[i].sport}/${leagues[i].league}`;
      sourceErrors.push(`espn:${league}`);
      logger.warn('suggested_shows.espn_failed', { league, err: String(r.reason) });
    } else {
      out.push(...r.value);
    }
  });
  return out;
}
