import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import dns from 'dns/promises';
import net from 'net';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import {
  extractLightCatalogRecord,
  normalizeSearchText,
  runScaledCatalogSearch,
  type AdminCatalogKind,
  type AdminSearchLightItem,
} from './src/lib/adminSearchEngine.ts';
import { validatePayloadAgainstFirestoreRules } from './src/lib/rulesValidator.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// In-memory SWR cache + in-flight promise deduplication + gzip buffer cache
interface CacheEntry {
  expiresAt: number;
  staleUntil: number;
  data: unknown;
  gzipBuffer?: Buffer;
}
const apiCache = new Map<string, CacheEntry>();
const inFlightRequests = new Map<string, Promise<unknown>>();
const swrRevalidating = new Set<string>();

function getCached<T>(key: string): T | null {
  const hit = apiCache.get(key);
  if (!hit) return null;
  if (Date.now() > hit.expiresAt) {
    if (Date.now() > hit.staleUntil) {
      apiCache.delete(key);
    }
    return null;
  }
  return hit.data as T;
}

function getCachedEntryWithSwr<T>(key: string): { data: T; isStale: boolean; gzipBuffer?: Buffer } | null {
  const hit = apiCache.get(key);
  if (!hit) return null;
  const now = Date.now();
  if (now > hit.staleUntil) {
    apiCache.delete(key);
    return null;
  }
  return {
    data: hit.data as T,
    isStale: now > hit.expiresAt,
    gzipBuffer: hit.gzipBuffer,
  };
}

function setCached(
  key: string,
  data: unknown,
  ttlMs = 15 * 60 * 1000,
  staleMs = 12 * 60 * 60 * 1000,
  precompressGzip = false
): Buffer | undefined {
  if (apiCache.size > 700) {
    const oldestKey = apiCache.keys().next().value;
    if (oldestKey) apiCache.delete(oldestKey);
  }
  let gzipBuffer: Buffer | undefined;
  if (precompressGzip) {
    try {
      gzipBuffer = zlib.gzipSync(Buffer.from(JSON.stringify(data), 'utf-8'), { level: 6 });
    } catch {
      gzipBuffer = undefined;
    }
  }
  const now = Date.now();
  apiCache.set(key, {
    data,
    expiresAt: now + ttlMs,
    staleUntil: now + Math.max(ttlMs, staleMs),
    gzipBuffer,
  });
  return gzipBuffer;
}

async function runDeduplicated<T>(key: string, factory: () => Promise<T>): Promise<T> {
  const existing = inFlightRequests.get(key);
  if (existing) return existing as Promise<T>;
  const promise = factory().finally(() => {
    inFlightRequests.delete(key);
  });
  inFlightRequests.set(key, promise);
  return promise;
}

function sendJsonMaybeGzip(req: Request, res: Response, data: unknown, precomputedGzip?: Buffer, maxAgeSec = 120): void {
  const ae = String(req.headers['accept-encoding'] || '').toLowerCase();
  res.setHeader('Vary', 'Accept-Encoding');
  if (maxAgeSec > 0) {
    res.setHeader('Cache-Control', `public, max-age=${maxAgeSec}, stale-while-revalidate=600`);
  }
  if (ae.includes('gzip')) {
    const gz = precomputedGzip || zlib.gzipSync(Buffer.from(JSON.stringify(data), 'utf-8'), { level: 6 });
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.send(gz);
    return;
  }
  res.json(data);
}

// SSRF Protection: Block private, loopback, link-local, and metadata addresses
function isPrivateOrReservedIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 127) return true;
    if (parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80')) return true;
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(lower.replace('::ffff:', ''));
    }
    return false;
  }
  return true;
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL format');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Unsupported URL protocol');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Blocked internal hostname');
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Blocked private IP address');
    }
    return parsed;
  }
  const resolved = await dns.lookup(host, { all: true });
  if (!resolved.length) {
    throw new Error('Hostname resolution failed');
  }
  for (const addr of resolved) {
    if (isPrivateOrReservedIp(addr.address)) {
      throw new Error('Hostname resolves to private IP address');
    }
  }
  return parsed;
}

// Helper for TMDB requests (supports both v3 api_key and v4 Bearer token)
async function tmdbFetch<T>(endpoint: string, params: Record<string, string | number> = {}): Promise<T> {
  const apiKey = (process.env.TMDB_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('TMDB_KEY_MISSING');
  }

  const url = new URL(`https://api.themoviedb.org/3${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      url.searchParams.set(k, String(v));
    }
  }

  const isV4Bearer = apiKey.length > 45 || apiKey.startsWith('eyJ');
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (isV4Bearer) {
    headers['Authorization'] = `Bearer ${apiKey}`;
  } else {
    url.searchParams.set('api_key', apiKey);
  }

  const cacheKey = `tmdb:${url.pathname}?${url.searchParams.toString()}`;
  const cached = getCached<T>(cacheKey);
  if (cached) return cached;

  return runDeduplicated(cacheKey, async () => {
    const hitAfterWait = getCached<T>(cacheKey);
    if (hitAfterWait) return hitAfterWait;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8500);
    try {
      const res = await fetch(url.toString(), { headers, signal: controller.signal });
      if (!res.ok) {
        throw new Error(`TMDB HTTP ${res.status}`);
      }
      const json = (await res.json()) as T;
      setCached(cacheKey, json, 15 * 60 * 1000);
      return json;
    } finally {
      clearTimeout(timer);
    }
  });
}

// --- Trakt API v2 + Modern Release Discovery Helpers ---
function getTodayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function addDaysIso(isoDate: string, days: number): string {
  const dt = new Date(`${isoDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

function sanitizeIsoDate(raw: unknown, fallback: string): string {
  const s = String(raw || '').trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : fallback;
}

const dailyRefreshState = {
  lastRefreshDateKey: getTodayIsoDate(),
  lastDailyRefreshAt: new Date().toISOString(),
  lastDailyRefreshMs: Date.now(),
  refreshCount: 1,
};

function clearDiscoveryCaches(): void {
  for (const key of Array.from(apiCache.keys())) {
    if (key.startsWith('trakt:') || key.startsWith('discover:') || key.startsWith('tmdb:discover')) {
      apiCache.delete(key);
    }
  }
}

function checkAndRotateDailyRefresh(force = false): { refreshed: boolean } {
  const todayKey = getTodayIsoDate();
  const elapsedMs = Date.now() - dailyRefreshState.lastDailyRefreshMs;
  if (force || dailyRefreshState.lastRefreshDateKey !== todayKey || elapsedMs >= 24 * 60 * 60 * 1000) {
    clearDiscoveryCaches();
    dailyRefreshState.lastRefreshDateKey = todayKey;
    dailyRefreshState.lastDailyRefreshAt = new Date().toISOString();
    dailyRefreshState.lastDailyRefreshMs = Date.now();
    dailyRefreshState.refreshCount += 1;
    return { refreshed: true };
  }
  return { refreshed: false };
}

interface TraktFetchResult<T> {
  data: T;
  pageCount: number;
  itemCount: number;
}

async function traktFetch<T>(
  endpoint: string,
  params: Record<string, string | number> = {}
): Promise<TraktFetchResult<T>> {
  const clientId = (process.env.TRAKT_CLIENT_ID || '').trim();
  if (!clientId) {
    throw new Error('TRAKT_CLIENT_ID_MISSING');
  }

  const url = new URL(`https://api.trakt.tv${endpoint}`);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== '') {
      url.searchParams.set(k, String(v));
    }
  }

  const cacheKey = `trakt:${url.pathname}?${url.searchParams.toString()}`;
  const cached = getCached<TraktFetchResult<T>>(cacheKey);
  if (cached) return cached;

  return runDeduplicated(cacheKey, async () => {
    const hitAfterWait = getCached<TraktFetchResult<T>>(cacheKey);
    if (hitAfterWait) return hitAfterWait;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8500);
    try {
      const res = await fetch(url.toString(), {
        headers: {
          'Content-Type': 'application/json',
          'trakt-api-version': '2',
          'trakt-api-key': clientId,
          'User-Agent': 'CineMax/1.0',
        },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Trakt HTTP ${res.status}`);
      }
      const data = (await res.json()) as T;
      const pageCount = Number(res.headers.get('x-pagination-page-count') || 1) || 1;
      const itemCount = Number(res.headers.get('x-pagination-item-count') || (Array.isArray(data) ? data.length : 0)) || 0;
      const result = { data, pageCount, itemCount };
      setCached(cacheKey, result, 15 * 60 * 1000);
      return result;
    } finally {
      clearTimeout(timer);
    }
  });
}

interface DiscoveryItemPayload {
  id: string;
  tmdbId: number;
  imdbId?: string;
  traktId?: number;
  mediaType: 'movie' | 'tv';
  titleAr: string;
  titleEn: string;
  overviewAr?: string;
  overviewEn?: string;
  posterPath?: string;
  backdropPath?: string;
  releaseDate: string;
  releaseYear: number;
  runtime?: number;
  seasonsCount?: number;
  episodesCount?: number;
  latestEpisodeAirDate?: string;
  isRamadan?: boolean;
  voteAverage: number;
  popularity: number;
  originalLanguage: string;
  originRegion: string;
  genres: string[];
  traktWatchers?: number;
  traktListCount?: number;
  traktRank?: number;
  sourceProvider: 'trakt+tmdb' | 'tmdb';
}

interface RawTraktEntry {
  watchers?: number;
  list_count?: number;
  movie?: RawTraktCore;
  show?: RawTraktCore;
  title?: string;
  year?: number;
  ids?: { trakt?: number; slug?: string; imdb?: string; tmdb?: number };
}

interface RawTraktCore {
  title?: string;
  year?: number;
  ids?: { trakt?: number; slug?: string; imdb?: string; tmdb?: number };
  overview?: string;
  runtime?: number;
  rating?: number;
  genres?: string[];
  released?: string;
  first_aired?: string;
  language?: string;
}

function clipSummaryOverview(text: unknown, maxLen = 240): string {
  const s = String(text || '').trim();
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1).trimEnd()}…`;
}

async function fetchTmdbSummaryCached(
  mediaType: 'movie' | 'tv',
  tmdbId: number
): Promise<Omit<DiscoveryItemPayload, 'traktWatchers' | 'traktListCount' | 'traktRank' | 'sourceProvider'> | null> {
  if (!Number.isFinite(tmdbId) || tmdbId <= 0) return null;
  const cacheKey = `tmdb:summary:${mediaType}:${tmdbId}`;
  const cached = getCached<Omit<DiscoveryItemPayload, 'traktWatchers' | 'traktListCount' | 'traktRank' | 'sourceProvider'>>(cacheKey);
  if (cached) return cached;

  return runDeduplicated(cacheKey, async () => {
    const hitAfterWait = getCached<Omit<DiscoveryItemPayload, 'traktWatchers' | 'traktListCount' | 'traktRank' | 'sourceProvider'>>(cacheKey);
    if (hitAfterWait) return hitAfterWait;

    try {
      const [arItem, enItem] = await Promise.all([
        tmdbFetch<Record<string, unknown>>(`/${mediaType}/${tmdbId}`, { language: 'ar-SA' }),
        tmdbFetch<Record<string, unknown>>(`/${mediaType}/${tmdbId}`, { language: 'en-US' }),
      ]);

      const genresAr = ((arItem.genres as Array<{ name?: string }>) || []).map((g) => g.name || '').filter(Boolean);
      const genresEn = ((enItem.genres as Array<{ name?: string }>) || []).map((g) => g.name || '').filter(Boolean);
      const genreIds = ((enItem.genres as Array<{ id?: number }>) || []).map((g) => Number(g.id || 0));
      const origLang = String(enItem.original_language || arItem.original_language || 'en');
      const originCountries = (Array.isArray(enItem.origin_country) ? enItem.origin_country : []) as string[];
      const rawDate = String(
        mediaType === 'movie'
          ? enItem.release_date || arItem.release_date || ''
          : enItem.first_air_date || arItem.first_air_date || ''
      );
      const parsedYear = rawDate ? Number(rawDate.slice(0, 4)) : 0;
      const posterRaw = enItem.poster_path || arItem.poster_path;
      const backdropRaw = enItem.backdrop_path || arItem.backdrop_path;

      const summary = {
        id: mediaType === 'movie' ? `tmdb_movie_${tmdbId}` : `tmdb_series_${tmdbId}`,
        tmdbId,
        imdbId: String(enItem.imdb_id || ''),
        mediaType,
        titleAr: String(arItem.title || arItem.name || enItem.title || enItem.name || 'Untitled'),
        titleEn: String(enItem.title || enItem.name || arItem.title || arItem.name || 'Untitled'),
        overviewAr: clipSummaryOverview(arItem.overview || enItem.overview || ''),
        overviewEn: clipSummaryOverview(enItem.overview || arItem.overview || ''),
        posterPath: posterRaw ? `https://image.tmdb.org/t/p/w500${posterRaw}` : '',
        backdropPath: backdropRaw ? `https://image.tmdb.org/t/p/w1280${backdropRaw}` : '',
        releaseDate: rawDate,
        releaseYear: parsedYear >= 1880 && parsedYear <= 2100 ? parsedYear : 2026,
        runtime: Number(
          enItem.runtime || (Array.isArray(enItem.episode_run_time) ? enItem.episode_run_time[0] : 0) || 0
        ),
        seasonsCount: mediaType === 'tv' ? Number(enItem.number_of_seasons || 0) : undefined,
        episodesCount: mediaType === 'tv' ? Number(enItem.number_of_episodes || 0) : undefined,
        voteAverage: Number(enItem.vote_average || 0),
        popularity: Number(enItem.popularity || 0),
        originalLanguage: origLang,
        originRegion: inferRegion(origLang, genreIds, originCountries, mediaType),
        genres: Array.from(new Set([...genresEn, ...genresAr])).slice(0, 8),
      };

      setCached(cacheKey, summary, 6 * 60 * 60 * 1000);
      return summary;
    } catch {
      return null;
    }
  });
}

async function enrichTraktEntriesWithTmdb(
  entries: RawTraktEntry[],
  traktType: 'movies' | 'shows'
): Promise<DiscoveryItemPayload[]> {
  const tmdbType: 'movie' | 'tv' = traktType === 'movies' ? 'movie' : 'tv';
  const seenTmdbIds = new Set<number>();
  const uniqueTasks: Array<{
    tmdbId: number;
    core: RawTraktCore;
    watchers?: number;
    listCount?: number;
    rank: number;
  }> = [];

  entries.forEach((entry, idx) => {
    const core = (traktType === 'movies' ? entry.movie || entry : entry.show || entry) as RawTraktCore;
    const tmdbId = Number(core?.ids?.tmdb || 0);
    if (!tmdbId || seenTmdbIds.has(tmdbId)) return;
    seenTmdbIds.add(tmdbId);
    uniqueTasks.push({
      tmdbId,
      core,
      watchers: entry.watchers,
      listCount: entry.list_count,
      rank: idx + 1,
    });
  });

  const enriched: DiscoveryItemPayload[] = [];
  const CHUNK = 12;
  const cappedTasks = uniqueTasks.slice(0, 18);
  for (let i = 0; i < cappedTasks.length; i += CHUNK) {
    const batch = cappedTasks.slice(i, i + CHUNK);
    const settled = await Promise.all(
      batch.map(async (task) => {
        const tmdbSummary = await fetchTmdbSummaryCached(tmdbType, task.tmdbId);
        if (!tmdbSummary) return null;
        return {
          ...tmdbSummary,
          imdbId: tmdbSummary.imdbId || task.core.ids?.imdb || '',
          traktId: Number(task.core.ids?.trakt || 0) || undefined,
          releaseDate:
            tmdbSummary.releaseDate ||
            String(task.core.released || (task.core.first_aired ? task.core.first_aired.slice(0, 10) : '') || ''),
          traktWatchers: task.watchers,
          traktListCount: task.listCount,
          traktRank: task.rank,
          sourceProvider: 'trakt+tmdb' as const,
        };
      })
    );
    for (const item of settled) {
      if (item) enriched.push(item);
    }
  }

  return enriched;
}

const TMDB_MOVIE_GENRES: Record<number, string> = {
  28: 'Action', 12: 'Adventure', 16: 'Animation', 35: 'Comedy', 80: 'Crime',
  99: 'Documentary', 18: 'Drama', 10751: 'Family', 14: 'Fantasy', 36: 'History',
  27: 'Horror', 10402: 'Music', 9648: 'Mystery', 10749: 'Romance', 878: 'Sci-Fi',
  53: 'Thriller', 10752: 'War', 37: 'Western', 10759: 'Action & Adventure',
  10765: 'Sci-Fi & Fantasy', 10768: 'War & Politics',
};

async function fetchTmdbDiscoverWindow(opts: {
  mediaType: 'movie' | 'tv';
  page: number;
  startDate?: string;
  endDate?: string;
  sortBy?: 'release_date' | 'popularity' | 'rating' | 'upcoming';
  year?: number;
  minRating?: number;
  minVotes?: number;
  theatricalOnly?: boolean;
  withOriginalLanguage?: string;
  withOriginCountry?: string;
  genreId?: string;
}): Promise<{ results: DiscoveryItemPayload[]; totalPages: number; totalResults: number }> {
  const {
    mediaType,
    page,
    startDate,
    endDate,
    sortBy = 'release_date',
    year,
    minRating,
    minVotes,
    theatricalOnly,
    withOriginalLanguage,
    withOriginCountry,
    genreId,
  } = opts;
  const dateKey = mediaType === 'movie' ? 'primary_release_date' : 'first_air_date';

  let tmdbSort = mediaType === 'movie' ? 'primary_release_date.desc' : 'first_air_date.desc';
  if (sortBy === 'popularity') tmdbSort = 'popularity.desc';
  else if (sortBy === 'rating') tmdbSort = 'vote_average.desc';
  else if (sortBy === 'upcoming') tmdbSort = 'popularity.desc';

  const params: Record<string, string | number> = {
    page,
    sort_by: tmdbSort,
    include_adult: 'false',
  };
  if (startDate) params[`${dateKey}.gte`] = startDate;
  if (endDate) params[`${dateKey}.lte`] = endDate;
  if (year && year >= 1900 && year <= 2100) {
    params[mediaType === 'movie' ? 'primary_release_year' : 'first_air_date_year'] = year;
  }
  if (withOriginalLanguage) params.with_original_language = withOriginalLanguage;
  if (withOriginCountry) params.with_origin_country = withOriginCountry;
  if (genreId) params.with_genres = genreId;
  if (theatricalOnly && mediaType === 'movie') {
    params.with_release_type = '2|3';
  }
  if (minRating && minRating > 0) {
    params['vote_average.gte'] = minRating;
    params['vote_count.gte'] = Math.max(5, minVotes || 0);
  } else if (sortBy === 'rating') {
    params['vote_count.gte'] = Math.max(25, minVotes || 0);
  } else if (minVotes && minVotes > 0) {
    params['vote_count.gte'] = minVotes;
  }

  const [arResp, enResp] = await Promise.all([
    tmdbFetch<{ results: Array<Record<string, unknown>>; total_pages?: number; total_results?: number }>(
      `/discover/${mediaType}`,
      { ...params, language: 'ar-SA' }
    ),
    tmdbFetch<{ results: Array<Record<string, unknown>>; total_pages?: number; total_results?: number }>(
      `/discover/${mediaType}`,
      { ...params, language: 'en-US' }
    ),
  ]);

  const enMap = new Map<number, Record<string, unknown>>();
  for (const r of enResp.results || []) enMap.set(Number(r.id), r);

  const seen = new Set<number>();
  const results: DiscoveryItemPayload[] = [];
  for (const arItem of arResp.results || []) {
    const tmdbId = Number(arItem.id);
    if (!tmdbId || seen.has(tmdbId)) continue;
    seen.add(tmdbId);

    const enItem = enMap.get(tmdbId) || {};
    const genreIds = (Array.isArray(arItem.genre_ids) ? arItem.genre_ids : []) as number[];
    const origLang = String(arItem.original_language || enItem.original_language || 'en');
    const originCountries = (Array.isArray(arItem.origin_country) ? arItem.origin_country : []) as string[];
    const rawDate = String(
      mediaType === 'movie'
        ? enItem.release_date || arItem.release_date || ''
        : enItem.first_air_date || arItem.first_air_date || ''
    );
    if (!rawDate) continue;
    const releaseYear = Number(rawDate.slice(0, 4));
    const posterRaw = arItem.poster_path || enItem.poster_path;
    const backdropRaw = arItem.backdrop_path || enItem.backdrop_path;
    if (!posterRaw && !backdropRaw) continue;

    results.push({
      id: mediaType === 'movie' ? `tmdb_movie_${tmdbId}` : `tmdb_series_${tmdbId}`,
      tmdbId,
      mediaType,
      titleAr: String(arItem.title || arItem.name || enItem.title || enItem.name || 'Untitled'),
      titleEn: String(enItem.title || enItem.name || arItem.title || arItem.name || 'Untitled'),
      overviewAr: clipSummaryOverview(arItem.overview || enItem.overview || ''),
      overviewEn: clipSummaryOverview(enItem.overview || arItem.overview || ''),
      posterPath: posterRaw ? `https://image.tmdb.org/t/p/w500${posterRaw}` : '',
      backdropPath: backdropRaw ? `https://image.tmdb.org/t/p/w1280${backdropRaw}` : '',
      releaseDate: rawDate,
      releaseYear: releaseYear >= 1880 && releaseYear <= 2100 ? releaseYear : 2026,
      voteAverage: Number(enItem.vote_average ?? arItem.vote_average ?? 0),
      popularity: Number(enItem.popularity ?? arItem.popularity ?? 0),
      originalLanguage: origLang,
      originRegion: inferRegion(origLang, genreIds, originCountries, mediaType),
      genres: genreIds.map((gid) => TMDB_MOVIE_GENRES[gid]).filter(Boolean),
      sourceProvider: 'tmdb',
    });
  }

  return {
    results,
    totalPages: Math.min(500, Number(enResp.total_pages || arResp.total_pages || 1)),
    totalResults: Number(enResp.total_results || arResp.total_results || results.length),
  };
}

function sortDiscoveryItems(
  items: DiscoveryItemPayload[],
  sortBy: 'release_date' | 'popularity' | 'rating' | 'trakt_rank' | 'upcoming'
): DiscoveryItemPayload[] {
  const copy = [...items];
  copy.sort((a, b) => {
    if (sortBy === 'upcoming') {
      const cmp = (a.releaseDate || '9999-99-99').localeCompare(b.releaseDate || '9999-99-99');
      return cmp !== 0 ? cmp : (b.traktListCount || b.popularity || 0) - (a.traktListCount || a.popularity || 0);
    }
    if (sortBy === 'popularity') {
      const pDiff = (b.popularity || 0) + (b.traktWatchers || 0) - ((a.popularity || 0) + (a.traktWatchers || 0));
      if (pDiff !== 0) return pDiff;
      return (b.releaseDate || '').localeCompare(a.releaseDate || '');
    }
    if (sortBy === 'rating') {
      const rDiff = (b.voteAverage || 0) - (a.voteAverage || 0);
      if (rDiff !== 0) return rDiff;
      return (b.popularity || 0) - (a.popularity || 0);
    }
    if (sortBy === 'trakt_rank') {
      const rankA = a.traktRank ?? 9999;
      const rankB = b.traktRank ?? 9999;
      if (rankA !== rankB) return rankA - rankB;
      return (b.releaseDate || '').localeCompare(a.releaseDate || '');
    }
    // Default: strict release_date descending (actual release date, never DB insertion order)
    const dCmp = (b.releaseDate || '').localeCompare(a.releaseDate || '');
    if (dCmp !== 0) return dCmp;
    return (b.popularity || 0) - (a.popularity || 0);
  });
  return copy;
}

function deduplicateAndFilterReleases(
  primary: DiscoveryItemPayload[],
  secondary: DiscoveryItemPayload[],
  opts: {
    minDate?: string;
    maxDate?: string;
    exactYear?: number;
    minRating?: number;
    excludeWithoutDate?: boolean;
  }
): DiscoveryItemPayload[] {
  const seen = new Set<number>();
  const out: DiscoveryItemPayload[] = [];

  for (const item of [...primary, ...secondary]) {
    if (!item.tmdbId || seen.has(item.tmdbId)) continue;
    const d = item.releaseDate || '';
    if (opts.excludeWithoutDate && !d) continue;
    if (opts.minDate && (!d || d < opts.minDate)) continue;
    if (opts.maxDate && (!d || d > opts.maxDate)) continue;
    if (opts.exactYear && item.releaseYear !== opts.exactYear) continue;
    if (opts.minRating && opts.minRating > 0 && (item.voteAverage || 0) < opts.minRating) continue;
    seen.add(item.tmdbId);
    out.push(item);
  }
  return out;
}

function normalizeTitle(str: string): string {
  return str
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isTitleMatch(expectedTitle: string, candidateTitle: string): boolean {
  const a = normalizeTitle(expectedTitle);
  const b = normalizeTitle(candidateTitle);
  if (!a || !b) return false;
  if (a === b) return true;
  if (b.includes(a) && a.length >= 4) return true;
  const aWords = a.split(' ').filter((w) => w.length > 2);
  const bWords = new Set(b.split(' ').filter((w) => w.length > 2));
  if (aWords.length === 0) return false;
  const overlap = aWords.filter((w) => bWords.has(w)).length;
  return overlap / aWords.length >= 0.75;
}

function parseIsoDurationToSeconds(iso: string): number {
  const match = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return 0;
  const h = Number(match[1] || 0);
  const m = Number(match[2] || 0);
  const s = Number(match[3] || 0);
  return h * 3600 + m * 60 + s;
}

const LANG_ISO_FALLBACK: Record<string, string> = {
  ar: 'EG',
  en: 'US',
  ja: 'JP',
  ko: 'KR',
  hi: 'IN',
  ta: 'IN',
  te: 'IN',
  tr: 'TR',
  fr: 'FR',
  es: 'ES',
  zh: 'CN',
  de: 'DE',
  it: 'IT',
  pt: 'BR',
  ru: 'RU',
};

function normalizeIsoCountryListServer(
  productionCountries: Array<{ iso_3166_1?: string; name?: string }> | undefined,
  originCountries: string[] | undefined,
  origLang: string
): string[] {
  const out: string[] = [];
  const push = (raw?: string) => {
    const code = String(raw || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code) && !out.includes(code)) {
      out.push(code);
    }
  };
  for (const c of productionCountries || []) push(c.iso_3166_1);
  for (const oc of originCountries || []) push(oc);
  if (out.length === 0 && origLang && LANG_ISO_FALLBACK[origLang.toLowerCase()]) {
    out.push(LANG_ISO_FALLBACK[origLang.toLowerCase()]);
  }
  return out;
}

const ARAB_ISO_CODES = new Set([
  'EG', 'SA', 'AE', 'QA', 'KW', 'BH', 'OM', 'LB', 'SY', 'JO', 'PS',
  'IQ', 'YE', 'MA', 'DZ', 'TN', 'LY', 'SD', 'MR', 'SO', 'DJ', 'KM',
]);
const EXPLICIT_NON_ARAB_LANGS = new Set([
  'en', 'fr', 'es', 'de', 'it', 'pt', 'ru', 'ja', 'ko', 'hi', 'ta', 'te', 'tr', 'zh', 'th', 'id', 'pl', 'nl', 'sv', 'no', 'da',
]);

function inferRegion(origLang: string, genreIds: number[], originCountries: string[], mediaType: 'movie' | 'tv'): string {
  const lang = String(origLang || '').trim().toLowerCase();
  const isoList = (originCountries || []).map((c) => String(c || '').trim().toUpperCase()).filter(Boolean);
  const primaryIso = isoList[0] || '';
  if (genreIds.includes(16)) return 'animation';
  if (lang === 'ar') return 'arab';
  if (!lang || !EXPLICIT_NON_ARAB_LANGS.has(lang)) {
    if (ARAB_ISO_CODES.has(primaryIso) || isoList.some((c) => ARAB_ISO_CODES.has(c))) {
      return 'arab';
    }
  }
  if (lang === 'tr' || (primaryIso === 'TR' && lang !== 'en')) return 'turkish';
  if (lang === 'hi' || lang === 'ta' || lang === 'te' || (primaryIso === 'IN' && lang !== 'en')) return 'indian';
  if (lang === 'ko' || (primaryIso === 'KR' && lang !== 'en')) return 'korean';
  if (genreIds.includes(10751) && mediaType === 'movie') return 'family';
  return 'foreign';
}

interface ProviderInput {
  id: string;
  name: string;
  providerKey: string;
  type: 'youtube' | 'internet_archive' | 'hls_feed' | 'dash_feed' | 'embed_api';
  apiBaseUrl?: string;
  supportsEmbed: boolean;
  isEnabled: boolean;
}

interface DiscoveredSourceResult {
  providerId: string;
  providerName: string;
  streamType: 'html5' | 'hls' | 'dash' | 'youtube' | 'embed' | 'external';
  playbackUrl: string;
  embedUrl: string;
  externalUrl: string;
  quality: string;
  language: string;
  allowEmbed: boolean;
  isVerified: boolean;
  verificationStatus: 'valid' | 'broken' | 'external_only';
  matchedTitle: string;
  matchedYear?: number;
}

function encodeArchivePath(filePath: string): string {
  return filePath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function pickBestArchiveMp4(
  files: Array<{ name?: string; format?: string; length?: string }>
): { name?: string; format?: string; length?: string } | undefined {
  const candidates = files.filter(
    (f) =>
      f.name &&
      (f.name.toLowerCase().endsWith('.mp4') ||
        f.name.toLowerCase().endsWith('.m4v') ||
        f.format === 'MPEG4' ||
        f.format === 'h.264') &&
      !f.name.includes('_thumb')
  );
  if (!candidates.length) return undefined;

  const scoreFile = (f: { name?: string; format?: string }) => {
    const n = (f.name || '').toLowerCase();
    let score = 0;
    if (n.endsWith('.mp4')) score += 10;
    if (f.format === 'h.264' || f.format === 'MPEG4') score += 5;
    if (n.includes('_512kb')) score += 3;
    // Penalize codecs/containers known to fail or stall in browser <video>
    if (/(hi10p|10bit|x265|hevc|ac3|dts)/.test(n)) score -= 20;
    return score;
  };

  return [...candidates].sort((a, b) => scoreFile(b) - scoreFile(a))[0];
}

async function checkUrlStatus(urlStr: string): Promise<{ ok: boolean; allowEmbed: boolean }> {
  try {
    const safeUrl = await assertSafePublicUrl(urlStr);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      let resp = await fetch(safeUrl.toString(), {
        method: 'HEAD',
        redirect: 'follow',
        signal: controller.signal,
      });
      if (resp.status === 405 || resp.status === 501) {
        resp = await fetch(safeUrl.toString(), {
          method: 'GET',
          headers: { Range: 'bytes=0-0' },
          redirect: 'follow',
          signal: controller.signal,
        });
      }
      const xfo = (resp.headers.get('x-frame-options') || '').toUpperCase();
      const csp = (resp.headers.get('content-security-policy') || '').toLowerCase();
      const blocksFrame =
        xfo.includes('DENY') ||
        xfo.includes('SAMEORIGIN') ||
        (csp.includes('frame-ancestors') && !csp.includes('frame-ancestors *'));
      return { ok: resp.ok || resp.status === 206, allowEmbed: !blocksFrame };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return { ok: false, allowEmbed: false };
  }
}

async function discoverInternetArchive(
  provider: ProviderInput,
  titleEn: string,
  releaseYear: number
): Promise<DiscoveredSourceResult[]> {
  if (!titleEn || titleEn.trim().length < 2) return [];
  const cleanTitle = titleEn.replace(/["'()]/g, ' ').trim();
  const q = `title:("${cleanTitle}") AND mediatype:(movies)`;
  const searchUrl = new URL('https://archive.org/advancedsearch.php');
  searchUrl.searchParams.set('q', q);
  searchUrl.searchParams.append('fl[]', 'identifier');
  searchUrl.searchParams.append('fl[]', 'title');
  searchUrl.searchParams.append('fl[]', 'year');
  searchUrl.searchParams.append('fl[]', 'licenseurl');
  searchUrl.searchParams.set('rows', '6');
  searchUrl.searchParams.set('page', '1');
  searchUrl.searchParams.set('output', 'json');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(searchUrl.toString(), { signal: controller.signal });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      response?: { docs?: Array<{ identifier?: string; title?: string; year?: string | number; licenseurl?: string }> };
    };
    const docs = data?.response?.docs || [];
    const results: DiscoveredSourceResult[] = [];

    for (const docItem of docs) {
      const identifier = docItem.identifier;
      const candTitle = docItem.title || '';
      if (!identifier || !isTitleMatch(titleEn, candTitle)) continue;

      const candYear = docItem.year ? Number(String(docItem.year).slice(0, 4)) : undefined;
      if (candYear && releaseYear && Math.abs(candYear - releaseYear) > 2) {
        continue;
      }

      // Fetch metadata to verify real playable video files
      const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`);
      if (!metaRes.ok) continue;
      const metaJson = (await metaRes.json()) as {
        files?: Array<{ name?: string; format?: string; length?: string }>;
        metadata?: { rights?: string; licenseurl?: string };
      };
      const files = metaJson.files || [];
      const mp4File = pickBestArchiveMp4(files);
      const hlsFile = files.find((f) => f.name && f.name.endsWith('.m3u8'));
      const dashFile = files.find((f) => f.name && f.name.endsWith('.mpd'));

      if (!mp4File && !hlsFile && !dashFile) continue;

      const durationSec = mp4File?.length ? Number(mp4File.length) : 0;
      // Avoid tiny trailer clips if duration metadata is present and < 15 minutes
      if (durationSec > 0 && durationSec < 900) continue;

      const playbackUrl = hlsFile?.name
        ? `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeArchivePath(hlsFile.name)}`
        : dashFile?.name
        ? `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeArchivePath(dashFile.name)}`
        : `https://archive.org/download/${encodeURIComponent(identifier)}/${encodeArchivePath(mp4File!.name!)}`;

      const streamCheck = await checkUrlStatus(playbackUrl);
      const externalUrl = `https://archive.org/details/${encodeURIComponent(identifier)}`;
      const embedUrl = `https://archive.org/embed/${encodeURIComponent(identifier)}`;

      if (!streamCheck.ok) {
        const embedCheck = await checkUrlStatus(embedUrl);
        if (!embedCheck.ok) continue;
        results.push({
          providerId: provider.id,
          providerName: provider.name,
          streamType: embedCheck.allowEmbed ? 'embed' : 'external',
          playbackUrl: '',
          embedUrl: embedCheck.allowEmbed ? embedUrl : '',
          externalUrl,
          quality: 'HD',
          language: 'en',
          allowEmbed: embedCheck.allowEmbed,
          isVerified: true,
          verificationStatus: embedCheck.allowEmbed ? 'valid' : 'external_only',
          matchedTitle: candTitle,
          matchedYear: candYear,
        });
        break;
      }

      const streamType = hlsFile ? 'hls' : dashFile ? 'dash' : 'html5';

      results.push({
        providerId: provider.id,
        providerName: provider.name,
        streamType,
        playbackUrl,
        embedUrl,
        externalUrl,
        quality: 'HD',
        language: 'en',
        allowEmbed: true,
        isVerified: true,
        verificationStatus: 'valid',
        matchedTitle: candTitle,
        matchedYear: candYear,
      });
      break; // take best verified match per provider
    }

    return results;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function discoverYouTube(
  provider: ProviderInput,
  titleEn: string,
  releaseYear: number,
  contentType: 'movie' | 'episode'
): Promise<DiscoveredSourceResult[]> {
  const ytKey = (process.env.YOUTUBE_API_KEY || '').trim();
  if (!ytKey || !titleEn) return [];

  const queryTerm = `${titleEn} ${releaseYear || ''} full ${contentType === 'movie' ? 'movie' : 'episode'}`.trim();
  const searchUrl = new URL('https://www.googleapis.com/youtube/v3/search');
  searchUrl.searchParams.set('part', 'snippet');
  searchUrl.searchParams.set('q', queryTerm);
  searchUrl.searchParams.set('type', 'video');
  searchUrl.searchParams.set('videoEmbeddable', 'true');
  searchUrl.searchParams.set('videoDuration', contentType === 'movie' ? 'long' : 'medium');
  searchUrl.searchParams.set('maxResults', '6');
  searchUrl.searchParams.set('key', ytKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const res = await fetch(searchUrl.toString(), { signal: controller.signal });
    if (!res.ok) return [];
    const searchData = (await res.json()) as {
      items?: Array<{ id?: { videoId?: string }; snippet?: { title?: string } }>;
    };
    const videoIds = (searchData.items || [])
      .map((i) => i.id?.videoId)
      .filter((id): id is string => Boolean(id));
    if (!videoIds.length) return [];

    const detailsUrl = new URL('https://www.googleapis.com/youtube/v3/videos');
    detailsUrl.searchParams.set('part', 'snippet,contentDetails,status');
    detailsUrl.searchParams.set('id', videoIds.join(','));
    detailsUrl.searchParams.set('key', ytKey);

    const detRes = await fetch(detailsUrl.toString(), { signal: controller.signal });
    if (!detRes.ok) return [];
    const detData = (await detRes.json()) as {
      items?: Array<{
        id: string;
        snippet?: { title?: string; publishedAt?: string; defaultAudioLanguage?: string };
        contentDetails?: { duration?: string };
        status?: { embeddable?: boolean; privacyStatus?: string };
      }>;
    };

    const results: DiscoveredSourceResult[] = [];
    const bannedKeywords = /\b(trailer|teaser|clip|review|reaction|explained|ending|recap|soundtrack|ost)\b|إعلان|تشويقي|ملخص|مراجعة/i;

    for (const vid of detData.items || []) {
      const title = vid.snippet?.title || '';
      if (bannedKeywords.test(title)) continue;
      if (!isTitleMatch(titleEn, title)) continue;
      if (vid.status?.privacyStatus !== 'public') continue;

      const durationSec = parseIsoDurationToSeconds(vid.contentDetails?.duration || '');
      // Strictly reject trailers or short clips: full movies must be >= 45 min, episodes >= 15 min
      const minSeconds = contentType === 'movie' ? 2700 : 900;
      if (durationSec < minSeconds) continue;

      const allowEmbed = Boolean(vid.status?.embeddable);
      results.push({
        providerId: provider.id,
        providerName: provider.name,
        streamType: allowEmbed ? 'youtube' : 'external',
        playbackUrl: allowEmbed ? `https://www.youtube.com/embed/${vid.id}?rel=0&modestbranding=1` : '',
        embedUrl: `https://www.youtube.com/embed/${vid.id}?rel=0&modestbranding=1`,
        externalUrl: `https://www.youtube.com/watch?v=${vid.id}`,
        quality: 'HD',
        language: vid.snippet?.defaultAudioLanguage || 'en',
        allowEmbed,
        isVerified: true,
        verificationStatus: allowEmbed ? 'valid' : 'external_only',
        matchedTitle: title,
        matchedYear: releaseYear,
      });
      break;
    }

    return results;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function discoverCustomProviderFeed(
  provider: ProviderInput,
  tmdbId: number,
  imdbId: string,
  titleEn: string,
  releaseYear: number
): Promise<DiscoveredSourceResult[]> {
  if (!provider.apiBaseUrl) return [];
  try {
    const safeBase = await assertSafePublicUrl(provider.apiBaseUrl);
    if (tmdbId) safeBase.searchParams.set('tmdbId', String(tmdbId));
    if (imdbId) safeBase.searchParams.set('imdbId', imdbId);
    if (titleEn) safeBase.searchParams.set('title', titleEn);
    if (releaseYear) safeBase.searchParams.set('year', String(releaseYear));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(safeBase.toString(), { signal: controller.signal });
      if (!res.ok) return [];
      const payload = (await res.json()) as {
        items?: Array<{
          tmdbId?: number;
          imdbId?: string;
          title?: string;
          year?: number;
          streamUrl?: string;
          embedUrl?: string;
          externalUrl?: string;
          streamType?: 'html5' | 'hls' | 'dash' | 'embed' | 'external';
          quality?: string;
          language?: string;
          allowEmbed?: boolean;
        }>;
      };
      const items = Array.isArray(payload?.items) ? payload.items : [];
      const results: DiscoveredSourceResult[] = [];
      for (const item of items) {
        const idMatch = (tmdbId && item.tmdbId === tmdbId) || (imdbId && item.imdbId === imdbId);
        const titleYearMatch =
          Boolean(item.title && isTitleMatch(titleEn, item.title)) &&
          (!item.year || !releaseYear || Math.abs(item.year - releaseYear) <= 1);
        if (!idMatch && !titleYearMatch) continue;

        const targetUrl = item.streamUrl || item.embedUrl || item.externalUrl;
        if (!targetUrl) continue;
        const check = await checkUrlStatus(targetUrl);
        if (!check.ok) continue;

        const allowEmbed = Boolean(item.allowEmbed ?? provider.supportsEmbed) && check.allowEmbed;
        results.push({
          providerId: provider.id,
          providerName: provider.name,
          streamType: allowEmbed ? (item.streamType || 'hls') : 'external',
          playbackUrl: allowEmbed ? (item.streamUrl || '') : '',
          embedUrl: allowEmbed ? (item.embedUrl || '') : '',
          externalUrl: item.externalUrl || item.streamUrl || item.embedUrl || '',
          quality: item.quality || 'HD',
          language: item.language || 'en',
          allowEmbed,
          isVerified: true,
          verificationStatus: allowEmbed ? 'valid' : 'external_only',
          matchedTitle: item.title || titleEn,
          matchedYear: item.year || releaseYear,
        });
        break;
      }
      return results;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return [];
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  const uploadsDir = path.resolve(__dirname, 'public', 'uploads');
  const artworkDir = path.join(uploadsDir, 'artwork');
  const playlistsDir = path.join(uploadsDir, 'playlists');
  fs.mkdirSync(artworkDir, { recursive: true });
  fs.mkdirSync(playlistsDir, { recursive: true });
  app.use('/uploads', express.static(uploadsDir));

  app.post('/api/admin/upload-artwork', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const { dataUrl, prefix } = (req.body || {}) as { dataUrl?: string; prefix?: string };
    const raw = String(dataUrl || '').trim();
    const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(raw);
    if (!match) {
      res.status(400).json({ error: 'Only JPEG, PNG, or WebP base64 images are accepted.' });
      return;
    }
    const mime = match[1].toLowerCase();
    const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
    const buf = Buffer.from(match[2], 'base64');
    if (buf.length === 0 || buf.length > 750 * 1024) {
      res.status(400).json({ error: 'Uploaded image exceeds 750KB compressed limit.' });
      return;
    }
    const safePrefix = String(prefix || 'art').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'art';
    const fileName = `${safePrefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.${ext}`;
    const dest = path.join(artworkDir, fileName);
    fs.writeFileSync(dest, buf);
    res.json({ ok: true, url: `/uploads/artwork/${fileName}`, bytes: buf.length });
  });

  // 1. Server Config Status (never exposes secret values)
  app.get('/api/config/status', (_req: Request, res: Response) => {
    res.json({
      tmdbConfigured: Boolean((process.env.TMDB_API_KEY || '').trim()),
      traktConfigured: Boolean((process.env.TRAKT_CLIENT_ID || '').trim()),
      youtubeConfigured: Boolean((process.env.YOUTUBE_API_KEY || '').trim()),
      internetArchiveReady: true,
      serverDate: getTodayIsoDate(),
    });
  });

  // 2. Internet Archive Real Public-Domain Catalog (zero-key official API)
  app.get('/api/archive/catalog', async (req: Request, res: Response) => {
    const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));
    const collection = String(req.query.collection || 'feature_films').replace(/[^a-zA-Z0-9_]/g, '');
    const cacheKey = `ia:catalog:${collection}:${page}`;
    const cached = getCached(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    try {
      const searchUrl = new URL('https://archive.org/advancedsearch.php');
      searchUrl.searchParams.set('q', `collection:(${collection}) AND mediatype:(movies) AND format:(MPEG4 OR h.264)`);
      searchUrl.searchParams.append('fl[]', 'identifier');
      searchUrl.searchParams.append('fl[]', 'title');
      searchUrl.searchParams.append('fl[]', 'description');
      searchUrl.searchParams.append('fl[]', 'year');
      searchUrl.searchParams.append('fl[]', 'downloads');
      searchUrl.searchParams.append('fl[]', 'subject');
      searchUrl.searchParams.append('sort[]', 'downloads desc');
      searchUrl.searchParams.set('rows', '12');
      searchUrl.searchParams.set('page', String(page));
      searchUrl.searchParams.set('output', 'json');

      const iaRes = await fetch(searchUrl.toString());
      if (!iaRes.ok) {
        res.status(502).json({ error: 'Internet Archive upstream error' });
        return;
      }
      const iaData = (await iaRes.json()) as {
        response?: {
          docs?: Array<{
            identifier: string;
            title?: string;
            description?: string | string[];
            year?: string | number;
            downloads?: number;
            subject?: string | string[];
          }>;
        };
      };

      const docs = iaData?.response?.docs || [];
      const items = [];
      for (const docItem of docs.slice(0, 10)) {
        if (!docItem.identifier || !docItem.title) continue;
        const rawDesc = Array.isArray(docItem.description) ? docItem.description.join(' ') : docItem.description || '';
        const cleanDesc = rawDesc.replace(/<[^>]+>/g, '').slice(0, 800);
        const yearNum = docItem.year ? Number(String(docItem.year).slice(0, 4)) : 1960;
        const subjects = Array.isArray(docItem.subject)
          ? docItem.subject.slice(0, 4)
          : typeof docItem.subject === 'string'
          ? docItem.subject.split(';').map((s) => s.trim()).filter(Boolean).slice(0, 4)
          : ['Classic Cinema'];

        // Verify playable MP4 file from metadata
        try {
          const metaRes = await fetch(`https://archive.org/metadata/${encodeURIComponent(docItem.identifier)}`);
          if (!metaRes.ok) continue;
          const metaJson = (await metaRes.json()) as {
            files?: Array<{ name?: string; format?: string; length?: string }>;
          };
          const mp4 = pickBestArchiveMp4(metaJson.files || []);
          if (!mp4?.name) continue;
          const durationSec = mp4.length ? Math.round(Number(mp4.length)) : 5400;

          items.push({
            identifier: docItem.identifier,
            titleEn: docItem.title.slice(0, 200),
            titleAr: docItem.title.slice(0, 200),
            overviewEn: cleanDesc || 'Public domain classic film archived on Internet Archive.',
            overviewAr: cleanDesc || 'فيلم كلاسيكي مرخص متاح للبث عبر أرشيف الإنترنت.',
            releaseYear: yearNum >= 1890 && yearNum <= 2026 ? yearNum : 1960,
            runtime: Math.max(15, Math.round(durationSec / 60)),
            posterPath: `https://archive.org/services/img/${encodeURIComponent(docItem.identifier)}`,
            backdropPath: `https://archive.org/services/img/${encodeURIComponent(docItem.identifier)}`,
            genres: subjects.length ? subjects : ['Drama', 'Classic'],
            playbackUrl: `https://archive.org/download/${encodeURIComponent(docItem.identifier)}/${encodeArchivePath(mp4.name)}`,
            embedUrl: `https://archive.org/embed/${encodeURIComponent(docItem.identifier)}`,
            externalUrl: `https://archive.org/details/${encodeURIComponent(docItem.identifier)}`,
            downloads: docItem.downloads || 0,
          });
        } catch {
          continue;
        }
      }

      const out = { items, page };
      setCached(cacheKey, out, 30 * 60 * 1000);
      res.json(out);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Archive fetch failed' });
    }
  });

  // 2.5 TMDB Health Check
  app.get('/api/tmdb/health', async (_req: Request, res: Response) => {
    try {
      const cfg = await tmdbFetch<{ images?: { secure_base_url?: string } }>('/configuration');
      res.json({
        ok: true,
        imageBaseUrl: cfg.images?.secure_base_url || 'https://image.tmdb.org/t/p/',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'TMDB error';
      res.status(msg === 'TMDB_KEY_MISSING' ? 503 : 502).json({ ok: false, error: msg });
    }
  });

  // Helper: Curate & Verify TMDB YouTube Trailers, Teasers & Featurettes
  interface RawTmdbVideo {
    id?: string;
    key?: string;
    name?: string;
    site?: string;
    type?: string;
    official?: boolean;
    iso_639_1?: string;
    size?: number;
    published_at?: string;
  }

  interface CuratedTmdbVideo {
    id: string;
    key: string;
    name: string;
    site: string;
    type: string;
    official: boolean;
    language: string;
    size: number;
    embeddable: boolean;
    embedUrl: string;
    publishedAt: string;
  }

  async function verifyYouTubeEmbeddable(videoKey: string): Promise<boolean> {
    if (!/^[a-zA-Z0-9_-]{6,20}$/.test(videoKey)) return false;
    const cacheKey = `yt:embed:${videoKey}`;
    const cached = getCached<boolean>(cacheKey);
    if (cached !== null) return cached;

    const ytKey = (process.env.YOUTUBE_API_KEY || '').trim();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    try {
      if (ytKey) {
        const apiRes = await fetch(
          `https://www.googleapis.com/youtube/v3/videos?part=status&id=${encodeURIComponent(videoKey)}&key=${encodeURIComponent(ytKey)}`,
          { signal: controller.signal }
        );
        if (apiRes.ok) {
          const data = (await apiRes.json()) as {
            items?: Array<{ status?: { embeddable?: boolean; privacyStatus?: string } }>;
          };
          const item = data.items?.[0];
          const ok = Boolean(item && item.status?.privacyStatus === 'public' && item.status?.embeddable);
          setCached(cacheKey, ok, 30 * 60 * 1000);
          return ok;
        }
      }
      const oembedRes = await fetch(
        `https://www.youtube.com/oembed?url=${encodeURIComponent(`https://www.youtube.com/watch?v=${videoKey}`)}&format=json`,
        { signal: controller.signal }
      );
      const ok = oembedRes.ok;
      setCached(cacheKey, ok, 30 * 60 * 1000);
      return ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async function curateAndVerifyTmdbVideos(rawList: RawTmdbVideo[]): Promise<CuratedTmdbVideo[]> {
    const allowedTypes = new Set(['Trailer', 'Teaser', 'Featurette']);
    const typeRank: Record<string, number> = { Trailer: 3, Teaser: 2, Featurette: 1 };
    const seenKeys = new Set<string>();

    const candidates = rawList
      .filter((v) => v.site === 'YouTube' && Boolean(v.key) && allowedTypes.has(String(v.type || '')))
      .filter((v) => {
        const k = String(v.key);
        if (seenKeys.has(k)) return false;
        seenKeys.add(k);
        return true;
      })
      .sort((a, b) => {
        const rDiff = (typeRank[String(b.type || '')] || 0) - (typeRank[String(a.type || '')] || 0);
        if (rDiff !== 0) return rDiff;
        if (Boolean(b.official) !== Boolean(a.official)) return b.official ? 1 : -1;
        const langScore = (l?: string) => (l === 'ar' ? 3 : l === 'en' ? 2 : 1);
        const lDiff = langScore(b.iso_639_1) - langScore(a.iso_639_1);
        if (lDiff !== 0) return lDiff;
        return Number(b.size || 0) - Number(a.size || 0);
      })
      .slice(0, 8);

    const verifiedChecks = await Promise.all(
      candidates.map(async (v) => {
        const key = String(v.key);
        const embeddable = await verifyYouTubeEmbeddable(key);
        return {
          id: String(v.id || key),
          key,
          name: String(v.name || v.type || 'Official Video'),
          site: 'YouTube',
          type: String(v.type || 'Trailer'),
          official: Boolean(v.official),
          language: String(v.iso_639_1 || 'en'),
          size: Number(v.size || 1080),
          embeddable,
          embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(key)}?rel=0&modestbranding=1&playsinline=1`,
          publishedAt: String(v.published_at || ''),
        };
      })
    );

    return verifiedChecks.filter((v) => v.embeddable);
  }

  async function searchYouTubeTrailerFallback(
    titleEn: string,
    titleAr: string,
    releaseYear: number,
    mediaType: 'movie' | 'tv'
  ): Promise<CuratedTmdbVideo[]> {
    const ytKey = (process.env.YOUTUBE_API_KEY || '').trim();
    if (!ytKey) return [];
    const primaryTitle = (titleEn || titleAr || '').trim();
    if (!primaryTitle) return [];
    const cacheKey = `yt:trailer:${mediaType}:${primaryTitle.toLowerCase()}:${releaseYear}`;
    const cached = getCached<CuratedTmdbVideo[]>(cacheKey);
    if (cached) return cached;

    const q = `${primaryTitle} ${releaseYear > 1900 ? releaseYear : ''} ${mediaType === 'tv' ? 'official series trailer' : 'official trailer'}`.trim();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    try {
      const resp = await fetch(
        `https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=4&q=${encodeURIComponent(q)}&key=${encodeURIComponent(ytKey)}`,
        { signal: controller.signal }
      );
      if (!resp.ok) return [];
      const data = (await resp.json()) as {
        items?: Array<{ id?: { videoId?: string }; snippet?: { title?: string; publishedAt?: string } }>;
      };
      const out: CuratedTmdbVideo[] = [];
      for (const item of data.items || []) {
        const videoId = item.id?.videoId || '';
        const vidTitle = item.snippet?.title || '';
        if (!videoId || !isTitleMatch(primaryTitle, vidTitle)) continue;
        const embeddable = await verifyYouTubeEmbeddable(videoId);
        if (!embeddable) continue;
        out.push({
          id: `yt_${videoId}`,
          key: videoId,
          name: vidTitle || 'Official Trailer',
          site: 'YouTube',
          type: 'Trailer',
          official: true,
          language: /[\u0600-\u06FF]/.test(vidTitle) ? 'ar' : 'en',
          size: 1080,
          embeddable: true,
          embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?rel=0&modestbranding=1&playsinline=1`,
          publishedAt: item.snippet?.publishedAt || '',
        });
        if (out.length >= 2) break;
      }
      setCached(cacheKey, out, 30 * 60 * 1000);
      return out;
    } catch {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  // 3. TMDB Discover & Bilingual Import Route
  app.get('/api/tmdb/discover', async (req: Request, res: Response) => {
    const type = req.query.type === 'tv' ? 'tv' : 'movie';
    const page = Math.max(1, Math.min(50, Number(req.query.page) || 1));
    const region = String(req.query.region || '');
    const genreId = req.query.genreId ? String(req.query.genreId).replace(/[^0-9]/g, '') : '';
    const sortBy = String(req.query.sortBy || 'popularity.desc');

    const params: Record<string, string | number> = {
      page,
      sort_by: sortBy,
      include_adult: 'false',
    };
    if (genreId) params.with_genres = genreId;
    if (sortBy === 'vote_average.desc') params['vote_count.gte'] = 200;

    if (region === 'arab') params.with_original_language = 'ar';
    else if (region === 'turkish') params.with_original_language = 'tr';
    else if (region === 'korean') params.with_original_language = 'ko';
    else if (region === 'indian') params.with_original_language = 'hi';
    else if (region === 'animation') params.with_genres = genreId ? `${genreId},16` : '16';
    else if (region === 'family') params.with_genres = genreId ? `${genreId},10751` : '10751';

    try {
      const [arResp, enResp] = await Promise.all([
        tmdbFetch<{ results: Array<Record<string, unknown>> }>(`/discover/${type}`, { ...params, language: 'ar-SA' }),
        tmdbFetch<{ results: Array<Record<string, unknown>> }>(`/discover/${type}`, { ...params, language: 'en-US' }),
      ]);

      const enMap = new Map<number, Record<string, unknown>>();
      for (const item of enResp.results || []) {
        enMap.set(Number(item.id), item);
      }

      const merged = (arResp.results || []).map((arItem) => {
        const id = Number(arItem.id);
        const enItem = enMap.get(id) || {};
        const genreIds = (Array.isArray(arItem.genre_ids) ? arItem.genre_ids : []) as number[];
        const origLang = String(arItem.original_language || enItem.original_language || 'en');
        const originCountries = (Array.isArray(arItem.origin_country) ? arItem.origin_country : []) as string[];
        const rawDate = String(
          type === 'movie'
            ? arItem.release_date || enItem.release_date || ''
            : arItem.first_air_date || enItem.first_air_date || ''
        );
        const releaseYear = rawDate ? Number(rawDate.slice(0, 4)) : new Date().getFullYear();
        const posterRaw = arItem.poster_path || enItem.poster_path;
        const backdropRaw = arItem.backdrop_path || enItem.backdrop_path;

        return {
          tmdbId: id,
          mediaType: type,
          titleAr: String(arItem.title || arItem.name || enItem.title || enItem.name || 'Untitled'),
          titleEn: String(enItem.title || enItem.name || arItem.title || arItem.name || 'Untitled'),
          overviewAr: String(arItem.overview || enItem.overview || ''),
          overviewEn: String(enItem.overview || arItem.overview || ''),
          posterPath: posterRaw ? `https://image.tmdb.org/t/p/w500${posterRaw}` : '',
          backdropPath: backdropRaw ? `https://image.tmdb.org/t/p/w1280${backdropRaw}` : '',
          releaseDate: rawDate,
          releaseYear: releaseYear >= 1880 && releaseYear <= 2100 ? releaseYear : 2024,
          voteAverage: Number(arItem.vote_average || enItem.vote_average || 0),
          popularity: Number(arItem.popularity || enItem.popularity || 0),
          originalLanguage: origLang,
          originRegion: inferRegion(origLang, genreIds, originCountries, type),
          genreIds,
        };
      });

      res.json({ results: merged, page });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'TMDB error';
      if (msg === 'TMDB_KEY_MISSING') {
        res.status(503).json({
          code: 'TMDB_KEY_MISSING',
          error: 'TMDB_API_KEY is not configured in server secrets.',
        });
        return;
      }
      res.status(502).json({ error: msg });
    }
  });

  // 3.5 Dedicated TMDB Videos Routes (/movie/{movie_id}/videos & /tv/{tv_id}/videos)
  async function handleTmdbVideosRoute(mediaType: 'movie' | 'tv', tmdbId: number, res: Response): Promise<void> {
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
      res.status(400).json({ error: 'Invalid tmdbId' });
      return;
    }

    const cacheKey = `curated:videos:${mediaType}:${tmdbId}`;
    const cached = getCached<{ tmdbId: number; mediaType: string; videos: CuratedTmdbVideo[] }>(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    try {
      const [arVid, enVid] = await Promise.all([
        tmdbFetch<{ results?: RawTmdbVideo[] }>(`/${mediaType}/${tmdbId}/videos`, {
          language: 'ar-SA',
          include_video_language: 'ar,en,null',
        }),
        tmdbFetch<{ results?: RawTmdbVideo[] }>(`/${mediaType}/${tmdbId}/videos`, {
          language: 'en-US',
          include_video_language: 'en,null',
        }),
      ]);

      let combined = [...(arVid.results || []), ...(enVid.results || [])];
      if (combined.length === 0) {
        const allVid = await tmdbFetch<{ results?: RawTmdbVideo[] }>(`/${mediaType}/${tmdbId}/videos`);
        combined = allVid.results || [];
      }

      const videos = await curateAndVerifyTmdbVideos(combined);
      const payload = { tmdbId, mediaType, videos };
      setCached(cacheKey, payload, 15 * 60 * 1000);
      res.json(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'TMDB videos error';
      if (msg === 'TMDB_KEY_MISSING') {
        res.status(503).json({ code: 'TMDB_KEY_MISSING', error: 'TMDB_API_KEY is not configured.' });
        return;
      }
      res.status(502).json({ error: msg });
    }
  }

  app.get('/api/tmdb/movie/:tmdbId/videos', async (req: Request, res: Response) => {
    await handleTmdbVideosRoute('movie', Number(req.params.tmdbId), res);
  });

  app.get('/api/tmdb/tv/:tmdbId/videos', async (req: Request, res: Response) => {
    await handleTmdbVideosRoute('tv', Number(req.params.tmdbId), res);
  });

  // 4. TMDB Full Bilingual Details (Cast Profiles, Crew, ISO Countries, Trailers + YouTube fallback, Seasons/Episodes)
  app.get('/api/tmdb/details/:type/:tmdbId', async (req: Request, res: Response) => {
    const type = req.params.type === 'tv' ? 'tv' : 'movie';
    const tmdbId = Number(req.params.tmdbId);
    if (!Number.isFinite(tmdbId) || tmdbId <= 0) {
      res.status(400).json({ error: 'Invalid tmdbId' });
      return;
    }

    try {
      const [arDetail, enDetail] = await Promise.all([
        tmdbFetch<Record<string, unknown>>(`/${type}/${tmdbId}`, {
          language: 'ar-SA',
          append_to_response: 'credits,videos,external_ids,alternative_titles,images',
          include_video_language: 'ar,en,null',
          include_image_language: 'ar,en,null',
        }),
        tmdbFetch<Record<string, unknown>>(`/${type}/${tmdbId}`, {
          language: 'en-US',
          append_to_response: 'credits,videos,external_ids,alternative_titles,images',
          include_video_language: 'en,null',
          include_image_language: 'en,ar,null',
        }),
      ]);

      const enCredits = (enDetail.credits || {}) as {
        cast?: Array<{ id?: number; name?: string; character?: string; profile_path?: string; order?: number; popularity?: number; known_for_department?: string }>;
        crew?: Array<{ id?: number; name?: string; job?: string; department?: string }>;
      };
      const arCredits = (arDetail.credits || {}) as {
        cast?: Array<{ id?: number; name?: string; character?: string }>;
        crew?: Array<{ id?: number; name?: string; job?: string; department?: string; profile_path?: string }>;
      };
      const arCastMap = new Map<number, { name?: string; character?: string }>();
      for (const ac of arCredits.cast || []) {
        if (ac.id) arCastMap.set(Number(ac.id), ac);
      }

      const rawCast = enCredits.cast || [];
      const castProfiles: Array<{
        id: string;
        tmdbPersonId?: number;
        name: string;
        nameAr?: string;
        character: string;
        profilePath: string;
        order: number;
        popularity: number;
        department: string;
      }> = rawCast.slice(0, 25).map((c, idx) => {
        const pid = Number(c.id || 0);
        const arMatch = pid ? arCastMap.get(pid) : undefined;
        return {
          id: pid > 0 ? `tmdb_person_${pid}` : `cast_${idx}`,
          tmdbPersonId: pid > 0 ? pid : undefined,
          name: String(c.name || arMatch?.name || '').trim(),
          nameAr: String(arMatch?.name || c.name || '').trim(),
          character: String(c.character || arMatch?.character || '').trim(),
          profilePath: c.profile_path ? `https://image.tmdb.org/t/p/w342${c.profile_path}` : '',
          order: typeof c.order === 'number' ? c.order : idx,
          popularity: typeof c.popularity === 'number' ? c.popularity : 0,
          department: String(c.known_for_department || 'Acting'),
        };
      }).filter((c) => Boolean(c.name));

      const cast = castProfiles.map((c) => c.name);
      const crew = (enCredits.crew || []) as Array<{ id?: number; name?: string; job?: string; department?: string; profile_path?: string }>;
      const crewProfiles = buildCrewProfilesFromCredits(
        crew,
        arCredits.crew || [],
        (enDetail.created_by as Array<{ id?: number; name?: string; profile_path?: string }>) || [],
        type === 'tv' ? 'tv' : 'movie'
      );

      // Enrich missing portrait images for cast & crew via TMDB / Wikimedia P18 / Wikipedia REST fallback
      await enrichMissingPeoplePhotos(
        [...crewProfiles, ...castProfiles.filter((c) => !c.profilePath).slice(0, 12)]
      );

      const director =
        type === 'movie'
          ? crew.find((c) => c.job === 'Director')?.name || crewProfiles.find((c) => c.department === 'Directing')?.name || ''
          : ((enDetail.created_by as Array<{ name?: string }>) || [])[0]?.name || crew.find((c) => c.job === 'Director')?.name || '';
      const writer =
        crew.find((c) => c.job === 'Writer' || c.job === 'Screenplay' || c.job === 'Story')?.name ||
        crewProfiles.find((c) => c.department === 'Writing')?.name ||
        '';
      const productionCompany =
        ((enDetail.production_companies as Array<{ name?: string }>) || [])[0]?.name || '';

      const arVideos = ((arDetail.videos as { results?: RawTmdbVideo[] }) || {}).results || [];
      const enVideos = ((enDetail.videos as { results?: RawTmdbVideo[] }) || {}).results || [];
      let rawVideos = [...arVideos, ...enVideos];
      if (rawVideos.length === 0) {
        try {
          const fallbackVid = await tmdbFetch<{ results?: RawTmdbVideo[] }>(`/${type}/${tmdbId}/videos`);
          rawVideos = fallbackVid.results || [];
        } catch {
          rawVideos = [];
        }
      }
      let videos = await curateAndVerifyTmdbVideos(rawVideos);

      const rawDate = String(
        type === 'movie'
          ? enDetail.release_date || arDetail.release_date || ''
          : enDetail.first_air_date || arDetail.first_air_date || ''
      );
      const releaseYear = rawDate ? Number(rawDate.slice(0, 4)) : 2024;
      const titleAr = String(arDetail.title || arDetail.name || enDetail.title || enDetail.name || 'Untitled');
      const titleEn = String(enDetail.title || enDetail.name || arDetail.title || arDetail.name || 'Untitled');

      if (videos.length === 0) {
        const ytFallback = await searchYouTubeTrailerFallback(titleEn, titleAr, releaseYear, type);
        if (ytFallback.length > 0) videos = ytFallback;
      }

      const trailers = videos.map((v) => ({
        id: v.id,
        title: v.name,
        type: v.type,
        site: v.site,
        key: v.key,
        url: `https://www.youtube.com/watch?v=${v.key}`,
        embedUrl: v.embedUrl,
        language: v.language,
        official: v.official,
        verified: v.embeddable,
        embeddable: v.embeddable,
      }));

      const externalIds = (enDetail.external_ids || {}) as { imdb_id?: string };
      const genresAr = ((arDetail.genres as Array<{ name?: string }>) || []).map((g) => g.name || '').filter(Boolean);
      const genresEn = ((enDetail.genres as Array<{ name?: string }>) || []).map((g) => g.name || '').filter(Boolean);
      const genres = Array.from(new Set([...genresEn, ...genresAr])).slice(0, 10);

      const genreIds = ((enDetail.genres as Array<{ id?: number }>) || []).map((g) => g.id || 0);
      const origLang = String(enDetail.original_language || 'en');
      const originCountries = ((enDetail.origin_country as string[]) || []);
      const prodCountriesArr = (Array.isArray(enDetail.production_countries)
        ? enDetail.production_countries
        : []) as Array<{ iso_3166_1?: string; name?: string }>;
      const countries = normalizeIsoCountryListServer(prodCountriesArr, originCountries, origLang);
      const prodCountriesRaw = prodCountriesArr
        .map((c) => c.name || c.iso_3166_1 || '')
        .filter(Boolean);
      const productionCountries = (prodCountriesRaw.length ? prodCountriesRaw : countries)
        .slice(0, 5)
        .join(', ')
        .slice(0, 200);

      const altTitlesObj = (enDetail.alternative_titles || arDetail.alternative_titles || {}) as {
        titles?: Array<{ title?: string }>;
        results?: Array<{ title?: string }>;
      };
      const altList = [
        String(enDetail.original_title || enDetail.original_name || ''),
        ...(altTitlesObj.titles || []).map((x) => x.title || ''),
        ...(altTitlesObj.results || []).map((x) => x.title || ''),
      ]
        .map((x) => x.trim())
        .filter((x) => x && x !== titleEn && x !== titleAr);
      const alternateNames = Array.from(new Set(altList)).slice(0, 12);

      const posterRaw = enDetail.poster_path || arDetail.poster_path;
      const backdropRaw = enDetail.backdrop_path || arDetail.backdrop_path;
      const imagesObj = (enDetail.images || {}) as {
        posters?: Array<{ file_path?: string }>;
        backdrops?: Array<{ file_path?: string }>;
      };
      const posterFallbackUrls = Array.from(
        new Set(
          (imagesObj.posters || [])
            .map((p) => (p.file_path ? `https://image.tmdb.org/t/p/w500${p.file_path}` : ''))
            .filter((u) => u && u !== (posterRaw ? `https://image.tmdb.org/t/p/w500${posterRaw}` : ''))
        )
      ).slice(0, 4);
      const backdropFallbackUrls = Array.from(
        new Set(
          (imagesObj.backdrops || [])
            .map((b) => (b.file_path ? `https://image.tmdb.org/t/p/w1280${b.file_path}` : ''))
            .filter((u) => u && u !== (backdropRaw ? `https://image.tmdb.org/t/p/w1280${backdropRaw}` : ''))
        )
      ).slice(0, 4);

      const basePayload = {
        tmdbId,
        imdbId: externalIds.imdb_id || '',
        titleAr,
        titleEn,
        alternateNames,
        overviewAr: String(arDetail.overview || enDetail.overview || ''),
        overviewEn: String(enDetail.overview || arDetail.overview || ''),
        posterPath: posterRaw ? `https://image.tmdb.org/t/p/w500${posterRaw}` : '',
        backdropPath: backdropRaw ? `https://image.tmdb.org/t/p/w1280${backdropRaw}` : '',
        posterFallbackUrls,
        backdropFallbackUrls,
        releaseDate: rawDate,
        releaseYear: releaseYear >= 1880 && releaseYear <= 2100 ? releaseYear : 2024,
        runtime: Number(enDetail.runtime || (Array.isArray(enDetail.episode_run_time) ? enDetail.episode_run_time[0] : 0) || 0),
        voteAverage: Number(enDetail.vote_average || 0),
        popularity: Number(enDetail.popularity || 0),
        originalLanguage: origLang,
        countries,
        productionCountries,
        originRegion: inferRegion(origLang, genreIds, countries.length ? countries : originCountries, type),
        genres,
        cast,
        castProfiles,
        crewProfiles,
        director,
        creator: director,
        writer,
        productionCompany,
        trailerKey: videos[0]?.key || '',
        videos,
        trailers,
      };

      if (type === 'tv') {
        const seasonsRaw = ((enDetail.seasons as Array<Record<string, unknown>>) || []).filter(
          (s) => Number(s.season_number) > 0
        );
        const arSeasonsRaw = ((arDetail.seasons as Array<Record<string, unknown>>) || []);
        const arSeasonMap = new Map<number, Record<string, unknown>>();
        for (const s of arSeasonsRaw) {
          arSeasonMap.set(Number(s.season_number), s);
        }

        // Import up to first 6 seasons deeply to stay within API rate budgets
        const seasonsWithEpisodes = [];
        for (const s of seasonsRaw.slice(0, 6)) {
          const sNum = Number(s.season_number);
          const arS = arSeasonMap.get(sNum) || {};
          try {
            const [sAr, sEn] = await Promise.all([
              tmdbFetch<{ episodes?: Array<Record<string, unknown>> }>(`/tv/${tmdbId}/season/${sNum}`, { language: 'ar-SA' }),
              tmdbFetch<{ episodes?: Array<Record<string, unknown>> }>(`/tv/${tmdbId}/season/${sNum}`, { language: 'en-US' }),
            ]);
            const arEpMap = new Map<number, Record<string, unknown>>();
            for (const e of sAr.episodes || []) arEpMap.set(Number(e.episode_number), e);

            const episodes = (sEn.episodes || []).map((ep) => {
              const epNum = Number(ep.episode_number);
              const arEp = arEpMap.get(epNum) || {};
              return {
                seasonNumber: sNum,
                episodeNumber: epNum,
                nameAr: String(arEp.name || ep.name || `الحلقة ${epNum}`),
                nameEn: String(ep.name || arEp.name || `Episode ${epNum}`),
                overviewAr: String(arEp.overview || ep.overview || ''),
                overviewEn: String(ep.overview || arEp.overview || ''),
                stillPath: ep.still_path ? `https://image.tmdb.org/t/p/w500${ep.still_path}` : '',
                runtime: Number(ep.runtime || 45),
                airDate: String(ep.air_date || ''),
              };
            });

            seasonsWithEpisodes.push({
              seasonNumber: sNum,
              nameAr: String(arS.name || s.name || `الموسم ${sNum}`),
              nameEn: String(s.name || arS.name || `Season ${sNum}`),
              overviewAr: String(arS.overview || s.overview || ''),
              overviewEn: String(s.overview || arS.overview || ''),
              posterPath: s.poster_path ? `https://image.tmdb.org/t/p/w500${s.poster_path}` : '',
              airDate: String(s.air_date || ''),
              episodeCount: episodes.length || Number(s.episode_count || 0),
              episodes,
            });
          } catch {
            continue;
          }
        }

        res.json({
          ...basePayload,
          seasonsCount: seasonsWithEpisodes.length || Number(enDetail.number_of_seasons || 0),
          episodesCount: seasonsWithEpisodes.reduce((acc, s) => acc + s.episodes.length, 0) || Number(enDetail.number_of_episodes || 0),
          seasons: seasonsWithEpisodes,
        });
        return;
      }

      res.json(basePayload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'TMDB detail error';
      if (msg === 'TMDB_KEY_MISSING') {
        res.status(503).json({ code: 'TMDB_KEY_MISSING', error: 'TMDB_API_KEY is not configured.' });
        return;
      }
      res.status(502).json({ error: msg });
    }
  });

  // Helper: Resolve person portrait URL via TMDB -> Wikidata P18 -> Wikipedia REST summary
  function buildWikimediaCommonsImageUrl(fileName: string, width = 400): string {
    const clean = String(fileName || '').trim().replace(/^File:/i, '').replace(/ /g, '_');
    if (!clean) return '';
    return `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(clean)}?width=${width}`;
  }

  async function resolvePersonPortraitViaWiki(personName: string): Promise<{
    profilePath: string;
    nameAr?: string;
    name?: string;
    biography?: string;
  }> {
    const clean = String(personName || '').trim();
    if (!clean) return { profilePath: '' };
    const cacheKey = `person_wiki_photo:${clean.toLowerCase()}`;
    const cached = getCached<{ profilePath: string; nameAr?: string; name?: string; biography?: string }>(cacheKey);
    if (cached) return cached;

    const isArabic = /[\u0600-\u06FF]/.test(clean);
    const out: { profilePath: string; nameAr?: string; name?: string; biography?: string } = { profilePath: '' };

    try {
      const wdSearchUrl = `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(clean)}&language=${isArabic ? 'ar' : 'en'}&format=json&limit=4`;
      const sr = await fetch(wdSearchUrl, { headers: { 'User-Agent': 'CineMax/1.0' }, signal: AbortSignal.timeout(4500) });
      if (sr.ok) {
        const sj = (await sr.json()) as { search?: Array<{ id?: string; description?: string }> };
        const hit =
          (sj.search || []).find((s) => /actor|actress|director|writer|screenwriter|filmmaker|ممثل|مخرج|كاتب|مؤلف/i.test(String(s.description || ''))) ||
          sj.search?.[0];
        if (hit?.id) {
          const er = await fetch(
            `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${encodeURIComponent(hit.id)}&props=labels|claims|descriptions&languages=ar|en&format=json`,
            { headers: { 'User-Agent': 'CineMax/1.0' }, signal: AbortSignal.timeout(4500) }
          );
          if (er.ok) {
            const ej = (await er.json()) as {
              entities?: Record<string, {
                labels?: Record<string, { value?: string }>;
                descriptions?: Record<string, { value?: string }>;
                claims?: Record<string, Array<{ mainsnak?: { datavalue?: { value?: unknown } } }>>;
              }>;
            };
            const ent = ej.entities?.[hit.id];
            const p18 = ent?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
            if (typeof p18 === 'string' && p18.trim()) {
              out.profilePath = buildWikimediaCommonsImageUrl(p18, 400);
            }
            if (ent?.labels?.ar?.value) out.nameAr = ent.labels.ar.value;
            if (ent?.labels?.en?.value) out.name = ent.labels.en.value;
            if (ent?.descriptions?.en?.value || ent?.descriptions?.ar?.value) {
              out.biography = ent?.descriptions?.ar?.value || ent?.descriptions?.en?.value;
            }
          }
        }
      }
    } catch {
      // Optional Wikidata lookup
    }

    if (!out.profilePath) {
      for (const wikiLang of isArabic ? ['ar', 'en'] : ['en', 'ar']) {
        try {
          const sumRes = await fetch(
            `https://${wikiLang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(clean)}`,
            { headers: { 'User-Agent': 'CineMax/1.0' }, signal: AbortSignal.timeout(4000) }
          );
          if (sumRes.ok) {
            const sumJson = (await sumRes.json()) as {
              thumbnail?: { source?: string };
              originalimage?: { source?: string };
              extract?: string;
            };
            const thumb = sumJson.thumbnail?.source || sumJson.originalimage?.source || '';
            if (thumb) {
              out.profilePath = thumb;
              if (!out.biography && sumJson.extract) out.biography = sumJson.extract.slice(0, 800);
              break;
            }
          }
        } catch {
          // Optional Wikipedia lookup
        }
      }
    }

    setCached(cacheKey, out, 60 * 60 * 1000);
    return out;
  }

  interface BasicPersonProfile {
    id: string;
    tmdbPersonId?: number;
    name: string;
    nameAr?: string;
    character: string;
    profilePath: string;
    order: number;
    popularity: number;
    department?: string;
  }

  function buildCrewProfilesFromCredits(
    enCrew: Array<{ id?: number; name?: string; job?: string; department?: string; profile_path?: string }>,
    arCrew: Array<{ id?: number; name?: string; job?: string }>,
    createdBy: Array<{ id?: number; name?: string; profile_path?: string }>,
    mediaKind: 'movie' | 'tv'
  ): BasicPersonProfile[] {
    const arMap = new Map<number, { name?: string; job?: string }>();
    for (const c of arCrew || []) {
      if (c.id) arMap.set(Number(c.id), c);
    }
    const targetJobs = new Set([
      'Director',
      'Co-Director',
      'Writer',
      'Screenplay',
      'Story',
      'Original Story',
      'Author',
      'Novel',
      'Series Composition',
      'Creator',
    ]);
    const list: BasicPersonProfile[] = [];
    const seen = new Set<string>();

    const pushCrew = (entry: {
      id?: number;
      name?: string;
      profilePath?: string;
      roleLabel: string;
      department: string;
    }) => {
      const cleanName = String(entry.name || '').trim();
      if (!cleanName) return;
      const pid = Number(entry.id || 0);
      const dedupeKey = pid > 0 ? `pid:${pid}:${entry.department}` : `name:${cleanName.toLowerCase()}:${entry.department}`;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      const arMatch = pid ? arMap.get(pid) : undefined;
      list.push({
        id: pid > 0 ? `tmdb_person_${pid}` : `crew_${list.length}`,
        ...(pid > 0 ? { tmdbPersonId: pid } : {}),
        name: cleanName,
        ...(arMatch?.name ? { nameAr: String(arMatch.name).trim() } : {}),
        character: entry.roleLabel,
        profilePath: entry.profilePath || '',
        order: list.length,
        popularity: 0,
        department: entry.department,
      });
    };

    if (mediaKind === 'tv') {
      for (const cb of (createdBy || []).slice(0, 4)) {
        pushCrew({
          id: cb.id,
          name: cb.name,
          profilePath: cb.profile_path ? `https://image.tmdb.org/t/p/w342${cb.profile_path}` : '',
          roleLabel: 'Creator',
          department: 'Directing',
        });
      }
    }

    for (const c of enCrew || []) {
      const job = String(c.job || '').trim();
      if (!targetJobs.has(job)) continue;
      const dept = /direct/i.test(job) || c.department === 'Directing' ? 'Directing' : 'Writing';
      pushCrew({
        id: c.id,
        name: c.name,
        profilePath: c.profile_path ? `https://image.tmdb.org/t/p/w342${c.profile_path}` : '',
        roleLabel: job,
        department: dept,
      });
      if (list.length >= 14) break;
    }
    return list;
  }

  async function enrichMissingPeoplePhotos(people: BasicPersonProfile[]): Promise<void> {
    const missing = people.filter((p) => !p.profilePath && (p.name || p.nameAr)).slice(0, 15);
    if (missing.length === 0) return;
    await Promise.allSettled(
      missing.map(async (p) => {
        const queryName = p.name || p.nameAr || '';
        const hasTmdb = Boolean((process.env.TMDB_API_KEY || '').trim());
        if (hasTmdb) {
          if (p.tmdbPersonId) {
            const pDetail = await tmdbFetch<{ profile_path?: string; name?: string }>(`/person/${p.tmdbPersonId}`, {
              language: 'en-US',
            }).catch(() => null);
            if (pDetail?.profile_path) {
              p.profilePath = `https://image.tmdb.org/t/p/w342${pDetail.profile_path}`;
              return;
            }
          } else if (queryName) {
            const langHint = /[\u0600-\u06FF]/.test(queryName) ? 'ar-SA' : 'en-US';
            const pSearch = await tmdbFetch<{ results?: Array<{ id?: number; profile_path?: string; name?: string }> }>('/search/person', {
              query: queryName,
              language: langHint,
              include_adult: 'false',
            }).catch(() => null);
            const hit = pSearch?.results?.find((r) => Boolean(r.profile_path)) || pSearch?.results?.[0];
            if (hit?.id && !p.tmdbPersonId) {
              p.tmdbPersonId = Number(hit.id);
              p.id = `tmdb_person_${hit.id}`;
            }
            if (hit?.profile_path) {
              p.profilePath = `https://image.tmdb.org/t/p/w342${hit.profile_path}`;
              return;
            }
          }
        }
        const wiki = await resolvePersonPortraitViaWiki(queryName);
        if (wiki.profilePath) p.profilePath = wiki.profilePath;
        if (!p.nameAr && wiki.nameAr) p.nameAr = wiki.nameAr;
      })
    );
  }

  // 4.5 TMDB + Wikimedia/Wikipedia Person / Actor / Writer Details & Combined Credits
  app.get('/api/tmdb/person/:personId', async (req: Request, res: Response) => {
    const rawId = String(req.params.personId || '').replace(/^tmdb_person_/, '');
    const personId = Number(rawId);
    const queryName = String(req.query.name || '').trim();

    try {
      let resolvedId = Number.isFinite(personId) && personId > 0 ? personId : 0;
      const hasTmdb = Boolean((process.env.TMDB_API_KEY || '').trim());
      if (!resolvedId && queryName && hasTmdb) {
        const searchLangs = /[\u0600-\u06FF]/.test(queryName) ? ['ar-SA', 'en-US'] : ['en-US', 'ar-SA'];
        for (const sLang of searchLangs) {
          const searchResp = await tmdbFetch<{ results?: Array<{ id?: number; name?: string; profile_path?: string }> }>('/search/person', {
            query: queryName,
            language: sLang,
            include_adult: 'false',
          }).catch(() => null);
          const best = searchResp?.results?.find((r) => Boolean(r.profile_path)) || searchResp?.results?.[0];
          if (best?.id) {
            resolvedId = Number(best.id);
            break;
          }
        }
      }

      if (!resolvedId) {
        if (queryName) {
          const wiki = await resolvePersonPortraitViaWiki(queryName);
          if (wiki.profilePath || wiki.nameAr || wiki.name) {
            res.json({
              id: `person_${encodeURIComponent(queryName)}`,
              tmdbPersonId: 0,
              imdbId: '',
              name: wiki.name || queryName,
              nameAr: wiki.nameAr || queryName,
              biography: wiki.biography || '',
              biographyAr: wiki.biography || '',
              birthday: '',
              deathday: '',
              placeOfBirth: '',
              knownForDepartment: 'Acting',
              profilePath: wiki.profilePath,
              popularity: 0,
              alsoKnownAs: [],
              knownFor: [],
            });
            return;
          }
        }
        res.status(404).json({ error: 'Person not found' });
        return;
      }

      const [arPerson, enPerson] = await Promise.all([
        tmdbFetch<Record<string, unknown>>(`/person/${resolvedId}`, {
          language: 'ar-SA',
          append_to_response: 'combined_credits,external_ids',
        }),
        tmdbFetch<Record<string, unknown>>(`/person/${resolvedId}`, {
          language: 'en-US',
          append_to_response: 'combined_credits,external_ids',
        }),
      ]);

      const credits = (enPerson.combined_credits || {}) as {
        cast?: Array<Record<string, unknown>>;
        crew?: Array<Record<string, unknown>>;
      };
      const seenWorks = new Set<string>();
      const knownFor = [...(credits.cast || []), ...(credits.crew || [])]
        .filter((w) => w.media_type === 'movie' || w.media_type === 'tv')
        .sort((a, b) => Number(b.popularity || 0) - Number(a.popularity || 0))
        .filter((w) => {
          const key = `${w.media_type}:${w.id}`;
          if (seenWorks.has(key)) return false;
          seenWorks.add(key);
          return true;
        })
        .slice(0, 40)
        .map((w) => {
          const rawDate = String(w.release_date || w.first_air_date || '');
          const year = rawDate ? Number(rawDate.slice(0, 4)) : 0;
          return {
            tmdbId: Number(w.id),
            mediaType: w.media_type === 'tv' ? 'tv' : 'movie',
            titleAr: String(w.title || w.name || ''),
            titleEn: String(w.title || w.name || ''),
            posterPath: w.poster_path ? `https://image.tmdb.org/t/p/w500${w.poster_path}` : '',
            backdropPath: w.backdrop_path ? `https://image.tmdb.org/t/p/w1280${w.backdrop_path}` : '',
            releaseYear: year >= 1900 && year <= 2100 ? year : 0,
            voteAverage: Number(w.vote_average || 0),
            character: String(w.character || w.job || ''),
          };
        });

      const externalIds = (enPerson.external_ids || {}) as { imdb_id?: string };
      const profileRaw = enPerson.profile_path || arPerson.profile_path;
      let profilePath = profileRaw ? `https://image.tmdb.org/t/p/w342${profileRaw}` : '';
      const resolvedName = String(enPerson.name || arPerson.name || queryName || 'Unknown');
      if (!profilePath) {
        const wiki = await resolvePersonPortraitViaWiki(resolvedName);
        if (wiki.profilePath) profilePath = wiki.profilePath;
      }

      res.json({
        id: `tmdb_person_${resolvedId}`,
        tmdbPersonId: resolvedId,
        imdbId: externalIds.imdb_id || '',
        name: resolvedName,
        nameAr: String(arPerson.name || enPerson.name || queryName || ''),
        biography: String(enPerson.biography || arPerson.biography || ''),
        biographyAr: String(arPerson.biography || enPerson.biography || ''),
        birthday: String(enPerson.birthday || ''),
        deathday: String(enPerson.deathday || ''),
        placeOfBirth: String(enPerson.place_of_birth || ''),
        knownForDepartment: String(enPerson.known_for_department || 'Acting'),
        profilePath,
        popularity: Number(enPerson.popularity || 0),
        alsoKnownAs: Array.isArray(enPerson.also_known_as) ? enPerson.also_known_as.slice(0, 8) : [],
        knownFor,
      });
    } catch (err) {
      if (queryName) {
        const wiki = await resolvePersonPortraitViaWiki(queryName).catch(() => ({ profilePath: '' }));
        if (wiki.profilePath) {
          res.json({
            id: `person_${encodeURIComponent(queryName)}`,
            tmdbPersonId: 0,
            imdbId: '',
            name: queryName,
            nameAr: queryName,
            biography: '',
            biographyAr: '',
            birthday: '',
            deathday: '',
            placeOfBirth: '',
            knownForDepartment: 'Acting',
            profilePath: wiki.profilePath,
            popularity: 0,
            alsoKnownAs: [],
            knownFor: [],
          });
          return;
        }
      }
      const msg = err instanceof Error ? err.message : 'TMDB person error';
      if (msg === 'TMDB_KEY_MISSING') {
        res.status(503).json({ code: 'TMDB_KEY_MISSING', error: 'TMDB_API_KEY is not configured.' });
        return;
      }
      res.status(502).json({ error: msg });
    }
  });

  // 4.6 Unified Multi-Source Metadata Enrichment & Disambiguation
  app.post('/api/metadata/enrich-work', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      title?: string;
      titleAr?: string;
      year?: number;
      mediaType?: 'movie' | 'series' | 'anime' | 'tv';
      countries?: string[];
      tmdbId?: number;
      anilistId?: number;
    };

    const mediaKind = body.mediaType === 'series' || body.mediaType === 'tv' ? 'tv' : body.mediaType === 'anime' ? 'anime' : 'movie';
    const q = String(body.title || body.titleAr || '').trim();
    const targetYear = Number(body.year || 0);

    try {
      if (mediaKind === 'anime') {
        let targetId = Number(body.anilistId || 0);
        const searchCandidates: Array<Record<string, unknown>> = [];
        if (!targetId && q) {
          const searchQ = `
            query EnrichAnimeSearch($search: String) {
              Page(page: 1, perPage: 8) {
                media(search: $search, type: ANIME, isAdult: false, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
                  ${ANILIST_MEDIA_FIELDS}
                }
              }
            }
          `;
          const sData = await queryAniList<{ Page?: { media?: AniListRawMedia[] } }>(
            searchQ,
            { search: q },
            `al_enrich_search_${q.toLowerCase()}`
          );
          const rawList = sData.Page?.media || [];
          for (const m of rawList) {
            const norm = normalizeAniListMedia(m);
            searchCandidates.push({
              anilistId: norm.anilistId,
              titleAr: norm.titleAr,
              titleEn: norm.titleEn,
              releaseYear: norm.releaseYear,
              posterPath: norm.posterPath,
              voteAverage: norm.voteAverage,
              episodesCount: norm.episodesCount,
              overview: (norm.overviewEn || '').slice(0, 180),
            });
          }
          if (rawList[0]) {
            const exact = targetYear > 1900
              ? rawList.find((r) => (r.seasonYear || r.startDate?.year) === targetYear) || rawList[0]
              : rawList[0];
            targetId = exact.id;
          }
        }
        if (!targetId) {
          res.json({ ok: true, confidence: 'none', match: null, candidates: searchCandidates, sourcesUsed: [] });
          return;
        }
        const detailQ = `
          query EnrichAnimeDetail($id: Int) {
            Media(id: $id, type: ANIME, isAdult: false) {
              ${ANILIST_MEDIA_FIELDS}
            }
          }
        `;
        const dData = await queryAniList<{ Media?: AniListRawMedia }>(
          detailQ,
          { id: targetId },
          `al_enrich_detail_${targetId}`
        );
        const norm = dData.Media ? normalizeAniListMedia(dData.Media) : null;
        res.json({
          ok: true,
          confidence: norm ? (searchCandidates.length <= 1 || Number(body.anilistId || 0) > 0 ? 'exact' : 'ambiguous') : 'none',
          match: norm,
          candidates: searchCandidates,
          sourcesUsed: norm ? ['anilist'] : [],
        });
        return;
      }

      let resolvedTmdbId = Number(body.tmdbId || 0);
      const candidates: Array<Record<string, unknown>> = [];
      let searchConfidence: 'exact' | 'ambiguous' | 'none' = resolvedTmdbId > 0 ? 'exact' : 'none';
      const sourcesUsed: string[] = [];

      if (!resolvedTmdbId && q) {
        const endpoint = mediaKind === 'tv' ? '/search/tv' : '/search/movie';
        const [arS, enS] = await Promise.all([
          tmdbFetch<{ results?: Array<Record<string, unknown>> }>(endpoint, { query: q, language: 'ar-SA', include_adult: 'false' }),
          tmdbFetch<{ results?: Array<Record<string, unknown>> }>(endpoint, { query: q, language: 'en-US', include_adult: 'false' }),
        ]);
        const enMap = new Map<number, Record<string, unknown>>();
        for (const r of enS.results || []) enMap.set(Number(r.id), r);
        const arMap = new Map<number, Record<string, unknown>>();
        for (const r of arS.results || []) arMap.set(Number(r.id), r);

        const seenIds = new Set<number>();
        const combinedRaw: Array<Record<string, unknown>> = [];
        for (const item of [...(arS.results || []), ...(enS.results || [])]) {
          const id = Number(item.id);
          if (!id || seenIds.has(id)) continue;
          seenIds.add(id);
          combinedRaw.push(item);
        }

        const ranked = combinedRaw
          .map((item) => {
            const id = Number(item.id);
            const arMatch = arMap.get(id);
            const enMatch = enMap.get(id) || item;
            const rawDate = String(mediaKind === 'tv' ? enMatch.first_air_date || arMatch?.first_air_date || '' : enMatch.release_date || arMatch?.release_date || '');
            const y = rawDate ? Number(rawDate.slice(0, 4)) : 0;
            const origLang = String(enMatch.original_language || arMatch?.original_language || '');
            let score = Math.min(20, Number(enMatch.popularity || 0) * 0.05);
            const exactTitleHit =
              isTitleMatch(q, String(enMatch.title || enMatch.name || '')) ||
              isTitleMatch(q, String(arMatch?.title || arMatch?.name || ''));
            if (exactTitleHit) score += 55;
            if (targetYear > 1900 && y === targetYear) score += 45;
            else if (targetYear > 1900 && y > 0 && Math.abs(y - targetYear) === 1) score += 15;
            if ((body.countries || []).some((c) => c === 'EG' || c === 'SA' || c === 'AE') && origLang === 'ar') score += 35;
            if ((body.countries || []).includes('TR') && origLang === 'tr') score += 35;
            return { id, score, exactTitleHit, enMatch, arMatch, y, rawDate };
          })
          .sort((a, b) => b.score - a.score)
          .slice(0, 8);

        for (const c of ranked) {
          const poster = c.enMatch.poster_path || c.arMatch?.poster_path;
          candidates.push({
            tmdbId: c.id,
            mediaType: mediaKind,
            titleAr: String(c.arMatch?.title || c.arMatch?.name || c.enMatch.title || c.enMatch.name || ''),
            titleEn: String(c.enMatch.title || c.enMatch.name || c.arMatch?.title || c.arMatch?.name || ''),
            releaseYear: c.y || undefined,
            posterPath: poster ? `https://image.tmdb.org/t/p/w342${poster}` : '',
            voteAverage: Number(c.enMatch.vote_average || 0),
            originalLanguage: String(c.enMatch.original_language || ''),
            overview: String(c.arMatch?.overview || c.enMatch.overview || '').slice(0, 180),
          });
        }
        resolvedTmdbId = ranked[0]?.id || 0;
        if (ranked.length === 0) {
          searchConfidence = 'none';
        } else if (
          ranked.length === 1 ||
          (ranked[0].score >= 85 && (!ranked[1] || ranked[0].score - ranked[1].score >= 18))
        ) {
          searchConfidence = 'exact';
        } else {
          searchConfidence = 'ambiguous';
        }
      }

      const castProfiles: Array<{
        id: string;
        tmdbPersonId?: number;
        name: string;
        nameAr?: string;
        character: string;
        profilePath: string;
        order: number;
        popularity: number;
      }> = [];
      const seenCastKey = new Set<string>();
      const pushCastMember = (m: {
        tmdbPersonId?: number;
        name: string;
        nameAr?: string;
        character?: string;
        profilePath?: string;
        order?: number;
        popularity?: number;
      }) => {
        const cleanName = String(m.name || '').trim();
        if (!cleanName) return;
        const key = m.tmdbPersonId ? `tmdb:${m.tmdbPersonId}` : `name:${cleanName.toLowerCase()}`;
        if (seenCastKey.has(key)) return;
        seenCastKey.add(key);
        castProfiles.push({
          id: m.tmdbPersonId ? `tmdb_person_${m.tmdbPersonId}` : `cast_${castProfiles.length}`,
          ...(m.tmdbPersonId ? { tmdbPersonId: m.tmdbPersonId } : {}),
          name: cleanName,
          ...(m.nameAr ? { nameAr: m.nameAr } : {}),
          character: String(m.character || '').trim(),
          profilePath: String(m.profilePath || '').trim(),
          order: typeof m.order === 'number' ? m.order : castProfiles.length,
          popularity: typeof m.popularity === 'number' ? m.popularity : 0,
        });
      };

      if (resolvedTmdbId > 0) {
        sourcesUsed.push('tmdb');
        const appendFields =
          mediaKind === 'tv'
            ? 'credits,aggregate_credits,videos,external_ids,alternative_titles,images'
            : 'credits,videos,external_ids,alternative_titles,images';

        const [arDetail, enDetail] = await Promise.all([
          tmdbFetch<Record<string, unknown>>(`/${mediaKind}/${resolvedTmdbId}`, {
            language: 'ar-SA',
            append_to_response: appendFields,
            include_video_language: 'ar,en,null',
          }),
          tmdbFetch<Record<string, unknown>>(`/${mediaKind}/${resolvedTmdbId}`, {
            language: 'en-US',
            append_to_response: appendFields,
            include_video_language: 'en,null',
          }),
        ]);

        const enCredits = (enDetail.credits || {}) as {
          cast?: Array<{ id?: number; name?: string; character?: string; profile_path?: string; order?: number; popularity?: number }>;
          crew?: Array<{ name?: string; job?: string }>;
        };
        const arCredits = (arDetail.credits || {}) as {
          cast?: Array<{ id?: number; name?: string; character?: string }>;
        };
        const arCastMap = new Map<number, { name?: string; character?: string }>();
        for (const ac of arCredits.cast || []) {
          if (ac.id) arCastMap.set(Number(ac.id), ac);
        }

        for (const [idx, c] of (enCredits.cast || []).slice(0, 25).entries()) {
          const arEntry = c.id ? arCastMap.get(Number(c.id)) : undefined;
          pushCastMember({
            tmdbPersonId: c.id ? Number(c.id) : undefined,
            name: String(c.name || '').trim(),
            nameAr: arEntry?.name ? String(arEntry.name).trim() : undefined,
            character: String(arEntry?.character || c.character || '').trim(),
            profilePath: c.profile_path ? `https://image.tmdb.org/t/p/w342${c.profile_path}` : '',
            order: typeof c.order === 'number' ? c.order : idx,
            popularity: typeof c.popularity === 'number' ? c.popularity : 0,
          });
        }

        if (mediaKind === 'tv' && castProfiles.length < 10) {
          const agg = (enDetail.aggregate_credits || {}) as {
            cast?: Array<{
              id?: number;
              name?: string;
              profile_path?: string;
              order?: number;
              popularity?: number;
              roles?: Array<{ character?: string }>;
            }>;
          };
          for (const [idx, c] of (agg.cast || []).slice(0, 25).entries()) {
            pushCastMember({
              tmdbPersonId: c.id ? Number(c.id) : undefined,
              name: String(c.name || '').trim(),
              character: String(c.roles?.[0]?.character || '').trim(),
              profilePath: c.profile_path ? `https://image.tmdb.org/t/p/w342${c.profile_path}` : '',
              order: typeof c.order === 'number' ? c.order : idx,
              popularity: typeof c.popularity === 'number' ? c.popularity : 0,
            });
          }
        }

        const imdbId = String(((enDetail.external_ids as { imdb_id?: string }) || {}).imdb_id || '').trim();
        const tAr = String(arDetail.title || arDetail.name || enDetail.title || enDetail.name || q || 'Untitled');
        const tEn = String(enDetail.title || enDetail.name || arDetail.title || arDetail.name || q || 'Untitled');
        const rawDate = String(mediaKind === 'tv' ? enDetail.first_air_date || '' : enDetail.release_date || '');
        const relYear = rawDate ? Number(rawDate.slice(0, 4)) : targetYear || 2024;

        // Trakt People fallback when TMDB cast is incomplete/empty
        if (castProfiles.length < 4 && imdbId && (process.env.TRAKT_CLIENT_ID || '').trim()) {
          try {
            const traktEndpoint = mediaKind === 'tv' ? `/shows/${imdbId}/people` : `/movies/${imdbId}/people`;
            const tPeople = await traktFetch<{
              cast?: Array<{ character?: string; characters?: string[]; person?: { name?: string; ids?: { tmdb?: number } } }>;
            }>(traktEndpoint);
            if ((tPeople.data.cast || []).length > 0) {
              sourcesUsed.push('trakt');
              for (const tc of (tPeople.data.cast || []).slice(0, 15)) {
                pushCastMember({
                  tmdbPersonId: tc.person?.ids?.tmdb ? Number(tc.person.ids.tmdb) : undefined,
                  name: String(tc.person?.name || ''),
                  character: String(tc.character || tc.characters?.[0] || ''),
                });
              }
            }
          } catch {
            // Optional fallback
          }
        }

        // TVmaze fallback for TV series if cast is still sparse
        if (mediaKind === 'tv' && castProfiles.length < 4 && tEn) {
          try {
            const ctrl = new AbortController();
            const tmr = setTimeout(() => ctrl.abort(), 5000);
            const tvmRes = await fetch(
              `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(tEn)}&embed=cast`,
              { signal: ctrl.signal }
            );
            clearTimeout(tmr);
            if (tvmRes.ok) {
              const show = (await tvmRes.json()) as {
                _embedded?: {
                  cast?: Array<{
                    person?: { name?: string; image?: { medium?: string; original?: string } };
                    character?: { name?: string };
                  }>;
                };
              };
              const tvCast = show._embedded?.cast || [];
              if (tvCast.length > 0) {
                sourcesUsed.push('tvmaze');
                for (const item of tvCast.slice(0, 18)) {
                  pushCastMember({
                    name: String(item.person?.name || ''),
                    character: String(item.character?.name || ''),
                    profilePath: String(item.person?.image?.medium || item.person?.image?.original || ''),
                  });
                }
              }
            }
          } catch {
            // Optional fallback
          }
        }

        const enCreditsTyped = (enCredits as {
          crew?: Array<{ id?: number; name?: string; job?: string; department?: string; profile_path?: string }>;
        });
        const arCreditsTyped = (arCredits as {
          crew?: Array<{ id?: number; name?: string; job?: string }>;
        });
        const crewProfiles = buildCrewProfilesFromCredits(
          enCreditsTyped.crew || [],
          arCreditsTyped.crew || [],
          (enDetail.created_by as Array<{ id?: number; name?: string; profile_path?: string }>) || [],
          mediaKind
        );

        // Fill missing profile images via TMDB / Wikimedia / Wikipedia for both crew & cast (up to 15)
        await enrichMissingPeoplePhotos([...crewProfiles, ...castProfiles]);

        const arVideos = ((arDetail.videos as { results?: RawTmdbVideo[] }) || {}).results || [];
        const enVideos = ((enDetail.videos as { results?: RawTmdbVideo[] }) || {}).results || [];
        let videos = await curateAndVerifyTmdbVideos([...arVideos, ...enVideos]);
        if (videos.length === 0) {
          videos = await searchYouTubeTrailerFallback(tEn, tAr, relYear, mediaKind);
        }
        const origLang = String(enDetail.original_language || 'en');
        const originCountries = ((enDetail.origin_country as string[]) || []);
        const prodCountriesArr = (Array.isArray(enDetail.production_countries) ? enDetail.production_countries : []) as Array<{ iso_3166_1?: string; name?: string }>;
        const countries = normalizeIsoCountryListServer(prodCountriesArr, originCountries, origLang);
        const genreIds = ((enDetail.genres as Array<{ id?: number }>) || []).map((g) => Number(g.id || 0));
        const genres = Array.from(
          new Set([
            ...((enDetail.genres as Array<{ name?: string }>) || []).map((g) => g.name || ''),
            ...((arDetail.genres as Array<{ name?: string }>) || []).map((g) => g.name || ''),
          ].filter(Boolean))
        ).slice(0, 10);

        res.json({
          ok: true,
          confidence: searchConfidence,
          candidates,
          sourcesUsed,
          match: {
            tmdbId: resolvedTmdbId,
            imdbId,
            titleAr: tAr,
            titleEn: tEn,
            overviewAr: String(arDetail.overview || enDetail.overview || ''),
            overviewEn: String(enDetail.overview || arDetail.overview || ''),
            posterPath: (enDetail.poster_path || arDetail.poster_path) ? `https://image.tmdb.org/t/p/w500${enDetail.poster_path || arDetail.poster_path}` : '',
            backdropPath: (enDetail.backdrop_path || arDetail.backdrop_path) ? `https://image.tmdb.org/t/p/w1280${enDetail.backdrop_path || arDetail.backdrop_path}` : '',
            releaseDate: rawDate,
            releaseYear: relYear >= 1880 && relYear <= 2100 ? relYear : 2024,
            runtime: Number(enDetail.runtime || (Array.isArray(enDetail.episode_run_time) ? enDetail.episode_run_time[0] : 0) || 0),
            voteAverage: Number(enDetail.vote_average || 0),
            popularity: Number(enDetail.popularity || 0),
            originalLanguage: origLang,
            countries,
            productionCountries: countries.join(', '),
            originRegion: inferRegion(origLang, genreIds, countries, mediaKind),
            genres,
            cast: castProfiles.map((c) => c.name),
            castProfiles: castProfiles.slice(0, 25),
            crewProfiles: crewProfiles.slice(0, 14),
            director:
              mediaKind === 'movie'
                ? (enCredits.crew || []).find((c) => c.job === 'Director')?.name || crewProfiles.find((c) => c.department === 'Directing')?.name || ''
                : ((enDetail.created_by as Array<{ name?: string }>) || [])[0]?.name || crewProfiles.find((c) => c.department === 'Directing')?.name || '',
            writer:
              (enCredits.crew || []).find((c) => c.job === 'Writer' || c.job === 'Screenplay' || c.job === 'Story')?.name ||
              crewProfiles.find((c) => c.department === 'Writing')?.name ||
              '',
            productionCompany: ((enDetail.production_companies as Array<{ name?: string }>) || [])[0]?.name || '',
            trailerKey: videos[0]?.key || '',
            trailers: videos.map((v) => ({
              id: v.id,
              title: v.name,
              type: v.type,
              site: v.site,
              key: v.key,
              url: `https://www.youtube.com/watch?v=${v.key}`,
              embedUrl: v.embedUrl,
              language: v.language,
              official: v.official,
              verified: v.embeddable,
              embeddable: v.embeddable,
            })),
          },
        });
        return;
      }

      // Secondary non-TMDB fallback when TMDB yielded zero search results: Wikidata P161 cast + TVmaze
      if (q) {
        if (mediaKind === 'tv') {
          try {
            const ctrl = new AbortController();
            const tmr = setTimeout(() => ctrl.abort(), 5000);
            const tvmRes = await fetch(
              `https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(q)}&embed=cast`,
              { signal: ctrl.signal }
            );
            clearTimeout(tmr);
            if (tvmRes.ok) {
              const show = (await tvmRes.json()) as {
                name?: string;
                summary?: string;
                premiered?: string;
                image?: { medium?: string; original?: string };
                genres?: string[];
                _embedded?: {
                  cast?: Array<{
                    person?: { name?: string; image?: { medium?: string; original?: string } };
                    character?: { name?: string };
                  }>;
                };
              };
              const tvCast = show._embedded?.cast || [];
              if (tvCast.length > 0) {
                sourcesUsed.push('tvmaze');
                for (const item of tvCast.slice(0, 18)) {
                  pushCastMember({
                    name: String(item.person?.name || ''),
                    character: String(item.character?.name || ''),
                    profilePath: String(item.person?.image?.medium || item.person?.image?.original || ''),
                  });
                }
                res.json({
                  ok: true,
                  confidence: 'ambiguous',
                  candidates,
                  sourcesUsed,
                  match: {
                    tmdbId: 0,
                    titleAr: body.titleAr || show.name || q,
                    titleEn: show.name || q,
                    overviewEn: String(show.summary || '').replace(/<[^>]+>/g, '').slice(0, 1200),
                    posterPath: show.image?.original || show.image?.medium || '',
                    releaseYear: show.premiered ? Number(show.premiered.slice(0, 4)) : targetYear || 2024,
                    genres: show.genres || [],
                    cast: castProfiles.map((c) => c.name),
                    castProfiles,
                  },
                });
                return;
              }
            }
          } catch {
            // continue to Wikidata
          }
        }

        try {
          const ctrl = new AbortController();
          const tmr = setTimeout(() => ctrl.abort(), 5500);
          const wdSearch = await fetch(
            `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(q)}&language=${/[\u0600-\u06FF]/.test(q) ? 'ar' : 'en'}&format=json&limit=4`,
            { headers: { 'User-Agent': 'CineMax/1.0' }, signal: ctrl.signal }
          );
          clearTimeout(tmr);
          if (wdSearch.ok) {
            const wdJson = (await wdSearch.json()) as { search?: Array<{ id?: string; label?: string; description?: string }> };
            const filmCandidate = (wdJson.search || []).find((s) =>
              /film|movie|series|television|فيلم|مسلسل/i.test(String(s.description || ''))
            ) || wdJson.search?.[0];
            if (filmCandidate?.id) {
              const ctrl2 = new AbortController();
              const tmr2 = setTimeout(() => ctrl2.abort(), 5500);
              const entityRes = await fetch(
                `https://www.wikidata.org/wiki/Special:EntityData/${encodeURIComponent(filmCandidate.id)}.json`,
                { headers: { 'User-Agent': 'CineMax/1.0' }, signal: ctrl2.signal }
              );
              clearTimeout(tmr2);
              if (entityRes.ok) {
                const entJson = (await entityRes.json()) as {
                  entities?: Record<string, {
                    labels?: Record<string, { value?: string }>;
                    claims?: Record<string, Array<{ mainsnak?: { datavalue?: { value?: { id?: string } } } }>>;
                  }>;
                };
                const ent = entJson.entities?.[filmCandidate.id];
                const castQids = (ent?.claims?.P161 || [])
                  .map((c) => c.mainsnak?.datavalue?.value?.id || '')
                  .filter(Boolean)
                  .slice(0, 12);
                const directorQids = (ent?.claims?.P57 || [])
                  .map((c) => c.mainsnak?.datavalue?.value?.id || '')
                  .filter(Boolean)
                  .slice(0, 3);
                const writerQids = (ent?.claims?.P58 || [])
                  .map((c) => c.mainsnak?.datavalue?.value?.id || '')
                  .filter(Boolean)
                  .slice(0, 4);
                const allPersonQids = Array.from(new Set([...castQids, ...directorQids, ...writerQids]));
                if (allPersonQids.length > 0) {
                  const lblRes = await fetch(
                    `https://www.wikidata.org/w/api.php?action=wbgetentities&ids=${allPersonQids.join('|')}&props=labels|claims&languages=ar|en&format=json`,
                    { headers: { 'User-Agent': 'CineMax/1.0' } }
                  ).catch(() => null);
                  if (lblRes && lblRes.ok) {
                    const lblJson = (await lblRes.json()) as {
                      entities?: Record<string, {
                        labels?: Record<string, { value?: string }>;
                        claims?: Record<string, Array<{ mainsnak?: { datavalue?: { value?: unknown } } }>>;
                      }>;
                    };
                    sourcesUsed.push('wikidata');
                    const wdCrewProfiles: BasicPersonProfile[] = [];
                    const extractWdImg = (qid: string): string => {
                      const val = lblJson.entities?.[qid]?.claims?.P18?.[0]?.mainsnak?.datavalue?.value;
                      return typeof val === 'string' && val.trim() ? buildWikimediaCommonsImageUrl(val, 400) : '';
                    };
                    for (const qid of castQids) {
                      const pe = lblJson.entities?.[qid];
                      const enLabel = pe?.labels?.en?.value || '';
                      const arLabel = pe?.labels?.ar?.value || '';
                      if (enLabel || arLabel) {
                        pushCastMember({
                          name: enLabel || arLabel,
                          nameAr: arLabel || undefined,
                          character: '',
                          profilePath: extractWdImg(qid),
                        });
                      }
                    }
                    for (const qid of directorQids) {
                      const pe = lblJson.entities?.[qid];
                      const enLabel = pe?.labels?.en?.value || '';
                      const arLabel = pe?.labels?.ar?.value || '';
                      if (enLabel || arLabel) {
                        wdCrewProfiles.push({
                          id: `wd_${qid}`,
                          name: enLabel || arLabel,
                          nameAr: arLabel || undefined,
                          character: 'Director',
                          profilePath: extractWdImg(qid),
                          order: wdCrewProfiles.length,
                          popularity: 0,
                          department: 'Directing',
                        });
                      }
                    }
                    for (const qid of writerQids) {
                      const pe = lblJson.entities?.[qid];
                      const enLabel = pe?.labels?.en?.value || '';
                      const arLabel = pe?.labels?.ar?.value || '';
                      if (enLabel || arLabel) {
                        wdCrewProfiles.push({
                          id: `wd_${qid}`,
                          name: enLabel || arLabel,
                          nameAr: arLabel || undefined,
                          character: 'Writer',
                          profilePath: extractWdImg(qid),
                          order: wdCrewProfiles.length,
                          popularity: 0,
                          department: 'Writing',
                        });
                      }
                    }
                    await enrichMissingPeoplePhotos([...wdCrewProfiles, ...castProfiles]);
                    if (castProfiles.length > 0 || wdCrewProfiles.length > 0) {
                      res.json({
                        ok: true,
                        confidence: 'ambiguous',
                        candidates,
                        sourcesUsed,
                        match: {
                          tmdbId: 0,
                          titleAr: ent?.labels?.ar?.value || body.titleAr || q,
                          titleEn: ent?.labels?.en?.value || q,
                          cast: castProfiles.map((c) => c.name),
                          castProfiles,
                          crewProfiles: wdCrewProfiles,
                          director: wdCrewProfiles.find((c) => c.department === 'Directing')?.nameAr || wdCrewProfiles.find((c) => c.department === 'Directing')?.name || '',
                          writer: wdCrewProfiles.find((c) => c.department === 'Writing')?.nameAr || wdCrewProfiles.find((c) => c.department === 'Writing')?.name || '',
                        },
                      });
                      return;
                    }
                  }
                }
              }
            }
          }
        } catch {
          // Optional Wikidata fallback
        }
      }

      res.json({ ok: true, confidence: 'none', match: null, candidates, sourcesUsed });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Enrichment failed' });
    }
  });

  // 5. TMDB Search Proxy
  app.get('/api/tmdb/search', async (req: Request, res: Response) => {
    const query = String(req.query.query || req.query.q || '').trim();
    if (!query) {
      res.json({ results: [] });
      return;
    }
    try {
      const [arResp, enResp] = await Promise.all([
        tmdbFetch<{ results: Array<Record<string, unknown>> }>('/search/multi', { query, language: 'ar-SA', include_adult: 'false' }),
        tmdbFetch<{ results: Array<Record<string, unknown>> }>('/search/multi', { query, language: 'en-US', include_adult: 'false' }),
      ]);
      const enMap = new Map<number, Record<string, unknown>>();
      for (const item of enResp.results || []) enMap.set(Number(item.id), item);

      const results = (arResp.results || [])
        .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
        .slice(0, 12)
        .map((arItem) => {
          const id = Number(arItem.id);
          const enItem = enMap.get(id) || {};
          const type = arItem.media_type === 'tv' ? 'tv' : 'movie';
          const rawDate = String(type === 'movie' ? arItem.release_date || enItem.release_date || '' : arItem.first_air_date || enItem.first_air_date || '');
          const posterRaw = arItem.poster_path || enItem.poster_path;
          const backdropRaw = arItem.backdrop_path || enItem.backdrop_path;
          return {
            tmdbId: id,
            mediaType: type,
            titleAr: String(arItem.title || arItem.name || enItem.title || enItem.name || ''),
            titleEn: String(enItem.title || enItem.name || arItem.title || arItem.name || ''),
            posterPath: posterRaw ? `https://image.tmdb.org/t/p/w500${posterRaw}` : '',
            backdropPath: backdropRaw ? `https://image.tmdb.org/t/p/w1280${backdropRaw}` : '',
            releaseYear: rawDate ? Number(rawDate.slice(0, 4)) : 2024,
            voteAverage: Number(arItem.vote_average || 0),
          };
        });
      res.json({ results });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'TMDB search failed';
      if (msg === 'TMDB_KEY_MISSING') {
        res.status(503).json({ code: 'TMDB_KEY_MISSING', error: 'TMDB_API_KEY is not configured.' });
        return;
      }
      res.status(502).json({ error: msg });
    }
  });

  // 5.1 Trakt API v2 Health Check
  app.get('/api/trakt/health', async (_req: Request, res: Response) => {
    try {
      const result = await traktFetch<RawTraktEntry[]>('/movies/trending', { limit: 1, page: 1 });
      res.json({
        ok: true,
        configured: true,
        sampleCount: Array.isArray(result.data) ? result.data.length : 0,
        serverDate: getTodayIsoDate(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Trakt error';
      res.status(msg === 'TRAKT_CLIENT_ID_MISSING' ? 503 : 502).json({
        ok: false,
        configured: Boolean((process.env.TRAKT_CLIENT_ID || '').trim()),
        code: msg === 'TRAKT_CLIENT_ID_MISSING' ? 'TRAKT_CLIENT_ID_MISSING' : 'TRAKT_UPSTREAM_ERROR',
        error: msg,
      });
    }
  });

  // 5.2 Daily Auto-Refresh Status & Manual Trigger
  app.get('/api/discover/daily-status', (_req: Request, res: Response) => {
    checkAndRotateDailyRefresh(false);
    const today = getTodayIsoDate();
    const currentYear = Number(today.slice(0, 4));
    res.json({
      serverDate: today,
      defaultStartDate: `${currentYear - 1}-01-01`,
      defaultEndDate: today,
      lastDailyRefreshAt: dailyRefreshState.lastDailyRefreshAt,
      nextDailyRefreshAt: new Date(dailyRefreshState.lastDailyRefreshMs + 24 * 60 * 60 * 1000).toISOString(),
      refreshCount: dailyRefreshState.refreshCount,
      traktConfigured: Boolean((process.env.TRAKT_CLIENT_ID || '').trim()),
      tmdbConfigured: Boolean((process.env.TMDB_API_KEY || '').trim()),
    });
  });

  app.post('/api/discover/daily-refresh', (_req: Request, res: Response) => {
    checkAndRotateDailyRefresh(true);
    res.json({
      refreshed: true,
      serverDate: getTodayIsoDate(),
      lastDailyRefreshAt: dailyRefreshState.lastDailyRefreshAt,
      refreshCount: dailyRefreshState.refreshCount,
    });
  });

  // 5.3 Trakt Direct Feed + TMDB Enrichment (Trending / Popular / Anticipated Movies & Shows)
  app.get('/api/trakt/feeds/:mediaType/:feedType', async (req: Request, res: Response) => {
    checkAndRotateDailyRefresh(false);
    const mediaType = req.params.mediaType === 'shows' ? 'shows' : 'movies';
    const feedTypeRaw = String(req.params.feedType || 'trending');
    const feedType =
      feedTypeRaw === 'popular' || feedTypeRaw === 'anticipated' ? feedTypeRaw : 'trending';
    const page = Math.max(1, Math.min(50, Number(req.query.page) || 1));
    const limit = Math.max(4, Math.min(24, Number(req.query.limit) || 16));
    const yearFilter = req.query.year ? Number(req.query.year) : 0;
    const minRating = req.query.minRating ? Number(req.query.minRating) : 0;
    const today = getTodayIsoDate();
    const startDate = req.query.startDate ? sanitizeIsoDate(req.query.startDate, '') : '';
    const endDate = req.query.endDate ? sanitizeIsoDate(req.query.endDate, today) : '';
    const excludeOld = req.query.excludeOld === 'true';
    const sortBy = (
      ['release_date', 'popularity', 'rating', 'trakt_rank', 'upcoming'].includes(String(req.query.sortBy))
        ? String(req.query.sortBy)
        : 'trakt_rank'
    ) as 'release_date' | 'popularity' | 'rating' | 'trakt_rank' | 'upcoming';

    try {
      const traktRes = await traktFetch<RawTraktEntry[]>(`/${mediaType}/${feedType}`, {
        page,
        limit,
        extended: 'full',
      });
      const enriched = await enrichTraktEntriesWithTmdb(traktRes.data || [], mediaType);
      const minAllowed = excludeOld ? startDate || `${Number(today.slice(0, 4)) - 1}-01-01` : startDate || undefined;
      const maxAllowed = endDate || undefined;

      const filtered = deduplicateAndFilterReleases(enriched, [], {
        minDate: minAllowed,
        maxDate: maxAllowed,
        exactYear: yearFilter >= 1900 ? yearFilter : undefined,
        minRating,
        excludeWithoutDate: Boolean(minAllowed || maxAllowed),
      });
      const sorted = sortDiscoveryItems(filtered, sortBy);

      res.json({
        mediaType,
        feedType,
        results: sorted,
        page,
        limit,
        totalPages: traktRes.pageCount,
        totalItems: traktRes.itemCount,
        startDate: minAllowed || `${Number(today.slice(0, 4)) - 1}-01-01`,
        endDate: maxAllowed || today,
        lastDailyRefreshAt: dailyRefreshState.lastDailyRefreshAt,
        traktConfigured: true,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Trakt feed error';
      res.status(msg === 'TRAKT_CLIENT_ID_MISSING' ? 503 : 502).json({
        code: msg === 'TRAKT_CLIENT_ID_MISSING' ? 'TRAKT_CLIENT_ID_MISSING' : 'TRAKT_ERROR',
        error: msg,
        results: [],
        traktConfigured: Boolean((process.env.TRAKT_CLIENT_ID || '').trim()),
      });
    }
  });

  // 5.4 Unified Modern Release & Regional/Trakt Discovery Paginated Endpoint
  async function resolveDiscoverySection(opts: {
    section: string;
    page: number;
    limit: number;
    startDate: string;
    endDate: string;
    year?: number;
    minRating?: number;
    sortBy?: 'release_date' | 'popularity' | 'rating' | 'trakt_rank' | 'upcoming';
    country?: string;
    language?: string;
    genreId?: string;
  }): Promise<{
    results: DiscoveryItemPayload[];
    totalPages: number;
    totalItems: number;
    startDate: string;
    endDate: string;
    traktConfigured: boolean;
    traktError?: string;
  }> {
    const today = getTodayIsoDate();
    const currentYear = Number(today.slice(0, 4));
    const prevYear = currentYear - 1;
    const tomorrow = addDaysIso(today, 1);
    const futureEnd = addDaysIso(today, 365);
    const traktConfigured = Boolean((process.env.TRAKT_CLIENT_ID || '').trim());
    let traktError: string | undefined;

    const tryTrakt = async (
      media: 'movies' | 'shows',
      feed: 'trending' | 'popular' | 'anticipated',
      traktPage: number,
      traktLimit: number
    ): Promise<{ items: DiscoveryItemPayload[]; pageCount: number; itemCount: number }> => {
      if (!traktConfigured) return { items: [], pageCount: 1, itemCount: 0 };
      try {
        const res = await traktFetch<RawTraktEntry[]>(`/${media}/${feed}`, {
          page: traktPage,
          limit: traktLimit,
          extended: 'full',
        });
        const items = await enrichTraktEntriesWithTmdb(res.data || [], media);
        return { items, pageCount: res.pageCount, itemCount: res.itemCount };
      } catch (err) {
        traktError = err instanceof Error ? err.message : 'Trakt error';
        return { items: [], pageCount: 1, itemCount: 0 };
      }
    };

    const { section, page, limit, year, minRating, country, language, genreId } = opts;
    const extraFilterOpts = {
      withOriginCountry: country ? country.toUpperCase() : undefined,
      withOriginalLanguage: language ? language.toLowerCase() : undefined,
      genreId: genreId || undefined,
    };

    // Dedicated Trakt Sections
    if (section.startsWith('trakt_')) {
      const isShows = section.endsWith('_shows');
      const media: 'movies' | 'shows' = isShows ? 'shows' : 'movies';
      const feed: 'trending' | 'popular' | 'anticipated' = section.includes('popular')
        ? 'popular'
        : section.includes('anticipated')
        ? 'anticipated'
        : 'trending';

      const traktData = await tryTrakt(media, feed, page, limit);
      const filtered = deduplicateAndFilterReleases(traktData.items, [], {
        exactYear: year && year >= 1900 ? year : undefined,
        minRating,
      });
      const sortMode = opts.sortBy || (feed === 'anticipated' ? 'upcoming' : 'trakt_rank');
      return {
        results: sortDiscoveryItems(filtered, sortMode),
        totalPages: traktData.pageCount,
        totalItems: traktData.itemCount,
        startDate: opts.startDate,
        endDate: opts.endDate,
        traktConfigured,
        traktError,
      };
    }

    // Regional & Specialized Discovery Sections (Arabic, Ramadan, Turkish, Korean, Indian, Foreign)
    const regionalSectionConfigs: Record<
      string,
      { mediaType: 'movie' | 'tv'; withOriginalLanguage?: string; withOriginCountry?: string; isRamadan?: boolean }
    > = {
      arabic_movies: { mediaType: 'movie', withOriginalLanguage: 'ar' },
      arabic_series: { mediaType: 'tv', withOriginalLanguage: 'ar' },
      ramadan_series: { mediaType: 'tv', withOriginalLanguage: 'ar', isRamadan: true },
      turkish_movies: { mediaType: 'movie', withOriginalLanguage: 'tr' },
      turkish_series: { mediaType: 'tv', withOriginalLanguage: 'tr' },
      korean_movies: { mediaType: 'movie', withOriginalLanguage: 'ko' },
      korean_series: { mediaType: 'tv', withOriginalLanguage: 'ko' },
      indian_movies: { mediaType: 'movie', withOriginalLanguage: 'hi' },
      foreign_movies: { mediaType: 'movie', withOriginalLanguage: 'en' },
      foreign_series: { mediaType: 'tv', withOriginalLanguage: 'en' },
    };

    const regCfg = regionalSectionConfigs[section];
    if (regCfg) {
      const sortMode = opts.sortBy || (regCfg.isRamadan ? 'popularity' : 'release_date');
      const startWindow = regCfg.isRamadan ? '2022-01-01' : '2018-01-01';
      const tmdbRes = await fetchTmdbDiscoverWindow({
        mediaType: regCfg.mediaType,
        page,
        startDate: year ? undefined : startWindow,
        endDate: today,
        sortBy: sortMode === 'trakt_rank' ? 'popularity' : sortMode,
        year: year && year >= 1900 ? year : undefined,
        minRating,
        withOriginalLanguage: extraFilterOpts.withOriginalLanguage || regCfg.withOriginalLanguage,
        withOriginCountry: extraFilterOpts.withOriginCountry || regCfg.withOriginCountry,
        genreId: extraFilterOpts.genreId,
      });

      let list = tmdbRes.results;
      if (regCfg.withOriginalLanguage === 'ar') {
        list = list.filter((x) => String(x.originalLanguage || '').toLowerCase() === 'ar');
      } else if (section === 'foreign_movies' || section === 'foreign_series') {
        list = list.filter((x) => {
          const ol = String(x.originalLanguage || '').toLowerCase();
          return ol !== 'ar' && ol !== 'tr' && ol !== 'ko' && ol !== 'hi';
        });
      }
      if (regCfg.isRamadan) {
        const isRamadanWindow = (dateStr: string) => {
          if (!dateStr) return false;
          const m = Number(dateStr.slice(5, 7));
          // Ramadan in 2022-2026 spans Feb/Mar/Apr
          return m === 2 || m === 3 || m === 4;
        };
        const prioritized = [
          ...list.filter((x) => isRamadanWindow(x.releaseDate)),
          ...list.filter((x) => !isRamadanWindow(x.releaseDate)),
        ];
        list = prioritized.map((x) => ({ ...x, isRamadan: true }));
      }

      return {
        results: sortDiscoveryItems(list, sortMode).slice(0, limit),
        totalPages: tmdbRes.totalPages,
        totalItems: tmdbRes.totalResults,
        startDate: startWindow,
        endDate: today,
        traktConfigured,
        traktError,
      };
    }

    if (section === 'latest_episodes') {
      const sortMode = opts.sortBy || 'release_date';
      const recentStart = addDaysIso(today, -90);
      const tmdbRes = await fetchTmdbDiscoverWindow({
        mediaType: 'tv',
        page,
        startDate: recentStart,
        endDate: today,
        sortBy: 'popularity',
        year: year && year >= 1900 ? year : undefined,
        minRating,
        minVotes: 5,
        ...extraFilterOpts,
      });
      const enriched = tmdbRes.results.map((item) => ({
        ...item,
        latestEpisodeAirDate: item.releaseDate || today,
      }));
      return {
        results: sortDiscoveryItems(enriched, sortMode).slice(0, limit),
        totalPages: tmdbRes.totalPages,
        totalItems: tmdbRes.totalResults,
        startDate: recentStart,
        endDate: today,
        traktConfigured,
        traktError,
      };
    }

    if (section === 'top_10') {
      const [trendResp, traktMov] = await Promise.all([
        tmdbFetch<{ results?: Array<Record<string, unknown>> }>('/trending/all/week', {
          language: 'ar-SA',
          page: 1,
        }).catch(() => ({ results: [] })),
        page === 1 ? tryTrakt('movies', 'trending', 1, 10) : Promise.resolve({ items: [], pageCount: 1, itemCount: 0 }),
      ]);
      const tmdbTrendItems: DiscoveryItemPayload[] = (trendResp.results || [])
        .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
        .map((r, idx) => {
          const mediaType: 'movie' | 'tv' = r.media_type === 'tv' ? 'tv' : 'movie';
          const tmdbId = Number(r.id);
          const rawDate = String(mediaType === 'movie' ? r.release_date || '' : r.first_air_date || '');
          const origLang = String(r.original_language || 'en');
          const genreIds = (Array.isArray(r.genre_ids) ? r.genre_ids : []) as number[];
          const originCountries = (Array.isArray(r.origin_country) ? r.origin_country : []) as string[];
          return {
            id: mediaType === 'movie' ? `tmdb_movie_${tmdbId}` : `tmdb_series_${tmdbId}`,
            tmdbId,
            mediaType,
            titleAr: String(r.title || r.name || 'Untitled'),
            titleEn: String(r.original_title || r.original_name || r.title || r.name || 'Untitled'),
            overviewAr: clipSummaryOverview(r.overview || ''),
            overviewEn: clipSummaryOverview(r.overview || ''),
            posterPath: r.poster_path ? `https://image.tmdb.org/t/p/w500${r.poster_path}` : '',
            backdropPath: r.backdrop_path ? `https://image.tmdb.org/t/p/w1280${r.backdrop_path}` : '',
            releaseDate: rawDate || today,
            releaseYear: rawDate ? Number(rawDate.slice(0, 4)) : currentYear,
            voteAverage: Number(r.vote_average || 0),
            popularity: Number(r.popularity || 0),
            originalLanguage: origLang,
            originRegion: inferRegion(origLang, genreIds, originCountries, mediaType),
            genres: genreIds.map((gid) => TMDB_MOVIE_GENRES[gid]).filter(Boolean),
            traktRank: idx + 1,
            sourceProvider: 'tmdb' as const,
          };
        })
        .filter((x) => Boolean(x.tmdbId && x.posterPath));

      const merged = deduplicateAndFilterReleases(tmdbTrendItems, traktMov.items, {
        minRating,
      });
      return {
        results: merged.slice(0, Math.min(limit, 10)),
        totalPages: 1,
        totalItems: Math.min(10, merged.length),
        startDate: opts.startDate,
        endDate: opts.endDate,
        traktConfigured,
        traktError,
      };
    }

    if (section === 'latest_2026_movies' || section === 'movies_2026') {
      const winStart = `${currentYear}-01-01`;
      const winEnd = opts.endDate <= today ? opts.endDate : today;
      const defaultSort = section === 'latest_2026_movies' ? 'release_date' : 'popularity';
      const sortMode = opts.sortBy || defaultSort;

      const [tmdbRes, traktTrend, traktPop] = await Promise.all([
        fetchTmdbDiscoverWindow({
          mediaType: 'movie',
          page,
          startDate: winStart,
          endDate: winEnd,
          sortBy: sortMode === 'trakt_rank' ? 'popularity' : sortMode,
          year: year || currentYear,
          minRating,
          minVotes: 5,
          ...extraFilterOpts,
        }),
        page === 1 && !extraFilterOpts.withOriginalLanguage && !extraFilterOpts.withOriginCountry
          ? tryTrakt('movies', 'trending', 1, 20)
          : Promise.resolve({ items: [], pageCount: 1, itemCount: 0 }),
        page === 1 && !extraFilterOpts.withOriginalLanguage && !extraFilterOpts.withOriginCountry
          ? tryTrakt('movies', 'popular', 1, 20)
          : Promise.resolve({ items: [], pageCount: 1, itemCount: 0 }),
      ]);

      const merged = deduplicateAndFilterReleases(
        [...traktTrend.items, ...traktPop.items],
        tmdbRes.results,
        {
          minDate: winStart,
          maxDate: winEnd,
          exactYear: year || currentYear,
          minRating,
          excludeWithoutDate: true,
        }
      );

      return {
        results: sortDiscoveryItems(merged, sortMode).slice(0, limit),
        totalPages: tmdbRes.totalPages,
        totalItems: tmdbRes.totalResults,
        startDate: winStart,
        endDate: winEnd,
        traktConfigured,
        traktError,
      };
    }

    if (section === 'movies_2025') {
      const winStart = `${prevYear}-01-01`;
      const winEnd = `${prevYear}-12-31`;
      const sortMode = opts.sortBy || 'release_date';

      const [tmdbRes, traktPop] = await Promise.all([
        fetchTmdbDiscoverWindow({
          mediaType: 'movie',
          page,
          startDate: winStart,
          endDate: winEnd,
          sortBy: sortMode === 'trakt_rank' ? 'popularity' : sortMode,
          year: year || prevYear,
          minRating,
          ...extraFilterOpts,
        }),
        page === 1 && !extraFilterOpts.withOriginalLanguage && !extraFilterOpts.withOriginCountry
          ? tryTrakt('movies', 'popular', 1, 20)
          : Promise.resolve({ items: [], pageCount: 1, itemCount: 0 }),
      ]);

      const merged = deduplicateAndFilterReleases(traktPop.items, tmdbRes.results, {
        minDate: winStart,
        maxDate: winEnd,
        exactYear: year || prevYear,
        minRating,
        excludeWithoutDate: true,
      });

      return {
        results: sortDiscoveryItems(merged, sortMode).slice(0, limit),
        totalPages: tmdbRes.totalPages,
        totalItems: tmdbRes.totalResults,
        startDate: winStart,
        endDate: winEnd,
        traktConfigured,
        traktError,
      };
    }

    if (section === 'latest_2026_series') {
      const winStart = `${currentYear}-01-01`;
      const winEnd = opts.endDate <= today ? opts.endDate : today;
      const sortMode = opts.sortBy || 'release_date';

      const [tmdbRes, traktShows] = await Promise.all([
        fetchTmdbDiscoverWindow({
          mediaType: 'tv',
          page,
          startDate: winStart,
          endDate: winEnd,
          sortBy: sortMode === 'trakt_rank' ? 'popularity' : sortMode,
          year: year || currentYear,
          minRating,
          minVotes: 5,
          ...extraFilterOpts,
        }),
        page === 1 && !extraFilterOpts.withOriginalLanguage && !extraFilterOpts.withOriginCountry
          ? tryTrakt('shows', 'trending', 1, 20)
          : Promise.resolve({ items: [], pageCount: 1, itemCount: 0 }),
      ]);

      const merged = deduplicateAndFilterReleases(traktShows.items, tmdbRes.results, {
        minDate: winStart,
        maxDate: winEnd,
        exactYear: year || currentYear,
        minRating,
        excludeWithoutDate: true,
      });

      return {
        results: sortDiscoveryItems(merged, sortMode).slice(0, limit),
        totalPages: tmdbRes.totalPages,
        totalItems: tmdbRes.totalResults,
        startDate: winStart,
        endDate: winEnd,
        traktConfigured,
        traktError,
      };
    }

    if (section === 'new_series') {
      const winStart = opts.startDate;
      const winEnd = opts.endDate <= today ? opts.endDate : today;
      const sortMode = opts.sortBy || 'release_date';

      const [tmdbRes, traktTrendShows, traktPopShows] = await Promise.all([
        fetchTmdbDiscoverWindow({
          mediaType: 'tv',
          page,
          startDate: winStart,
          endDate: winEnd,
          sortBy: sortMode === 'trakt_rank' ? 'popularity' : sortMode,
          year: year && year >= 1900 ? year : undefined,
          minRating,
          minVotes: 5,
          ...extraFilterOpts,
        }),
        page === 1 && !extraFilterOpts.withOriginalLanguage && !extraFilterOpts.withOriginCountry
          ? tryTrakt('shows', 'trending', 1, 20)
          : Promise.resolve({ items: [], pageCount: 1, itemCount: 0 }),
        page === 1 && !extraFilterOpts.withOriginalLanguage && !extraFilterOpts.withOriginCountry
          ? tryTrakt('shows', 'popular', 1, 20)
          : Promise.resolve({ items: [], pageCount: 1, itemCount: 0 }),
      ]);

      const merged = deduplicateAndFilterReleases(
        [...traktTrendShows.items, ...traktPopShows.items],
        tmdbRes.results,
        {
          minDate: winStart,
          maxDate: winEnd,
          exactYear: year && year >= 1900 ? year : undefined,
          minRating,
          excludeWithoutDate: true,
        }
      );

      return {
        results: sortDiscoveryItems(merged, sortMode).slice(0, limit),
        totalPages: tmdbRes.totalPages,
        totalItems: tmdbRes.totalResults,
        startDate: winStart,
        endDate: winEnd,
        traktConfigured,
        traktError,
      };
    }

    // coming_soon: upcoming releases strictly after today
    const sortMode = opts.sortBy || 'upcoming';
    const [tmdbRes, traktAnt] = await Promise.all([
      fetchTmdbDiscoverWindow({
        mediaType: 'movie',
        page,
        startDate: tomorrow,
        endDate: futureEnd,
        sortBy: sortMode === 'rating' || sortMode === 'popularity' ? sortMode : 'upcoming',
        year: year && year >= 1900 ? year : undefined,
        minRating,
        theatricalOnly: true,
        ...extraFilterOpts,
      }),
      page === 1 ? tryTrakt('movies', 'anticipated', 1, 20) : Promise.resolve({ items: [], pageCount: 1, itemCount: 0 }),
    ]);

    const merged = deduplicateAndFilterReleases(traktAnt.items, tmdbRes.results, {
      minDate: tomorrow,
      maxDate: futureEnd,
      exactYear: year && year >= 1900 ? year : undefined,
      minRating,
      excludeWithoutDate: true,
    });

    return {
      results: sortDiscoveryItems(merged, sortMode).slice(0, limit),
      totalPages: tmdbRes.totalPages,
      totalItems: tmdbRes.totalResults,
      startDate: tomorrow,
      endDate: futureEnd,
      traktConfigured,
      traktError,
    };
  }

  app.get('/api/discover/releases', async (req: Request, res: Response) => {
    checkAndRotateDailyRefresh(false);
    const today = getTodayIsoDate();
    const currentYear = Number(today.slice(0, 4));
    const section = String(req.query.section || 'latest_2026_movies');
    const page = Math.max(1, Math.min(50, Number(req.query.page) || 1));
    const limit = Math.max(4, Math.min(30, Number(req.query.limit) || 20));
    const startDate = sanitizeIsoDate(req.query.startDate, `${currentYear - 1}-01-01`);
    const endDate = sanitizeIsoDate(req.query.endDate, today);
    const year = req.query.year ? Number(req.query.year) : undefined;
    const minRating = req.query.minRating ? Number(req.query.minRating) : undefined;
    const country = req.query.country ? String(req.query.country).replace(/[^a-zA-Z]/g, '').slice(0, 4) : '';
    const language = req.query.language ? String(req.query.language).replace(/[^a-zA-Z]/g, '').slice(0, 4) : '';
    const genreId = req.query.genreId ? String(req.query.genreId).replace(/[^0-9,]/g, '') : '';
    const sortBy = ['release_date', 'popularity', 'rating', 'trakt_rank', 'upcoming'].includes(
      String(req.query.sortBy)
    )
      ? (String(req.query.sortBy) as 'release_date' | 'popularity' | 'rating' | 'trakt_rank' | 'upcoming')
      : undefined;

    const cacheKey = `discover:rel:${section}:${page}:${limit}:${startDate}:${endDate}:${year || ''}:${minRating || ''}:${sortBy || ''}:${country}:${language}:${genreId}`;
    const cached = getCached(cacheKey);
    if (cached) {
      res.json(cached);
      return;
    }

    try {
      const data = await resolveDiscoverySection({
        section,
        page,
        limit,
        startDate,
        endDate,
        year,
        minRating,
        sortBy,
        country,
        language,
        genreId,
      });
      const payload = {
        section,
        ...data,
        page,
        limit,
        lastDailyRefreshAt: dailyRefreshState.lastDailyRefreshAt,
      };
      setCached(cacheKey, payload, 15 * 60 * 1000);
      res.json(payload);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Discovery failed';
      if (msg === 'TMDB_KEY_MISSING') {
        res.status(503).json({ code: 'TMDB_KEY_MISSING', error: 'TMDB_API_KEY is not configured.' });
        return;
      }
      res.status(502).json({ error: msg });
    }
  });

  // 5.5 Coordinated Home Showcase Sections Endpoint (with SWR, Promise Coalescing & Gzip)
  async function buildAndCacheDiscoveryOverview(startDate: string, endDate: string) {
    const today = getTodayIsoDate();
    const currentYear = Number(today.slice(0, 4));
    const cacheKey = `discover:overview:v4:${startDate}:${endDate}`;

    return runDeduplicated(cacheKey, async () => {
      const safeSection = async (optsArg: Parameters<typeof resolveDiscoverySection>[0]) => {
        try {
          return await resolveDiscoverySection(optsArg);
        } catch (err) {
          if (err instanceof Error && err.message === 'TMDB_KEY_MISSING') throw err;
          return {
            results: [],
            totalPages: 1,
            totalItems: 0,
            startDate,
            endDate,
            traktConfigured: Boolean((process.env.TRAKT_CLIENT_ID || '').trim()),
            traktError: undefined,
          };
        }
      };

      const [
        latest2026Movies,
        latest2026Series,
        movies2025,
        movies2026,
        newSeries,
        comingSoon,
        arabicMovies,
        arabicSeries,
        ramadanSeries,
        turkishMovies,
        turkishSeries,
        koreanMovies,
        koreanSeries,
        indianMovies,
        foreignMovies,
        foreignSeries,
        latestEpisodes,
        top10,
        traktTrendingMovies,
        traktPopularMovies,
        traktAnticipatedMovies,
        traktTrendingShows,
        traktPopularShows,
        traktAnticipatedShows,
      ] = await Promise.all([
        safeSection({ section: 'latest_2026_movies', page: 1, limit: 15, startDate: `${currentYear}-01-01`, endDate, sortBy: 'release_date' }),
        safeSection({ section: 'latest_2026_series', page: 1, limit: 15, startDate: `${currentYear}-01-01`, endDate, sortBy: 'release_date' }),
        safeSection({ section: 'movies_2025', page: 1, limit: 15, startDate: `${currentYear - 1}-01-01`, endDate: `${currentYear - 1}-12-31`, sortBy: 'popularity' }),
        safeSection({ section: 'movies_2026', page: 1, limit: 15, startDate: `${currentYear}-01-01`, endDate, sortBy: 'popularity' }),
        safeSection({ section: 'new_series', page: 1, limit: 15, startDate, endDate, sortBy: 'release_date' }),
        safeSection({ section: 'coming_soon', page: 1, limit: 15, startDate: addDaysIso(today, 1), endDate: addDaysIso(today, 365), sortBy: 'upcoming' }),
        safeSection({ section: 'arabic_movies', page: 1, limit: 15, startDate: '2018-01-01', endDate, sortBy: 'release_date' }),
        safeSection({ section: 'arabic_series', page: 1, limit: 15, startDate: '2018-01-01', endDate, sortBy: 'release_date' }),
        safeSection({ section: 'ramadan_series', page: 1, limit: 15, startDate: '2022-01-01', endDate, sortBy: 'popularity' }),
        safeSection({ section: 'turkish_movies', page: 1, limit: 15, startDate: '2018-01-01', endDate, sortBy: 'release_date' }),
        safeSection({ section: 'turkish_series', page: 1, limit: 15, startDate: '2018-01-01', endDate, sortBy: 'release_date' }),
        safeSection({ section: 'korean_movies', page: 1, limit: 15, startDate: '2018-01-01', endDate, sortBy: 'release_date' }),
        safeSection({ section: 'korean_series', page: 1, limit: 15, startDate: '2018-01-01', endDate, sortBy: 'release_date' }),
        safeSection({ section: 'indian_movies', page: 1, limit: 15, startDate: '2018-01-01', endDate, sortBy: 'release_date' }),
        safeSection({ section: 'foreign_movies', page: 1, limit: 15, startDate: '2018-01-01', endDate, sortBy: 'popularity' }),
        safeSection({ section: 'foreign_series', page: 1, limit: 15, startDate: '2018-01-01', endDate, sortBy: 'popularity' }),
        safeSection({ section: 'latest_episodes', page: 1, limit: 15, startDate: addDaysIso(today, -90), endDate, sortBy: 'release_date' }),
        safeSection({ section: 'top_10', page: 1, limit: 10, startDate, endDate, sortBy: 'popularity' }),
        safeSection({ section: 'trakt_trending_movies', page: 1, limit: 15, startDate, endDate, sortBy: 'trakt_rank' }),
        safeSection({ section: 'trakt_popular_movies', page: 1, limit: 15, startDate, endDate, sortBy: 'trakt_rank' }),
        safeSection({ section: 'trakt_anticipated_movies', page: 1, limit: 15, startDate, endDate, sortBy: 'upcoming' }),
        safeSection({ section: 'trakt_trending_shows', page: 1, limit: 15, startDate, endDate, sortBy: 'trakt_rank' }),
        safeSection({ section: 'trakt_popular_shows', page: 1, limit: 15, startDate, endDate, sortBy: 'trakt_rank' }),
        safeSection({ section: 'trakt_anticipated_shows', page: 1, limit: 15, startDate, endDate, sortBy: 'upcoming' }),
      ]);

      const traktError =
        traktTrendingMovies.traktError ||
        traktPopularMovies.traktError ||
        traktTrendingShows.traktError ||
        undefined;

      const payload = {
        serverDate: today,
        startDate,
        endDate,
        lastDailyRefreshAt: dailyRefreshState.lastDailyRefreshAt,
        nextDailyRefreshAt: new Date(dailyRefreshState.lastDailyRefreshMs + 24 * 60 * 60 * 1000).toISOString(),
        traktConfigured: Boolean((process.env.TRAKT_CLIENT_ID || '').trim()),
        traktError,
        sections: {
          latest2026Movies: latest2026Movies.results,
          latest2026Series: latest2026Series.results,
          movies2025: movies2025.results,
          movies2026: movies2026.results,
          newSeries: newSeries.results,
          comingSoon: comingSoon.results,
          arabicMovies: arabicMovies.results,
          arabicSeries: arabicSeries.results,
          ramadanSeries: ramadanSeries.results,
          turkishMovies: turkishMovies.results,
          turkishSeries: turkishSeries.results,
          koreanMovies: koreanMovies.results,
          koreanSeries: koreanSeries.results,
          indianMovies: indianMovies.results,
          foreignMovies: foreignMovies.results,
          foreignSeries: foreignSeries.results,
          latestEpisodes: latestEpisodes.results,
          top10: top10.results,
          traktTrendingMovies: traktTrendingMovies.results,
          traktPopularMovies: traktPopularMovies.results,
          traktAnticipatedMovies: traktAnticipatedMovies.results,
          traktTrendingShows: traktTrendingShows.results,
          traktPopularShows: traktPopularShows.results,
          traktAnticipatedShows: traktAnticipatedShows.results,
        },
      };

      const gzipBuffer = setCached(cacheKey, payload, 20 * 60 * 1000, 12 * 60 * 60 * 1000, true);
      return { payload, gzipBuffer };
    });
  }

  app.get('/api/discover/sections', async (req: Request, res: Response) => {
    checkAndRotateDailyRefresh(false);
    const today = getTodayIsoDate();
    const currentYear = Number(today.slice(0, 4));
    const startDate = sanitizeIsoDate(req.query.startDate, `${currentYear - 1}-01-01`);
    const endDate = sanitizeIsoDate(req.query.endDate, today);

    const cacheKey = `discover:overview:v4:${startDate}:${endDate}`;
    const swrHit = getCachedEntryWithSwr<Record<string, unknown>>(cacheKey);
    if (swrHit) {
      if (swrHit.isStale && !swrRevalidating.has(cacheKey)) {
        swrRevalidating.add(cacheKey);
        void buildAndCacheDiscoveryOverview(startDate, endDate).finally(() => swrRevalidating.delete(cacheKey));
      }
      sendJsonMaybeGzip(req, res, swrHit.data, swrHit.gzipBuffer);
      return;
    }

    try {
      const { payload, gzipBuffer } = await buildAndCacheDiscoveryOverview(startDate, endDate);
      sendJsonMaybeGzip(req, res, payload, gzipBuffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Discovery overview failed';
      if (msg === 'TMDB_KEY_MISSING') {
        res.status(503).json({ code: 'TMDB_KEY_MISSING', error: 'TMDB_API_KEY is not configured.' });
        return;
      }
      res.status(502).json({ error: msg });
    }
  });

  // 6. Automatic Video Provider Discovery Endpoint
  app.post('/api/providers/discover', async (req: Request, res: Response) => {
    const body = req.body as {
      titleEn?: string;
      titleAr?: string;
      releaseYear?: number;
      tmdbId?: number;
      imdbId?: string;
      contentType?: 'movie' | 'episode';
      providers?: ProviderInput[];
    };

    const titleEn = String(body.titleEn || body.titleAr || '').trim();
    const releaseYear = Number(body.releaseYear) || 0;
    const tmdbId = Number(body.tmdbId) || 0;
    const imdbId = String(body.imdbId || '').trim();
    const contentType = body.contentType === 'episode' ? 'episode' : 'movie';
    const providers = Array.isArray(body.providers) ? body.providers.filter((p) => p.isEnabled) : [];

    if (!titleEn) {
      res.status(400).json({ error: 'titleEn or titleAr is required' });
      return;
    }

    const discovered: DiscoveredSourceResult[] = [];
    for (const provider of providers) {
      if (provider.type === 'internet_archive') {
        const iaMatches = await discoverInternetArchive(provider, titleEn, releaseYear);
        discovered.push(...iaMatches);
      } else if (provider.type === 'youtube') {
        const ytMatches = await discoverYouTube(provider, titleEn, releaseYear, contentType);
        discovered.push(...ytMatches);
      } else if (provider.type === 'hls_feed' || provider.type === 'dash_feed' || provider.type === 'embed_api') {
        const customMatches = await discoverCustomProviderFeed(provider, tmdbId, imdbId, titleEn, releaseYear);
        discovered.push(...customMatches);
      }
    }

    res.json({ sources: discovered });
  });

  // 7. Re-verify existing video sources (detect broken links or restricted embed headers)
  app.post('/api/providers/verify', async (req: Request, res: Response) => {
    const body = req.body as {
      sources?: Array<{ id: string; playbackUrl?: string; embedUrl?: string; externalUrl?: string; streamType?: string }>;
    };
    const sources = Array.isArray(body.sources) ? body.sources.slice(0, 50) : [];
    const results: Array<{ id: string; isVerified: boolean; allowEmbed: boolean; verificationStatus: 'valid' | 'broken' | 'external_only' }> = [];

    for (const src of sources) {
      if (src.streamType === 'youtube') {
        const target = src.embedUrl || src.externalUrl || '';
        const vidMatch = target.match(/(?:embed\/|v=)([a-zA-Z0-9_-]{11})/);
        const ytKey = (process.env.YOUTUBE_API_KEY || '').trim();
        if (vidMatch && ytKey) {
          try {
            const checkUrl = `https://www.googleapis.com/youtube/v3/videos?part=status&id=${vidMatch[1]}&key=${ytKey}`;
            const r = await fetch(checkUrl);
            const j = (await r.json()) as { items?: Array<{ status?: { embeddable?: boolean; privacyStatus?: string } }> };
            const item = j.items?.[0];
            if (!item || item.status?.privacyStatus !== 'public') {
              results.push({ id: src.id, isVerified: false, allowEmbed: false, verificationStatus: 'broken' });
            } else {
              const allowEmbed = Boolean(item.status?.embeddable);
              results.push({
                id: src.id,
                isVerified: true,
                allowEmbed,
                verificationStatus: allowEmbed ? 'valid' : 'external_only',
              });
            }
            continue;
          } catch {
            // fallback to oEmbed check
          }
        }
        if (vidMatch) {
          const oembed = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${vidMatch[1]}&format=json`);
          results.push({
            id: src.id,
            isVerified: oembed.ok,
            allowEmbed: oembed.ok,
            verificationStatus: oembed.ok ? 'valid' : 'broken',
          });
          continue;
        }
      }

      const urlToTest = src.playbackUrl || src.embedUrl || src.externalUrl || '';
      if (!urlToTest) {
        results.push({ id: src.id, isVerified: false, allowEmbed: false, verificationStatus: 'broken' });
        continue;
      }

      const status = await checkUrlStatus(urlToTest);
      if (!status.ok) {
        results.push({ id: src.id, isVerified: false, allowEmbed: false, verificationStatus: 'broken' });
      } else {
        const isEmbedType = src.streamType === 'embed';
        const allowEmbed = isEmbedType ? status.allowEmbed : true;
        results.push({
          id: src.id,
          isVerified: true,
          allowEmbed,
          verificationStatus: allowEmbed ? 'valid' : 'external_only',
        });
      }
    }

    res.json({ results });
  });

  // 8. Admin Video Source & Live TV Stream Link Tester (SSRF-safe reachability, Content-Type, HLS #EXTM3U, CORS, X-Frame-Options & responseTimeMs)
  app.post('/api/sources/test', async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const body = req.body as {
      sourceUrl?: string;
      url?: string;
      sourceType?: 'direct' | 'embed' | 'external' | 'playlist' | 'youtube' | 'hls' | 'dash' | 'html5';
    };
    const rawUrl = String(body.sourceUrl || body.url || '').trim();
    const rawType = String(body.sourceType || 'direct').toLowerCase();
    const isEmbedMode = rawType === 'embed';
    const isExternalMode = rawType === 'external';
    const isYouTubeMode = rawType === 'youtube';
    const isPlaylistMode = rawType === 'playlist';

    if (!rawUrl) {
      res.status(400).json({
        ok: false,
        isVerified: false,
        allowEmbed: false,
        corsAllowed: false,
        blocksFrame: false,
        looksLikeHtmlPage: false,
        responseTimeMs: Date.now() - startedAt,
        verificationStatus: 'broken',
        detectedStreamType: 'external',
        normalizedUrl: '',
        message: 'Source URL is required',
      });
      return;
    }

    try {
      const safeUrl = await assertSafePublicUrl(rawUrl);
      const urlStr = safeUrl.toString();
      const lowerPath = urlStr.toLowerCase().split('?')[0];

      // YouTube standard/live embed check
      const ytMatch = urlStr.match(
        /(?:youtube(?:-nocookie)?\.com\/(?:embed\/|shorts\/|live\/|watch\?v=)|youtu\.be\/)([a-zA-Z0-9_-]{6,20})/
      );
      if (ytMatch) {
        const videoKey = ytMatch[1];
        const embeddable = await verifyYouTubeEmbeddable(videoKey);
        const normalizedUrl = isExternalMode
          ? urlStr
          : `https://www.youtube.com/embed/${videoKey}?rel=0&modestbranding=1&playsinline=1`;
        res.json({
          ok: embeddable,
          isVerified: embeddable,
          allowEmbed: isExternalMode ? false : embeddable,
          corsAllowed: true,
          blocksFrame: !embeddable,
          looksLikeHtmlPage: false,
          hlsManifestValid: false,
          responseTimeMs: Date.now() - startedAt,
          recommendedSourceType: embeddable ? 'embed' : 'external',
          verificationStatus: !embeddable ? 'broken' : isExternalMode ? 'external_only' : 'valid',
          detectedStreamType: isExternalMode ? 'external' : 'youtube',
          normalizedUrl,
          statusCode: embeddable ? 200 : 404,
          contentType: 'text/html',
          message: embeddable
            ? rawType === 'direct'
              ? 'YouTube URL detected — switch Source Type to Embed for direct in-platform playback.'
              : 'YouTube source verified and embeddable.'
            : 'YouTube video is unavailable or embedding is disabled.',
        });
        return;
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      try {
        const wantsManifestCheck =
          lowerPath.endsWith('.m3u8') || lowerPath.endsWith('.m3u') || rawType === 'hls' || isPlaylistMode;

        let resp = await fetch(urlStr, {
          method: wantsManifestCheck ? 'GET' : 'HEAD',
          redirect: 'follow',
          signal: controller.signal,
        });
        if (!wantsManifestCheck && (resp.status === 405 || resp.status === 501)) {
          resp = await fetch(urlStr, {
            method: 'GET',
            headers: { Range: 'bytes=0-1024' },
            redirect: 'follow',
            signal: controller.signal,
          });
        }

        const ctype = (resp.headers.get('content-type') || '').toLowerCase();
        const acao = (resp.headers.get('access-control-allow-origin') || '').trim();
        const corsAllowed = acao === '*' || acao.length > 0;
        const xfoRaw = resp.headers.get('x-frame-options') || '';
        const cspRaw = resp.headers.get('content-security-policy') || '';
        const xfo = xfoRaw.toUpperCase();
        const csp = cspRaw.toLowerCase();
        const cspFrameAncestorsMatch = cspRaw.match(/frame-ancestors\s+([^;]+)/i);
        const cspFrameAncestors = cspFrameAncestorsMatch ? cspFrameAncestorsMatch[1].trim() : '';
        const blocksFrame =
          xfo.includes('DENY') ||
          xfo.includes('SAMEORIGIN') ||
          (csp.includes('frame-ancestors') &&
            !csp.includes('frame-ancestors *') &&
            !csp.includes('frame-ancestors https:'));

        const isHttp403Waf = resp.status === 403;
        const reachable =
          resp.ok || resp.status === 206 || isHttp403Waf || (resp.status >= 300 && resp.status < 400);
        const hostnameLower = safeUrl.hostname.toLowerCase();
        const knownCompatibleEmbed = [
          'youtube.com', 'youtube-nocookie.com', 'youtu.be', 'vimeo.com', 'player.vimeo.com',
          'dailymotion.com', 'dai.ly', 'archive.org', 'cloudflarestream.com', 'videodelivery.net',
          'mediadelivery.net', 'bunnycdn.com', 'jwplayer.com', 'jwpcdn.com', 'mux.com',
          'bitmovin.com', 'streamable.com', 'twitch.tv', 'player.twitch.tv', 'loom.com',
          'drive.google.com', 'ok.ru', 'vk.com', 'vkvideo.ru', 'wistia.net', 'vidyard.com',
        ].some((s) => hostnameLower === s || hostnameLower.endsWith(`.${s}`));
        const serverCheckStatus: 'reachable' | 'http_403_waf' | 'blocked_xfo_csp' | 'unreachable' = blocksFrame
          ? 'blocked_xfo_csp'
          : isHttp403Waf
            ? 'http_403_waf'
            : reachable
              ? 'reachable'
              : 'unreachable';
        const recommendedIframeMode:
          | 'external_only'
          | 'official_external'
          | 'verified_unsandboxed'
          | 'strict_sandbox'
          | 'relaxed_sandbox' = blocksFrame
          ? knownCompatibleEmbed
            ? 'official_external'
            : 'external_only'
          : safeUrl.protocol === 'https:' && knownCompatibleEmbed
            ? 'verified_unsandboxed'
            : safeUrl.protocol === 'https:'
              ? 'strict_sandbox'
              : 'external_only';

        let manifestSample = '';
        let htmlSnippet = '';
        if ((wantsManifestCheck || (isEmbedMode && ctype.includes('text/html'))) && (resp.ok || resp.status === 206)) {
          try {
            if (wantsManifestCheck) {
              const reader = resp.body?.getReader();
              if (reader) {
                const { value } = await reader.read();
                if (value) manifestSample = new TextDecoder().decode(value).slice(0, 512);
                await reader.cancel().catch(() => undefined);
              }
            } else {
              const htmlResp = await fetch(urlStr, {
                method: 'GET',
                headers: { Range: 'bytes=0-32768' },
                redirect: 'follow',
                signal: controller.signal,
              }).catch(() => null);
              if (htmlResp) {
                htmlSnippet = (await htmlResp.text()).slice(0, 32768);
              }
            }
          } catch {
            // ignore partial read error
          }
        }

        const sandboxDetectedInHtml =
          /disable sandbox|unsandbox|frameElement|sandbox attribute is not allowed/i.test(htmlSnippet);
        const requiresAdminApproval = Boolean(!knownCompatibleEmbed && !blocksFrame);
        const effectiveRecommendedIframeMode = recommendedIframeMode;

        const responseTimeMs = Date.now() - startedAt;

        if (isEmbedMode || isYouTubeMode) {
          const allowEmbed = reachable && !blocksFrame;
          res.json({
            ok: allowEmbed,
            isVerified: resp.ok || resp.status === 206,
            allowEmbed,
            corsAllowed,
            blocksFrame,
            looksLikeHtmlPage: ctype.includes('text/html'),
            hlsManifestValid: false,
            responseTimeMs,
            serverCheckStatus,
            providerHost: hostnameLower,
            sandboxHintDetected: sandboxDetectedInHtml,
            requiresAdminApproval,
            recommendedSourceType: allowEmbed ? 'embed' : 'external',
            recommendedIframeMode: effectiveRecommendedIframeMode,
            xFrameOptions: xfoRaw || undefined,
            cspFrameAncestors: cspFrameAncestors || undefined,
            sandboxWarning: blocksFrame
              ? 'Provider sends X-Frame-Options or CSP frame-ancestors blocking framing.'
              : sandboxDetectedInHtml
                ? 'Provider script rejects sandboxed iframes. Safe Strict Sandbox stays enabled until Admin manually approves Unsandboxed or switches to Official External mode.'
                : isHttp403Waf
                  ? 'Server probe received HTTP 403 (WAF/bot protection); source can still be saved and verified inside the browser player.'
                  : requiresAdminApproval
                    ? 'Third-party embed host runs under safe Strict Sandbox by default until reviewed by Admin.'
                    : undefined,
            verificationStatus: !reachable
              ? 'broken'
              : blocksFrame
                ? 'external_only'
                : isHttp403Waf
                  ? 'unverified'
                  : 'valid',
            detectedStreamType: isYouTubeMode ? 'youtube' : allowEmbed ? 'embed' : 'external',
            normalizedUrl: urlStr,
            statusCode: resp.status,
            contentType: ctype,
            message: !reachable
              ? `Embed URL unreachable (HTTP ${resp.status})`
              : blocksFrame
              ? 'Provider sends X-Frame-Options/CSP blocking iframe embedding.'
              : isHttp403Waf
              ? 'HTTP 403 returned to server probe (Cloudflare/WAF). You can still save and test directly inside the browser player.'
              : sandboxDetectedInHtml
              ? `Embed reachable (HTTP ${resp.status}), provider detects sandbox — Admin compatibility selection required.`
              : `Embed source reachable (HTTP ${resp.status}).`,
          });
          return;
        }

        if (isExternalMode) {
          const canEmbedToo = (resp.ok || resp.status === 206) && !blocksFrame && ctype.includes('text/html');
          res.json({
            ok: reachable,
            isVerified: resp.ok || resp.status === 206,
            allowEmbed: canEmbedToo,
            corsAllowed,
            blocksFrame,
            looksLikeHtmlPage: ctype.includes('text/html'),
            hlsManifestValid: false,
            responseTimeMs,
            serverCheckStatus,
            providerHost: hostnameLower,
            sandboxHintDetected: sandboxDetectedInHtml,
            requiresAdminApproval,
            recommendedSourceType: canEmbedToo ? 'embed' : 'external',
            recommendedIframeMode,
            xFrameOptions: xfoRaw || undefined,
            cspFrameAncestors: cspFrameAncestors || undefined,
            verificationStatus: canEmbedToo
              ? 'valid'
              : isHttp403Waf
                ? 'unverified'
                : reachable
                  ? 'external_only'
                  : 'broken',
            detectedStreamType: canEmbedToo ? 'embed' : 'external',
            normalizedUrl: urlStr,
            statusCode: resp.status,
            contentType: ctype,
            message: reachable
              ? isHttp403Waf
                ? 'External link returned HTTP 403 to server probe (bot check); source remains saveable and playable in browser.'
                : canEmbedToo
                ? `Official link supports in-platform embedding (HTTP ${resp.status}). Recommend Embed mode so viewers stay inside CineMax.`
                : `External link is reachable (HTTP ${resp.status}); framing restricted by provider.`
              : `External link returned HTTP ${resp.status}.`,
          });
          return;
        }

        // Direct stream / HLS / DASH / Playlist
        let detectedStreamType: 'html5' | 'hls' | 'dash' | 'playlist' | 'embed' | 'external' = 'html5';
        if (isPlaylistMode || lowerPath.endsWith('.m3u')) {
          detectedStreamType = 'playlist';
        } else if (lowerPath.endsWith('.m3u8') || ctype.includes('mpegurl') || manifestSample.includes('#EXTM3U')) {
          detectedStreamType = 'hls';
        } else if (lowerPath.endsWith('.mpd') || ctype.includes('dash+xml') || rawType === 'dash') {
          detectedStreamType = 'dash';
        }

        const abrVariantCount = (manifestSample.match(/#EXT-X-STREAM-INF/gi) || []).length;
        const looksLikeHtmlPage = ctype.includes('text/html') && !manifestSample.includes('#EXTM3U');
        const hlsManifestValid =
          detectedStreamType !== 'hls' && detectedStreamType !== 'playlist'
            ? false
            : manifestSample.includes('#EXTM3U') || ctype.includes('mpegurl');
        const hasValidPlaylist =
          detectedStreamType !== 'hls' && detectedStreamType !== 'playlist'
            ? true
            : manifestSample.length === 0 || hlsManifestValid;
        const ok = reachable && !looksLikeHtmlPage && hasValidPlaylist;
        const recommendedSourceType: 'direct' | 'embed' | 'external' = looksLikeHtmlPage
          ? blocksFrame
            ? 'external'
            : 'embed'
          : 'direct';

        res.json({
          ok: ok || isHttp403Waf,
          isVerified: (resp.ok || resp.status === 206) && ok,
          allowEmbed: ok || isHttp403Waf || (looksLikeHtmlPage && !blocksFrame),
          corsAllowed,
          blocksFrame,
          looksLikeHtmlPage,
          hlsManifestValid,
          abrVariantCount,
          detectedKind: abrVariantCount > 0 ? 'hls_master_playlist' : detectedStreamType,
          responseTimeMs,
          serverCheckStatus,
          providerHost: hostnameLower,
          sandboxHintDetected: sandboxDetectedInHtml,
          requiresAdminApproval,
          recommendedSourceType,
          recommendedIframeMode,
          xFrameOptions: xfoRaw || undefined,
          cspFrameAncestors: cspFrameAncestors || undefined,
          verificationStatus: isHttp403Waf
            ? 'unverified'
            : ok
              ? 'valid'
              : looksLikeHtmlPage && !blocksFrame
                ? 'valid'
                : 'broken',
          detectedStreamType: looksLikeHtmlPage ? (blocksFrame ? 'external' : 'embed') : detectedStreamType,
          normalizedUrl: urlStr,
          statusCode: resp.status,
          contentType: ctype,
          message: !reachable
            ? `Stream unreachable (HTTP ${resp.status})`
            : isHttp403Waf
            ? 'Server probe received HTTP 403 (WAF protection) — saving is NOT blocked; verify playback directly in the player.'
            : looksLikeHtmlPage
            ? blocksFrame
              ? 'URL returned an HTML webpage that blocks iframe embedding — use External mode.'
              : 'URL returned an HTML webpage/embed player instead of raw MP4/M3U8 — recommended: Embed mode.'
            : !hasValidPlaylist
            ? 'Playlist URL did not return a valid #EXTM3U stream header.'
            : detectedStreamType === 'hls' && !corsAllowed
            ? `HLS stream reachable (HTTP ${resp.status}), note: CORS header missing (Access-Control-Allow-Origin) — browser playback may require CORS.`
            : `Direct ${detectedStreamType.toUpperCase()} stream verified (HTTP ${resp.status}).`,
        });
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      res.json({
        ok: false,
        isVerified: false,
        allowEmbed: false,
        corsAllowed: false,
        blocksFrame: false,
        looksLikeHtmlPage: false,
        responseTimeMs: Date.now() - startedAt,
        verificationStatus: 'broken',
        detectedStreamType: isEmbedMode ? 'embed' : isExternalMode ? 'external' : 'html5',
        normalizedUrl: rawUrl,
        message: err instanceof Error ? err.message : 'Failed to test URL',
      });
    }
  });

  // 8.5 Intelligent Universal Source Inspector (URL / Multi-URL / HTML <iframe> & <video> / Playlist Discriminator)
  app.post('/api/sources/inspect', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      url?: string;
      rawInput?: string;
      content?: string;
      baseUrl?: string;
      sourceType?: string;
    };
    const rawInput = String(body.rawInput || body.url || body.content || '').trim();
    if (!rawInput) {
      res.status(400).json({ ok: false, error: 'Source URL, embed HTML, or playlist snippet is required.' });
      return;
    }

    const baseUrl = String(body.baseUrl || '').trim() || undefined;
    const resolveRel = (u: string): string => {
      const cleaned = u.trim();
      if (!cleaned) return '';
      if (/^https?:\/\//i.test(cleaned)) return cleaned;
      if (cleaned.startsWith('//')) return `https:${cleaned}`;
      if (baseUrl) {
        try {
          return new URL(cleaned, baseUrl).toString();
        } catch {
          return '';
        }
      }
      return '';
    };

    const extracted: Array<{
      url: string;
      suggestedType: 'direct' | 'embed' | 'external';
      streamType: 'hls' | 'dash' | 'html5' | 'embed' | 'youtube';
      label: string;
    }> = [];
    const seenUrls = new Set<string>();
    const pushItem = (u: string, hint?: 'direct' | 'embed' | 'external', label?: string) => {
      const resolved = resolveRel(u);
      if (!resolved || seenUrls.has(resolved)) return;
      seenUrls.add(resolved);
      const lower = resolved.toLowerCase();
      const isYt = /(?:youtube\.com|youtube-nocookie\.com|youtu\.be)/i.test(lower);
      const isVimeo = /vimeo\.com/i.test(lower);
      const isHls = /\.m3u8(\?|$|#)/i.test(lower) || /\/hls\//i.test(lower);
      const isDash = /\.mpd(\?|$|#)/i.test(lower);
      const isMp4 = /\.(mp4|webm|ogg|m4v)(\?|$|#)/i.test(lower);
      const streamType: 'hls' | 'dash' | 'html5' | 'embed' | 'youtube' = isYt
        ? 'youtube'
        : isHls
          ? 'hls'
          : isDash
            ? 'dash'
            : isMp4
              ? 'html5'
              : hint === 'direct'
                ? 'hls'
                : 'embed';
      const suggestedType: 'direct' | 'embed' | 'external' =
        hint || (isHls || isDash || isMp4 ? 'direct' : isYt || isVimeo ? 'embed' : 'embed');
      extracted.push({
        url: resolved,
        suggestedType,
        streamType,
        label: label || (isYt ? 'YouTube' : isVimeo ? 'Vimeo' : streamType.toUpperCase()),
      });
    };

    // Detect if rawInput is an HLS master/media manifest pasted directly
    const isDirectHlsManifest =
      rawInput.startsWith('#EXTM3U') &&
      /#EXT-X-(?:STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE|VERSION|ENDLIST)/i.test(rawInput) &&
      !/#EXTINF:[^\n]*tvg-/i.test(rawInput);

    if (isDirectHlsManifest) {
      res.json({
        ok: true,
        kind: 'hls_master_manifest',
        abrVariantCount: (rawInput.match(/#EXT-X-STREAM-INF/gi) || []).length,
        items: [],
        message: 'HLS Master/Media playlist manifest detected as a single stream (ABR variants are not split).',
      });
      return;
    }

    // 1. Extract <iframe src="...">
    const iframeRegex = /<iframe\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = iframeRegex.exec(rawInput)) !== null) {
      pushItem(m[1], 'embed', 'Iframe Embed');
    }

    // 2. Extract <video src="..."> & <source src="...">
    const mediaTagRegex = /<(?:video|source)\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
    while ((m = mediaTagRegex.exec(rawInput)) !== null) {
      pushItem(m[1], 'direct', 'HTML5 Media');
    }

    // 3. Extract raw URLs (multi-line or mixed text)
    const urlRegex = /https?:\/\/[^\s"'<>()]+/gi;
    while ((m = urlRegex.exec(rawInput)) !== null) {
      const cleanU = m[0].replace(/[),.;]+$/, '');
      if (!seenUrls.has(cleanU)) {
        pushItem(cleanU);
      }
    }

    // Probe the primary URL if single or first up to 3 items SSRF-safely
    const probed = await Promise.all(
      extracted.slice(0, 5).map(async (item) => {
        try {
          const safe = await assertSafePublicUrl(item.url);
          const ctrl = new AbortController();
          const tmr = setTimeout(() => ctrl.abort(), 7000);
          try {
            const resp = await fetch(safe.toString(), {
              method: 'GET',
              headers: { Range: 'bytes=0-2048' },
              redirect: 'follow',
              signal: ctrl.signal,
            });
            const ctype = (resp.headers.get('content-type') || '').toLowerCase();
            const xfo = (resp.headers.get('x-frame-options') || '').toUpperCase();
            const csp = (resp.headers.get('content-security-policy') || '').toLowerCase();
            const blocksFrame =
              xfo.includes('DENY') ||
              xfo.includes('SAMEORIGIN') ||
              (csp.includes('frame-ancestors') && !csp.includes('frame-ancestors *') && !csp.includes('frame-ancestors https:'));
            const acao = (resp.headers.get('access-control-allow-origin') || '').trim();
            let snippet = '';
            try {
              snippet = (await resp.text()).slice(0, 4096);
            } catch {
              snippet = '';
            }
            const isExtM3u = snippet.includes('#EXTM3U') || ctype.includes('mpegurl');
            const abrCount = (snippet.match(/#EXT-X-STREAM-INF/gi) || []).length;
            const iptvCount = (snippet.match(/#EXTINF:[^\n]*(?:tvg-|group-title)/gi) || []).length;
            const kind = isExtM3u
              ? iptvCount > 0 && abrCount === 0
                ? 'm3u_channel_list'
                : 'hls_stream'
              : ctype.includes('dash+xml')
                ? 'dash_stream'
                : ctype.startsWith('video/')
                  ? 'html5_video'
                  : ctype.includes('text/html')
                    ? blocksFrame
                      ? 'external_blocked'
                      : 'embed_page'
                    : 'unknown';

            return {
              ...item,
              reachable: resp.ok || resp.status === 206,
              statusCode: resp.status,
              contentType: ctype,
              corsAllowed: acao === '*' || acao.length > 0,
              blocksFrame,
              abrVariantCount: abrCount,
              iptvChannelCount: iptvCount,
              detectedKind: kind,
              recommendedSourceType:
                kind === 'hls_stream' || kind === 'dash_stream' || kind === 'html5_video'
                  ? ('direct' as const)
                  : blocksFrame
                    ? ('external' as const)
                    : ('embed' as const),
              recommendedIframeMode: blocksFrame
                ? ('external_only' as const)
                : /disable sandbox|frameElement/i.test(snippet)
                  ? ('verified_unsandboxed' as const)
                  : ('relaxed_sandbox' as const),
            };
          } finally {
            clearTimeout(tmr);
          }
        } catch (err) {
          return {
            ...item,
            reachable: false,
            error: err instanceof Error ? err.message : 'Probe failed',
            detectedKind: 'unreachable',
          };
        }
      })
    );

    res.json({
      ok: probed.length > 0,
      kind: probed[0]?.detectedKind || (extracted.length > 1 ? 'multi_source' : 'single'),
      items: probed,
      remainingUnprobed: extracted.slice(5),
    });
  });

  // 9. AniList GraphQL Anime Integration (Strictly ANIME, excluding Manga & Adult)
  interface AniListRawMedia {
    id: number;
    idMal?: number | null;
    title?: { romaji?: string | null; english?: string | null; native?: string | null };
    description?: string | null;
    coverImage?: { extraLarge?: string | null; large?: string | null } | null;
    bannerImage?: string | null;
    startDate?: { year?: number | null; month?: number | null; day?: number | null } | null;
    season?: string | null;
    seasonYear?: number | null;
    format?: string | null;
    status?: string | null;
    episodes?: number | null;
    duration?: number | null;
    averageScore?: number | null;
    popularity?: number | null;
    genres?: string[] | null;
    studios?: { nodes?: Array<{ name?: string | null }> | null } | null;
    trailer?: { id?: string | null; site?: string | null } | null;
    recommendations?: {
      nodes?: Array<{ mediaRecommendation?: AniListRawMedia | null }> | null;
    } | null;
  }

  function stripAniListHtml(raw?: string | null): string {
    return String(raw || '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/?[^>]+(>|$)/g, '')
      .replace(/\s+\n/g, '\n')
      .trim();
  }

  function normalizeAniListMedia(media: AniListRawMedia) {
    const titleEn = media.title?.english || media.title?.romaji || media.title?.native || `Anime #${media.id}`;
    const titleRomaji = media.title?.romaji || titleEn;
    const titleNative = media.title?.native || '';
    const year = Number(media.seasonYear || media.startDate?.year || 2024);
    const m = media.startDate?.month ? String(media.startDate.month).padStart(2, '0') : '01';
    const d = media.startDate?.day ? String(media.startDate.day).padStart(2, '0') : '01';
    const releaseDate = `${year}-${m}-${d}`;
    const posterPath = media.coverImage?.extraLarge || media.coverImage?.large || '';
    const backdropPath = media.bannerImage || media.coverImage?.extraLarge || media.coverImage?.large || '';
    const overviewEn = stripAniListHtml(media.description);

    return {
      id: `anilist_${media.id}`,
      anilistId: media.id,
      malId: media.idMal || 0,
      titleAr: titleEn,
      titleEn,
      titleRomaji,
      titleNative,
      overviewAr: overviewEn,
      overviewEn,
      posterPath,
      backdropPath,
      releaseDate,
      releaseYear: year,
      season: media.season || '',
      format: media.format || 'TV',
      airingStatus: media.status || '',
      episodesCount: Number(media.episodes || (media.format === 'MOVIE' ? 1 : 12)),
      seasonsCount: 1,
      runtime: Number(media.duration || 24),
      voteAverage: media.averageScore ? Number((media.averageScore / 10).toFixed(1)) : 0,
      popularity: Number(media.popularity || 0),
      genres: (media.genres || []).filter(Boolean),
      studios: (media.studios?.nodes || []).map((s) => s.name || '').filter(Boolean),
      trailerKey: media.trailer?.site === 'youtube' && media.trailer.id ? media.trailer.id : '',
    };
  }

  const aniListInFlight = new Map<string, Promise<unknown>>();
  const aniListStaleCache = new Map<string, { data: unknown; expiresAt: number }>();

  async function queryAniList<T>(queryStr: string, variables: Record<string, unknown>, cacheKey: string): Promise<T> {
    const cached = getCached<T>(cacheKey);
    if (cached) return cached;

    const existingPromise = aniListInFlight.get(cacheKey);
    if (existingPromise) {
      return existingPromise as Promise<T>;
    }

    const executeRequest = async (): Promise<T> => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        try {
          const resp = await fetch('https://graphql.anilist.co', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
              'User-Agent': 'CineMax/1.0',
            },
            body: JSON.stringify({ query: queryStr, variables }),
            signal: controller.signal,
          });
          if (resp.status === 429 && attempt === 0) {
            const retryAfterSec = Math.min(15, Math.max(2, Number(resp.headers.get('retry-after')) || 3));
            await new Promise((r) => setTimeout(r, retryAfterSec * 1000));
            continue;
          }
          if (!resp.ok) {
            throw new Error(`AniList API returned HTTP ${resp.status}`);
          }
          const json = (await resp.json()) as { data?: T; errors?: Array<{ message: string }> };
          if (json.errors?.length || !json.data) {
            throw new Error(json.errors?.[0]?.message || 'AniList query error');
          }
          setCached(cacheKey, json.data, 60 * 60 * 1000);
          aniListStaleCache.set(cacheKey, {
            data: json.data,
            expiresAt: Date.now() + 24 * 60 * 60 * 1000,
          });
          return json.data;
        } catch (err) {
          if (attempt === 1) {
            const stale = aniListStaleCache.get(cacheKey);
            if (stale && stale.expiresAt > Date.now()) {
              return stale.data as T;
            }
            throw err;
          }
        } finally {
          clearTimeout(timer);
        }
      }
      throw new Error('AniList query failed');
    };

    const promise = executeRequest().finally(() => {
      aniListInFlight.delete(cacheKey);
    });
    aniListInFlight.set(cacheKey, promise);
    return promise;
  }

  const ANILIST_MEDIA_FIELDS = `
    id
    idMal
    title { romaji english native }
    description(asHtml: false)
    coverImage { extraLarge large }
    bannerImage
    startDate { year month day }
    season
    seasonYear
    format
    status
    episodes
    duration
    averageScore
    popularity
    genres
    studios(isMain: true) { nodes { name } }
    trailer { id site }
  `;

  async function buildAndCacheAniListSections() {
    const cacheKey = 'anilist:sections:v1';
    return runDeduplicated(cacheKey, async () => {
      const queryStr = `
        query AnimeSections {
          latest: Page(page: 1, perPage: 16) {
            media(type: ANIME, isAdult: false, sort: [START_DATE_DESC, POPULARITY_DESC], status_in: [RELEASING, FINISHED]) { ${ANILIST_MEDIA_FIELDS} }
          }
          season2026: Page(page: 1, perPage: 16) {
            media(type: ANIME, isAdult: false, seasonYear: 2026, sort: POPULARITY_DESC) { ${ANILIST_MEDIA_FIELDS} }
          }
          trending: Page(page: 1, perPage: 16) {
            media(type: ANIME, isAdult: false, sort: TRENDING_DESC) { ${ANILIST_MEDIA_FIELDS} }
          }
          airing: Page(page: 1, perPage: 16) {
            media(type: ANIME, isAdult: false, status: RELEASING, sort: POPULARITY_DESC) { ${ANILIST_MEDIA_FIELDS} }
          }
          action: Page(page: 1, perPage: 14) {
            media(type: ANIME, isAdult: false, genre: "Action", sort: POPULARITY_DESC) { ${ANILIST_MEDIA_FIELDS} }
          }
          adventure: Page(page: 1, perPage: 14) {
            media(type: ANIME, isAdult: false, genre: "Adventure", sort: POPULARITY_DESC) { ${ANILIST_MEDIA_FIELDS} }
          }
          fantasy: Page(page: 1, perPage: 14) {
            media(type: ANIME, isAdult: false, genre: "Fantasy", sort: POPULARITY_DESC) { ${ANILIST_MEDIA_FIELDS} }
          }
          romance: Page(page: 1, perPage: 14) {
            media(type: ANIME, isAdult: false, genre: "Romance", sort: POPULARITY_DESC) { ${ANILIST_MEDIA_FIELDS} }
          }
          comedy: Page(page: 1, perPage: 14) {
            media(type: ANIME, isAdult: false, genre: "Comedy", sort: POPULARITY_DESC) { ${ANILIST_MEDIA_FIELDS} }
          }
          movies: Page(page: 1, perPage: 14) {
            media(type: ANIME, isAdult: false, format: MOVIE, sort: POPULARITY_DESC) { ${ANILIST_MEDIA_FIELDS} }
          }
          classic: Page(page: 1, perPage: 14) {
            media(type: ANIME, isAdult: false, startDate_lesser: 20120101, sort: SCORE_DESC) { ${ANILIST_MEDIA_FIELDS} }
          }
        }
      `;

      const data = await queryAniList<Record<string, { media?: AniListRawMedia[] }>>(
        queryStr,
        {},
        'anilist:raw:sections:v1'
      );

      const mapList = (list?: AniListRawMedia[]) => {
        const seen = new Set<number>();
        const out: ReturnType<typeof normalizeAniListMedia>[] = [];
        for (const item of list || []) {
          if (!item?.id || seen.has(item.id)) continue;
          seen.add(item.id);
          const norm = normalizeAniListMedia(item);
          out.push({
            ...norm,
            overviewAr: clipSummaryOverview(norm.overviewAr, 220),
            overviewEn: clipSummaryOverview(norm.overviewEn, 220),
          });
        }
        return out;
      };

      const payload = {
        sections: {
          latest: mapList(data.latest?.media),
          season2026: mapList(data.season2026?.media),
          trending: mapList(data.trending?.media),
          airing: mapList(data.airing?.media),
          action: mapList(data.action?.media),
          adventure: mapList(data.adventure?.media),
          fantasy: mapList(data.fantasy?.media),
          romance: mapList(data.romance?.media),
          comedy: mapList(data.comedy?.media),
          movies: mapList(data.movies?.media),
          classic: mapList(data.classic?.media),
        },
      };
      const gzipBuffer = setCached(cacheKey, payload, 20 * 60 * 1000, 12 * 60 * 60 * 1000, true);
      return { payload, gzipBuffer };
    });
  }

  app.get('/api/anilist/sections', async (req: Request, res: Response) => {
    const cacheKey = 'anilist:sections:v1';
    const swrHit = getCachedEntryWithSwr<Record<string, unknown>>(cacheKey);
    if (swrHit) {
      if (swrHit.isStale && !swrRevalidating.has(cacheKey)) {
        swrRevalidating.add(cacheKey);
        void buildAndCacheAniListSections().finally(() => swrRevalidating.delete(cacheKey));
      }
      sendJsonMaybeGzip(req, res, swrHit.data, swrHit.gzipBuffer);
      return;
    }

    try {
      const { payload, gzipBuffer } = await buildAndCacheAniListSections();
      sendJsonMaybeGzip(req, res, payload, gzipBuffer);
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Failed to fetch AniList sections',
      });
    }
  });

  app.get('/api/anilist/discover', async (req: Request, res: Response) => {
    const page = Math.max(1, Math.min(20, Number(req.query.page) || 1));
    const perPage = Math.max(8, Math.min(30, Number(req.query.perPage) || 20));
    const genre = String(req.query.genre || '').trim();
    const format = String(req.query.format || '').trim().toUpperCase();
    const year = Number(req.query.year) || 0;
    const status = String(req.query.status || '').trim().toUpperCase();
    const sort = String(req.query.sort || 'POPULARITY_DESC').trim().toUpperCase();

    const allowedFormats = ['TV', 'MOVIE', 'OVA', 'ONA', 'SPECIAL'];
    const allowedStatuses = ['RELEASING', 'FINISHED', 'NOT_YET_RELEASED'];
    const allowedSorts = ['POPULARITY_DESC', 'TRENDING_DESC', 'SCORE_DESC', 'START_DATE_DESC'];

    const variables: Record<string, unknown> = {
      page,
      perPage,
      sort: allowedSorts.includes(sort) ? [sort] : ['POPULARITY_DESC'],
    };
    if (genre) variables.genre = genre;
    if (allowedFormats.includes(format)) variables.format = format;
    if (year >= 1960 && year <= 2030) variables.seasonYear = year;
    if (allowedStatuses.includes(status)) variables.status = status;

    const queryStr = `
      query DiscoverAnime($page: Int, $perPage: Int, $genre: String, $format: MediaFormat, $seasonYear: Int, $status: MediaStatus, $sort: [MediaSort]) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { total currentPage lastPage hasNextPage }
          media(type: ANIME, isAdult: false, genre: $genre, format: $format, seasonYear: $seasonYear, status: $status, sort: $sort) {
            ${ANILIST_MEDIA_FIELDS}
          }
        }
      }
    `;

    try {
      const cacheKey = `anilist:discover:${JSON.stringify(variables)}`;
      const data = await queryAniList<{
        Page?: {
          pageInfo?: { total: number; currentPage: number; lastPage: number; hasNextPage: boolean };
          media?: AniListRawMedia[];
        };
      }>(queryStr, variables, cacheKey);

      const seen = new Set<number>();
      const results = (data.Page?.media || [])
        .filter((m) => {
          if (!m?.id || seen.has(m.id)) return false;
          seen.add(m.id);
          return true;
        })
        .map(normalizeAniListMedia);

      res.json({
        results,
        pageInfo: data.Page?.pageInfo || { total: results.length, currentPage: page, lastPage: page, hasNextPage: false },
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'AniList discover failed',
      });
    }
  });

  const ANILIST_GENRES = [
    'Action',
    'Adventure',
    'Comedy',
    'Drama',
    'Fantasy',
    'Horror',
    'Mahou Shoujo',
    'Mecha',
    'Music',
    'Mystery',
    'Psychological',
    'Romance',
    'Sci-Fi',
    'Slice of Life',
    'Sports',
    'Supernatural',
    'Thriller',
  ];

  const ARABIC_ANIME_ALIASES: Record<string, string> = {
    'هجوم العمالقة': 'Attack on Titan',
    'ون بيس': 'One Piece',
    'ناروتو': 'Naruto',
    'ناروتو شيبودن': 'Naruto Shippuden',
    'قاتل الشياطين': 'Demon Slayer',
    'جوجوتسو كايسن': 'Jujutsu Kaisen',
    'سولو ليفيلينج': 'Solo Leveling',
    'دراجون بول': 'Dragon Ball',
    'دراغون بول': 'Dragon Ball',
    'بليتش': 'Bleach',
    'هنتر': 'Hunter x Hunter',
    'القناص': 'Hunter x Hunter',
    'مذكرة الموت': 'Death Note',
    'المحقق كونان': 'Detective Conan',
    'كونان': 'Detective Conan',
    'بوكو نو هيرو': 'My Hero Academia',
    'أكاديمية بطلي': 'My Hero Academia',
    'رجل المنشار': 'Chainsaw Man',
    'توكيو غول': 'Tokyo Ghoul',
    'طوكيو غول': 'Tokyo Ghoul',
    'بلاك كلوفر': 'Black Clover',
    'البرسيم الأسود': 'Black Clover',
    'سورد ارت اونلاين': 'Sword Art Online',
    'ون بنش مان': 'One Punch Man',
    'رجل اللكمة الواحدة': 'One Punch Man',
    'سباي اكس فاميلي': 'Spy x Family',
    'فريرين': 'Frieren',
    'بلو لوك': 'Blue Lock',
    'القفل الأزرق': 'Blue Lock',
    'فينلاند ساغا': 'Vinland Saga',
    'ملحمة فينلاند': 'Vinland Saga',
    'هايكيو': 'Haikyuu',
    'فجر يونا': 'Yona of the Dawn',
    'الخيميائي المعدني': 'Fullmetal Alchemist',
    'فل ميتال الكمست': 'Fullmetal Alchemist',
    'كايجو 8': 'Kaiju No. 8',
    'دان دا دان': 'Dandadan',
  };

  function normalizeAnimeSearchQuery(rawQuery: string): string {
    const trimmed = String(rawQuery || '').trim();
    if (!trimmed) return '';
    const lower = trimmed.toLowerCase();
    for (const [ar, mapped] of Object.entries(ARABIC_ANIME_ALIASES)) {
      if (lower === ar || lower.includes(ar)) {
        return mapped;
      }
    }
    return trimmed;
  }

  app.get('/api/anilist/browse', async (req: Request, res: Response) => {
    const rawQ = String(req.query.q || '').trim();
    const q = normalizeAnimeSearchQuery(rawQ);
    const page = Math.max(1, Math.min(200, Number(req.query.page) || 1));
    const perPage = Math.max(8, Math.min(30, Number(req.query.perPage) || 24));
    const genre = String(req.query.genre || '').trim();
    const format = String(req.query.format || '').trim().toUpperCase();
    const year = Number(req.query.year) || 0;
    const status = String(req.query.status || '').trim().toUpperCase();
    const sortParam = String(req.query.sort || '').trim().toUpperCase();

    const allowedFormats = ['TV', 'MOVIE', 'OVA', 'ONA', 'SPECIAL'];
    const allowedStatuses = ['RELEASING', 'FINISHED', 'NOT_YET_RELEASED', 'HIATUS', 'CANCELLED'];
    const allowedSorts = ['POPULARITY_DESC', 'TRENDING_DESC', 'SCORE_DESC', 'START_DATE_DESC', 'SEARCH_MATCH'];

    const resolvedSort = allowedSorts.includes(sortParam)
      ? [sortParam]
      : q
        ? ['SEARCH_MATCH', 'POPULARITY_DESC']
        : ['POPULARITY_DESC'];

    const variables: Record<string, unknown> = {
      page,
      perPage,
      sort: resolvedSort,
    };
    if (q) variables.search = q;
    if (genre) variables.genre = genre;
    if (allowedFormats.includes(format)) variables.format = format;
    if (year >= 1960 && year <= 2030) variables.seasonYear = year;
    if (allowedStatuses.includes(status)) variables.status = status;

    const queryStr = `
      query BrowseAnime($page: Int, $perPage: Int, $search: String, $genre: String, $format: MediaFormat, $seasonYear: Int, $status: MediaStatus, $sort: [MediaSort]) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { total perPage currentPage lastPage hasNextPage }
          media(type: ANIME, isAdult: false, search: $search, genre: $genre, format: $format, seasonYear: $seasonYear, status: $status, sort: $sort) {
            ${ANILIST_MEDIA_FIELDS}
          }
        }
      }
    `;

    try {
      const cacheKey = `anilist:browse:${JSON.stringify(variables)}`;
      const data = await queryAniList<{
        Page?: {
          pageInfo?: { total: number; perPage: number; currentPage: number; lastPage: number; hasNextPage: boolean };
          media?: AniListRawMedia[];
        };
      }>(queryStr, variables, cacheKey);

      const seen = new Set<number>();
      const results = (data.Page?.media || [])
        .filter((m) => {
          if (!m?.id || seen.has(m.id)) return false;
          seen.add(m.id);
          return true;
        })
        .map(normalizeAniListMedia);

      res.json({
        results,
        pageInfo: data.Page?.pageInfo || {
          total: results.length,
          perPage,
          currentPage: page,
          lastPage: page,
          hasNextPage: false,
        },
        genres: ANILIST_GENRES,
        mappedQuery: q !== rawQ ? q : undefined,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'AniList browse failed',
      });
    }
  });

  app.get('/api/anilist/search', async (req: Request, res: Response) => {
    const rawQ = String(req.query.q || '').trim();
    const q = normalizeAnimeSearchQuery(rawQ);
    const page = Math.max(1, Math.min(50, Number(req.query.page) || 1));
    const perPage = Math.max(8, Math.min(30, Number(req.query.perPage) || 24));
    if (!q) {
      res.json({ results: [], pageInfo: { total: 0, perPage, currentPage: 1, lastPage: 1, hasNextPage: false } });
      return;
    }

    const queryStr = `
      query SearchAnime($search: String, $page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          pageInfo { total perPage currentPage lastPage hasNextPage }
          media(type: ANIME, isAdult: false, search: $search, sort: [SEARCH_MATCH, POPULARITY_DESC]) {
            ${ANILIST_MEDIA_FIELDS}
          }
        }
      }
    `;

    try {
      const data = await queryAniList<{
        Page?: {
          pageInfo?: { total: number; perPage: number; currentPage: number; lastPage: number; hasNextPage: boolean };
          media?: AniListRawMedia[];
        };
      }>(
        queryStr,
        { search: q, page, perPage },
        `anilist:search:${page}:${perPage}:${q.toLowerCase()}`
      );
      const results = (data.Page?.media || []).map(normalizeAniListMedia);
      res.json({
        results,
        pageInfo: data.Page?.pageInfo || {
          total: results.length,
          perPage,
          currentPage: page,
          lastPage: page,
          hasNextPage: false,
        },
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'AniList search failed',
      });
    }
  });

  app.get('/api/anilist/details/:anilistId', async (req: Request, res: Response) => {
    const anilistId = Number(req.params.anilistId);
    if (!Number.isFinite(anilistId) || anilistId <= 0) {
      res.status(400).json({ error: 'Invalid AniList ID' });
      return;
    }

    const queryStr = `
      query AnimeDetails($id: Int) {
        Media(id: $id, type: ANIME, isAdult: false) {
          ${ANILIST_MEDIA_FIELDS}
          recommendations(perPage: 10, sort: RATING_DESC) {
            nodes {
              mediaRecommendation {
                ${ANILIST_MEDIA_FIELDS}
              }
            }
          }
        }
      }
    `;

    try {
      const data = await queryAniList<{ Media?: AniListRawMedia }>(
        queryStr,
        { id: anilistId },
        `anilist:details:${anilistId}`
      );
      if (!data.Media) {
        res.status(404).json({ error: 'Anime not found' });
        return;
      }
      const normalized = normalizeAniListMedia(data.Media);
      const similar = (data.Media.recommendations?.nodes || [])
        .map((n) => n.mediaRecommendation)
        .filter((m): m is AniListRawMedia => Boolean(m?.id))
        .map(normalizeAniListMedia);

      res.json({
        anime: normalized,
        similar,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'AniList details failed',
      });
    }
  });

  // 10. Automatic Multi-Genre, Multi-Country, Paginated Background Import Engine
  const IMPORT_STATE_FILE = '/tmp/cinemax-import-engine.json';
  const TMDB_ALL_GENRES = [28, 12, 16, 35, 80, 99, 18, 10751, 14, 36, 27, 10402, 9648, 10749, 878, 53, 10752, 37];
  const TMDB_REGIONAL_LANGS = ['ar', 'tr', 'ko', 'en', 'hi', 'ja', 'fr', 'es', 'zh', 'de'];
  const TMDB_GENRE_NAMES: Record<number, string> = {
    28: 'Action',
    12: 'Adventure',
    16: 'Animation',
    35: 'Comedy',
    80: 'Crime',
    99: 'Documentary',
    18: 'Drama',
    10751: 'Family',
    14: 'Fantasy',
    36: 'History',
    27: 'Horror',
    10402: 'Music',
    9648: 'Mystery',
    10749: 'Romance',
    878: 'Sci-Fi',
    53: 'Thriller',
    10752: 'War',
    37: 'Western',
    10759: 'Action & Adventure',
    10765: 'Sci-Fi & Fantasy',
  };
  const LANG_TO_COUNTRY: Record<string, string> = {
    ar: 'Egypt / Arab World',
    en: 'United States / UK',
    ja: 'Japan',
    ko: 'South Korea',
    hi: 'India',
    tr: 'Turkey',
    fr: 'France',
    es: 'Spain / Latin America',
    zh: 'China / Hong Kong',
    de: 'Germany',
  };
  const PRIMARY_ADMIN_EMAIL = 'tbmtradingqatar@gmail.com';

  let cachedFirebaseConfig: { apiKey: string; projectId: string; databaseId: string } | null = null;
  function getFirebaseConfig(): { apiKey: string; projectId: string; databaseId: string } {
    if (cachedFirebaseConfig) return cachedFirebaseConfig;
    try {
      const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
      if (fs.existsSync(cfgPath)) {
        const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as {
          apiKey?: string;
          projectId?: string;
          firestoreDatabaseId?: string;
        };
        cachedFirebaseConfig = {
          apiKey: String(parsed.apiKey || '').trim(),
          projectId: String(parsed.projectId || '').trim(),
          databaseId: String(parsed.firestoreDatabaseId || '(default)').trim() || '(default)',
        };
        return cachedFirebaseConfig;
      }
    } catch {
      // ignore read failure
    }
    return { apiKey: '', projectId: '', databaseId: '(default)' };
  }

  const secondaryAdminGrantCache = new Map<string, { allowed: boolean; expiresAt: number }>();

  async function verifyAdminDocExistsViaRest(uid: string, idToken: string): Promise<boolean> {
    const cached = secondaryAdminGrantCache.get(uid);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.allowed;
    }
    const { projectId, databaseId } = getFirebaseConfig();
    if (!projectId) return false;
    try {
      const adminDocUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/admins/${encodeURIComponent(uid)}`;
      const resp = await fetch(adminDocUrl, {
        headers: { Authorization: `Bearer ${idToken}` },
        signal: AbortSignal.timeout(6000),
      });
      const allowed = resp.ok;
      secondaryAdminGrantCache.set(uid, {
        allowed,
        expiresAt: Date.now() + (allowed ? 60_000 : 10_000),
      });
      return allowed;
    } catch {
      return false;
    }
  }

  async function verifyAdminBearerToken(
    req: Request
  ): Promise<
    | { ok: true; uid: string; email: string; idToken: string; adminSource: 'primary_email' | 'admins_doc' }
    | { ok: false; status: number; error: string }
  > {
    const authHeader = String(req.headers.authorization || '').trim();
    if (!authHeader.startsWith('Bearer ')) {
      return { ok: false, status: 401, error: 'Missing Authorization Bearer token' };
    }
    const idToken = authHeader.slice(7).trim();
    if (!idToken) {
      return { ok: false, status: 401, error: 'Empty ID token' };
    }
    const { apiKey } = getFirebaseConfig();
    if (!apiKey) {
      return { ok: false, status: 500, error: 'Firebase client configuration missing on server' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ idToken }),
          signal: controller.signal,
        }
      );
      if (!resp.ok) {
        return { ok: false, status: 401, error: 'Invalid or expired Firebase ID token' };
      }
      const json = (await resp.json()) as {
        users?: Array<{ localId?: string; email?: string; emailVerified?: boolean }>;
      };
      const account = json.users?.[0];
      if (!account?.localId || !account.email || !account.emailVerified) {
        return { ok: false, status: 403, error: 'Verified admin account required' };
      }
      if (account.email.toLowerCase() === PRIMARY_ADMIN_EMAIL) {
        return {
          ok: true,
          uid: account.localId,
          email: account.email,
          idToken,
          adminSource: 'primary_email',
        };
      }
      const isSecondaryAdmin = await verifyAdminDocExistsViaRest(account.localId, idToken);
      if (!isSecondaryAdmin) {
        return { ok: false, status: 403, error: 'Administrator privileges required' };
      }
      return {
        ok: true,
        uid: account.localId,
        email: account.email,
        idToken,
        adminSource: 'admins_doc',
      };
    } catch {
      return { ok: false, status: 502, error: 'Failed to verify admin token with Firebase Auth' };
    } finally {
      clearTimeout(timer);
    }
  }

  function makeServerRequestId(prefix = 'srv'): string {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  app.get('/api/admin/auth/status', async (req: Request, res: Response) => {
    const requestId = makeServerRequestId('auth');
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error, requestId });
      return;
    }
    const { projectId, databaseId } = getFirebaseConfig();
    let hasAdminDoc = auth.adminSource === 'admins_doc';
    let userRole = 'admin';
    try {
      if (projectId) {
        const [aResp, uResp] = await Promise.all([
          fetch(
            `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/admins/${encodeURIComponent(auth.uid)}`,
            { headers: { Authorization: `Bearer ${auth.idToken}` }, signal: AbortSignal.timeout(4000) }
          ),
          fetch(
            `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/users/${encodeURIComponent(auth.uid)}`,
            { headers: { Authorization: `Bearer ${auth.idToken}` }, signal: AbortSignal.timeout(4000) }
          ),
        ]);
        hasAdminDoc = aResp.ok;
        if (uResp.ok) {
          const uJson = (await uResp.json()) as { fields?: Record<string, { stringValue?: string }> };
          if (uJson.fields?.role?.stringValue) userRole = uJson.fields.role.stringValue;
        }
      }
    } catch {
      // non-fatal supplemental read
    }
    res.json({
      ok: true,
      uid: auth.uid,
      email: auth.email,
      emailVerified: true,
      adminSource: auth.adminSource,
      hasAdminDoc,
      userRole,
      projectId,
      databaseId,
      requestId,
    });
  });

  app.post('/api/admin/auth/invalidate', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error });
      return;
    }
    const uid = String((req.body as { uid?: string } | undefined)?.uid || '').trim();
    if (uid) {
      secondaryAdminGrantCache.delete(uid);
    } else {
      secondaryAdminGrantCache.clear();
    }
    res.json({ ok: true, cleared: uid || 'all' });
  });

  function toFirestoreRestValue(val: unknown): Record<string, unknown> {
    if (val === null || val === undefined) return { nullValue: null };
    if (typeof val === 'string') return { stringValue: val };
    if (typeof val === 'boolean') return { booleanValue: val };
    if (typeof val === 'number') {
      if (!Number.isFinite(val)) return { integerValue: '0' };
      return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
    }
    if (val instanceof Date) return { timestampValue: val.toISOString() };
    if (Array.isArray(val)) {
      return {
        arrayValue: {
          values: val.filter((x) => x !== undefined).map((x) => toFirestoreRestValue(x)),
        },
      };
    }
    if (typeof val === 'object') {
      const o = val as Record<string, unknown>;
      if (typeof o.seconds === 'number') {
        const ms = o.seconds * 1000 + Math.floor(Number(o.nanoseconds || 0) / 1e6);
        return { timestampValue: new Date(ms).toISOString() };
      }
      if (typeof o._seconds === 'number') {
        const ms = o._seconds * 1000 + Math.floor(Number(o._nanoseconds || 0) / 1e6);
        return { timestampValue: new Date(ms).toISOString() };
      }
      const fields: Record<string, Record<string, unknown>> = {};
      for (const [k, fv] of Object.entries(o)) {
        if (fv === undefined) continue;
        fields[k] = toFirestoreRestValue(fv);
      }
      return { mapValue: { fields } };
    }
    return { stringValue: String(val) };
  }

  app.post('/api/admin/content/validate', async (req: Request, res: Response) => {
    const requestId = makeServerRequestId('val');
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ ok: false, error: auth.error, requestId });
      return;
    }
    const body = (req.body || {}) as {
      kind?: 'movie' | 'series' | 'videoSource';
      mode?: 'create' | 'update';
      documentId?: string;
      payload?: Record<string, unknown>;
    };
    const kind = body.kind === 'series' ? 'series' : body.kind === 'videoSource' ? 'videoSource' : 'movie';
    const mode = body.mode === 'update' ? 'update' : 'create';
    const docId = String(body.documentId || '').trim();
    const rawPayload = body.payload && typeof body.payload === 'object' ? { ...body.payload } : {};
    // Normalize serverTimestamp placeholders if sent from client
    if (!('createdAt' in rawPayload)) rawPayload.createdAt = new Date().toISOString();
    if (!('updatedAt' in rawPayload)) rawPayload.updatedAt = new Date().toISOString();
    if (kind === 'videoSource' && !('lastCheckedAt' in rawPayload)) rawPayload.lastCheckedAt = new Date().toISOString();

    const validation = validatePayloadAgainstFirestoreRules(kind, mode, docId, rawPayload);
    const { projectId, databaseId } = getFirebaseConfig();
    res.status(validation.ok ? 200 : 400).json({
      ok: validation.ok,
      requestId,
      projectId,
      databaseId,
      validation,
    });
  });

  async function handleVerifiedContentRestCommit(
    req: Request,
    res: Response,
    forcePublish: boolean
  ): Promise<void> {
    const requestId = makeServerRequestId(forcePublish ? 'pub' : 'save');
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({
        ok: false,
        stage: 'admin_verification',
        errorCode: auth.status === 401 ? 'UNAUTHENTICATED' : 'ADMIN_FORBIDDEN',
        error: auth.error,
        requestId,
      });
      return;
    }
    const { projectId, databaseId } = getFirebaseConfig();
    if (!projectId) {
      res.status(500).json({ ok: false, stage: 'config', errorCode: 'MISSING_FIREBASE_CONFIG', error: 'Missing projectId', requestId });
      return;
    }

    const body = (req.body || {}) as {
      kind?: 'movie' | 'series';
      documentId?: string;
      payload?: Record<string, unknown>;
    };
    const kind = body.kind === 'series' ? 'series' : 'movie';
    const colName = kind === 'series' ? 'series' : 'movies';
    const documentId = String(body.documentId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
    if (!documentId) {
      res.status(400).json({ ok: false, stage: 'payload_validation', errorCode: 'MISSING_DOCUMENT_ID', error: 'documentId is required', requestId });
      return;
    }

    const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents`;
    const docResourceName = `projects/${projectId}/databases/${databaseId}/documents/${colName}/${documentId}`;
    let existingCreatedAtIso: string | null = null;
    let existingFirstPublishedAt: unknown = undefined;
    let existingIsDraft = false;
    let mode: 'create' | 'update' = 'create';

    try {
      const existingResp = await fetch(`${baseUrl}/${colName}/${encodeURIComponent(documentId)}`, {
        headers: { Authorization: `Bearer ${auth.idToken}` },
        signal: AbortSignal.timeout(6000),
      });
      if (existingResp.ok) {
        mode = 'update';
        const existingJson = (await existingResp.json()) as { fields?: Record<string, Record<string, unknown>> };
        const fields = existingJson.fields || {};
        existingCreatedAtIso = (fields.createdAt?.timestampValue as string | undefined) || null;
        if (fields.firstPublishedAt) {
          existingFirstPublishedAt = parseFirestoreRestValue(fields.firstPublishedAt);
        }
        existingIsDraft = Boolean(fields.isDraft?.booleanValue);
      }
    } catch {
      // proceed as create
    }

    const inputPayload = { ...(body.payload || {}) };
    delete inputPayload.id;
    delete inputPayload.createdAt;
    delete inputPayload.updatedAt;
    if (forcePublish) {
      inputPayload.isDraft = false;
    }

    const timestampFields: Record<string, unknown> = {
      createdAt: existingCreatedAtIso || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const setFirstPublishedViaTransform = !inputPayload.isDraft && !existingFirstPublishedAt && (mode === 'create' || existingIsDraft);
    if (existingFirstPublishedAt !== undefined) {
      inputPayload.firstPublishedAt = existingFirstPublishedAt;
    } else if (setFirstPublishedViaTransform) {
      timestampFields.firstPublishedAt = new Date().toISOString();
    }

    const validationPayload: Record<string, unknown> = {
      ...inputPayload,
      ...timestampFields,
    };
    const validation = validatePayloadAgainstFirestoreRules(kind, mode, documentId, validationPayload);
    if (!validation.ok) {
      res.status(400).json({
        ok: false,
        stage: 'payload_validation',
        errorCode: 'RULES_PREFLIGHT_REJECTED',
        documentPath: `${colName}/${documentId}`,
        mode,
        projectId,
        databaseId,
        requestId,
        validation,
        error: validation.summaryAr,
      });
      return;
    }

    const restFields: Record<string, Record<string, unknown>> = {};
    for (const [k, v] of Object.entries(inputPayload)) {
      if (v === undefined) continue;
      if (k === 'firstPublishedAt' && setFirstPublishedViaTransform) continue;
      restFields[k] = toFirestoreRestValue(v);
    }
    if (existingCreatedAtIso) {
      restFields.createdAt = { timestampValue: existingCreatedAtIso };
    }

    const fieldTransforms: Array<{ fieldPath: string; setToServerValue: 'REQUEST_TIME' }> = [
      { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
    ];
    if (!existingCreatedAtIso) {
      fieldTransforms.push({ fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' });
    }
    if (setFirstPublishedViaTransform) {
      fieldTransforms.push({ fieldPath: 'firstPublishedAt', setToServerValue: 'REQUEST_TIME' });
    }

    const commitBody = {
      writes: [
        {
          update: {
            name: docResourceName,
            fields: restFields,
          },
          updateTransforms: fieldTransforms,
        },
      ],
    };

    try {
      const commitResp = await fetch(`${baseUrl}:commit`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${auth.idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(commitBody),
        signal: AbortSignal.timeout(9000),
      });
      const commitJson = (await commitResp.json().catch(() => ({}))) as {
        error?: { code?: number; message?: string; status?: string };
      };
      if (!commitResp.ok) {
        res.status(commitResp.status).json({
          ok: false,
          stage: 'firestore_write',
          errorCode: commitJson.error?.status || `HTTP_${commitResp.status}`,
          documentPath: `${colName}/${documentId}`,
          mode,
          projectId,
          databaseId,
          requestId,
          adminSource: auth.adminSource,
          error: commitJson.error?.message || `Firestore commit failed (${commitResp.status})`,
        });
        return;
      }

      invalidateAdminCatalogServerCaches();
      res.json({
        ok: true,
        id: documentId,
        collection: colName,
        documentPath: `${colName}/${documentId}`,
        mode,
        projectId,
        databaseId,
        adminSource: auth.adminSource,
        requestId,
      });
    } catch (err) {
      res.status(502).json({
        ok: false,
        stage: 'firestore_write',
        errorCode: 'FIRESTORE_REST_ERROR',
        documentPath: `${colName}/${documentId}`,
        mode,
        projectId,
        databaseId,
        requestId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  app.post('/api/admin/content/save', (req: Request, res: Response) => {
    void handleVerifiedContentRestCommit(req, res, false);
  });

  app.post('/api/admin/content/publish', (req: Request, res: Response) => {
    void handleVerifiedContentRestCommit(req, res, true);
  });

  // Server-Side Scaled Admin Catalog Search Index + Query Cache
  interface ServerCatalogIndexSnapshot {
    fetchedAt: number;
    items: AdminSearchLightItem[];
  }
  interface ServerSearchCacheEntry {
    expiresAt: number;
    records: AdminSearchLightItem[];
  }
  const SERVER_CATALOG_INDEX_TTL_MS = 90_000;
  const SERVER_SEARCH_RESULT_TTL_MS = 30_000;
  let serverCatalogIndexCache: ServerCatalogIndexSnapshot | null = null;
  const serverSearchResultCache = new Map<string, ServerSearchCacheEntry>();

  function invalidateAdminCatalogServerCaches(): void {
    serverCatalogIndexCache = null;
    serverSearchResultCache.clear();
  }

  function parseFirestoreRestValue(v: Record<string, unknown> | undefined): unknown {
    if (!v || typeof v !== 'object') return undefined;
    if ('stringValue' in v) return String(v.stringValue ?? '');
    if ('integerValue' in v) return Number(v.integerValue);
    if ('doubleValue' in v) return Number(v.doubleValue);
    if ('booleanValue' in v) return Boolean(v.booleanValue);
    if ('timestampValue' in v) return String(v.timestampValue ?? '');
    if ('nullValue' in v) return null;
    if ('arrayValue' in v) {
      const av = v.arrayValue as { values?: Array<Record<string, unknown>> } | undefined;
      return (av?.values || []).map((item) => parseFirestoreRestValue(item));
    }
    if ('mapValue' in v) {
      const mv = v.mapValue as { fields?: Record<string, Record<string, unknown>> } | undefined;
      const out: Record<string, unknown> = {};
      for (const [k, fv] of Object.entries(mv?.fields || {})) {
        out[k] = parseFirestoreRestValue(fv);
      }
      return out;
    }
    return undefined;
  }

  function firestoreRestDocToLightItem(
    kind: AdminCatalogKind,
    fsDoc: { name?: string; fields?: Record<string, Record<string, unknown>> }
  ): AdminSearchLightItem | null {
    const rawName = String(fsDoc.name || '').trim();
    const docId = rawName.split('/').pop() || '';
    if (!docId) return null;
    const raw: Record<string, unknown> = { id: docId };
    for (const [k, fv] of Object.entries(fsDoc.fields || {})) {
      raw[k] = parseFirestoreRestValue(fv);
    }
    if (typeof raw.createdAt === 'string' && raw.createdAt) {
      const ts = Date.parse(raw.createdAt);
      if (Number.isFinite(ts)) raw.createdAtMs = ts;
    }
    if (kind === 'actor') {
      const actorTitle = String(raw.nameAr || raw.name || docId);
      const actorEn = String(raw.name || raw.nameAr || docId);
      return extractLightCatalogRecord(
        'actor',
        {
          id: docId,
          titleAr: actorTitle,
          titleEn: actorEn,
          posterPath: raw.profilePath,
          category: raw.knownForDepartment || 'Actor Profile',
        },
        'local'
      );
    }
    return extractLightCatalogRecord(kind, raw, 'local');
  }

  const LIGHT_CATALOG_FIELD_MASK: Record<string, string[]> = {
    movies: [
      'tmdbId', 'imdbId', 'traktId', 'titleAr', 'titleEn', 'alternateNames',
      'posterPath', 'backdropPath', 'releaseYear', 'status', 'popularity',
      'originRegion', 'countries', 'genres', 'isFeatured', 'manualOverride', 'createdAt',
    ],
    series: [
      'tmdbId', 'imdbId', 'traktId', 'titleAr', 'titleEn', 'alternateNames',
      'posterPath', 'backdropPath', 'releaseYear', 'status', 'popularity',
      'seasonsCount', 'episodesCount', 'originRegion', 'countries', 'genres',
      'isFeatured', 'manualOverride', 'createdAt',
    ],
    anime: [
      'anilistId', 'malId', 'tmdbId', 'imdbId', 'titleAr', 'titleEn', 'titleRomaji',
      'posterPath', 'backdropPath', 'releaseYear', 'status', 'popularity',
      'seasonsCount', 'episodesCount', 'genres', 'isFeatured', 'manualOverride', 'createdAt',
    ],
    liveChannels: [
      'canonicalId', 'nameAr', 'nameEn', 'logoUrl', 'backdropUrl', 'category',
      'country', 'countryNameAr', 'countryNameEn', 'isFeatured', 'manualOverride', 'createdAt',
    ],
    actors: ['name', 'nameAr', 'profilePath', 'knownForDepartment', 'createdAt'],
  };

  async function fetchProjectedCollectionPages(
    idToken: string,
    collectionId: string,
    kind: AdminCatalogKind,
    maxPages = 20
  ): Promise<AdminSearchLightItem[]> {
    const { projectId, databaseId } = getFirebaseConfig();
    if (!projectId) return [];
    const maskParams = (LIGHT_CATALOG_FIELD_MASK[collectionId] || [])
      .map((f) => `mask.fieldPaths=${encodeURIComponent(f)}`)
      .join('&');
    const baseUrl = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents/${encodeURIComponent(collectionId)}`;
    const collected: AdminSearchLightItem[] = [];
    let pageToken = '';
    for (let page = 0; page < maxPages; page++) {
      const url = `${baseUrl}?pageSize=300${maskParams ? `&${maskParams}` : ''}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
      const resp = await fetch(url, {
        headers: { Authorization: `Bearer ${idToken}` },
        signal: AbortSignal.timeout(9000),
      });
      if (!resp.ok) break;
      const json = (await resp.json()) as {
        documents?: Array<{ name?: string; fields?: Record<string, Record<string, unknown>> }>;
        nextPageToken?: string;
      };
      for (const d of json.documents || []) {
        const light = firestoreRestDocToLightItem(kind, d);
        if (light) collected.push(light);
      }
      if (!json.nextPageToken) break;
      pageToken = json.nextPageToken;
    }
    return collected;
  }

  async function runFirestoreStructuredQuery(
    idToken: string,
    collectionId: string,
    kind: AdminCatalogKind,
    structuredQuery: Record<string, unknown>
  ): Promise<AdminSearchLightItem[]> {
    const { projectId, databaseId } = getFirebaseConfig();
    if (!projectId) return [];
    const fields = (LIGHT_CATALOG_FIELD_MASK[collectionId] || []).map((fieldPath) => ({ fieldPath }));
    const queryBody = {
      structuredQuery: {
        from: [{ collectionId }],
        ...(fields.length > 0 ? { select: { fields } } : {}),
        ...structuredQuery,
      },
    };
    try {
      const resp = await fetch(
        `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/${encodeURIComponent(databaseId)}/documents:runQuery`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${idToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(queryBody),
          signal: AbortSignal.timeout(6000),
        }
      );
      if (!resp.ok) return [];
      const rows = (await resp.json()) as Array<{
        document?: { name?: string; fields?: Record<string, Record<string, unknown>> };
      }>;
      const out: AdminSearchLightItem[] = [];
      for (const row of rows) {
        if (!row.document) continue;
        const light = firestoreRestDocToLightItem(kind, row.document);
        if (light) out.push(light);
      }
      return out;
    } catch {
      return [];
    }
  }

  async function queryFirestoreIndexedExactAndPrefix(
    idToken: string,
    rawQuery: string,
    kindFilter: string
  ): Promise<AdminSearchLightItem[]> {
    const q = rawQuery.trim();
    if (q.length < 2) return [];
    const tasks: Array<Promise<AdminSearchLightItem[]>> = [];
    const wantMovies = kindFilter === 'all' || kindFilter === 'movie';
    const wantSeries = kindFilter === 'all' || kindFilter === 'series';
    const wantAnime = kindFilter === 'all' || kindFilter === 'anime';

    if (/^\d{2,9}$/.test(q)) {
      const numVal = Number(q);
      if (wantMovies) {
        tasks.push(
          runFirestoreStructuredQuery(idToken, 'movies', 'movie', {
            where: { fieldFilter: { field: { fieldPath: 'tmdbId' }, op: 'EQUAL', value: { integerValue: String(numVal) } } },
            limit: 10,
          })
        );
      }
      if (wantSeries) {
        tasks.push(
          runFirestoreStructuredQuery(idToken, 'series', 'series', {
            where: { fieldFilter: { field: { fieldPath: 'tmdbId' }, op: 'EQUAL', value: { integerValue: String(numVal) } } },
            limit: 10,
          })
        );
      }
      if (wantAnime) {
        tasks.push(
          runFirestoreStructuredQuery(idToken, 'anime', 'anime', {
            where: { fieldFilter: { field: { fieldPath: 'anilistId' }, op: 'EQUAL', value: { integerValue: String(numVal) } } },
            limit: 10,
          })
        );
      }
    } else if (/^tt\d{5,}$/i.test(q)) {
      const imdbVal = q.toLowerCase();
      if (wantMovies) {
        tasks.push(
          runFirestoreStructuredQuery(idToken, 'movies', 'movie', {
            where: { fieldFilter: { field: { fieldPath: 'imdbId' }, op: 'EQUAL', value: { stringValue: imdbVal } } },
            limit: 10,
          })
        );
      }
      if (wantSeries) {
        tasks.push(
          runFirestoreStructuredQuery(idToken, 'series', 'series', {
            where: { fieldFilter: { field: { fieldPath: 'imdbId' }, op: 'EQUAL', value: { stringValue: imdbVal } } },
            limit: 10,
          })
        );
      }
    } else {
      const upperBound = `${q}\uf8ff`;
      for (const [col, k] of [
        ...(wantMovies ? ([['movies', 'movie']] as const) : []),
        ...(wantSeries ? ([['series', 'series']] as const) : []),
      ]) {
        tasks.push(
          runFirestoreStructuredQuery(idToken, col, k, {
            where: {
              compositeFilter: {
                op: 'AND',
                filters: [
                  { fieldFilter: { field: { fieldPath: 'titleEn' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: q } } },
                  { fieldFilter: { field: { fieldPath: 'titleEn' }, op: 'LESS_THAN_OR_EQUAL', value: { stringValue: upperBound } } },
                ],
              },
            },
            orderBy: [{ field: { fieldPath: 'titleEn' }, direction: 'ASCENDING' }],
            limit: 20,
          }),
          runFirestoreStructuredQuery(idToken, col, k, {
            where: {
              compositeFilter: {
                op: 'AND',
                filters: [
                  { fieldFilter: { field: { fieldPath: 'titleAr' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: q } } },
                  { fieldFilter: { field: { fieldPath: 'titleAr' }, op: 'LESS_THAN_OR_EQUAL', value: { stringValue: upperBound } } },
                ],
              },
            },
            orderBy: [{ field: { fieldPath: 'titleAr' }, direction: 'ASCENDING' }],
            limit: 20,
          }),
          runFirestoreStructuredQuery(idToken, col, k, {
            where: { fieldFilter: { field: { fieldPath: 'alternateNames' }, op: 'ARRAY_CONTAINS', value: { stringValue: q } } },
            limit: 15,
          })
        );
      }
    }

    const settled = await Promise.allSettled(tasks);
    const out: AdminSearchLightItem[] = [];
    for (const r of settled) {
      if (r.status === 'fulfilled') out.push(...r.value);
    }
    return out;
  }

  async function hydrateServerLightweightCatalogIndex(
    idToken: string,
    forceRefresh = false
  ): Promise<ServerCatalogIndexSnapshot> {
    if (
      !forceRefresh &&
      serverCatalogIndexCache &&
      Date.now() - serverCatalogIndexCache.fetchedAt < SERVER_CATALOG_INDEX_TTL_MS
    ) {
      return serverCatalogIndexCache;
    }

    return runDeduplicated(`admin:light_index:${forceRefresh ? 'force' : 'warm'}`, async () => {
      const [mItems, sItems, aItems, lItems, actItems] = await Promise.all([
        fetchProjectedCollectionPages(idToken, 'movies', 'movie'),
        fetchProjectedCollectionPages(idToken, 'series', 'series'),
        fetchProjectedCollectionPages(idToken, 'anime', 'anime'),
        fetchProjectedCollectionPages(idToken, 'liveChannels', 'live'),
        fetchProjectedCollectionPages(idToken, 'actors', 'actor', 6),
      ]);
      const snapshot: ServerCatalogIndexSnapshot = {
        fetchedAt: Date.now(),
        items: [...mItems, ...sItems, ...aItems, ...lItems, ...actItems],
      };
      serverCatalogIndexCache = snapshot;
      return snapshot;
    });
  }

  function collectCachedUiExternalLightItems(): AdminSearchLightItem[] {
    const out: AdminSearchLightItem[] = [];
    const seen = new Set<string>();
    for (const [cacheKey, entry] of apiCache.entries()) {
      if (cacheKey.startsWith('discover:overview:')) {
        const sections = (entry.data as { sections?: Record<string, unknown[]> } | undefined)?.sections;
        if (!sections) continue;
        for (const [secKey, arr] of Object.entries(sections)) {
          if (!Array.isArray(arr)) continue;
          for (const raw of arr as Array<Record<string, unknown>>) {
            const tmdbId = Number(raw?.tmdbId || 0);
            if (!tmdbId) continue;
            const kind: AdminCatalogKind = raw.mediaType === 'tv' ? 'series' : 'movie';
            const dedupeKey = `${kind}_${tmdbId}`;
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);
            const canonicalId = `${kind === 'series' ? 'tmdb_series_' : 'tmdb_movie_'}${tmdbId}`;
            out.push(
              extractLightCatalogRecord(
                kind,
                { ...raw, id: canonicalId },
                'ui_external',
                `UI (${secKey})`
              )
            );
          }
        }
      } else if (cacheKey === 'anilist:sections:v1') {
        const sections = (entry.data as { sections?: Record<string, unknown[]> } | undefined)?.sections;
        if (!sections) continue;
        for (const [secKey, arr] of Object.entries(sections)) {
          if (!Array.isArray(arr)) continue;
          for (const raw of arr as Array<Record<string, unknown>>) {
            const aniId = Number(raw?.anilistId || 0);
            if (!aniId) continue;
            const dedupeKey = `anime_${aniId}`;
            if (seen.has(dedupeKey)) continue;
            seen.add(dedupeKey);
            out.push(
              extractLightCatalogRecord(
                'anime',
                { ...raw, id: String(raw.id || `anilist_${aniId}`) },
                'ui_external',
                `UI (${secKey})`
              )
            );
          }
        }
      }
    }
    return out;
  }

  app.get('/api/admin/catalog/search', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const q = String(req.query.q || '').trim();
    const kindRaw = String(req.query.kind || 'all').trim();
    const kindFilter = (
      ['all', 'movie', 'series', 'anime', 'live', 'external'].includes(kindRaw) ? kindRaw : 'all'
    ) as 'all' | 'movie' | 'series' | 'anime' | 'live' | 'external';
    const limit = Math.max(1, Math.min(50, Number(req.query.limit) || 36));
    const cursor = Math.max(0, Number(req.query.cursor) || 0);
    const includeRemote = String(req.query.includeRemote || '1') !== '0';
    const forceRefresh = String(req.query.refresh || '0') === '1';

    if (forceRefresh) {
      invalidateAdminCatalogServerCaches();
    }

    const normQ = normalizeSearchText(q);
    const searchCacheKey = `${kindFilter}:${normQ}:${includeRemote ? '1' : '0'}`;
    const cachedHit = !forceRefresh ? serverSearchResultCache.get(searchCacheKey) : undefined;
    if (cachedHit && Date.now() < cachedHit.expiresAt) {
      const sliced = runScaledCatalogSearch({
        records: cachedHit.records,
        query: q,
        kindFilter,
        limit,
        cursor,
      });
      res.json({ ...sliced, cacheHit: true });
      return;
    }

    try {
      const [indexSnap, indexedDirectHits, remoteResults] = await Promise.all([
        hydrateServerLightweightCatalogIndex(auth.idToken, forceRefresh),
        normQ.length >= 2 ? queryFirestoreIndexedExactAndPrefix(auth.idToken, q, kindFilter) : Promise.resolve([]),
        includeRemote && normQ.length >= 2 && kindFilter !== 'live'
          ? (async (): Promise<AdminSearchLightItem[]> => {
              const out: AdminSearchLightItem[] = [];
              const [tmdbRes, aniRes] = await Promise.allSettled([
                kindFilter === 'anime'
                  ? Promise.resolve({ results: [] as Array<Record<string, unknown>> })
                  : tmdbFetch<{ results?: Array<Record<string, unknown>> }>('/search/multi', {
                      query: q,
                      language: 'ar-SA',
                      include_adult: 'false',
                    }),
                kindFilter === 'movie' || kindFilter === 'series'
                  ? Promise.resolve({ results: [] as AniListRawMedia[] })
                  : queryAniList<{ Page?: { media?: AniListRawMedia[] } }>(
                      `query SearchAdmin($search: String, $perPage: Int) { Page(page: 1, perPage: $perPage) { media(type: ANIME, isAdult: false, search: $search, sort: [SEARCH_MATCH, POPULARITY_DESC]) { ${ANILIST_MEDIA_FIELDS} } } }`,
                      { search: normalizeAnimeSearchQuery(q), perPage: 8 },
                      `anilist:adminsearch:${normQ}`
                    ).then((d) => ({ results: d.Page?.media || [] })),
              ]);

              if (tmdbRes.status === 'fulfilled') {
                for (const item of (tmdbRes.value.results || []).slice(0, 14)) {
                  if (item.media_type !== 'movie' && item.media_type !== 'tv') continue;
                  const tmdbId = Number(item.id || 0);
                  if (!tmdbId) continue;
                  const k: AdminCatalogKind = item.media_type === 'tv' ? 'series' : 'movie';
                  const rawDate = String(item.release_date || item.first_air_date || '');
                  out.push(
                    extractLightCatalogRecord(
                      k,
                      {
                        id: `${k === 'series' ? 'tmdb_series_' : 'tmdb_movie_'}${tmdbId}`,
                        tmdbId,
                        titleAr: String(item.title || item.name || `TMDB #${tmdbId}`),
                        titleEn: String(item.original_title || item.original_name || item.title || item.name || `TMDB #${tmdbId}`),
                        posterPath: item.poster_path ? `https://image.tmdb.org/t/p/w342${item.poster_path}` : '',
                        backdropPath: item.backdrop_path ? `https://image.tmdb.org/t/p/w780${item.backdrop_path}` : '',
                        releaseYear: rawDate ? Number(rawDate.slice(0, 4)) : 2024,
                        popularity: Number(item.popularity || 0),
                      },
                      'remote_external',
                      'TMDB Search'
                    )
                  );
                }
              }

              if (aniRes.status === 'fulfilled') {
                for (const raw of aniRes.value.results || []) {
                  const norm = normalizeAniListMedia(raw);
                  if (!norm.anilistId) continue;
                  out.push(
                    extractLightCatalogRecord(
                      'anime',
                      norm as unknown as Record<string, unknown>,
                      'remote_external',
                      'AniList Search'
                    )
                  );
                }
              }
              return out;
            })()
          : Promise.resolve([] as AdminSearchLightItem[]),
      ]);

      const localById = new Map<string, AdminSearchLightItem>();
      const localMovieTmdb = new Set<number>();
      const localSeriesTmdb = new Set<number>();
      const localAnimeIds = new Set<number>();

      const registerLocal = (item: AdminSearchLightItem) => {
        const key = `${item.kind}:${item.id}`;
        localById.set(key, item);
        if (item.kind === 'movie' && item.tmdbId) localMovieTmdb.add(item.tmdbId);
        if (item.kind === 'series' && item.tmdbId) localSeriesTmdb.add(item.tmdbId);
        if (item.kind === 'anime' && item.anilistId) localAnimeIds.add(item.anilistId);
      };

      for (const item of indexSnap.items) registerLocal(item);
      for (const item of indexedDirectHits) registerLocal(item);

      // Merge Live TV server engine channels lightweight
      if (kindFilter === 'all' || kindFilter === 'live') {
        for (const ch of liveTvEngine.channels) {
          const chKey = `live:${ch.id}`;
          if (localById.has(chKey)) continue;
          registerLocal(
            extractLightCatalogRecord(
              'live',
              {
                id: ch.id,
                nameAr: ch.nameAr,
                nameEn: ch.nameEn,
                logoUrl: ch.logoUrl,
                backdropUrl: ch.backdropUrl,
                category: ch.category,
                country: ch.countryNameAr || ch.country,
                isFeatured: ch.isFeatured,
              },
              'local'
            )
          );
        }
      }

      const combined: AdminSearchLightItem[] = Array.from(localById.values());
      const uiSeen = new Set<string>();

      if (normQ.length >= 2 || kindFilter === 'external') {
        for (const uiItem of collectCachedUiExternalLightItems()) {
          if (uiItem.kind === 'movie' && uiItem.tmdbId && localMovieTmdb.has(uiItem.tmdbId)) continue;
          if (uiItem.kind === 'series' && uiItem.tmdbId && localSeriesTmdb.has(uiItem.tmdbId)) continue;
          if (uiItem.kind === 'anime' && uiItem.anilistId && localAnimeIds.has(uiItem.anilistId)) continue;
          const uKey = `${uiItem.kind}:${uiItem.tmdbId || uiItem.anilistId || uiItem.id}`;
          uiSeen.add(uKey);
          combined.push(uiItem);
        }

        for (const rItem of remoteResults) {
          if (rItem.kind === 'movie' && rItem.tmdbId && localMovieTmdb.has(rItem.tmdbId)) continue;
          if (rItem.kind === 'series' && rItem.tmdbId && localSeriesTmdb.has(rItem.tmdbId)) continue;
          if (rItem.kind === 'anime' && rItem.anilistId && localAnimeIds.has(rItem.anilistId)) continue;
          const rKey = `${rItem.kind}:${rItem.tmdbId || rItem.anilistId || rItem.id}`;
          if (uiSeen.has(rKey)) continue;
          combined.push(rItem);
        }
      }

      const fullMatch = runScaledCatalogSearch({
        records: combined,
        query: q,
        kindFilter,
        limit: Math.max(limit, 500),
        cursor: 0,
      });

      if (serverSearchResultCache.size > 150) {
        const oldest = serverSearchResultCache.keys().next().value;
        if (oldest) serverSearchResultCache.delete(oldest);
      }
      serverSearchResultCache.set(searchCacheKey, {
        expiresAt: Date.now() + SERVER_SEARCH_RESULT_TTL_MS,
        records: combined,
      });

      const pageSlice = fullMatch.items.slice(cursor, cursor + limit);
      const nextCursor = cursor + pageSlice.length < fullMatch.totalMatched ? cursor + pageSlice.length : null;

      res.json({
        items: pageSlice,
        totalMatched: fullMatch.totalMatched,
        limit,
        cursor,
        nextCursor,
        hasMore: nextCursor !== null,
        countsBySection: fullMatch.countsBySection,
        durationMs: fullMatch.durationMs,
        indexedLocalTotal: localById.size,
        cacheHit: false,
      });
    } catch (err) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Admin catalog search failed',
      });
    }
  });

  app.post('/api/admin/catalog/invalidate', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    invalidateAdminCatalogServerCaches();
    res.json({ ok: true, invalidatedAt: Date.now() });
  });

  interface BucketStateRecord {
    id: string;
    labelAr: string;
    labelEn: string;
    mediaType: 'movie' | 'series' | 'anime';
    lastPage: number;
    totalPagesProcessed: number;
    importedCount: number;
    skippedDuplicates: number;
    failedCount: number;
    lastRunAt?: string;
    status: 'idle' | 'running' | 'rate_limited' | 'error';
    lastError?: string;
    genreIndex?: number;
    regionIndex?: number;
  }

  interface StagedImportRecord {
    queueKey: string;
    kind: 'movie' | 'series' | 'anime';
    bucket: string;
    tmdbId?: number;
    anilistId?: number;
    malId?: number;
    imdbId?: string;
    traktId?: number;
    titleAr: string;
    titleEn: string;
    titleRomaji?: string;
    titleNative?: string;
    overviewAr?: string;
    overviewEn?: string;
    posterPath?: string;
    backdropPath?: string;
    releaseDate?: string;
    releaseYear: number;
    runtime?: number;
    voteAverage?: number;
    popularity?: number;
    originalLanguage?: string;
    productionCountries?: string;
    countries?: string[];
    originRegion?: string;
    genres?: string[];
    studios?: string[];
    season?: string;
    format?: string;
    airingStatus?: string;
    seasonsCount?: number;
    episodesCount?: number;
    trailerKey?: string;
  }

  interface PersistedImportEngineState {
    autoImportEnabled: boolean;
    paused: boolean;
    intervalMinutes: number;
    batchSize: number;
    totalStaged: number;
    totalAcknowledged: number;
    totalSkipped: number;
    totalFailed: number;
    lastRunAt?: string;
    nextScheduledAt?: string;
    activeBucket?: string;
    lastError?: string;
    bucketCursor: number;
    cooldownUntilMs: number;
    buckets: Record<string, BucketStateRecord>;
    queue: StagedImportRecord[];
    acknowledgedKeys: string[];
  }

  const ARAB_IMPORT_COUNTRIES = ['EG', 'SA', 'AE', 'QA', 'MA', 'LB', 'KW', 'JO', 'TN'];

  function createDefaultBuckets(): Record<string, BucketStateRecord> {
    return {
      movies_genres: {
        id: 'movies_genres',
        labelAr: 'أفلام جميع التصنيفات (TMDB)',
        labelEn: 'Movies All Genres (TMDB)',
        mediaType: 'movie',
        lastPage: 0,
        totalPagesProcessed: 0,
        importedCount: 0,
        skippedDuplicates: 0,
        failedCount: 0,
        status: 'idle',
        genreIndex: 0,
      },
      movies_arab_countries: {
        id: 'movies_arab_countries',
        labelAr: 'أفلام مصرية وخليجية وعربية',
        labelEn: 'Egyptian, Gulf & Arab Movies',
        mediaType: 'movie',
        lastPage: 0,
        totalPagesProcessed: 0,
        importedCount: 0,
        skippedDuplicates: 0,
        failedCount: 0,
        status: 'idle',
        regionIndex: 0,
      },
      movies_regions: {
        id: 'movies_regions',
        labelAr: 'أفلام دول ولغات عالمية',
        labelEn: 'Global & Regional Movies',
        mediaType: 'movie',
        lastPage: 0,
        totalPagesProcessed: 0,
        importedCount: 0,
        skippedDuplicates: 0,
        failedCount: 0,
        status: 'idle',
        regionIndex: 0,
      },
      movies_trending_new: {
        id: 'movies_trending_new',
        labelAr: 'أحدث أفلام 2025–2026 و Trakt',
        labelEn: 'Latest 2025–2026 & Trakt Movies',
        mediaType: 'movie',
        lastPage: 0,
        totalPagesProcessed: 0,
        importedCount: 0,
        skippedDuplicates: 0,
        failedCount: 0,
        status: 'idle',
      },
      series_all: {
        id: 'series_all',
        labelAr: 'المسلسلات العالمية والعربية',
        labelEn: 'Global & Arabic Series',
        mediaType: 'series',
        lastPage: 0,
        totalPagesProcessed: 0,
        importedCount: 0,
        skippedDuplicates: 0,
        failedCount: 0,
        status: 'idle',
        regionIndex: 0,
      },
      anime_anilist: {
        id: 'anime_anilist',
        labelAr: 'الأنيمي المتجدد (AniList)',
        labelEn: 'Catalog & Airing Anime (AniList)',
        mediaType: 'anime',
        lastPage: 0,
        totalPagesProcessed: 0,
        importedCount: 0,
        skippedDuplicates: 0,
        failedCount: 0,
        status: 'idle',
      },
    };
  }

  function loadImportEngineState(): PersistedImportEngineState {
    const defaults: PersistedImportEngineState = {
      autoImportEnabled: false,
      paused: false,
      intervalMinutes: 60,
      batchSize: 20,
      totalStaged: 0,
      totalAcknowledged: 0,
      totalSkipped: 0,
      totalFailed: 0,
      bucketCursor: 0,
      cooldownUntilMs: 0,
      buckets: createDefaultBuckets(),
      queue: [],
      acknowledgedKeys: [],
    };
    try {
      if (fs.existsSync(IMPORT_STATE_FILE)) {
        const raw = JSON.parse(fs.readFileSync(IMPORT_STATE_FILE, 'utf-8')) as Partial<PersistedImportEngineState>;
        return {
          ...defaults,
          ...raw,
          buckets: { ...defaults.buckets, ...(raw.buckets || {}) },
          queue: Array.isArray(raw.queue) ? raw.queue : [],
          acknowledgedKeys: Array.isArray(raw.acknowledgedKeys) ? raw.acknowledgedKeys.slice(-5000) : [],
        };
      }
    } catch {
      // fall back to clean defaults
    }
    return defaults;
  }

  const importEngine = loadImportEngineState();
  let isImportCrawling = false;

  function persistImportEngine(): void {
    try {
      const snapshot: PersistedImportEngineState = {
        ...importEngine,
        acknowledgedKeys: importEngine.acknowledgedKeys.slice(-5000),
        queue: importEngine.queue.slice(0, 400),
      };
      fs.writeFileSync(IMPORT_STATE_FILE, JSON.stringify(snapshot, null, 2), 'utf-8');
    } catch (err) {
      console.warn('Could not persist import engine state:', err);
    }
  }

  function stageQueueRecords(
    records: StagedImportRecord[],
    bucketId: string,
    maxKeep = 400
  ): { stagedNow: number; skippedNow: number } {
    const knownKeys = new Set<string>([
      ...importEngine.acknowledgedKeys,
      ...importEngine.queue.map((q) => q.queueKey),
    ]);
    let stagedNow = 0;
    let skippedNow = 0;
    for (const rec of records) {
      if (importEngine.queue.length >= maxKeep) break;
      if (knownKeys.has(rec.queueKey)) {
        skippedNow += 1;
        continue;
      }
      knownKeys.add(rec.queueKey);
      importEngine.queue.push(rec);
      stagedNow += 1;
    }
    importEngine.totalStaged += stagedNow;
    importEngine.totalSkipped += skippedNow;
    if (importEngine.buckets[bucketId]) {
      importEngine.buckets[bucketId].skippedDuplicates += skippedNow;
    }
    return { stagedNow, skippedNow };
  }

  async function crawlTmdbDiscoverBucketPage(opts: {
    mediaType: 'movie' | 'tv';
    bucketId: string;
    page: number;
    genreId?: number;
    languageFilter?: string;
    originCountryFilter?: string;
    yearFilter?: number;
    newOnly?: boolean;
  }): Promise<StagedImportRecord[]> {
    const today = getTodayIsoDate();
    const currentYear = Number(today.slice(0, 4));
    const params: Record<string, string | number> = {
      page: opts.page,
      sort_by: opts.newOnly ? 'primary_release_date.desc' : 'popularity.desc',
      include_adult: 'false',
    };
    if (opts.genreId) params.with_genres = opts.genreId;
    if (opts.languageFilter) params.with_original_language = opts.languageFilter;
    if (opts.originCountryFilter) params.with_origin_country = opts.originCountryFilter;
    if (opts.yearFilter && opts.yearFilter >= 1900) {
      if (opts.mediaType === 'movie') params.primary_release_year = opts.yearFilter;
      else params.first_air_date_year = opts.yearFilter;
    } else if (opts.newOnly) {
      if (opts.mediaType === 'movie') {
        params['primary_release_date.gte'] = `${currentYear - 1}-01-01`;
        params['primary_release_date.lte'] = today;
      } else {
        params.sort_by = 'first_air_date.desc';
        params['first_air_date.gte'] = `${currentYear - 1}-01-01`;
        params['first_air_date.lte'] = today;
      }
    }

    const [arResp, enResp] = await Promise.all([
      tmdbFetch<{ results?: Array<Record<string, unknown>> }>(`/discover/${opts.mediaType}`, {
        ...params,
        language: 'ar-SA',
      }),
      tmdbFetch<{ results?: Array<Record<string, unknown>> }>(`/discover/${opts.mediaType}`, {
        ...params,
        language: 'en-US',
      }),
    ]);

    const enMap = new Map<number, Record<string, unknown>>();
    for (const item of enResp.results || []) {
      enMap.set(Number(item.id), item);
    }

    const out: StagedImportRecord[] = [];
    for (const arItem of arResp.results || []) {
      const tmdbId = Number(arItem.id);
      if (!tmdbId) continue;
      const enItem = enMap.get(tmdbId) || {};
      const genreIds = (Array.isArray(arItem.genre_ids) ? arItem.genre_ids : []) as number[];
      const genres = genreIds
        .map((gid) => TMDB_GENRE_NAMES[Number(gid)])
        .filter(Boolean)
        .slice(0, 8);
      const origLang = String(arItem.original_language || enItem.original_language || 'en');
      const originCountries = (Array.isArray(arItem.origin_country) ? arItem.origin_country : []) as string[];
      if (opts.originCountryFilter && !originCountries.includes(opts.originCountryFilter)) {
        originCountries.unshift(opts.originCountryFilter);
      }
      const countries = normalizeIsoCountryListServer(undefined, originCountries, origLang);
      const rawDate = String(
        opts.mediaType === 'movie'
          ? arItem.release_date || enItem.release_date || ''
          : arItem.first_air_date || enItem.first_air_date || ''
      );
      const releaseYear = rawDate ? Number(rawDate.slice(0, 4)) : currentYear;
      const posterRaw = enItem.poster_path || arItem.poster_path;
      const backdropRaw = enItem.backdrop_path || arItem.backdrop_path;
      const countryStr = countries.length
        ? countries.join(', ')
        : LANG_TO_COUNTRY[origLang] || origLang.toUpperCase();

      out.push({
        queueKey: `${opts.mediaType === 'movie' ? 'movie' : 'series'}:${tmdbId}`,
        kind: opts.mediaType === 'movie' ? 'movie' : 'series',
        bucket: opts.bucketId,
        tmdbId,
        titleAr: String(arItem.title || arItem.name || enItem.title || enItem.name || 'Untitled'),
        titleEn: String(enItem.title || enItem.name || arItem.title || arItem.name || 'Untitled'),
        overviewAr: String(arItem.overview || enItem.overview || ''),
        overviewEn: String(enItem.overview || arItem.overview || ''),
        posterPath: posterRaw ? `https://image.tmdb.org/t/p/w500${posterRaw}` : '',
        backdropPath: backdropRaw ? `https://image.tmdb.org/t/p/w1280${backdropRaw}` : '',
        releaseDate: rawDate,
        releaseYear: releaseYear >= 1880 && releaseYear <= 2100 ? releaseYear : currentYear,
        runtime: opts.mediaType === 'movie' ? 105 : 45,
        voteAverage: Number(enItem.vote_average || arItem.vote_average || 0),
        popularity: Number(enItem.popularity || arItem.popularity || 0),
        originalLanguage: origLang,
        productionCountries: countryStr,
        countries,
        originRegion: inferRegion(origLang, genreIds, countries, opts.mediaType),
        genres,
        seasonsCount: opts.mediaType === 'tv' ? 1 : undefined,
        episodesCount: opts.mediaType === 'tv' ? 10 : undefined,
      });
    }
    return out;
  }

  async function crawlAnimeBucketPage(page: number): Promise<StagedImportRecord[]> {
    const queryStr = `
      query CrawlAnime($page: Int, $perPage: Int) {
        Page(page: $page, perPage: $perPage) {
          media(type: ANIME, isAdult: false, sort: [TRENDING_DESC, POPULARITY_DESC]) {
            ${ANILIST_MEDIA_FIELDS}
          }
        }
      }
    `;
    const data = await queryAniList<{ Page?: { media?: AniListRawMedia[] } }>(
      queryStr,
      { page, perPage: 20 },
      `anilist:crawl:${page}`
    );
    return (data.Page?.media || [])
      .filter((m) => Boolean(m?.id))
      .map((m) => {
        const norm = normalizeAniListMedia(m);
        return {
          queueKey: `anime:${norm.anilistId}`,
          kind: 'anime' as const,
          bucket: 'anime_anilist',
          anilistId: norm.anilistId,
          malId: norm.malId,
          titleAr: norm.titleAr,
          titleEn: norm.titleEn,
          titleRomaji: norm.titleRomaji,
          titleNative: norm.titleNative,
          overviewAr: norm.overviewAr,
          overviewEn: norm.overviewEn,
          posterPath: norm.posterPath,
          backdropPath: norm.backdropPath,
          releaseDate: norm.releaseDate,
          releaseYear: norm.releaseYear,
          runtime: norm.runtime,
          voteAverage: norm.voteAverage,
          popularity: norm.popularity,
          genres: norm.genres,
          studios: norm.studios,
          season: norm.season,
          format: norm.format,
          airingStatus: norm.airingStatus,
          seasonsCount: norm.seasonsCount,
          episodesCount: norm.episodesCount,
          trailerKey: norm.trailerKey,
        };
      });
  }

  async function runCrawlerStep(opts: {
    mode?: 'all' | 'new' | 'country' | 'year' | 'genre' | 'series' | 'anime';
    batchSize?: number;
    country?: string;
    year?: number;
    genreId?: number;
  }): Promise<{ bucket: string; stagedNow: number; skippedNow: number; error?: string }> {
    if (isImportCrawling) {
      return { bucket: importEngine.activeBucket || 'movies_genres', stagedNow: 0, skippedNow: 0 };
    }
    if (Date.now() < importEngine.cooldownUntilMs) {
      return {
        bucket: importEngine.activeBucket || 'movies_genres',
        stagedNow: 0,
        skippedNow: 0,
        error: 'Rate-limit cooldown active, retrying automatically later.',
      };
    }

    isImportCrawling = true;
    const mode = opts.mode || 'all';
    const rotationOrder = [
      'movies_trending_new',
      'movies_arab_countries',
      'movies_genres',
      'movies_regions',
      'series_all',
      'anime_anilist',
    ];
    let targetBucketId = 'movies_genres';
    if (mode === 'new') targetBucketId = 'movies_trending_new';
    else if (mode === 'country') {
      const cUpper = String(opts.country || '').trim().toUpperCase();
      targetBucketId = /^[A-Z]{2}$/.test(cUpper) ? 'movies_arab_countries' : 'movies_regions';
    } else if (mode === 'genre' || mode === 'year') targetBucketId = 'movies_genres';
    else if (mode === 'series') targetBucketId = 'series_all';
    else if (mode === 'anime') targetBucketId = 'anime_anilist';
    else {
      targetBucketId = rotationOrder[importEngine.bucketCursor % rotationOrder.length];
      importEngine.bucketCursor = (importEngine.bucketCursor + 1) % rotationOrder.length;
    }

    const bucket = importEngine.buckets[targetBucketId] || createDefaultBuckets().movies_genres;
    bucket.status = 'running';
    importEngine.activeBucket = targetBucketId;
    const nextPage = Math.max(1, ((bucket.lastPage || 0) % 40) + 1);
    let stagedNow = 0;
    let skippedNow = 0;

    try {
      let crawled: StagedImportRecord[] = [];
      if (targetBucketId === 'movies_genres') {
        const gIdx = bucket.genreIndex || 0;
        const genreId = opts.genreId || TMDB_ALL_GENRES[gIdx % TMDB_ALL_GENRES.length];
        crawled = await crawlTmdbDiscoverBucketPage({
          mediaType: 'movie',
          bucketId: targetBucketId,
          page: nextPage,
          genreId,
          yearFilter: opts.year,
        });
        if (!opts.genreId) {
          bucket.genreIndex = (gIdx + 1) % TMDB_ALL_GENRES.length;
        }
      } else if (targetBucketId === 'movies_arab_countries') {
        const cIdx = bucket.regionIndex || 0;
        const rawCountry = String(opts.country || '').trim().toUpperCase();
        const originCountry = /^[A-Z]{2}$/.test(rawCountry)
          ? rawCountry
          : ARAB_IMPORT_COUNTRIES[cIdx % ARAB_IMPORT_COUNTRIES.length];
        crawled = await crawlTmdbDiscoverBucketPage({
          mediaType: 'movie',
          bucketId: targetBucketId,
          page: nextPage,
          originCountryFilter: originCountry,
          yearFilter: opts.year,
        });
        if (!opts.country) {
          bucket.regionIndex = (cIdx + 1) % ARAB_IMPORT_COUNTRIES.length;
        }
      } else if (targetBucketId === 'movies_regions') {
        const rIdx = bucket.regionIndex || 0;
        const lang = opts.country || TMDB_REGIONAL_LANGS[rIdx % TMDB_REGIONAL_LANGS.length];
        crawled = await crawlTmdbDiscoverBucketPage({
          mediaType: 'movie',
          bucketId: targetBucketId,
          page: nextPage,
          languageFilter: lang,
          yearFilter: opts.year,
        });
        if (!opts.country) {
          bucket.regionIndex = (rIdx + 1) % TMDB_REGIONAL_LANGS.length;
        }
      } else if (targetBucketId === 'movies_trending_new') {
        crawled = await crawlTmdbDiscoverBucketPage({
          mediaType: 'movie',
          bucketId: targetBucketId,
          page: nextPage,
          newOnly: true,
        });
      } else if (targetBucketId === 'series_all') {
        const rIdx = bucket.regionIndex || 0;
        const lang = opts.country || (rIdx % 2 === 0 ? '' : TMDB_REGIONAL_LANGS[rIdx % TMDB_REGIONAL_LANGS.length]);
        crawled = await crawlTmdbDiscoverBucketPage({
          mediaType: 'tv',
          bucketId: targetBucketId,
          page: nextPage,
          languageFilter: lang || undefined,
          yearFilter: opts.year,
          newOnly: mode === 'new',
        });
        bucket.regionIndex = (rIdx + 1) % TMDB_REGIONAL_LANGS.length;
      } else if (targetBucketId === 'anime_anilist') {
        crawled = await crawlAnimeBucketPage(nextPage);
      }

      const maxToStage = Math.min(60, Math.max(5, Number(opts.batchSize || importEngine.batchSize || 20)));
      const sliced = crawled.slice(0, maxToStage);
      const resStage = stageQueueRecords(sliced, targetBucketId);
      stagedNow = resStage.stagedNow;
      skippedNow = resStage.skippedNow;

      bucket.lastPage = nextPage;
      bucket.totalPagesProcessed += 1;
      bucket.lastRunAt = new Date().toISOString();
      bucket.status = 'idle';
      bucket.lastError = undefined;
      importEngine.lastRunAt = bucket.lastRunAt;
      importEngine.nextScheduledAt = new Date(Date.now() + importEngine.intervalMinutes * 60 * 1000).toISOString();
      importEngine.lastError = undefined;
      persistImportEngine();
      return { bucket: targetBucketId, stagedNow, skippedNow };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Crawl error';
      const isRateLimit = msg.includes('429');
      bucket.status = isRateLimit ? 'rate_limited' : 'error';
      bucket.failedCount += 1;
      bucket.lastError = msg;
      importEngine.totalFailed += 1;
      importEngine.lastError = msg;
      if (isRateLimit) {
        importEngine.cooldownUntilMs = Date.now() + 2 * 60 * 1000;
      }
      persistImportEngine();
      return { bucket: targetBucketId, stagedNow: 0, skippedNow: 0, error: msg };
    } finally {
      isImportCrawling = false;
    }
  }

  app.get('/api/import/status', (_req: Request, res: Response) => {
    res.json({
      autoImportEnabled: importEngine.autoImportEnabled,
      paused: importEngine.paused,
      isCrawling: isImportCrawling,
      intervalMinutes: importEngine.intervalMinutes,
      batchSize: importEngine.batchSize,
      queueLength: importEngine.queue.length,
      totalStaged: importEngine.totalStaged,
      totalAcknowledged: importEngine.totalAcknowledged,
      totalSkipped: importEngine.totalSkipped,
      totalFailed: importEngine.totalFailed,
      lastRunAt: importEngine.lastRunAt,
      nextScheduledAt: importEngine.nextScheduledAt,
      activeBucket: importEngine.activeBucket,
      lastError: importEngine.lastError,
      buckets: importEngine.buckets,
    });
  });

  app.get('/api/import/queue', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const maxItems = Math.min(60, Math.max(1, Number(req.query.limit) || importEngine.batchSize || 20));
    res.json({
      queue: importEngine.queue.slice(0, maxItems),
      queueLength: importEngine.queue.length,
      totalAcknowledged: importEngine.totalAcknowledged,
    });
  });

  app.post('/api/import/run', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      mode?: 'all' | 'new' | 'country' | 'year' | 'genre' | 'series' | 'anime';
      batchSize?: number;
      country?: string;
      year?: number;
      genreId?: number;
    };
    const result = await runCrawlerStep({
      mode: body.mode,
      batchSize: body.batchSize,
      country: body.country ? String(body.country).trim().toLowerCase() : undefined,
      year: body.year ? Number(body.year) : undefined,
      genreId: body.genreId ? Number(body.genreId) : undefined,
    });
    res.json({
      ok: !result.error,
      ...result,
      queueLength: importEngine.queue.length,
    });
  });

  app.post('/api/import/pause', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    importEngine.paused = true;
    persistImportEngine();
    res.json({ ok: true, paused: true, autoImportEnabled: importEngine.autoImportEnabled });
  });

  app.post('/api/import/resume', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    importEngine.paused = false;
    importEngine.autoImportEnabled = true;
    importEngine.nextScheduledAt = new Date(Date.now() + importEngine.intervalMinutes * 60 * 1000).toISOString();
    persistImportEngine();
    res.json({ ok: true, paused: false, autoImportEnabled: true });
  });

  app.post('/api/import/settings', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      autoImportEnabled?: boolean;
      intervalMinutes?: number;
      batchSize?: number;
    };
    if (body.autoImportEnabled !== undefined) {
      importEngine.autoImportEnabled = Boolean(body.autoImportEnabled);
    }
    if (body.intervalMinutes !== undefined) {
      importEngine.intervalMinutes = Math.min(1440, Math.max(5, Number(body.intervalMinutes) || 60));
    }
    if (body.batchSize !== undefined) {
      importEngine.batchSize = Math.min(60, Math.max(5, Number(body.batchSize) || 20));
    }
    importEngine.nextScheduledAt = new Date(Date.now() + importEngine.intervalMinutes * 60 * 1000).toISOString();
    persistImportEngine();
    res.json({
      ok: true,
      autoImportEnabled: importEngine.autoImportEnabled,
      intervalMinutes: importEngine.intervalMinutes,
      batchSize: importEngine.batchSize,
    });
  });

  app.post('/api/import/ack', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      importedKeys?: Array<{ queueKey: string; bucket?: string }>;
      skippedKeys?: Array<{ queueKey: string; bucket?: string }>;
      failedKeys?: Array<{ queueKey: string; bucket?: string }>;
    };

    const removeKeys = new Set<string>();
    for (const entry of body.importedKeys || []) {
      removeKeys.add(entry.queueKey);
      if (!importEngine.acknowledgedKeys.includes(entry.queueKey)) {
        importEngine.acknowledgedKeys.push(entry.queueKey);
      }
      importEngine.totalAcknowledged += 1;
      if (entry.bucket && importEngine.buckets[entry.bucket]) {
        importEngine.buckets[entry.bucket].importedCount += 1;
      }
    }
    for (const entry of body.skippedKeys || []) {
      removeKeys.add(entry.queueKey);
      if (!importEngine.acknowledgedKeys.includes(entry.queueKey)) {
        importEngine.acknowledgedKeys.push(entry.queueKey);
      }
      importEngine.totalSkipped += 1;
      if (entry.bucket && importEngine.buckets[entry.bucket]) {
        importEngine.buckets[entry.bucket].skippedDuplicates += 1;
      }
    }
    for (const entry of body.failedKeys || []) {
      removeKeys.add(entry.queueKey);
      importEngine.totalFailed += 1;
      if (entry.bucket && importEngine.buckets[entry.bucket]) {
        importEngine.buckets[entry.bucket].failedCount += 1;
      }
    }

    if (removeKeys.size > 0) {
      importEngine.queue = importEngine.queue.filter((q) => !removeKeys.has(q.queueKey));
      persistImportEngine();
    }

    res.json({
      ok: true,
      queueLength: importEngine.queue.length,
      totalAcknowledged: importEngine.totalAcknowledged,
      totalSkipped: importEngine.totalSkipped,
      totalFailed: importEngine.totalFailed,
    });
  });

  // 11. Autonomous Live TV Channel Discovery, Country Grouping, Sports Classification, Real Health Probe & XMLTV EPG Engine
  const LIVETV_STATE_FILE = '/tmp/cinemax-livetv-state.json';

  type LiveCategoryKey =
    | 'general'
    | 'qatar'
    | 'gulf'
    | 'arabic'
    | 'sports'
    | 'news'
    | 'movies'
    | 'series'
    | 'kids'
    | 'anime'
    | 'documentary'
    | 'religious'
    | 'music'
    | 'entertainment'
    | 'educational'
    | 'business'
    | 'international';

  type LiveAccessType =
    | 'free'
    | 'encrypted'
    | 'subscription_required'
    | 'official_only'
    | 'geo_blocked';

  type LiveHealthCategory =
    | 'available'
    | 'temporarily_offline'
    | 'incompatible'
    | 'subscription_required'
    | 'geo_blocked'
    | 'embed_restricted'
    | 'unverified';

  type IframeCompatMode =
    | 'auto'
    | 'strict_sandbox'
    | 'relaxed_sandbox'
    | 'verified_unsandboxed'
    | 'official_external'
    | 'external_only';

  interface CountryMetaInfo {
    code: string;
    nameEn: string;
    nameAr: string;
    flag: string;
  }

  function isoToFlagEmoji(cc: string): string {
    const clean = String(cc || '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(clean)) return '🌐';
    const base = 0x1f1e6;
    return String.fromCodePoint(
      base + (clean.charCodeAt(0) - 65),
      base + (clean.charCodeAt(1) - 65)
    );
  }

  const COUNTRY_META_MAP: Record<string, { nameEn: string; nameAr: string }> = {
    QA: { nameEn: 'Qatar', nameAr: 'قطر' },
    SA: { nameEn: 'Saudi Arabia', nameAr: 'السعودية' },
    AE: { nameEn: 'United Arab Emirates', nameAr: 'الإمارات' },
    KW: { nameEn: 'Kuwait', nameAr: 'الكويت' },
    BH: { nameEn: 'Bahrain', nameAr: 'البحرين' },
    OM: { nameEn: 'Oman', nameAr: 'عُمان' },
    EG: { nameEn: 'Egypt', nameAr: 'مصر' },
    JO: { nameEn: 'Jordan', nameAr: 'الأردن' },
    LB: { nameEn: 'Lebanon', nameAr: 'لبنان' },
    SY: { nameEn: 'Syria', nameAr: 'سوريا' },
    IQ: { nameEn: 'Iraq', nameAr: 'العراق' },
    PS: { nameEn: 'Palestine', nameAr: 'فلسطين' },
    MA: { nameEn: 'Morocco', nameAr: 'المغرب' },
    DZ: { nameEn: 'Algeria', nameAr: 'الجزائر' },
    TN: { nameEn: 'Tunisia', nameAr: 'تونس' },
    LY: { nameEn: 'Libya', nameAr: 'ليبيا' },
    SD: { nameEn: 'Sudan', nameAr: 'السودان' },
    YE: { nameEn: 'Yemen', nameAr: 'اليمن' },
    MR: { nameEn: 'Mauritania', nameAr: 'موريتانيا' },
    SO: { nameEn: 'Somalia', nameAr: 'الصومال' },
    DJ: { nameEn: 'Djibouti', nameAr: 'جيبوتي' },
    US: { nameEn: 'United States', nameAr: 'الولايات المتحدة' },
    GB: { nameEn: 'United Kingdom', nameAr: 'المملكة المتحدة' },
    UK: { nameEn: 'United Kingdom', nameAr: 'المملكة المتحدة' },
    CA: { nameEn: 'Canada', nameAr: 'كندا' },
    FR: { nameEn: 'France', nameAr: 'فرنسا' },
    DE: { nameEn: 'Germany', nameAr: 'ألمانيا' },
    IT: { nameEn: 'Italy', nameAr: 'إيطاليا' },
    ES: { nameEn: 'Spain', nameAr: 'إسبانيا' },
    PT: { nameEn: 'Portugal', nameAr: 'البرتغال' },
    NL: { nameEn: 'Netherlands', nameAr: 'هولندا' },
    TR: { nameEn: 'Turkey', nameAr: 'تركيا' },
    GR: { nameEn: 'Greece', nameAr: 'اليونان' },
    RU: { nameEn: 'Russia', nameAr: 'روسيا' },
    IN: { nameEn: 'India', nameAr: 'الهند' },
    PK: { nameEn: 'Pakistan', nameAr: 'باكستان' },
    JP: { nameEn: 'Japan', nameAr: 'اليابان' },
    KR: { nameEn: 'South Korea', nameAr: 'كوريا الجنوبية' },
    CN: { nameEn: 'China', nameAr: 'الصين' },
    AU: { nameEn: 'Australia', nameAr: 'أستراليا' },
    BR: { nameEn: 'Brazil', nameAr: 'البرازيل' },
    MX: { nameEn: 'Mexico', nameAr: 'المكسيك' },
    AR: { nameEn: 'Argentina', nameAr: 'الأرجنتين' },
    ZA: { nameEn: 'South Africa', nameAr: 'جنوب أفريقيا' },
    SE: { nameEn: 'Sweden', nameAr: 'السويد' },
    NO: { nameEn: 'Norway', nameAr: 'النرويج' },
    CH: { nameEn: 'Switzerland', nameAr: 'سويسرا' },
    BE: { nameEn: 'Belgium', nameAr: 'بلجيكا' },
    AT: { nameEn: 'Austria', nameAr: 'النمسا' },
    PL: { nameEn: 'Poland', nameAr: 'بولندا' },
    UA: { nameEn: 'Ukraine', nameAr: 'أوكرانيا' },
    ID: { nameEn: 'Indonesia', nameAr: 'إندونيسيا' },
    TH: { nameEn: 'Thailand', nameAr: 'تايلاند' },
    MY: { nameEn: 'Malaysia', nameAr: 'ماليزيا' },
    PH: { nameEn: 'Philippines', nameAr: 'الفلبين' },
    INT: { nameEn: 'International', nameAr: 'دولي' },
  };

  const iptvCountryNamesCache = new Map<string, { nameEn: string; flag?: string }>();

  function getCountryInfo(rawCode?: string): CountryMetaInfo {
    const code = String(rawCode || '').trim().toUpperCase().slice(0, 3);
    const iso2 = code === 'UK' ? 'GB' : code.slice(0, 2);
    if (!iso2 || iso2 === 'XX') {
      return { code: 'INT', nameEn: 'International', nameAr: 'دولي', flag: '🌐' };
    }
    const mapped = COUNTRY_META_MAP[iso2] || COUNTRY_META_MAP[code];
    const cachedApi = iptvCountryNamesCache.get(iso2);
    const nameEn = mapped?.nameEn || cachedApi?.nameEn || iso2;
    const nameAr = mapped?.nameAr || cachedApi?.nameEn || iso2;
    const flag = mapped ? isoToFlagEmoji(iso2) : cachedApi?.flag || isoToFlagEmoji(iso2);
    return { code: iso2, nameEn, nameAr, flag };
  }

  interface LiveServerEntry {
    id: string;
    serverId?: string;
    name?: string;
    label: string;
    url: string;
    streamType: 'hls' | 'html5' | 'dash' | 'embed' | 'youtube' | 'playlist';
    quality?: string;
    language?: string;
    status?: 'live' | 'offline' | 'checking' | 'error';
    healthStatus: 'healthy' | 'degraded' | 'offline' | 'broken' | 'unknown';
    responseTimeMs?: number;
    lastCheckedAt?: string;
    lastError?: string;
    sourceRegistry?: string;
    sourceOrigin?: string;
    priority?: number;
    pinned?: boolean;
    enabled?: boolean;
    isDefault?: boolean;
    previousUrl?: string;
    iframeMode?: IframeCompatMode;
  }

  interface DiscoveredLiveChannelRecord {
    id: string;
    canonicalId: string;
    tvgId?: string;
    channelNumber?: number;
    nameAr: string;
    nameEn: string;
    altNames?: string[];
    network?: string;
    logoUrl?: string;
    backdropUrl?: string;
    country?: string;
    countryFlag?: string;
    countryNameAr?: string;
    countryNameEn?: string;
    category: LiveCategoryKey;
    categories: LiveCategoryKey[];
    languages: string[];
    streamType: 'hls' | 'html5' | 'dash' | 'embed' | 'youtube' | 'playlist';
    streamUrl?: string;
    embedUrl?: string;
    youtubeChannelId?: string;
    epgId?: string;
    epgSource?: string;
    status: 'live' | 'offline' | 'checking' | 'error';
    healthStatus: 'healthy' | 'degraded' | 'offline' | 'broken' | 'unknown';
    healthCategory?: LiveHealthCategory;
    publishStatus?: 'published' | 'draft' | 'hidden';
    accessType?: LiveAccessType;
    officialSourceOnly?: boolean;
    isSportsNetwork?: boolean;
    iframeMode?: IframeCompatMode;
    lastError?: string;
    lastResponseMs?: number;
    sortOrder: number;
    description?: string;
    officialWebsite?: string;
    isFeatured: boolean;
    isActive: boolean;
    isManual?: boolean;
    manualLock?: boolean;
    servers: LiveServerEntry[];
    lastCheckedAt?: string;
  }

  interface EpgProgramRecord {
    id: string;
    channelId: string;
    title: string;
    description?: string;
    category?: string;
    startUtc: string;
    endUtc: string;
    durationMinutes: number;
  }

  interface ChannelImportHistoryEntry {
    id: string;
    importedAt: string;
    mode: string;
    fileNames: string[];
    addedCount: number;
    mergedCount: number;
    replacedCount: number;
    skippedCount: number;
    addedChannelIds: string[];
    addedServers: Array<{ channelId: string; serverId: string }>;
    previousSnapshots: Array<{ channelId: string; snapshot: DiscoveredLiveChannelRecord }>;
    rolledBack?: boolean;
  }

  interface PersistedLiveTvState {
    autoDiscoveryEnabled: boolean;
    paused: boolean;
    discoveryIntervalMinutes: number;
    healthIntervalMinutes: number;
    epgIntervalMinutes: number;
    lastDiscoveryAt?: string;
    lastHealthCheckAt?: string;
    lastEpgSyncAt?: string;
    lastCountriesSyncAt?: string;
    lastSportsSyncAt?: string;
    channels: DiscoveredLiveChannelRecord[];
    epgByChannel: Record<string, EpgProgramRecord[]>;
    excludedIds: string[];
    customM3uSources: Array<{ id: string; name: string; url: string; enabled: boolean; lastSyncedAt?: string }>;
    customEpgSources: Array<{ id: string; name: string; url: string; enabled: boolean; lastSyncedAt?: string }>;
    syncLogs: Array<{ id: string; timestamp: string; action: string; imported: number; updated: number; broken: number; message: string }>;
    importHistory?: ChannelImportHistoryEntry[];
  }

  function loadLiveTvState(): PersistedLiveTvState {
    const defaults: PersistedLiveTvState = {
      autoDiscoveryEnabled: true,
      paused: false,
      discoveryIntervalMinutes: 360,
      healthIntervalMinutes: 360,
      epgIntervalMinutes: 720,
      channels: [],
      epgByChannel: {},
      excludedIds: [],
      customM3uSources: [],
      customEpgSources: [],
      syncLogs: [],
      importHistory: [],
    };
    try {
      if (fs.existsSync(LIVETV_STATE_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(LIVETV_STATE_FILE, 'utf-8')) as Partial<PersistedLiveTvState>;
        return {
          ...defaults,
          ...parsed,
          channels: Array.isArray(parsed.channels) ? parsed.channels : [],
          epgByChannel: parsed.epgByChannel && typeof parsed.epgByChannel === 'object' ? parsed.epgByChannel : {},
          excludedIds: Array.isArray(parsed.excludedIds) ? parsed.excludedIds : [],
          customM3uSources: Array.isArray(parsed.customM3uSources) ? parsed.customM3uSources : [],
          customEpgSources: Array.isArray(parsed.customEpgSources) ? parsed.customEpgSources : [],
          syncLogs: Array.isArray(parsed.syncLogs) ? parsed.syncLogs.slice(0, 60) : [],
          importHistory: Array.isArray(parsed.importHistory) ? parsed.importHistory.slice(0, 30) : [],
        };
      }
    } catch {
      // use clean defaults
    }
    return defaults;
  }

  const liveTvEngine = loadLiveTvState();
  let isLiveTvDiscovering = false;
  let isLiveTvCheckingHealth = false;
  let isLiveTvSyncingEpg = false;

  function persistLiveTvState(): void {
    try {
      const snapshot: PersistedLiveTvState = {
        ...liveTvEngine,
        channels: liveTvEngine.channels.slice(0, 8000),
        syncLogs: liveTvEngine.syncLogs.slice(0, 60),
      };
      fs.writeFileSync(LIVETV_STATE_FILE, JSON.stringify(snapshot), 'utf-8');
    } catch (err) {
      console.warn('Could not persist Live TV engine state:', err);
    }
  }

  function appendLiveSyncLog(action: string, imported: number, updated: number, broken: number, message: string): void {
    liveTvEngine.syncLogs.unshift({
      id: `livelog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      action,
      imported,
      updated,
      broken,
      message,
    });
    if (liveTvEngine.syncLogs.length > 60) {
      liveTvEngine.syncLogs = liveTvEngine.syncLogs.slice(0, 60);
    }
  }

  function normalizeChannelCanonicalKey(rawName: string, countryCode = ''): string {
    // Strip quality tags (4K, HD, 1080p...) while preserving channel numbers (beIN SPORTS 1 vs 2, Al Kass 1 vs 2)
    const cleaned = String(rawName || '')
      .toLowerCase()
      .replace(/\b(4k|uhd|fhd|full\s*hd|hd|sd|1080p|720p|480p|360p|hevc|h265|geo-blocked|not 24\/7)\b/gi, ' ')
      .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
      .replace(/[\u064B-\u065F\u0670]/g, '')
      .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const cc = String(countryCode || '').toUpperCase().slice(0, 2);
    const base = cleaned || 'channel';
    return `${base.replace(/\s+/g, '_')}${cc ? `_${cc.toLowerCase()}` : ''}`.slice(0, 110);
  }

  function classifyLiveChannelCategories(
    name: string,
    groupTitle: string,
    countryCode: string,
    languages: string[]
  ): { primary: LiveCategoryKey; all: LiveCategoryKey[]; isSportsNetwork: boolean } {
    const text = `${name} ${groupTitle}`.toLowerCase();
    const cc = countryCode.toUpperCase();
    const langs = languages.map((l) => l.toLowerCase());
    const cats = new Set<LiveCategoryKey>();

    if (cc === 'QA' || /\b(qatar|alkass|al kass|al rayyan|qtv|qatar tv|تلفزيون قطر|الريان|الكاس)\b/i.test(text)) {
      cats.add('qatar');
    }
    if (['QA', 'AE', 'SA', 'KW', 'BH', 'OM'].includes(cc) || /\b(gulf|khaleeji|dubai|abu dhabi|al arabiya|mbc|rotana|kuwait|oman|bahrain|saudi|دبي|أبوظبي|السعودية|الكويت)\b/i.test(text)) {
      cats.add('gulf');
    }
    const arabCountries = ['QA', 'AE', 'SA', 'KW', 'BH', 'OM', 'EG', 'JO', 'LB', 'SY', 'IQ', 'MA', 'DZ', 'TN', 'LY', 'SD', 'YE', 'PS', 'MR', 'SO', 'DJ'];
    if (arabCountries.includes(cc) || langs.includes('ara') || langs.includes('ar') || /[\u0600-\u06FF]/.test(name) || /\b(arab|arabic|al jazeera|jazeera|mbc|rotana|nile|dmc|cbc|on e|mtv lebanon|syria)\b/i.test(text)) {
      cats.add('arabic');
    }
    const isSportsNetwork = /\b(sport|sports|bein|alkass|al kass|ssc|espn|fox sports|sky sports|ad sports|dubai sports|tnt sports|dazn|eurosport|arryadia|ontime|kora|football|رياض|الكأس|بي إن|أبوظبي الرياضية|دبي الرياضية)\b/i.test(text);
    if (isSportsNetwork) {
      cats.add('sports');
    }
    if (/\b(news|akhbar|jazeera|alarabiya|al arabiya|alaraby|cnn|bbc|sky news|france 24|rt arabic|dw|alhadath|mubasher|إخبار|أخبار|الجزيرة|العربية|الحدث)\b/i.test(text)) {
      cats.add('news');
    }
    if (/\b(movie|movies|cinema|film|aflam|mbc 2|mbc max|rotana cinema|mix|box office|أفلام|سينما)\b/i.test(text)) {
      cats.add('movies');
    }
    if (/\b(series|drama|hekayat|mosalsalat|مسلسلات|دراما|حكايات)\b/i.test(text)) {
      cats.add('series');
    }
    if (/\b(kids|cartoon|children|spacetoon|mbc 3|jeem|baraem|nickelodeon|disney|toy|أطفال|كرتون|سبيستون|براعم|جيم)\b/i.test(text)) {
      cats.add('kids');
    }
    if (/\b(anime|animation|otaku|أنيمي|انمي)\b/i.test(text)) {
      cats.add('anime');
    }
    if (/\b(doc|documentary|nat geo|national geographic|discovery|history|al jazeera documentary|وثائق|الوثائقية)\b/i.test(text)) {
      cats.add('documentary');
    }
    if (/\b(quran|islamic|religion|religious|sunnah|makkah|madinah|iqraa|resala|قرآن|دين|إسلام|المجد|اقرأ|مكة)\b/i.test(text)) {
      cats.add('religious');
    }
    if (/\b(music|song|aghani|rotana music|mazzika|wanasah|موسيق|أغاني|وناسة)\b/i.test(text)) {
      cats.add('music');
    }
    if (/\b(education|educational|science|school|learn|تعليم|تعليمي)\b/i.test(text)) {
      cats.add('educational');
    }
    if (/\b(business|finance|economy|cnbc|bloomberg|asharq|اقتصاد|أعمال)\b/i.test(text)) {
      cats.add('business');
    }
    if (/\b(entertainment|variety|comedy|lifestyle|ترفيه|منوعات)\b/i.test(text)) {
      cats.add('entertainment');
    }
    if (/\b(general|national|public|tv\s*1|channel\s*1|القناة\s*الأولى|العامة)\b/i.test(text)) {
      cats.add('general');
    }
    if (cats.size === 0) {
      cats.add('international');
    }

    const priorityOrder: LiveCategoryKey[] = [
      'qatar',
      'sports',
      'news',
      'gulf',
      'arabic',
      'movies',
      'series',
      'kids',
      'anime',
      'documentary',
      'religious',
      'business',
      'educational',
      'music',
      'entertainment',
      'general',
      'international',
    ];
    const primary = priorityOrder.find((k) => cats.has(k)) || 'international';
    return { primary, all: Array.from(cats), isSportsNetwork };
  }

  function detectLiveStreamFormat(url: string): 'hls' | 'dash' | 'html5' | 'youtube' | 'embed' {
    const clean = url.toLowerCase().split('?')[0];
    if (clean.endsWith('.m3u8') || url.toLowerCase().includes('.m3u8')) return 'hls';
    if (clean.endsWith('.mpd')) return 'dash';
    if (clean.endsWith('.mp4') || clean.endsWith('.webm')) return 'html5';
    if (url.includes('youtube.com') || url.includes('youtu.be')) return 'youtube';
    return 'hls';
  }

  function resolvePlaylistEntryUrl(rawEntryUrl: string, baseUrl?: string): string {
    const trimmed = String(rawEntryUrl || '').trim();
    if (!trimmed) return '';
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (trimmed.startsWith('/uploads/')) return trimmed;
    if (baseUrl && !trimmed.startsWith('#')) {
      try {
        return new URL(trimmed, baseUrl).toString();
      } catch {
        return '';
      }
    }
    return '';
  }

  function parseM3uPlaylistText(
    m3uText: string,
    opts: { sourceRegistry: string; categoryOverride?: LiveCategoryKey; countryHint?: string; baseUrl?: string }
  ): Array<{
    tvgId: string;
    name: string;
    logoUrl: string;
    groupTitle: string;
    country: string;
    language: string;
    streamUrl: string;
  }> {
    const lines = String(m3uText || '').split(/\r?\n/);
    const parsed: Array<{
      tvgId: string;
      name: string;
      logoUrl: string;
      groupTitle: string;
      country: string;
      language: string;
      streamUrl: string;
    }> = [];

    let pendingMeta: {
      tvgId: string;
      name: string;
      logoUrl: string;
      groupTitle: string;
      country: string;
      language: string;
    } | null = null;

    const getAttr = (line: string, key: string) => {
      const m = line.match(new RegExp(`${key}=["']([^"']*)["']`, 'i'));
      return m ? m[1].trim() : '';
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('#EXTINF')) {
        const commaIdx = line.lastIndexOf(',');
        const commaName = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '';
        const tvgName = getAttr(line, 'tvg-name');
        pendingMeta = {
          tvgId: getAttr(line, 'tvg-id'),
          name: tvgName || commaName || 'Live Channel',
          logoUrl: getAttr(line, 'tvg-logo'),
          groupTitle: getAttr(line, 'group-title') || (opts.categoryOverride || ''),
          country: getAttr(line, 'tvg-country') || opts.countryHint || '',
          language: getAttr(line, 'tvg-language') || '',
        };
      } else if (!line.startsWith('#')) {
        const url = resolvePlaylistEntryUrl(line, opts.baseUrl);
        if (!url) continue;
        if (pendingMeta) {
          parsed.push({
            ...pendingMeta,
            streamUrl: url,
          });
          pendingMeta = null;
        } else {
          parsed.push({
            tvgId: '',
            name: `Channel (${url.slice(0, 32)})`,
            logoUrl: '',
            groupTitle: opts.categoryOverride || '',
            country: opts.countryHint || '',
            language: '',
            streamUrl: url,
          });
        }
      }
    }
    return parsed;
  }

  function decodeXmlText(raw: string): string {
    return String(raw || '')
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
  }

  function parseXmltvDate(raw: string): string | null {
    const m = String(raw || '').trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2}))?/);
    if (!m) return null;
    const [, y, mo, d, h, mi, s, sign, oh, om] = m;
    const baseMs = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
    let offsetMs = 0;
    if (sign && oh && om) {
      const mins = Number(oh) * 60 + Number(om);
      offsetMs = (sign === '+' ? 1 : -1) * mins * 60 * 1000;
    }
    return new Date(baseMs - offsetMs).toISOString();
  }

  function parseXmltvSafe(xmlRaw: string): {
    channelCount: number;
    programCount: number;
    byChannel: Record<string, EpgProgramRecord[]>;
  } {
    const safeXml = String(xmlRaw || '')
      .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
      .replace(/<!ENTITY[\s\S]*?>/gi, '');

    const byChannel: Record<string, EpgProgramRecord[]> = {};
    const channelNames = new Set<string>();
    const channelRegex = /<channel\b[^>]*\bid=["']([^"']+)["'][^>]*>/gi;
    let chMatch: RegExpExecArray | null;
    while ((chMatch = channelRegex.exec(safeXml)) !== null) {
      if (chMatch[1]) channelNames.add(chMatch[1].trim());
    }

    const progRegex = /<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi;
    let pMatch: RegExpExecArray | null;
    let programCount = 0;
    const nowMs = Date.now();
    const minMs = nowMs - 24 * 60 * 60 * 1000;
    const maxMs = nowMs + 7 * 24 * 60 * 60 * 1000;

    while ((pMatch = progRegex.exec(safeXml)) !== null) {
      const attrs = pMatch[1] || '';
      const inner = pMatch[2] || '';
      const startAttr = attrs.match(/\bstart=["']([^"']+)["']/i)?.[1] || '';
      const stopAttr = attrs.match(/\bstop=["']([^"']+)["']/i)?.[1] || '';
      const chAttr = attrs.match(/\bchannel=["']([^"']+)["']/i)?.[1]?.trim() || '';
      if (!chAttr || !startAttr) continue;

      const startIso = parseXmltvDate(startAttr);
      const endIso = stopAttr ? parseXmltvDate(stopAttr) : null;
      if (!startIso || !endIso) continue;
      const startMs = new Date(startIso).getTime();
      const endMs = new Date(endIso).getTime();
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) continue;
      if (endMs < minMs || startMs > maxMs) continue;

      const titleMatch = inner.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i);
      const descMatch = inner.match(/<desc\b[^>]*>([\s\S]*?)<\/desc>/i);
      const catMatch = inner.match(/<category\b[^>]*>([\s\S]*?)<\/category>/i);
      const title = decodeXmlText(titleMatch?.[1] || '');
      if (!title) continue;

      const rec: EpgProgramRecord = {
        id: `epg_${chAttr.replace(/[^a-zA-Z0-9_-]/g, '_')}_${startMs}`,
        channelId: chAttr,
        title,
        description: descMatch?.[1] ? decodeXmlText(descMatch[1]).slice(0, 400) : undefined,
        category: catMatch?.[1] ? decodeXmlText(catMatch[1]).slice(0, 60) : undefined,
        startUtc: startIso,
        endUtc: endIso,
        durationMinutes: Math.max(1, Math.round((endMs - startMs) / 60000)),
      };

      if (!byChannel[chAttr]) byChannel[chAttr] = [];
      if (byChannel[chAttr].length < 180) {
        byChannel[chAttr].push(rec);
        programCount += 1;
      }
    }

    for (const chKey of Object.keys(byChannel)) {
      byChannel[chKey].sort((a, b) => a.startUtc.localeCompare(b.startUtc));
    }

    return {
      channelCount: Math.max(channelNames.size, Object.keys(byChannel).length),
      programCount,
      byChannel,
    };
  }

  function mergeDiscoveredChannelCandidate(candidate: {
    tvgId?: string;
    nameAr: string;
    nameEn: string;
    logoUrl?: string;
    country?: string;
    groupTitle?: string;
    languages?: string[];
    streamUrl?: string;
    sourceRegistry: string;
    categoryOverride?: LiveCategoryKey;
    officialWebsite?: string;
    isFeatured?: boolean;
    priorityBoost?: number;
    accessType?: LiveAccessType;
    officialSourceOnly?: boolean;
    isSportsNetwork?: boolean;
    healthCategory?: LiveHealthCategory;
    qualityHint?: string;
  }): 'imported' | 'updated' | 'skipped' {
    const cleanUrl = String(candidate.streamUrl || '').trim();
    const isValidHttpStream = Boolean(cleanUrl && /^https?:\/\//i.test(cleanUrl));
    if (!isValidHttpStream && !candidate.officialSourceOnly) {
      return 'skipped';
    }

    const countryMeta = getCountryInfo(candidate.country);
    const cc = countryMeta.code === 'INT' ? '' : countryMeta.code;
    const canonicalId = normalizeChannelCanonicalKey(candidate.nameEn || candidate.nameAr, cc);
    if (liveTvEngine.excludedIds.includes(canonicalId) || liveTvEngine.excludedIds.includes(`live_${canonicalId}`)) {
      return 'skipped';
    }

    const langs = candidate.languages || [];
    const { primary, all, isSportsNetwork } = classifyLiveChannelCategories(
      `${candidate.nameEn} ${candidate.nameAr}`,
      candidate.groupTitle || candidate.categoryOverride || '',
      cc,
      langs
    );
    const finalPrimary = candidate.categoryOverride || primary;
    const allCats = candidate.categoryOverride ? Array.from(new Set<LiveCategoryKey>([candidate.categoryOverride, ...all])) : all;

    let serverObj: LiveServerEntry | null = null;
    if (isValidHttpStream) {
      const fmt = detectLiveStreamFormat(cleanUrl);
      const srvId = `srv_${Buffer.from(cleanUrl).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 14)}`;
      const srvLabel = `${candidate.sourceRegistry} (${fmt.toUpperCase()})`;
      serverObj = {
        id: srvId,
        serverId: srvId,
        name: srvLabel,
        label: srvLabel,
        url: cleanUrl,
        streamType: fmt,
        quality: candidate.qualityHint || (
          /4k|2160|uhd/i.test(candidate.nameEn + cleanUrl)
            ? '4K'
            : /1080|fhd|hd/i.test(candidate.nameEn + cleanUrl)
              ? 'HD'
              : 'Auto'
        ),
        status: 'checking',
        healthStatus: 'unknown',
        sourceRegistry: candidate.sourceRegistry,
        sourceOrigin: candidate.sourceRegistry,
      };
    }

    const existing = liveTvEngine.channels.find(
      (c) =>
        c.canonicalId === canonicalId ||
        (candidate.tvgId && c.tvgId && c.tvgId.toLowerCase() === candidate.tvgId.toLowerCase())
    );

    const isGeoBlockedHint = /geo[-_\s]?blocked/i.test(`${candidate.nameEn} ${candidate.groupTitle || ''}`);
    const inferredAccessType: LiveAccessType =
      candidate.accessType || (isGeoBlockedHint ? 'geo_blocked' : 'free');

    if (existing) {
      let changed = false;
      if (!existing.logoUrl && candidate.logoUrl) {
        existing.logoUrl = candidate.logoUrl;
        changed = true;
      }
      if (!existing.epgId && candidate.tvgId) {
        existing.epgId = candidate.tvgId;
        existing.tvgId = candidate.tvgId;
        changed = true;
      }
      if (!existing.countryFlag || !existing.countryNameAr) {
        existing.country = cc || existing.country || countryMeta.code;
        existing.countryFlag = countryMeta.flag;
        existing.countryNameAr = countryMeta.nameAr;
        existing.countryNameEn = countryMeta.nameEn;
        changed = true;
      }
      if (!existing.officialWebsite && candidate.officialWebsite) {
        existing.officialWebsite = candidate.officialWebsite;
        changed = true;
      }
      if (isSportsNetwork && !existing.isSportsNetwork) {
        existing.isSportsNetwork = true;
        changed = true;
      }
      if (serverObj && !existing.servers.some((s) => s.url === cleanUrl) && existing.servers.length < 8) {
        existing.servers.push(serverObj);
        if (!existing.streamUrl) {
          existing.streamUrl = cleanUrl;
          existing.streamType = serverObj.streamType;
          existing.officialSourceOnly = false;
          existing.accessType = inferredAccessType;
        }
        changed = true;
      }
      return changed ? 'updated' : 'skipped';
    }

    const basePriority =
      finalPrimary === 'qatar'
        ? 10
        : finalPrimary === 'gulf'
          ? 25
          : finalPrimary === 'sports'
            ? 35
            : finalPrimary === 'news'
              ? 45
              : finalPrimary === 'arabic'
                ? 55
                : 100;

    const record: DiscoveredLiveChannelRecord = {
      id: `live_${canonicalId}`,
      canonicalId,
      tvgId: candidate.tvgId || undefined,
      nameAr: candidate.nameAr || candidate.nameEn,
      nameEn: candidate.nameEn || candidate.nameAr,
      logoUrl: candidate.logoUrl || '',
      country: cc || countryMeta.code,
      countryFlag: countryMeta.flag,
      countryNameAr: countryMeta.nameAr,
      countryNameEn: countryMeta.nameEn,
      category: finalPrimary,
      categories: allCats,
      languages: langs,
      streamType: serverObj ? serverObj.streamType : 'embed',
      streamUrl: serverObj ? cleanUrl : undefined,
      epgId: candidate.tvgId || canonicalId,
      status: serverObj ? 'live' : 'live',
      healthStatus: serverObj ? 'unknown' : 'healthy',
      healthCategory:
        candidate.healthCategory ||
        (candidate.officialSourceOnly
          ? 'subscription_required'
          : isGeoBlockedHint
            ? 'geo_blocked'
            : 'unverified'),
      accessType: inferredAccessType,
      officialSourceOnly: Boolean(candidate.officialSourceOnly && !serverObj),
      isSportsNetwork: Boolean(candidate.isSportsNetwork || isSportsNetwork),
      sortOrder: candidate.priorityBoost ? Math.max(1, basePriority - candidate.priorityBoost) : basePriority,
      description: `${allCats.join(' · ').toUpperCase()}${countryMeta.nameEn ? ` · ${countryMeta.nameEn}` : ''}`,
      officialWebsite: candidate.officialWebsite,
      isFeatured: Boolean(candidate.isFeatured || finalPrimary === 'qatar'),
      isActive: true,
      servers: serverObj ? [serverObj] : [],
    };

    liveTvEngine.channels.push(record);
    return 'imported';
  }

  interface OfficialSportsEntry {
    id: string;
    nameAr: string;
    nameEn: string;
    country: string;
    accessType: LiveAccessType;
    officialSourceOnly: boolean;
    officialWebsite: string;
    logoUrl?: string;
    languages: string[];
    priorityBoost: number;
  }

  const OFFICIAL_SPORTS_NETWORKS: OfficialSportsEntry[] = [
    { id: 'beINSPORTS1.qa', nameAr: 'beIN SPORTS 1 HD', nameEn: 'beIN SPORTS 1 HD', country: 'QA', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.beinsports.com/ar-mena', languages: ['ara', 'en'], priorityBoost: 9 },
    { id: 'beINSPORTS2.qa', nameAr: 'beIN SPORTS 2 HD', nameEn: 'beIN SPORTS 2 HD', country: 'QA', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.beinsports.com/ar-mena', languages: ['ara'], priorityBoost: 9 },
    { id: 'beINSPORTS3.qa', nameAr: 'beIN SPORTS 3 HD', nameEn: 'beIN SPORTS 3 HD', country: 'QA', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.beinsports.com/ar-mena', languages: ['ara'], priorityBoost: 9 },
    { id: 'beINSPORTS4.qa', nameAr: 'beIN SPORTS 4 HD', nameEn: 'beIN SPORTS 4 HD', country: 'QA', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.beinsports.com/ar-mena', languages: ['ara'], priorityBoost: 8 },
    { id: 'beINSPORTS5.qa', nameAr: 'beIN SPORTS 5 HD', nameEn: 'beIN SPORTS 5 HD', country: 'QA', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.beinsports.com/ar-mena', languages: ['ara'], priorityBoost: 8 },
    { id: 'beINSPORTS6.qa', nameAr: 'beIN SPORTS 6 HD', nameEn: 'beIN SPORTS 6 HD', country: 'QA', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.beinsports.com/ar-mena', languages: ['ara'], priorityBoost: 8 },
    { id: 'beINSPORTS7.qa', nameAr: 'beIN SPORTS 7 HD', nameEn: 'beIN SPORTS 7 HD', country: 'QA', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.beinsports.com/ar-mena', languages: ['ara'], priorityBoost: 8 },
    { id: 'beINSPORTSNews.qa', nameAr: 'beIN SPORTS الإخبارية', nameEn: 'beIN SPORTS News', country: 'QA', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://www.beinsports.com/ar-mena', languages: ['ara'], priorityBoost: 9 },
    { id: 'AlkassOne.qa', nameAr: 'الكأس 1 HD', nameEn: 'Al Kass 1 HD', country: 'QA', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://www.alkass.net', languages: ['ara'], priorityBoost: 9 },
    { id: 'AlkassTwo.qa', nameAr: 'الكأس 2 HD', nameEn: 'Al Kass 2 HD', country: 'QA', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://www.alkass.net', languages: ['ara'], priorityBoost: 9 },
    { id: 'AlkassThree.qa', nameAr: 'الكأس 3 HD', nameEn: 'Al Kass 3 HD', country: 'QA', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://www.alkass.net', languages: ['ara'], priorityBoost: 8 },
    { id: 'AlkassFour.qa', nameAr: 'الكأس 4 HD', nameEn: 'Al Kass 4 HD', country: 'QA', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://www.alkass.net', languages: ['ara'], priorityBoost: 8 },
    { id: 'SSC1.sa', nameAr: 'SSC 1 الرياضية', nameEn: 'SSC Sports 1', country: 'SA', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://shahid.mbc.net', languages: ['ara'], priorityBoost: 7 },
    { id: 'SSC2.sa', nameAr: 'SSC 2 الرياضية', nameEn: 'SSC Sports 2', country: 'SA', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://shahid.mbc.net', languages: ['ara'], priorityBoost: 7 },
    { id: 'ADSports1.ae', nameAr: 'أبوظبي الرياضية 1', nameEn: 'Abu Dhabi Sports 1', country: 'AE', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://adsports.ae', languages: ['ara'], priorityBoost: 7 },
    { id: 'ADSports2.ae', nameAr: 'أبوظبي الرياضية 2', nameEn: 'Abu Dhabi Sports 2', country: 'AE', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://adsports.ae', languages: ['ara'], priorityBoost: 7 },
    { id: 'DubaiSports1.ae', nameAr: 'دبي الرياضية 1', nameEn: 'Dubai Sports 1', country: 'AE', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://www.awaan.ae', languages: ['ara'], priorityBoost: 7 },
    { id: 'DubaiSports2.ae', nameAr: 'دبي الرياضية 2', nameEn: 'Dubai Sports 2', country: 'AE', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://www.awaan.ae', languages: ['ara'], priorityBoost: 6 },
    { id: 'Arryadia.ma', nameAr: 'الرياضية المغربية', nameEn: 'Arryadia TV', country: 'MA', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://arryadia.snrt.ma', languages: ['ara', 'fr'], priorityBoost: 6 },
    { id: 'ONTimeSports1.eg', nameAr: 'أون تايم سبورتس 1', nameEn: 'OnTime Sports 1', country: 'EG', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://www.ontimesports.com', languages: ['ara'], priorityBoost: 6 },
    { id: 'KuwaitSport.kw', nameAr: 'الكويت الرياضية', nameEn: 'Kuwait Sport TV', country: 'KW', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://media.gov.kw', languages: ['ara'], priorityBoost: 6 },
    { id: 'OmanSports.om', nameAr: 'عمان الرياضية', nameEn: 'Oman Sports TV', country: 'OM', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://part.gov.om', languages: ['ara'], priorityBoost: 6 },
    { id: 'BahrainSport1.bh', nameAr: 'البحرين الرياضية 1', nameEn: 'Bahrain Sport 1', country: 'BH', accessType: 'free', officialSourceOnly: false, officialWebsite: 'https://www.bna.bh', languages: ['ara'], priorityBoost: 6 },
    { id: 'ESPN.us', nameAr: 'ESPN الرياضية', nameEn: 'ESPN', country: 'US', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.espn.com/watch', languages: ['eng'], priorityBoost: 5 },
    { id: 'SkySportsMainEvent.uk', nameAr: 'Sky Sports Main Event', nameEn: 'Sky Sports Main Event', country: 'GB', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.skysports.com', languages: ['eng'], priorityBoost: 5 },
    { id: 'TNTSports1.uk', nameAr: 'TNT Sports 1', nameEn: 'TNT Sports 1', country: 'GB', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.discoveryplus.com/gb/sport', languages: ['eng'], priorityBoost: 4 },
    { id: 'Eurosport1.fr', nameAr: 'Eurosport 1', nameEn: 'Eurosport 1', country: 'FR', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.eurosport.com', languages: ['eng', 'fr'], priorityBoost: 4 },
    { id: 'DAZN1.uk', nameAr: 'DAZN Sports', nameEn: 'DAZN', country: 'GB', accessType: 'subscription_required', officialSourceOnly: true, officialWebsite: 'https://www.dazn.com', languages: ['eng'], priorityBoost: 4 },
  ];

  function registerOfficialSportsDirectory(logoById?: Map<string, string>): { imported: number; updated: number } {
    let imported = 0;
    let updated = 0;
    for (const sp of OFFICIAL_SPORTS_NETWORKS) {
      // Only add official directory entry if it requires subscription/official portal OR hasn't been discovered with open stream
      const existing = liveTvEngine.channels.find(
        (c) =>
          (c.tvgId && c.tvgId.toLowerCase() === sp.id.toLowerCase()) ||
          normalizeChannelCanonicalKey(c.nameEn, c.country) === normalizeChannelCanonicalKey(sp.nameEn, sp.country)
      );
      if (existing) {
        let changed = false;
        if (!existing.isSportsNetwork) { existing.isSportsNetwork = true; changed = true; }
        if (!existing.officialWebsite) { existing.officialWebsite = sp.officialWebsite; changed = true; }
        if (!existing.accessType) { existing.accessType = sp.accessType; changed = true; }
        if (existing.servers.length === 0 && sp.officialSourceOnly) {
          existing.officialSourceOnly = true;
          existing.healthCategory = 'subscription_required';
          changed = true;
        }
        if (changed) updated += 1;
        continue;
      }

      if (!sp.officialSourceOnly) {
        // Wait for free stream via M3U/iptv-org rather than adding empty streamless entry unless official
        continue;
      }

      const status = mergeDiscoveredChannelCandidate({
        tvgId: sp.id,
        nameAr: sp.nameAr,
        nameEn: sp.nameEn,
        logoUrl: logoById?.get(sp.id) || sp.logoUrl || '',
        country: sp.country,
        groupTitle: 'Sports',
        languages: sp.languages,
        sourceRegistry: 'Official Sports Directory',
        categoryOverride: 'sports',
        officialWebsite: sp.officialWebsite,
        accessType: sp.accessType,
        officialSourceOnly: true,
        isSportsNetwork: true,
        healthCategory: 'subscription_required',
        isFeatured: sp.country === 'QA',
        priorityBoost: sp.priorityBoost,
      });
      if (status === 'imported') imported += 1;
      else if (status === 'updated') updated += 1;
    }
    return { imported, updated };
  }

  async function runOpenSourceLiveDiscovery(scope: 'all' | 'countries' | 'sports' = 'all'): Promise<{
    imported: number;
    updated: number;
    total: number;
    countriesCount: number;
  }> {
    if (isLiveTvDiscovering) {
      return {
        imported: 0,
        updated: 0,
        total: liveTvEngine.channels.length,
        countriesCount: computeCountryStats().length,
      };
    }
    isLiveTvDiscovering = true;
    let imported = 0;
    let updated = 0;

    const ARAB_COUNTRY_CODES = ['qa', 'ae', 'sa', 'kw', 'bh', 'om', 'eg', 'jo', 'lb', 'sy', 'iq', 'ps', 'ma', 'dz', 'tn', 'ly', 'sd', 'ye'];
    const GLOBAL_COUNTRY_CODES = ['us', 'gb', 'ca', 'fr', 'de', 'it', 'es', 'pt', 'nl', 'tr', 'gr', 'ru', 'in', 'pk', 'jp', 'kr', 'cn', 'au', 'br', 'mx', 'ar', 'za'];
    const CATEGORY_SLUGS: Array<{ slug: string; cat: LiveCategoryKey }> = [
      { slug: 'sports', cat: 'sports' },
      { slug: 'news', cat: 'news' },
      { slug: 'movies', cat: 'movies' },
      { slug: 'series', cat: 'series' },
      { slug: 'kids', cat: 'kids' },
      { slug: 'animation', cat: 'anime' },
      { slug: 'documentary', cat: 'documentary' },
      { slug: 'religious', cat: 'religious' },
      { slug: 'music', cat: 'music' },
      { slug: 'entertainment', cat: 'entertainment' },
      { slug: 'education', cat: 'educational' },
      { slug: 'business', cat: 'business' },
      { slug: 'general', cat: 'general' },
    ];

    const feedsToFetch: Array<{ url: string; countryHint: string; sourceRegistry: string; categoryOverride?: LiveCategoryKey }> = [];

    if (scope === 'sports') {
      feedsToFetch.push(
        { url: 'https://iptv-org.github.io/iptv/categories/sports.m3u', countryHint: '', sourceRegistry: 'iptv-org Sports', categoryOverride: 'sports' },
        { url: 'https://iptv-org.github.io/iptv/countries/qa.m3u', countryHint: 'QA', sourceRegistry: 'iptv-org QA', categoryOverride: 'qatar' },
        { url: 'https://iptv-org.github.io/iptv/countries/ae.m3u', countryHint: 'AE', sourceRegistry: 'iptv-org AE', categoryOverride: 'gulf' },
        { url: 'https://iptv-org.github.io/iptv/countries/sa.m3u', countryHint: 'SA', sourceRegistry: 'iptv-org SA', categoryOverride: 'gulf' }
      );
    } else {
      for (const cc of ARAB_COUNTRY_CODES) {
        feedsToFetch.push({
          url: `https://iptv-org.github.io/iptv/countries/${cc}.m3u`,
          countryHint: cc.toUpperCase(),
          sourceRegistry: `iptv-org ${cc.toUpperCase()}`,
          categoryOverride: cc === 'qa' ? 'qatar' : ['ae', 'sa', 'kw', 'bh', 'om'].includes(cc) ? 'gulf' : 'arabic',
        });
      }
      feedsToFetch.push({
        url: 'https://iptv-org.github.io/iptv/languages/ara.m3u',
        countryHint: '',
        sourceRegistry: 'iptv-org Arabic',
        categoryOverride: 'arabic',
      });
      for (const cc of GLOBAL_COUNTRY_CODES) {
        feedsToFetch.push({
          url: `https://iptv-org.github.io/iptv/countries/${cc}.m3u`,
          countryHint: cc.toUpperCase(),
          sourceRegistry: `iptv-org ${cc.toUpperCase()}`,
        });
      }
      if (scope === 'all') {
        for (const item of CATEGORY_SLUGS) {
          feedsToFetch.push({
            url: `https://iptv-org.github.io/iptv/categories/${item.slug}.m3u`,
            countryHint: '',
            sourceRegistry: `iptv-org ${item.slug}`,
            categoryOverride: item.cat,
          });
        }
      }
    }

    try {
      // 1) Fetch full iptv-org JSON APIs (channels, streams, logos, countries) + curated M3U feeds
      const [metaBundleRes] = await Promise.allSettled([
        Promise.all([
          fetch('https://iptv-org.github.io/api/channels.json', { signal: AbortSignal.timeout(18000) }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
          fetch('https://iptv-org.github.io/api/streams.json', { signal: AbortSignal.timeout(18000) }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
          fetch('https://iptv-org.github.io/api/logos.json', { signal: AbortSignal.timeout(18000) }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
          fetch('https://iptv-org.github.io/api/countries.json', { signal: AbortSignal.timeout(15000) }).then((r) => (r.ok ? r.json() : [])).catch(() => []),
        ]),
      ]);

      const metaById = new Map<string, { name?: string; country?: string; categories?: string[]; languages?: string[]; website?: string }>();
      const logoById = new Map<string, string>();

      if (metaBundleRes.status === 'fulfilled') {
        const [rawChannels, rawStreams, rawLogos, rawCountries] = metaBundleRes.value as [
          Array<{ id?: string; name?: string; country?: string; categories?: string[]; languages?: string[]; website?: string; is_nsfw?: boolean }>,
          Array<{ channel?: string; url?: string; quality?: string; status?: string }>,
          Array<{ channel?: string; url?: string }>,
          Array<{ code?: string; name?: string; flag?: string }>
        ];

        for (const c of rawCountries || []) {
          if (c.code && c.name) {
            iptvCountryNamesCache.set(c.code.toUpperCase(), { nameEn: c.name, flag: c.flag });
          }
        }
        for (const l of rawLogos || []) {
          if (l.channel && l.url && !logoById.has(l.channel)) {
            logoById.set(l.channel, l.url);
          }
        }
        for (const ch of rawChannels || []) {
          if (!ch.id || ch.is_nsfw) continue;
          metaById.set(ch.id, {
            name: ch.name,
            country: ch.country,
            categories: ch.categories,
            languages: ch.languages,
            website: ch.website,
          });
        }

        // Ingest streams directly matched with channels API (prioritize Arab, QA, Sports, then Global up to memory budget)
        if (scope === 'all' || scope === 'countries') {
          const arabSet = new Set(ARAB_COUNTRY_CODES.map((c) => c.toUpperCase()));
          const sortedStreams = [...(rawStreams || [])].sort((a, b) => {
            const ma = a.channel ? metaById.get(a.channel) : undefined;
            const mb = b.channel ? metaById.get(b.channel) : undefined;
            const score = (m?: { country?: string; categories?: string[] }) =>
              m?.country === 'QA' ? 4 : arabSet.has((m?.country || '').toUpperCase()) ? 3 : m?.categories?.includes('sports') ? 2 : 1;
            return score(mb) - score(ma);
          });

          for (const st of sortedStreams.slice(0, 3500)) {
            if (!st.channel || !st.url) continue;
            const meta = metaById.get(st.channel);
            if (!meta) continue;
            if (scope === 'countries' && !meta.country) continue;
            const status = mergeDiscoveredChannelCandidate({
              tvgId: st.channel,
              nameAr: meta.name || st.channel,
              nameEn: meta.name || st.channel,
              logoUrl: logoById.get(st.channel) || '',
              country: meta.country,
              groupTitle: (meta.categories || []).join(' '),
              languages: meta.languages || [],
              streamUrl: st.url,
              sourceRegistry: 'iptv-org API',
              officialWebsite: meta.website,
              qualityHint: st.quality || undefined,
              isFeatured: meta.country === 'QA',
              priorityBoost: meta.country === 'QA' ? 8 : ['AE', 'SA', 'KW', 'BH', 'OM'].includes(meta.country || '') ? 4 : 0,
            });
            if (status === 'imported') imported += 1;
            else if (status === 'updated') updated += 1;
          }
        }
      }

      // 2) Fetch M3U feeds in controlled batches of 8 so no timeouts overload runtime
      for (let i = 0; i < feedsToFetch.length; i += 8) {
        const batch = feedsToFetch.slice(i, i + 8);
        const batchResults = await Promise.allSettled(
          batch.map(async (feed) => {
            const safeUrl = await assertSafePublicUrl(feed.url);
            const r = await fetch(safeUrl.toString(), { signal: AbortSignal.timeout(12000) });
            if (!r.ok) return { feed, entries: [] };
            const text = await r.text();
            return {
              feed,
              entries: parseM3uPlaylistText(text, {
                sourceRegistry: feed.sourceRegistry,
                countryHint: feed.countryHint,
                categoryOverride: feed.categoryOverride,
              }),
            };
          })
        );

        for (const outcome of batchResults) {
          if (outcome.status !== 'fulfilled') continue;
          const { feed, entries } = outcome.value;
          for (const entry of entries) {
            if (liveTvEngine.channels.length >= 7500) break;
            const meta = entry.tvgId ? metaById.get(entry.tvgId) : undefined;
            const logoUrl = entry.logoUrl || (entry.tvgId ? logoById.get(entry.tvgId) : '') || '';
            const status = mergeDiscoveredChannelCandidate({
              tvgId: entry.tvgId,
              nameAr: entry.name,
              nameEn: entry.name,
              logoUrl,
              country: entry.country || meta?.country || feed.countryHint,
              groupTitle: `${entry.groupTitle} ${(meta?.categories || []).join(' ')}`,
              languages: meta?.languages || (entry.language ? [entry.language] : []),
              streamUrl: entry.streamUrl,
              sourceRegistry: feed.sourceRegistry,
              categoryOverride:
                feed.categoryOverride === 'qatar' || feed.countryHint === 'QA'
                  ? 'qatar'
                  : feed.categoryOverride === 'sports'
                    ? 'sports'
                    : undefined,
              officialWebsite: meta?.website,
              isFeatured: feed.countryHint === 'QA',
              priorityBoost: feed.countryHint === 'QA' ? 8 : feed.categoryOverride === 'gulf' ? 4 : 0,
            });
            if (status === 'imported') imported += 1;
            else if (status === 'updated') updated += 1;
          }
        }
      }

      // 3) Register Official Sports Networks directory truthfully
      const spRes = registerOfficialSportsDirectory(logoById);
      imported += spRes.imported;
      updated += spRes.updated;

      // 4) Refresh any enabled custom admin M3U feeds without caps
      for (const custom of liveTvEngine.customM3uSources.filter((s) => s.enabled)) {
        try {
          const safeUrl = await assertSafePublicUrl(custom.url);
          const r = await fetch(safeUrl.toString(), { signal: AbortSignal.timeout(15000) });
          if (!r.ok) continue;
          const text = await r.text();
          const entries = parseM3uPlaylistText(text, { sourceRegistry: custom.name });
          for (const entry of entries) {
            const status = mergeDiscoveredChannelCandidate({
              tvgId: entry.tvgId,
              nameAr: entry.name,
              nameEn: entry.name,
              logoUrl: entry.logoUrl,
              country: entry.country,
              groupTitle: entry.groupTitle,
              languages: entry.language ? [entry.language] : [],
              streamUrl: entry.streamUrl,
              sourceRegistry: custom.name,
            });
            if (status === 'imported') imported += 1;
            else if (status === 'updated') updated += 1;
          }
          custom.lastSyncedAt = new Date().toISOString();
        } catch {
          // continue cleanly
        }
      }

      // Renumber stably by sortOrder & priority
      liveTvEngine.channels.sort((a, b) => a.sortOrder - b.sortOrder || a.nameEn.localeCompare(b.nameEn));
      liveTvEngine.channels.forEach((ch, idx) => {
        ch.channelNumber = idx + 1;
      });
      const nowStr = new Date().toISOString();
      liveTvEngine.lastDiscoveryAt = nowStr;
      if (scope === 'countries' || scope === 'all') liveTvEngine.lastCountriesSyncAt = nowStr;
      if (scope === 'sports' || scope === 'all') liveTvEngine.lastSportsSyncAt = nowStr;
      appendLiveSyncLog(
        `discover_${scope}`,
        imported,
        updated,
        0,
        `Discovered ${imported} new channels, updated ${updated} across ${computeCountryStats().length} countries`
      );
      persistLiveTvState();
    } catch (err) {
      appendLiveSyncLog('discover_error', imported, updated, 0, err instanceof Error ? err.message : 'Discovery failed');
      persistLiveTvState();
    } finally {
      isLiveTvDiscovering = false;
    }

    return {
      imported,
      updated,
      total: liveTvEngine.channels.length,
      countriesCount: computeCountryStats().length,
    };
  }

  async function probeSingleStreamUrl(rawUrl: string): Promise<{
    ok: boolean;
    responseTimeMs: number;
    healthCategory: LiveHealthCategory;
    accessTypeHint?: LiveAccessType;
    error?: string;
  }> {
    const started = Date.now();
    try {
      const safe = await assertSafePublicUrl(rawUrl);
      const urlStr = safe.toString();
      const lowerPath = urlStr.toLowerCase().split('?')[0];
      const wantsBodyVerify = lowerPath.endsWith('.m3u8') || lowerPath.endsWith('.mpd') || lowerPath.endsWith('.m3u');

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5500);
      try {
        let resp = await fetch(urlStr, {
          method: wantsBodyVerify ? 'GET' : 'HEAD',
          redirect: 'follow',
          signal: controller.signal,
        });
        if (!wantsBodyVerify && (resp.status === 405 || resp.status === 501 || resp.status === 403)) {
          resp = await fetch(urlStr, {
            method: 'GET',
            headers: { Range: 'bytes=0-1024' },
            redirect: 'follow',
            signal: controller.signal,
          });
        }
        const elapsed = Date.now() - started;

        if (resp.status === 451) {
          return { ok: false, responseTimeMs: elapsed, healthCategory: 'geo_blocked', accessTypeHint: 'geo_blocked', error: 'HTTP 451 Geo-blocked' };
        }
        if (resp.status === 401 || resp.status === 403) {
          return { ok: false, responseTimeMs: elapsed, healthCategory: 'subscription_required', accessTypeHint: 'subscription_required', error: `HTTP ${resp.status} Restricted` };
        }
        if (!resp.ok && resp.status !== 206) {
          return { ok: false, responseTimeMs: elapsed, healthCategory: 'temporarily_offline', error: `HTTP ${resp.status}` };
        }

        const ctype = (resp.headers.get('content-type') || '').toLowerCase();
        if (ctype.includes('text/html') && (wantsBodyVerify || lowerPath.endsWith('.mp4') || lowerPath.endsWith('.ts'))) {
          return { ok: false, responseTimeMs: elapsed, healthCategory: 'incompatible', error: 'Returned HTML instead of video/manifest' };
        }

        if (wantsBodyVerify) {
          const text = await resp.text().catch(() => '');
          const sample = text.slice(0, 600).trim();
          const lowerSample = sample.toLowerCase();
          if (lowerSample.startsWith('<!doctype html') || lowerSample.startsWith('<html')) {
            return { ok: false, responseTimeMs: elapsed, healthCategory: 'incompatible', error: 'Manifest URL returned HTML error page' };
          }
          if (lowerPath.endsWith('.m3u8') && !sample.includes('#EXTM3U')) {
            return { ok: false, responseTimeMs: elapsed, healthCategory: 'incompatible', error: 'Invalid HLS manifest (missing #EXTM3U)' };
          }
          if (lowerPath.endsWith('.mpd') && !lowerSample.includes('<mpd')) {
            return { ok: false, responseTimeMs: elapsed, healthCategory: 'incompatible', error: 'Invalid DASH MPD manifest' };
          }
        }

        return { ok: true, responseTimeMs: elapsed, healthCategory: 'available' };
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      return {
        ok: false,
        responseTimeMs: Date.now() - started,
        healthCategory: 'temporarily_offline',
        error: err instanceof Error ? err.message : 'Unreachable',
      };
    }
  }

  async function runLiveTvHealthChecks(
    limitCount = 60,
    onlyFailed = false
  ): Promise<{ checked: number; healthy: number; broken: number }> {
    if (isLiveTvCheckingHealth || liveTvEngine.channels.length === 0) {
      return { checked: 0, healthy: 0, broken: 0 };
    }
    isLiveTvCheckingHealth = true;
    let checked = 0;
    let healthy = 0;
    let broken = 0;

    try {
      const candidates = liveTvEngine.channels.filter((c) => {
        if (c.isActive === false || c.servers.length === 0) return false;
        if (onlyFailed) {
          return c.status === 'offline' || c.status === 'error' || c.healthStatus === 'broken' || c.healthStatus === 'offline';
        }
        return true;
      });

      const targets = [...candidates]
        .sort((a, b) => (a.lastCheckedAt || '').localeCompare(b.lastCheckedAt || ''))
        .slice(0, Math.min(200, Math.max(5, limitCount)));

      for (let i = 0; i < targets.length; i += 8) {
        const batch = targets.slice(i, i + 8);
        await Promise.all(
          batch.map(async (ch) => {
            let bestHealthy: LiveServerEntry | null = null;
            let bestAnyError = '';
            let lastHealthCat: LiveHealthCategory = 'temporarily_offline';
            let lastAccessHint: LiveAccessType | undefined;

            for (const srv of ch.servers.slice(0, 4)) {
              const probe = await probeSingleStreamUrl(srv.url);
              srv.responseTimeMs = probe.responseTimeMs;
              srv.lastCheckedAt = new Date().toISOString();
              srv.status = probe.ok ? 'live' : 'offline';
              srv.healthStatus = probe.ok
                ? probe.responseTimeMs > 3500
                  ? 'degraded'
                  : 'healthy'
                : 'broken';
              if (probe.ok && !bestHealthy) {
                bestHealthy = srv;
              } else if (!probe.ok) {
                lastHealthCat = probe.healthCategory;
                if (probe.accessTypeHint) lastAccessHint = probe.accessTypeHint;
                if (probe.error) bestAnyError = probe.error;
              }
            }

            // Auto-promote healthy backup server without changing ch.id
            ch.servers.sort((a, b) => {
              const rank = (s: LiveServerEntry) =>
                s.healthStatus === 'healthy' ? 0 : s.healthStatus === 'degraded' ? 1 : s.healthStatus === 'unknown' ? 2 : 3;
              const diff = rank(a) - rank(b);
              if (diff !== 0) return diff;
              return (a.responseTimeMs ?? 9999) - (b.responseTimeMs ?? 9999);
            });

            if (bestHealthy) {
              ch.streamUrl = bestHealthy.url;
              ch.streamType = bestHealthy.streamType;
              ch.status = 'live';
              ch.healthStatus = bestHealthy.healthStatus;
              ch.healthCategory = 'available';
              ch.lastResponseMs = bestHealthy.responseTimeMs;
              ch.lastError = undefined;
              healthy += 1;
            } else {
              ch.status = 'offline';
              ch.healthStatus = 'offline';
              ch.healthCategory = lastHealthCat;
              if (lastAccessHint) ch.accessType = lastAccessHint;
              ch.lastError = bestAnyError || 'Stream unreachable';
              broken += 1;
            }
            ch.lastCheckedAt = new Date().toISOString();
            checked += 1;
          })
        );
      }

      liveTvEngine.lastHealthCheckAt = new Date().toISOString();
      appendLiveSyncLog(
        onlyFailed ? 'retry_failed_health' : 'health_check',
        0,
        healthy,
        broken,
        `Checked ${checked} channels (${healthy} live, ${broken} offline)`
      );
      persistLiveTvState();
    } finally {
      isLiveTvCheckingHealth = false;
    }

    return { checked, healthy, broken };
  }

  function computeCountryStats(): Array<CountryMetaInfo & { totalCount: number; playableCount: number }> {
    const excludedSet = new Set(liveTvEngine.excludedIds);
    const map = new Map<string, CountryMetaInfo & { totalCount: number; playableCount: number }>();
    for (const ch of liveTvEngine.channels) {
      if (excludedSet.has(ch.id) || excludedSet.has(ch.canonicalId) || ch.isActive === false) continue;
      const meta = getCountryInfo(ch.country);
      const cur = map.get(meta.code) || { ...meta, totalCount: 0, playableCount: 0 };
      cur.totalCount += 1;
      if (ch.status === 'live' && !ch.officialSourceOnly && (ch.streamUrl || ch.embedUrl)) {
        cur.playableCount += 1;
      }
      map.set(meta.code, cur);
    }
    const arabPriority = ['QA', 'SA', 'AE', 'KW', 'BH', 'OM', 'EG', 'JO', 'LB', 'MA', 'DZ', 'TN', 'IQ', 'SY', 'PS'];
    return Array.from(map.values()).sort((a, b) => {
      const ia = arabPriority.indexOf(a.code);
      const ib = arabPriority.indexOf(b.code);
      if (ia !== -1 || ib !== -1) {
        if (ia === -1) return 1;
        if (ib === -1) return -1;
        return ia - ib;
      }
      return b.playableCount - a.playableCount || b.totalCount - a.totalCount || a.nameEn.localeCompare(b.nameEn);
    });
  }

  function buildLiveTvDiagnosticsPayload() {
    const excludedSet = new Set(liveTvEngine.excludedIds);
    const active = liveTvEngine.channels.filter((c) => !excludedSet.has(c.id) && !excludedSet.has(c.canonicalId));
    const healthyCount = active.filter((c) => c.status === 'live' && !c.officialSourceOnly).length;
    const brokenCount = active.filter((c) => c.status === 'offline' || c.status === 'error').length;
    const playableCount = active.filter((c) => c.status === 'live' && (Boolean(c.streamUrl) || Boolean(c.embedUrl)) && !c.officialSourceOnly).length;
    const subscriptionOnlyCount = active.filter((c) => c.accessType === 'subscription_required' || c.officialSourceOnly).length;
    const geoBlockedCount = active.filter((c) => c.accessType === 'geo_blocked' || c.healthCategory === 'geo_blocked').length;
    const sportsChannels = active.filter((c) => c.isSportsNetwork || c.category === 'sports' || c.categories.includes('sports'));
    const countryStats = computeCountryStats();
    const epgChannelsCount = Object.keys(liveTvEngine.epgByChannel).length;

    return {
      autoDiscoveryEnabled: liveTvEngine.autoDiscoveryEnabled,
      paused: liveTvEngine.paused,
      isDiscovering: isLiveTvDiscovering,
      isCheckingHealth: isLiveTvCheckingHealth,
      isSyncingEpg: isLiveTvSyncingEpg,
      discoveryIntervalMinutes: liveTvEngine.discoveryIntervalMinutes,
      healthIntervalMinutes: liveTvEngine.healthIntervalMinutes,
      epgIntervalMinutes: liveTvEngine.epgIntervalMinutes,
      totalChannels: active.length,
      healthyCount,
      brokenCount,
      playableCount,
      subscriptionOnlyCount,
      geoBlockedCount,
      countriesCount: countryStats.length,
      epgChannelsCount,
      excludedCount: liveTvEngine.excludedIds.length,
      lastDiscoveryAt: liveTvEngine.lastDiscoveryAt,
      lastHealthCheckAt: liveTvEngine.lastHealthCheckAt,
      lastEpgSyncAt: liveTvEngine.lastEpgSyncAt,
      lastCountriesSyncAt: liveTvEngine.lastCountriesSyncAt,
      lastSportsSyncAt: liveTvEngine.lastSportsSyncAt,
      countryStats,
      sportsBreakdown: {
        total: sportsChannels.length,
        free: sportsChannels.filter((c) => c.accessType === 'free' && !c.officialSourceOnly && c.status === 'live').length,
        subscriptionRequired: sportsChannels.filter((c) => c.accessType === 'subscription_required').length,
        officialOnly: sportsChannels.filter((c) => Boolean(c.officialSourceOnly)).length,
        geoBlocked: sportsChannels.filter((c) => c.accessType === 'geo_blocked').length,
      },
      customM3uSources: liveTvEngine.customM3uSources,
      customEpgSources: liveTvEngine.customEpgSources,
      syncLogs: liveTvEngine.syncLogs.slice(0, 30),
    };
  }

  async function importXmltvEpgFromUrl(epgUrl: string): Promise<{ channels: number; programs: number }> {
    const safeUrl = await assertSafePublicUrl(epgUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 18000);
    try {
      const resp = await fetch(safeUrl.toString(), { signal: controller.signal });
      if (!resp.ok) {
        throw new Error(`XMLTV feed returned HTTP ${resp.status}`);
      }
      const buf = Buffer.from(await resp.arrayBuffer());
      let xmlStr = '';
      if (safeUrl.pathname.toLowerCase().endsWith('.gz') || (buf[0] === 0x1f && buf[1] === 0x8b)) {
        xmlStr = zlib.gunzipSync(buf).toString('utf-8');
      } else {
        xmlStr = buf.toString('utf-8');
      }
      const parsed = parseXmltvSafe(xmlStr);
      for (const [chKey, programs] of Object.entries(parsed.byChannel)) {
        liveTvEngine.epgByChannel[chKey] = programs;
      }
      liveTvEngine.lastEpgSyncAt = new Date().toISOString();
      appendLiveSyncLog('epg_sync', parsed.programCount, parsed.channelCount, 0, `Imported ${parsed.programCount} XMLTV programs for ${parsed.channelCount} channels`);
      persistLiveTvState();
      return { channels: parsed.channelCount, programs: parsed.programCount };
    } finally {
      clearTimeout(timer);
    }
  }

  function resolveChannelEpgList(channelId: string): EpgProgramRecord[] {
    const ch = liveTvEngine.channels.find((c) => c.id === channelId || c.canonicalId === channelId);
    const keysToTry = [
      channelId,
      ch?.epgId,
      ch?.tvgId,
      ch?.canonicalId,
    ].filter((k): k is string => Boolean(k));

    for (const k of keysToTry) {
      if (liveTvEngine.epgByChannel[k]?.length) {
        return liveTvEngine.epgByChannel[k];
      }
    }
    const lowerSet = new Set(keysToTry.map((k) => k.toLowerCase()));
    for (const [epgKey, list] of Object.entries(liveTvEngine.epgByChannel)) {
      if (lowerSet.has(epgKey.toLowerCase()) && list.length) {
        return list;
      }
    }
    return [];
  }

  function normalizeLiveSearchServer(val: string): string {
    return val
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670]/g, '')
      .replace(/[أإآ]/g, 'ا')
      .replace(/ى/g, 'ي')
      .replace(/ة/g, 'ه')
      .trim();
  }

  function inferChannelIdentityFromInput(opts: {
    name?: string;
    url?: string;
    tvgCountry?: string;
    language?: string;
    groupTitle?: string;
  }): {
    name: string;
    countryCode: string;
    altNames: string[];
    network: string;
  } {
    const urlStr = String(opts.url || '').trim();
    const rawName = String(opts.name || '').trim();
    let inferredName = rawName;
    let countryCode = String(opts.tvgCountry || '').trim().toUpperCase().slice(0, 2);
    const altNames: string[] = [];
    let network = '';

    const combined = `${rawName} ${urlStr} ${opts.groupTitle || ''}`.toLowerCase();

    // Known broadcast signatures (based on metadata/URL slug, NEVER CDN IP geolocation)
    if (/(daserste|derste247|_de\/|ard\.de|zdf\.de|dw\.com)/i.test(combined)) {
      if (/daserste|derste247/i.test(combined)) {
        inferredName = rawName || 'Das Erste';
        altNames.push('Das Erste HD', 'ARD Das Erste', 'الأولى الألمانية');
        network = 'ARD';
      }
      if (!countryCode || countryCode === 'INT') countryCode = 'DE';
    } else if (/france24|tf1|arte\.tv|_fr\//i.test(combined)) {
      if (!countryCode || countryCode === 'INT') countryCode = 'FR';
    } else if (/bbc|itv|skysports|skynews|_uk\//i.test(combined)) {
      if (!countryCode || countryCode === 'INT') countryCode = 'GB';
    } else if (/aljazeera|alkass|bein|qtv|rayyan|\.qa\b/i.test(combined)) {
      if (!countryCode || countryCode === 'INT') countryCode = 'QA';
    } else if (/alarabiya|mbc|ssc|rotana|\.sa\b/i.test(combined)) {
      if (!countryCode || countryCode === 'INT') countryCode = 'SA';
    } else if (/adsports|dubaisports|abu\s*dhabi|\.ae\b/i.test(combined)) {
      if (!countryCode || countryCode === 'INT') countryCode = 'AE';
    } else if (/ontime|dmc|cbc|nile|\.eg\b/i.test(combined)) {
      if (!countryCode || countryCode === 'INT') countryCode = 'EG';
    } else if (/trt|atv|showtv|\.tr\b/i.test(combined)) {
      if (!countryCode || countryCode === 'INT') countryCode = 'TR';
    }

    if (!countryCode) {
      const slugCountry = urlStr.match(/[/_.-](de|fr|uk|gb|qa|sa|ae|eg|kw|bh|om|jo|lb|ma|dz|tn|tr|es|it|nl|us|ca)(?:[/_.-]|$)/i);
      if (slugCountry?.[1]) {
        countryCode = slugCountry[1].toUpperCase() === 'UK' ? 'GB' : slugCountry[1].toUpperCase();
      }
    }

    if (!inferredName && urlStr) {
      try {
        const u = new URL(urlStr);
        const segs = u.pathname.split('/').filter((s) => s && !/^(hls|live|master\.m3u8|index\.m3u8|playlist\.m3u8)$/i.test(s) && !/^\d+$/.test(s));
        const slug = segs[segs.length - 1] || u.hostname;
        inferredName = slug
          .replace(/\.[a-z0-9]{2,5}$/i, '')
          .replace(/[_-]+/g, ' ')
          .replace(/\b\w/g, (ch) => ch.toUpperCase())
          .trim() || 'Live Channel';
      } catch {
        inferredName = 'Live Channel';
      }
    }

    return {
      name: inferredName || 'Live Channel',
      countryCode: countryCode || 'INT',
      altNames,
      network,
    };
  }

  function parseUniversalLiveSourceText(
    rawText: string,
    opts: { fileName?: string; baseUrl?: string; categoryOverride?: LiveCategoryKey }
  ): {
    kind: 'hls_master_playlist' | 'channel_list';
    entries: Array<{
      tvgId: string;
      name: string;
      logoUrl: string;
      groupTitle: string;
      country: string;
      language: string;
      streamUrl: string;
      streamType: 'hls' | 'dash' | 'html5' | 'youtube' | 'embed';
      quality?: string;
      isEmbed?: boolean;
    }>;
  } {
    const content = String(rawText || '').trim();
    const fname = String(opts.fileName || '').toLowerCase();
    const resolveUrl = (u: string) => resolvePlaylistEntryUrl(u, opts.baseUrl);
    const out: Array<{
      tvgId: string;
      name: string;
      logoUrl: string;
      groupTitle: string;
      country: string;
      language: string;
      streamUrl: string;
      streamType: 'hls' | 'dash' | 'html5' | 'youtube' | 'embed';
      quality?: string;
      isEmbed?: boolean;
    }> = [];

    // Guard: NEVER split an HLS master/media playlist (#EXT-X-STREAM-INF / #EXT-X-TARGETDURATION) into channels!
    const hasAbrTags = /#EXT-X-(?:STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE|ENDLIST)/i.test(content);
    const hasIptvExtinf = /#EXTINF:[^\n]*(?:tvg-|group-title)/i.test(content);
    if (hasAbrTags && !hasIptvExtinf) {
      if (opts.baseUrl && /^https?:\/\//i.test(opts.baseUrl)) {
        const ident = inferChannelIdentityFromInput({ url: opts.baseUrl });
        out.push({
          tvgId: '',
          name: ident.name,
          logoUrl: '',
          groupTitle: opts.categoryOverride || 'general',
          country: ident.countryCode,
          language: '',
          streamUrl: opts.baseUrl,
          streamType: 'hls',
        });
      }
      return { kind: 'hls_master_playlist', entries: out };
    }

    // 1. JSON format
    if (fname.endsWith('.json') || (content.startsWith('{') || content.startsWith('['))) {
      try {
        const parsed = JSON.parse(content) as unknown;
        const arr = Array.isArray(parsed)
          ? parsed
          : Array.isArray((parsed as { channels?: unknown[] })?.channels)
            ? (parsed as { channels: unknown[] }).channels
            : Array.isArray((parsed as { items?: unknown[] })?.items)
              ? (parsed as { items: unknown[] }).items
              : [];
        for (const item of arr as Array<Record<string, unknown>>) {
          const url = resolveUrl(String(item.streamUrl || item.url || item.embedUrl || item.link || ''));
          if (!url) continue;
          const ident = inferChannelIdentityFromInput({
            name: String(item.name || item.nameEn || item.nameAr || item.title || ''),
            url,
            tvgCountry: String(item.country || ''),
          });
          out.push({
            tvgId: String(item.tvgId || item.epgId || ''),
            name: ident.name,
            logoUrl: String(item.logoUrl || item.logo || ''),
            groupTitle: String(item.category || item.group || opts.categoryOverride || ''),
            country: ident.countryCode,
            language: String(item.language || ''),
            streamUrl: url,
            streamType: detectLiveStreamFormat(url),
            quality: item.quality ? String(item.quality) : undefined,
          });
        }
        if (out.length > 0) return { kind: 'channel_list', entries: out };
      } catch {
        // fallback to line parser
      }
    }

    // 2. HTML <iframe / <video / <a links
    if (fname.endsWith('.html') || fname.endsWith('.htm') || /<(?:iframe|video|source|a)\b/i.test(content)) {
      const mRegex = /<(?:iframe|video|source)\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
      let match: RegExpExecArray | null;
      while ((match = mRegex.exec(content)) !== null) {
        const u = resolveUrl(match[1]);
        if (!u) continue;
        const ident = inferChannelIdentityFromInput({ url: u });
        out.push({
          tvgId: '',
          name: ident.name,
          logoUrl: '',
          groupTitle: opts.categoryOverride || '',
          country: ident.countryCode,
          language: '',
          streamUrl: u,
          streamType: /<iframe/i.test(match[0]) ? 'embed' : detectLiveStreamFormat(u),
          isEmbed: /<iframe/i.test(match[0]),
        });
      }
      const urlMatches = content.match(/https?:\/\/[^\s"'<>]+(?:\.m3u8|\.mpd|\.mp4)/gi) || [];
      for (const u of urlMatches) {
        if (!out.some((x) => x.streamUrl === u)) {
          const ident = inferChannelIdentityFromInput({ url: u });
          out.push({
            tvgId: '',
            name: ident.name,
            logoUrl: '',
            groupTitle: opts.categoryOverride || '',
            country: ident.countryCode,
            language: '',
            streamUrl: u,
            streamType: detectLiveStreamFormat(u),
          });
        }
      }
      if (out.length > 0) return { kind: 'channel_list', entries: out };
    }

    // 3. M3U / M3U8 playlist
    if (content.includes('#EXTM3U') || content.includes('#EXTINF')) {
      const m3uEntries = parseM3uPlaylistText(content, {
        sourceRegistry: opts.fileName || 'Uploaded File',
        categoryOverride: opts.categoryOverride,
        baseUrl: opts.baseUrl,
      });
      for (const e of m3uEntries) {
        const ident = inferChannelIdentityFromInput({
          name: e.name,
          url: e.streamUrl,
          tvgCountry: e.country,
          groupTitle: e.groupTitle,
        });
        out.push({
          ...e,
          name: ident.name,
          country: ident.countryCode,
          streamType: detectLiveStreamFormat(e.streamUrl),
        });
      }
      return { kind: 'channel_list', entries: out };
    }

    // 4. XML / CSV / TXT line-by-line
    if (fname.endsWith('.xml') || /<(?:channel|item|stream)\b/i.test(content)) {
      const urls = content.match(/https?:\/\/[^\s"'<>]+/gi) || [];
      for (const u of urls) {
        if (/\.(png|jpg|jpeg|svg|webp)$/i.test(u)) continue;
        const ident = inferChannelIdentityFromInput({ url: u });
        out.push({
          tvgId: '',
          name: ident.name,
          logoUrl: '',
          groupTitle: opts.categoryOverride || '',
          country: ident.countryCode,
          language: '',
          streamUrl: u,
          streamType: detectLiveStreamFormat(u),
        });
      }
      return { kind: 'channel_list', entries: out };
    }

    // CSV or TXT ("Name,URL" or "Name | URL" or bare URLs)
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#')) continue;
      if (/^(?:name|channel|title)\s*[,;|]/i.test(line)) continue;
      const parts = line.split(/\s*[|,;\t]\s*/).map((p) => p.trim());
      if (parts.length >= 2 && /^https?:\/\//i.test(parts[1])) {
        const ident = inferChannelIdentityFromInput({ name: parts[0], url: parts[1], tvgCountry: parts[2] });
        out.push({
          tvgId: '',
          name: ident.name,
          logoUrl: parts[3] && /^https?:\/\//i.test(parts[3]) ? parts[3] : '',
          groupTitle: parts[4] || opts.categoryOverride || '',
          country: ident.countryCode,
          language: '',
          streamUrl: parts[1],
          streamType: detectLiveStreamFormat(parts[1]),
        });
      } else {
        const urlHit = line.match(/https?:\/\/[^\s"'<>]+/i)?.[0];
        if (urlHit) {
          const prefixName = line.replace(urlHit, '').replace(/[-–:|,]+$/, '').trim();
          const ident = inferChannelIdentityFromInput({ name: prefixName, url: urlHit });
          out.push({
            tvgId: '',
            name: ident.name,
            logoUrl: '',
            groupTitle: opts.categoryOverride || '',
            country: ident.countryCode,
            language: '',
            streamUrl: urlHit,
            streamType: detectLiveStreamFormat(urlHit),
          });
        }
      }
    }

    return { kind: 'channel_list', entries: out };
  }

  function serializeCompactChannel(ch: DiscoveredLiveChannelRecord, nowIso: string) {
    const programs = resolveChannelEpgList(ch.id);
    let currentProgram: EpgProgramRecord | undefined;
    let nextProgram: EpgProgramRecord | undefined;
    if (programs.length > 0) {
      const curIdx = programs.findIndex((p) => p.startUtc <= nowIso && p.endUtc > nowIso);
      if (curIdx >= 0) {
        currentProgram = programs[curIdx];
        nextProgram = programs[curIdx + 1];
      } else {
        nextProgram = programs.find((p) => p.startUtc > nowIso);
      }
    }
    return {
      id: ch.id,
      canonicalId: ch.canonicalId,
      tvgId: ch.tvgId,
      channelNumber: ch.channelNumber,
      nameAr: ch.nameAr,
      nameEn: ch.nameEn,
      altNames: ch.altNames,
      network: ch.network,
      logoUrl: ch.logoUrl,
      backdropUrl: ch.backdropUrl,
      country: ch.country,
      countryFlag: ch.countryFlag,
      countryNameAr: ch.countryNameAr,
      countryNameEn: ch.countryNameEn,
      category: ch.category,
      categories: ch.categories,
      languages: ch.languages,
      streamType: ch.streamType,
      streamUrl: ch.streamUrl,
      embedUrl: ch.embedUrl,
      youtubeChannelId: ch.youtubeChannelId,
      serverCount: Array.isArray(ch.servers) ? ch.servers.length : 1,
      status: ch.status,
      healthStatus: ch.healthStatus,
      healthCategory: ch.healthCategory,
      publishStatus: ch.publishStatus || (ch.isActive === false ? 'hidden' : 'published'),
      accessType: ch.accessType,
      officialSourceOnly: ch.officialSourceOnly,
      isSportsNetwork: ch.isSportsNetwork,
      iframeMode: ch.iframeMode,
      sortOrder: ch.sortOrder,
      isFeatured: ch.isFeatured,
      isActive: ch.isActive,
      isManual: ch.isManual,
      manualLock: ch.manualLock,
      currentProgram,
      nextProgram,
    };
  }

  app.get('/api/livetv/channels', async (req: Request, res: Response) => {
    const nowIso = new Date().toISOString();
    const excludedSet = new Set(liveTvEngine.excludedIds);
    const countryFilter = String(req.query.country || '').trim().toUpperCase();
    const categoryFilter = String(req.query.category || '').trim().toLowerCase();
    const accessFilter = String(req.query.accessType || '').trim().toLowerCase();
    const networkFilter = String(req.query.network || '').trim().toLowerCase();
    const languageFilter = String(req.query.language || '').trim().toLowerCase();
    const publishStatusFilter = String(req.query.publishStatus || '').trim().toLowerCase();
    const healthFilter = String(req.query.healthFilter || '').trim().toLowerCase();
    const sourceOriginFilter = String(req.query.sourceOrigin || '').trim().toLowerCase();
    const hasServersFilter = String(req.query.hasServers || '').trim().toLowerCase();
    const multiServerOnly = String(req.query.multiServer || '').trim() === 'true';
    const playableOnly = String(req.query.playableOnly || '').trim() === 'true';
    const searchQuery = normalizeLiveSearchServer(String(req.query.search || ''));
    const sortBy = String(req.query.sort || 'sortOrder').trim();
    const wantAll = String(req.query.all || '').trim() === '1';
    const compactMode = String(req.query.compact || '1').trim() !== '0';

    let includeHidden = false;
    if (String(req.query.includeHidden || '').trim() === '1') {
      const auth = await verifyAdminBearerToken(req).catch(() => ({ ok: false as const }));
      if (auth.ok) includeHidden = true;
    }

    const rawLimit = Number(req.query.limit || 30);
    const limitCount = wantAll
      ? Math.max(1, liveTvEngine.channels.length)
      : Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(200, Math.floor(rawLimit))
        : 30;
    const rawCursor = Number(req.query.cursor || 0);
    const cursorOffset = wantAll ? 0 : (Number.isFinite(rawCursor) && rawCursor >= 0 ? Math.floor(rawCursor) : 0);

    // Published visibility rule: NEVER hide published channels just because stream health is 'checking' or 'unverified'.
    const activePool = liveTvEngine.channels.filter((c) => {
      if (excludedSet.has(c.id) || excludedSet.has(c.canonicalId)) return includeHidden;
      const pub = c.publishStatus || (c.isActive === false ? 'hidden' : 'published');
      if (includeHidden) return true;
      return c.isActive !== false && pub === 'published';
    });

    const categoryCounts: Record<string, number> = { all: activePool.length };
    for (const ch of activePool) {
      const cats = new Set<string>([ch.category, ...(ch.categories || [])]);
      for (const cat of cats) {
        categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
      }
    }

    const filtered = activePool
      .filter((c) => (countryFilter && countryFilter !== 'ALL' ? (c.country || '').toUpperCase() === countryFilter : true))
      .filter((c) =>
        categoryFilter && categoryFilter !== 'all'
          ? c.category === categoryFilter || c.categories.includes(categoryFilter as LiveCategoryKey)
          : true
      )
      .filter((c) => (accessFilter && accessFilter !== 'all' ? (c.accessType || 'free') === accessFilter : true))
      .filter((c) =>
        networkFilter
          ? `${c.nameAr} ${c.nameEn} ${c.network || ''}`.toLowerCase().includes(networkFilter)
          : true
      )
      .filter((c) =>
        languageFilter
          ? (c.languages || []).some((l) => l.toLowerCase() === languageFilter)
          : true
      )
      .filter((c) => {
        if (!publishStatusFilter || publishStatusFilter === 'all') return true;
        const pub = c.publishStatus || (c.isActive === false ? 'hidden' : 'published');
        return pub === publishStatusFilter;
      })
      .filter((c) => {
        if (!healthFilter || healthFilter === 'all') return true;
        if (healthFilter === 'healthy') return c.status === 'live' || c.healthStatus === 'healthy';
        if (healthFilter === 'broken') return c.status === 'offline' || c.status === 'error' || c.healthStatus === 'broken' || c.healthStatus === 'offline';
        if (healthFilter === 'unverified') return c.healthStatus === 'unknown' || c.status === 'checking' || c.healthCategory === 'unverified';
        return true;
      })
      .filter((c) => {
        if (!sourceOriginFilter || sourceOriginFilter === 'all') return true;
        if (sourceOriginFilter === 'manual') return Boolean(c.isManual);
        if (sourceOriginFilter === 'uploaded') return (c.servers || []).some((s) => /upload|file|m3u|import/i.test(String(s.sourceOrigin || s.sourceRegistry || '')));
        if (sourceOriginFilter === 'auto') return !c.isManual;
        return true;
      })
      .filter((c) => {
        const srvLen = Array.isArray(c.servers) ? c.servers.length : (c.streamUrl || c.embedUrl ? 1 : 0);
        if (hasServersFilter === 'yes') return srvLen > 0;
        if (hasServersFilter === 'no') return srvLen === 0;
        return true;
      })
      .filter((c) => (multiServerOnly ? (Array.isArray(c.servers) ? c.servers.length : 0) >= 2 : true))
      .filter((c) => (playableOnly ? c.status === 'live' && !c.officialSourceOnly && Boolean(c.streamUrl || c.embedUrl) : true))
      .filter((c) => {
        if (!searchQuery) return true;
        const hay = normalizeLiveSearchServer(
          `${c.id} ${c.canonicalId} ${c.tvgId || ''} ${c.channelNumber || ''} ${c.nameAr} ${c.nameEn} ${(c.altNames || []).join(' ')} ${c.network || ''} ${c.country || ''} ${c.countryNameAr || ''} ${c.countryNameEn || ''} ${c.category} ${c.description || ''}`
        );
        return hay.includes(searchQuery);
      });

    if (sortBy === 'name') {
      filtered.sort((a, b) => (a.nameAr || a.nameEn).localeCompare(b.nameAr || b.nameEn));
    } else if (sortBy === 'number') {
      filtered.sort((a, b) => (a.channelNumber || 99999) - (b.channelNumber || 99999));
    } else {
      filtered.sort((a, b) => (a.sortOrder ?? 9999) - (b.sortOrder ?? 9999));
    }

    const slice = filtered.slice(cursorOffset, cursorOffset + limitCount);
    const nextCursor = cursorOffset + slice.length < filtered.length ? cursorOffset + slice.length : null;

    const serialized = slice.map((ch) => {
      if (compactMode && !wantAll && !includeHidden) {
        return serializeCompactChannel(ch, nowIso);
      }
      const programs = resolveChannelEpgList(ch.id);
      let currentProgram: EpgProgramRecord | undefined;
      let nextProgram: EpgProgramRecord | undefined;
      if (programs.length > 0) {
        const curIdx = programs.findIndex((p) => p.startUtc <= nowIso && p.endUtc > nowIso);
        if (curIdx >= 0) {
          currentProgram = programs[curIdx];
          nextProgram = programs[curIdx + 1];
        } else {
          nextProgram = programs.find((p) => p.startUtc > nowIso);
        }
      }
      return {
        ...ch,
        publishStatus: ch.publishStatus || (ch.isActive === false ? 'hidden' : 'published'),
        currentProgram,
        nextProgram,
      };
    });

    res.json({
      channels: serialized,
      excludedIds: liveTvEngine.excludedIds,
      total: filtered.length,
      activeTotal: activePool.length,
      limit: limitCount,
      cursor: cursorOffset,
      nextCursor,
      hasMore: nextCursor !== null,
      categoryCounts,
      lastDiscoveryAt: liveTvEngine.lastDiscoveryAt,
      lastHealthCheckAt: liveTvEngine.lastHealthCheckAt,
      lastEpgSyncAt: liveTvEngine.lastEpgSyncAt,
      lastCountriesSyncAt: liveTvEngine.lastCountriesSyncAt,
      lastSportsSyncAt: liveTvEngine.lastSportsSyncAt,
    });
  });

  app.get('/api/livetv/channels/:channelId', (req: Request, res: Response) => {
    const channelId = decodeURIComponent(String(req.params.channelId || '').trim());
    const found = liveTvEngine.channels.find(
      (c) => c.id === channelId || c.canonicalId === channelId
    );
    if (!found) {
      res.status(404).json({ error: 'Channel not found' });
      return;
    }
    const nowIso = new Date().toISOString();
    const programs = resolveChannelEpgList(found.id);
    let currentProgram: EpgProgramRecord | undefined;
    let nextProgram: EpgProgramRecord | undefined;
    if (programs.length > 0) {
      const curIdx = programs.findIndex((p) => p.startUtc <= nowIso && p.endUtc > nowIso);
      if (curIdx >= 0) {
        currentProgram = programs[curIdx];
        nextProgram = programs[curIdx + 1];
      } else {
        nextProgram = programs.find((p) => p.startUtc > nowIso);
      }
    }
    res.json({
      ok: true,
      channel: {
        ...found,
        currentProgram,
        nextProgram,
      },
    });
  });

  app.get('/api/livetv/countries', (_req: Request, res: Response) => {
    const countries = computeCountryStats();
    res.json({ countries, totalCountries: countries.length });
  });

  app.get('/api/livetv/diagnostics', (_req: Request, res: Response) => {
    res.json(buildLiveTvDiagnosticsPayload());
  });

  app.get('/api/livetv/epg/:channelId', (req: Request, res: Response) => {
    const channelId = decodeURIComponent(String(req.params.channelId || '').trim());
    const dateParam = String(req.query.date || '').trim();
    const dayOffset = req.query.dayOffset !== undefined ? Number(req.query.dayOffset) : null;

    const allPrograms = resolveChannelEpgList(channelId);
    const nowIso = new Date().toISOString();

    let filtered = allPrograms;
    if (dateParam) {
      filtered = allPrograms.filter((p) => p.startUtc.slice(0, 10) === dateParam);
    } else if (dayOffset !== null && Number.isFinite(dayOffset) && dayOffset >= 0 && dayOffset <= 6) {
      const targetDate = addDaysIso(getTodayIsoDate(), dayOffset);
      filtered = allPrograms.filter((p) => p.startUtc.slice(0, 10) === targetDate);
    }

    const currentProgram = allPrograms.find((p) => p.startUtc <= nowIso && p.endUtc > nowIso) || null;
    const nextProgram = allPrograms.find((p) => p.startUtc > (currentProgram?.endUtc || nowIso)) || null;

    res.json({
      channelId,
      available: allPrograms.length > 0,
      currentProgram,
      nextProgram,
      programs: filtered,
    });
  });

  app.get('/api/livetv/status', (_req: Request, res: Response) => {
    res.json(buildLiveTvDiagnosticsPayload());
  });

  app.post('/api/livetv/discover', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const result = await runOpenSourceLiveDiscovery('all');
    const healthSample = await runLiveTvHealthChecks(40, false);
    res.json({ ok: true, ...result, healthSample });
  });

  app.post('/api/livetv/discover-countries', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const result = await runOpenSourceLiveDiscovery('countries');
    const healthSample = await runLiveTvHealthChecks(40, false);
    res.json({ ok: true, ...result, healthSample });
  });

  app.post('/api/livetv/discover-sports', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const result = await runOpenSourceLiveDiscovery('sports');
    const healthSample = await runLiveTvHealthChecks(30, false);
    res.json({ ok: true, ...result, healthSample });
  });

  app.post('/api/livetv/full-sync', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const discovery = await runOpenSourceLiveDiscovery('all');
    const health = await runLiveTvHealthChecks(60, false);
    let epgSynced = 0;
    for (const feed of liveTvEngine.customEpgSources.filter((e) => e.enabled)) {
      try {
        const s = await importXmltvEpgFromUrl(feed.url);
        epgSynced += s.programs;
        feed.lastSyncedAt = new Date().toISOString();
      } catch {
        // continue
      }
    }
    persistLiveTvState();
    res.json({ ok: true, discovery, health, epgSynced });
  });

  app.post('/api/livetv/check-health', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const limitCount = Number((req.body as { limit?: number })?.limit || 60);
    const result = await runLiveTvHealthChecks(limitCount, false);
    res.json({ ok: true, ...result });
  });

  app.post('/api/livetv/retry-failed', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const limitCount = Number((req.body as { limit?: number })?.limit || 80);
    const result = await runLiveTvHealthChecks(limitCount, true);
    res.json({ ok: true, ...result });
  });

  // V7.7 Smart Add Channel Analyzer
  app.post('/api/livetv/smart-analyze', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      input?: string;
      url?: string;
      content?: string;
      fileName?: string;
      baseUrl?: string;
      categoryOverride?: LiveCategoryKey;
    };
    const raw = String(body.input || body.url || body.content || '').trim();
    if (!raw) {
      res.status(400).json({ error: 'Provide a stream URL, embed code, or file snippet to analyze.' });
      return;
    }

    const baseUrl = String(body.baseUrl || body.url || '').trim() || undefined;
    const singleIframeSrcMatch = !/^https?:\/\//i.test(raw)
      ? raw.match(/<iframe\b[^>]*\bsrc\s*=\s*(["'])(https?:\/\/[^"']+)\1/i)
      : null;
    const isSingleIframeSnippet =
      Boolean(singleIframeSrcMatch) && (raw.match(/<iframe\b/gi) || []).length === 1;
    const singleUrlMatch = /^https?:\/\/\S+$/i.test(raw) || isSingleIframeSnippet;
    const extractedSingleUrl = singleIframeSrcMatch?.[2]
      ? singleIframeSrcMatch[2].replace(/&amp;/gi, '&').trim()
      : raw;
    let urlToInspect = singleUrlMatch ? extractedSingleUrl : '';
    let contentToParse = singleUrlMatch ? '' : raw;

    if (singleUrlMatch) {
      try {
        const safeUrl = await assertSafePublicUrl(extractedSingleUrl);
        urlToInspect = safeUrl.toString();
        const ctrl = new AbortController();
        const tmr = setTimeout(() => ctrl.abort(), 8000);
        try {
          const r = await fetch(urlToInspect, {
            method: 'GET',
            headers: { Range: 'bytes=0-32768' },
            redirect: 'follow',
            signal: ctrl.signal,
          });
          const ctype = (r.headers.get('content-type') || '').toLowerCase();
          const xfoRaw = r.headers.get('x-frame-options') || '';
          const cspRaw = r.headers.get('content-security-policy') || '';
          const xfo = xfoRaw.toUpperCase();
          const csp = cspRaw.toLowerCase();
          const cspFaMatch = cspRaw.match(/frame-ancestors\s+([^;]+)/i);
          const cspFrameAncestors = cspFaMatch ? cspFaMatch[1].trim() : '';
          const blocksFrame =
            xfo.includes('DENY') ||
            xfo.includes('SAMEORIGIN') ||
            (csp.includes('frame-ancestors') &&
              !csp.includes('frame-ancestors *') &&
              !csp.includes('frame-ancestors https:'));
          const bodySnippet = (await r.text().catch(() => '')).slice(0, 32768);
          const isHlsMaster = /#EXT-X-(?:STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE)/i.test(bodySnippet) && !/#EXTINF:[^\n]*tvg-/i.test(bodySnippet);
          const isIptvList = /#EXTINF:[^\n]*(?:tvg-|group-title)/i.test(bodySnippet) && !isHlsMaster;

          if (isIptvList) {
            contentToParse = bodySnippet;
          } else {
            const ident = inferChannelIdentityFromInput({ url: urlToInspect });
            const cInfo = getCountryInfo(ident.countryCode);
            const classified = classifyLiveChannelCategories(ident.name, body.categoryOverride || '', cInfo.code === 'INT' ? '' : cInfo.code, []);
            const streamType =
              isSingleIframeSnippet || (ctype.includes('text/html') && !bodySnippet.includes('#EXTM3U'))
                ? urlToInspect.includes('youtube') || urlToInspect.includes('youtu.be')
                  ? 'youtube'
                  : 'embed'
                : detectLiveStreamFormat(urlToInspect);
            const hostLower = safeUrl.hostname.toLowerCase();
            const knownOfficialHost = [
              'youtube.com', 'youtube-nocookie.com', 'youtu.be', 'vimeo.com', 'player.vimeo.com',
              'dailymotion.com', 'dai.ly', 'archive.org', 'cloudflarestream.com', 'videodelivery.net',
              'mediadelivery.net', 'bunnycdn.com', 'jwplayer.com', 'mux.com', 'streamable.com',
              'twitch.tv', 'player.twitch.tv',
            ].some((s) => hostLower === s || hostLower.endsWith(`.${s}`));
            const isHttp403Waf = r.status === 403;
            const serverCheckStatus = blocksFrame
              ? 'blocked_xfo_csp'
              : isHttp403Waf
                ? 'http_403_waf'
                : r.ok || r.status === 206
                  ? 'reachable'
                  : 'unreachable';
            const sandboxHintDetected =
              /disable sandbox|unsandbox|frameElement|sandbox attribute is not allowed/i.test(bodySnippet);
            const recommendedIframeMode: IframeCompatMode = blocksFrame
              ? knownOfficialHost
                ? 'official_external'
                : 'external_only'
              : knownOfficialHost
                ? 'verified_unsandboxed'
                : 'strict_sandbox';
            const canonicalKey = normalizeChannelCanonicalKey(ident.name, cInfo.code === 'INT' ? '' : cInfo.code);
            const matchedExisting = liveTvEngine.channels
              .filter((ch) => {
                const nq = normalizeLiveSearchServer(ident.name);
                return ch.canonicalId === canonicalKey || normalizeLiveSearchServer(ch.nameEn) === nq || normalizeLiveSearchServer(ch.nameAr) === nq;
              })
              .slice(0, 5)
              .map((ch) => ({
                id: ch.id,
                nameAr: ch.nameAr,
                nameEn: ch.nameEn,
                country: ch.country,
                category: ch.category,
                serverCount: ch.servers.length,
              }));

            res.json({
              ok: true,
              kind: isHlsMaster ? 'hls_master_stream' : 'single_channel_stream',
              abrVariantCount: (bodySnippet.match(/#EXT-X-STREAM-INF/gi) || []).length,
              probe: {
                reachable: r.ok || r.status === 206 || isHttp403Waf,
                statusCode: r.status,
                contentType: ctype,
                corsAllowed: Boolean(r.headers.get('access-control-allow-origin')),
                blocksFrame,
                xFrameOptions: xfoRaw || undefined,
                cspFrameAncestors: cspFrameAncestors || undefined,
                serverCheckStatus,
                providerHost: hostLower,
                sandboxHintDetected,
                requiresAdminApproval: !knownOfficialHost && !blocksFrame,
                recommendedIframeMode,
              },
              recommendedChannel: {
                nameAr: ident.altNames.find((a) => /[\u0600-\u06FF]/.test(a)) || ident.name,
                nameEn: ident.name,
                altNames: ident.altNames,
                network: ident.network,
                country: cInfo.code,
                countryFlag: cInfo.flag,
                countryNameAr: cInfo.nameAr,
                countryNameEn: cInfo.nameEn,
                category: body.categoryOverride || classified.primary,
                categories: classified.all,
                streamType,
                streamUrl: streamType === 'embed' ? undefined : urlToInspect,
                embedUrl: streamType === 'embed' ? urlToInspect : undefined,
                iframeMode: streamType === 'embed' ? recommendedIframeMode : undefined,
                isSportsNetwork: classified.isSportsNetwork,
                publishStatus: 'published' as const,
                isActive: true,
                status: (r.ok || r.status === 206) ? ('live' as const) : ('checking' as const),
              },
              matchedExisting,
              parsedChannels: [],
            });
            return;
          }
        } finally {
          clearTimeout(tmr);
        }
      } catch (err) {
        const ident = inferChannelIdentityFromInput({ url: extractedSingleUrl });
        const cInfo = getCountryInfo(ident.countryCode);
        const classified = classifyLiveChannelCategories(ident.name, body.categoryOverride || '', cInfo.code === 'INT' ? '' : cInfo.code, []);
        const inferredType = isSingleIframeSnippet ? 'embed' : detectLiveStreamFormat(extractedSingleUrl);
        res.json({
          ok: true,
          kind: 'single_channel_stream',
          probe: {
            reachable: false,
            serverCheckStatus: 'unreachable',
            recommendedIframeMode: inferredType === 'embed' ? 'strict_sandbox' : undefined,
            error: err instanceof Error ? err.message : 'Probe timeout',
          },
          recommendedChannel: {
            nameAr: ident.name,
            nameEn: ident.name,
            altNames: ident.altNames,
            network: ident.network,
            country: cInfo.code,
            countryFlag: cInfo.flag,
            countryNameAr: cInfo.nameAr,
            countryNameEn: cInfo.nameEn,
            category: body.categoryOverride || classified.primary,
            categories: classified.all,
            streamType: inferredType,
            streamUrl: inferredType === 'embed' ? undefined : extractedSingleUrl,
            embedUrl: inferredType === 'embed' ? extractedSingleUrl : undefined,
            iframeMode: inferredType === 'embed' ? 'strict_sandbox' : undefined,
            publishStatus: 'published' as const,
            isActive: true,
            status: 'checking' as const,
          },
          matchedExisting: [],
          parsedChannels: [],
        });
        return;
      }
    }

    const parsedRes = parseUniversalLiveSourceText(contentToParse || raw, {
      fileName: body.fileName,
      baseUrl,
      categoryOverride: body.categoryOverride,
    });
    const candidates = parsedRes.entries.slice(0, 500).map((e, i) => {
      const cInfo = getCountryInfo(e.country);
      const classified = classifyLiveChannelCategories(e.name, e.groupTitle, cInfo.code === 'INT' ? '' : cInfo.code, e.language ? [e.language] : []);
      const ckey = normalizeChannelCanonicalKey(e.name, cInfo.code === 'INT' ? '' : cInfo.code);
      const existing = liveTvEngine.channels.find(
        (ch) => ch.canonicalId === ckey || (e.tvgId && ch.tvgId?.toLowerCase() === e.tvgId.toLowerCase())
      );
      return {
        index: i,
        name: e.name,
        tvgId: e.tvgId,
        logoUrl: e.logoUrl,
        country: cInfo.code,
        countryFlag: cInfo.flag,
        countryNameAr: cInfo.nameAr,
        countryNameEn: cInfo.nameEn,
        category: body.categoryOverride || classified.primary,
        streamUrl: e.streamUrl,
        streamType: e.streamType,
        matchStatus: existing ? 'exact_match' : 'new',
        matchedChannelId: existing?.id,
        matchedChannelName: existing ? (existing.nameAr || existing.nameEn) : undefined,
      };
    });

    res.json({
      ok: true,
      kind: parsedRes.kind,
      totalParsed: parsedRes.entries.length,
      parsedChannels: candidates,
      matchedExisting: candidates.filter((c) => c.matchedChannelId).slice(0, 10),
    });
  });

  // V7.7 Multi-File Channel Parser with Duplicate/Match Preview
  app.post('/api/livetv/parse-files', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      files?: Array<{ fileName?: string; content: string; baseUrl?: string }>;
      categoryOverride?: LiveCategoryKey;
    };
    const files = Array.isArray(body.files) ? body.files.slice(0, 20) : [];
    if (files.length === 0) {
      res.status(400).json({ error: 'Provide at least one file to parse.' });
      return;
    }

    const previewItems: Array<Record<string, unknown>> = [];
    const seenStreamUrls = new Set<string>();
    const fileSummaries: Array<{ fileName: string; kind: string; count: number }> = [];

    for (const f of files) {
      const fname = String(f.fileName || 'upload.m3u').slice(0, 120);
      const parsed = parseUniversalLiveSourceText(String(f.content || ''), {
        fileName: fname,
        baseUrl: f.baseUrl,
        categoryOverride: body.categoryOverride,
      });
      fileSummaries.push({ fileName: fname, kind: parsed.kind, count: parsed.entries.length });
      for (const e of parsed.entries) {
        if (previewItems.length >= 2500) break;
        const cInfo = getCountryInfo(e.country);
        const cc = cInfo.code === 'INT' ? '' : cInfo.code;
        const classified = classifyLiveChannelCategories(e.name, e.groupTitle, cc, e.language ? [e.language] : []);
        const canonicalId = normalizeChannelCanonicalKey(e.name, cc);
        const normName = normalizeLiveSearchServer(e.name);
        const exactMatch = liveTvEngine.channels.find(
          (c) =>
            c.canonicalId === canonicalId ||
            (e.tvgId && c.tvgId && c.tvgId.toLowerCase() === e.tvgId.toLowerCase()) ||
            normalizeLiveSearchServer(c.nameEn) === normName ||
            normalizeLiveSearchServer(c.nameAr) === normName
        );
        const serverUrlExists =
          seenStreamUrls.has(e.streamUrl) ||
          Boolean(exactMatch && exactMatch.servers.some((s) => s.url === e.streamUrl));
        seenStreamUrls.add(e.streamUrl);

        let matchStatus: 'new' | 'exact_match' | 'ambiguous_match' | 'duplicate' = 'new';
        let fuzzyMatch: DiscoveredLiveChannelRecord | undefined;
        if (serverUrlExists) {
          matchStatus = 'duplicate';
        } else if (exactMatch) {
          matchStatus = 'exact_match';
        } else if (normName.length >= 4) {
          fuzzyMatch = liveTvEngine.channels.find(
            (c) =>
              normalizeLiveSearchServer(c.nameEn).includes(normName) ||
              normName.includes(normalizeLiveSearchServer(c.nameEn))
          );
          if (fuzzyMatch) matchStatus = 'ambiguous_match';
        }

        const matched = exactMatch || fuzzyMatch;
        previewItems.push({
          rowId: `imp_${previewItems.length}_${Math.random().toString(36).slice(2, 6)}`,
          fileName: fname,
          tvgId: e.tvgId,
          nameAr: e.name,
          nameEn: e.name,
          logoUrl: e.logoUrl,
          country: cInfo.code,
          countryFlag: cInfo.flag,
          countryNameAr: cInfo.nameAr,
          countryNameEn: cInfo.nameEn,
          category: body.categoryOverride || classified.primary,
          groupTitle: e.groupTitle,
          language: e.language,
          streamUrl: e.streamUrl,
          streamType: e.streamType,
          quality: e.quality || 'Auto',
          isSportsNetwork: classified.isSportsNetwork,
          matchStatus,
          matchedChannelId: matched?.id,
          matchedChannelName: matched ? (matched.nameAr || matched.nameEn) : undefined,
        });
      }
    }

    res.json({ ok: true, files: fileSummaries, items: previewItems });
  });

  // V7.7 Bulk Channel Import with Merge Modes, Manual-Lock Guard & Snapshot Rollback
  app.post('/api/livetv/bulk-import', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      mode?: 'smart_merge' | 'add_new' | 'add_backup_servers' | 'replace_failed_servers';
      fileNames?: string[];
      publishImmediately?: boolean;
      items?: Array<{
        tvgId?: string;
        nameAr?: string;
        nameEn?: string;
        logoUrl?: string;
        country?: string;
        category?: LiveCategoryKey;
        language?: string;
        streamUrl: string;
        streamType?: 'hls' | 'html5' | 'dash' | 'embed' | 'youtube' | 'playlist';
        quality?: string;
        matchedChannelId?: string;
        sourceRegistry?: string;
      }>;
    };

    const mode = body.mode || 'smart_merge';
    const items = Array.isArray(body.items) ? body.items.slice(0, 2500) : [];
    if (items.length === 0) {
      res.status(400).json({ error: 'No items selected for import.' });
      return;
    }

    const importId = `imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const addedChannelIds: string[] = [];
    const addedServers: Array<{ channelId: string; serverId: string }> = [];
    const previousSnapshots: Array<{ channelId: string; snapshot: DiscoveredLiveChannelRecord }> = [];
    const snapshotted = new Set<string>();
    const snapshotChannel = (ch: DiscoveredLiveChannelRecord) => {
      if (snapshotted.has(ch.id)) return;
      snapshotted.add(ch.id);
      previousSnapshots.push({ channelId: ch.id, snapshot: JSON.parse(JSON.stringify(ch)) as DiscoveredLiveChannelRecord });
    };

    let addedCount = 0;
    let mergedCount = 0;
    let replacedCount = 0;
    let skippedCount = 0;

    for (const item of items) {
      const cleanUrl = String(item.streamUrl || '').trim();
      if (!cleanUrl || (!/^https?:\/\//i.test(cleanUrl) && !cleanUrl.startsWith('/uploads/'))) {
        skippedCount += 1;
        continue;
      }

      const fmt = item.streamType || detectLiveStreamFormat(cleanUrl);
      const serverObj: LiveServerEntry = {
        id: `srv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: item.sourceRegistry || 'Uploaded Source',
        label: `${item.sourceRegistry || 'Imported'} (${fmt.toUpperCase()})`,
        url: cleanUrl,
        streamType: fmt,
        quality: item.quality || 'Auto',
        language: item.language || undefined,
        status: 'checking',
        healthStatus: 'unknown',
        sourceRegistry: item.sourceRegistry || 'File Importer',
        sourceOrigin: 'uploaded_file',
        enabled: true,
      };

      const cInfo = getCountryInfo(item.country);
      const cc = cInfo.code === 'INT' ? '' : cInfo.code;
      const nameEn = String(item.nameEn || item.nameAr || 'Live Channel').trim();
      const nameAr = String(item.nameAr || item.nameEn || nameEn).trim();
      const canonicalId = normalizeChannelCanonicalKey(nameEn, cc);

      const target =
        (item.matchedChannelId ? liveTvEngine.channels.find((c) => c.id === item.matchedChannelId) : undefined) ||
        (mode !== 'add_new'
          ? liveTvEngine.channels.find(
              (c) =>
                c.canonicalId === canonicalId ||
                normalizeLiveSearchServer(c.nameEn) === normalizeLiveSearchServer(nameEn)
            )
          : undefined);

      if (target) {
        if (mode === 'add_backup_servers' || mode === 'smart_merge') {
          if (target.servers.some((s) => s.url === cleanUrl)) {
            skippedCount += 1;
            continue;
          }
          snapshotChannel(target);
          if (!target.manualLock && !target.logoUrl && item.logoUrl) {
            target.logoUrl = item.logoUrl;
          }
          if (body.publishImmediately !== false) {
            target.isActive = true;
            target.publishStatus = 'published';
          }
          if (target.servers.length < 15) {
            target.servers.push(serverObj);
            addedServers.push({ channelId: target.id, serverId: serverObj.id });
            if (!target.streamUrl && !target.manualLock) {
              target.streamUrl = cleanUrl;
              target.streamType = fmt;
              target.officialSourceOnly = false;
            }
            mergedCount += 1;
          } else {
            skippedCount += 1;
          }
          continue;
        }

        if (mode === 'replace_failed_servers') {
          const failedSrv = target.servers.find(
            (s) => !s.pinned && (s.status === 'offline' || s.status === 'error' || s.healthStatus === 'broken' || s.healthStatus === 'offline')
          );
          if (failedSrv) {
            snapshotChannel(target);
            failedSrv.previousUrl = failedSrv.url;
            failedSrv.url = cleanUrl;
            failedSrv.streamType = fmt;
            failedSrv.status = 'checking';
            failedSrv.healthStatus = 'unknown';
            if (target.streamUrl === failedSrv.previousUrl) {
              target.streamUrl = cleanUrl;
              target.streamType = fmt;
            }
            replacedCount += 1;
          } else if (!target.servers.some((s) => s.url === cleanUrl) && target.servers.length < 15) {
            snapshotChannel(target);
            target.servers.push(serverObj);
            addedServers.push({ channelId: target.id, serverId: serverObj.id });
            mergedCount += 1;
          } else {
            skippedCount += 1;
          }
          continue;
        }
      }

      if (mode === 'add_backup_servers' || mode === 'replace_failed_servers') {
        skippedCount += 1;
        continue;
      }

      // Create new channel
      const classified = classifyLiveChannelCategories(`${nameEn} ${nameAr}`, item.category || '', cc, item.language ? [item.language] : []);
      const uniqueSuffix = liveTvEngine.channels.some((c) => c.id === `live_${canonicalId}`)
        ? `_${Date.now().toString(36).slice(-4)}`
        : '';
      const chId = `live_${canonicalId}${uniqueSuffix}`;
      const newRec: DiscoveredLiveChannelRecord = {
        id: chId,
        canonicalId: `${canonicalId}${uniqueSuffix}`,
        tvgId: item.tvgId || undefined,
        nameAr,
        nameEn,
        logoUrl: item.logoUrl || '',
        country: cInfo.code,
        countryFlag: cInfo.flag,
        countryNameAr: cInfo.nameAr,
        countryNameEn: cInfo.nameEn,
        category: item.category || classified.primary,
        categories: classified.all,
        languages: item.language ? [item.language] : [],
        streamType: fmt,
        streamUrl: fmt === 'embed' ? undefined : cleanUrl,
        embedUrl: fmt === 'embed' ? cleanUrl : undefined,
        epgId: item.tvgId || canonicalId,
        status: 'live',
        healthStatus: 'unknown',
        healthCategory: 'unverified',
        publishStatus: body.publishImmediately !== false ? 'published' : 'draft',
        accessType: 'free',
        officialSourceOnly: false,
        isSportsNetwork: classified.isSportsNetwork,
        sortOrder: 40,
        isFeatured: false,
        isActive: body.publishImmediately !== false,
        isManual: true,
        servers: [{ ...serverObj, isDefault: true }],
      };
      liveTvEngine.channels.unshift(newRec);
      addedChannelIds.push(chId);
      addedCount += 1;
    }

    if (!liveTvEngine.importHistory) liveTvEngine.importHistory = [];
    liveTvEngine.importHistory.unshift({
      id: importId,
      importedAt: new Date().toISOString(),
      mode,
      fileNames: Array.isArray(body.fileNames) ? body.fileNames.slice(0, 20) : [],
      addedCount,
      mergedCount,
      replacedCount,
      skippedCount,
      addedChannelIds,
      addedServers,
      previousSnapshots: previousSnapshots.slice(0, 500),
      rolledBack: false,
    });
    liveTvEngine.importHistory = liveTvEngine.importHistory.slice(0, 30);

    liveTvEngine.channels.sort((a, b) => a.sortOrder - b.sortOrder || a.nameEn.localeCompare(b.nameEn));
    liveTvEngine.channels.forEach((ch, idx) => {
      ch.channelNumber = idx + 1;
    });
    appendLiveSyncLog('bulk_import', addedCount, mergedCount + replacedCount, skippedCount, `Bulk import (${mode}): +${addedCount} new, ${mergedCount} merged, ${replacedCount} replaced`);
    persistLiveTvState();

    res.json({
      ok: true,
      importId,
      addedCount,
      mergedCount,
      replacedCount,
      skippedCount,
      totalChannels: liveTvEngine.channels.length,
    });
  });

  app.get('/api/livetv/imports', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    res.json({
      imports: (liveTvEngine.importHistory || []).map((imp) => ({
        id: imp.id,
        importedAt: imp.importedAt,
        mode: imp.mode,
        fileNames: imp.fileNames,
        addedCount: imp.addedCount,
        mergedCount: imp.mergedCount,
        replacedCount: imp.replacedCount,
        skippedCount: imp.skippedCount,
        rolledBack: Boolean(imp.rolledBack),
      })),
    });
  });

  app.post('/api/livetv/imports/:importId/rollback', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const importId = String(req.params.importId || '').trim();
    const rec = (liveTvEngine.importHistory || []).find((i) => i.id === importId);
    if (!rec) {
      res.status(404).json({ error: 'Import record not found.' });
      return;
    }
    if (rec.rolledBack) {
      res.json({ ok: true, alreadyRolledBack: true });
      return;
    }

    const addedSet = new Set(rec.addedChannelIds);
    liveTvEngine.channels = liveTvEngine.channels.filter((c) => !addedSet.has(c.id));

    const snapMap = new Map(rec.previousSnapshots.map((s) => [s.channelId, s.snapshot]));
    liveTvEngine.channels = liveTvEngine.channels.map((c) => snapMap.get(c.id) || c);

    rec.rolledBack = true;
    appendLiveSyncLog('rollback_import', 0, rec.previousSnapshots.length, rec.addedChannelIds.length, `Rolled back import ${importId}`);
    persistLiveTvState();
    res.json({ ok: true, removedChannels: rec.addedChannelIds.length, restoredChannels: rec.previousSnapshots.length });
  });

  // V7.7 Unified Manual Channel Upsert / Delete / Hidden Channel Diagnosis & Repair
  app.post('/api/livetv/upsert-channel', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const ch = (req.body || {}) as Partial<DiscoveredLiveChannelRecord>;
    if (!ch.nameAr && !ch.nameEn) {
      res.status(400).json({ error: 'Channel name is required.' });
      return;
    }
    const cInfo = getCountryInfo(ch.country);
    const nameEn = String(ch.nameEn || ch.nameAr || '').trim();
    const nameAr = String(ch.nameAr || ch.nameEn || nameEn).trim();
    const cc = cInfo.code === 'INT' ? '' : cInfo.code;
    const canonicalId = ch.canonicalId || normalizeChannelCanonicalKey(nameEn, cc);
    const targetId = String(ch.id || `live_${canonicalId}`).trim();

    const publishStatus = ch.publishStatus || (ch.isActive === false ? 'hidden' : 'published');
    const isActive = publishStatus === 'published';

    // Never leave newly added channel excluded accidentally
    liveTvEngine.excludedIds = liveTvEngine.excludedIds.filter((x) => x !== targetId && x !== canonicalId);

    const rawServersInput = (Array.isArray(ch.servers) ? ch.servers : [])
      .map((s, idx) => ({
        id: s.id || s.serverId || `srv_${Date.now()}_${idx}`,
        serverId: s.serverId || s.id,
        name: s.name || s.label || `Server ${idx + 1}`,
        label: s.label || s.name || `Server ${idx + 1}`,
        url: String(s.url || '').trim(),
        streamType: s.streamType || detectLiveStreamFormat(String(s.url || '')),
        quality: s.quality || 'HD',
        language: s.language,
        status: s.status || 'live',
        healthStatus: s.healthStatus || 'unknown',
        sourceRegistry: s.sourceRegistry || 'Manual Admin',
        sourceOrigin: s.sourceOrigin || 'manual',
        priority: s.priority ?? idx + 1,
        pinned: Boolean(s.pinned),
        enabled: s.enabled !== false,
        isDefault: Boolean(s.isDefault),
        previousUrl: s.previousUrl,
        iframeMode:
          s.iframeMode &&
          ['auto', 'strict_sandbox', 'relaxed_sandbox', 'verified_unsandboxed', 'official_external', 'external_only'].includes(
            String(s.iframeMode)
          )
            ? (s.iframeMode as IframeCompatMode)
            : undefined,
      }))
      .filter((s) => Boolean(s.url));

    const firstEnabledIdx = rawServersInput.findIndex((s) => s.enabled !== false);
    const hasExplicitDefault = rawServersInput.some((s) => s.isDefault && s.enabled !== false);
    const defaultIdx = hasExplicitDefault
      ? rawServersInput.findIndex((s) => s.isDefault && s.enabled !== false)
      : firstEnabledIdx >= 0
        ? firstEnabledIdx
        : 0;
    const normalizedServers: LiveServerEntry[] = rawServersInput.map((s, idx) => ({
      ...s,
      isDefault: idx === defaultIdx,
    }));

    const defaultSrv =
      normalizedServers.find((s) => s.isDefault && s.enabled !== false) ||
      normalizedServers.find((s) => s.enabled !== false) ||
      normalizedServers[0];
    const primaryUrl = String(
      defaultSrv?.url || ch.embedUrl || ch.streamUrl || ''
    ).trim();
    const primaryType =
      defaultSrv?.streamType ||
      ch.streamType ||
      (primaryUrl ? detectLiveStreamFormat(primaryUrl) : 'hls');

    const record: DiscoveredLiveChannelRecord = {
      id: targetId,
      canonicalId,
      tvgId: ch.tvgId,
      channelNumber: ch.channelNumber,
      nameAr,
      nameEn,
      altNames: Array.isArray(ch.altNames) ? ch.altNames.slice(0, 15) : undefined,
      network: ch.network,
      logoUrl: ch.logoUrl || '',
      backdropUrl: ch.backdropUrl,
      country: cInfo.code,
      countryFlag: cInfo.flag,
      countryNameAr: cInfo.nameAr,
      countryNameEn: cInfo.nameEn,
      category: (ch.category || 'general') as LiveCategoryKey,
      categories: Array.isArray(ch.categories) && ch.categories.length > 0 ? ch.categories : [(ch.category || 'general') as LiveCategoryKey],
      languages: Array.isArray(ch.languages) ? ch.languages : [],
      streamType: primaryType,
      streamUrl: primaryType === 'embed' ? undefined : (primaryUrl || undefined),
      embedUrl: primaryType === 'embed' ? (primaryUrl || undefined) : undefined,
      youtubeChannelId: ch.youtubeChannelId,
      epgId: ch.epgId || ch.tvgId || canonicalId,
      epgSource: ch.epgSource,
      status: ch.status || 'live',
      healthStatus: ch.healthStatus || 'unknown',
      healthCategory: ch.healthCategory || (primaryUrl ? 'available' : 'unverified'),
      publishStatus,
      accessType: ch.accessType || 'free',
      officialSourceOnly: Boolean(ch.officialSourceOnly && !primaryUrl),
      isSportsNetwork: Boolean(ch.isSportsNetwork || ch.category === 'sports'),
      iframeMode:
        ch.iframeMode &&
        ['auto', 'strict_sandbox', 'relaxed_sandbox', 'verified_unsandboxed', 'official_external', 'external_only'].includes(
          String(ch.iframeMode)
        )
          ? (ch.iframeMode as IframeCompatMode)
          : undefined,
      sortOrder: typeof ch.sortOrder === 'number' ? ch.sortOrder : 5,
      description: ch.description,
      officialWebsite: ch.officialWebsite,
      isFeatured: Boolean(ch.isFeatured),
      isActive,
      isManual: true,
      manualLock: ch.manualLock !== undefined ? Boolean(ch.manualLock) : true,
      servers: normalizedServers,
      lastCheckedAt: new Date().toISOString(),
    };

    const existingIdx = liveTvEngine.channels.findIndex((c) => c.id === targetId || c.canonicalId === canonicalId);
    if (existingIdx >= 0) {
      liveTvEngine.channels[existingIdx] = record;
    } else {
      liveTvEngine.channels.unshift(record);
    }
    liveTvEngine.channels.sort((a, b) => a.sortOrder - b.sortOrder || a.nameEn.localeCompare(b.nameEn));
    liveTvEngine.channels.forEach((c, idx) => {
      c.channelNumber = idx + 1;
    });
    persistLiveTvState();
    res.json({ ok: true, channel: record });
  });

  app.delete('/api/livetv/channel/:id', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const targetId = decodeURIComponent(String(req.params.id || '').trim());
    const before = liveTvEngine.channels.length;
    liveTvEngine.channels = liveTvEngine.channels.filter((c) => c.id !== targetId && c.canonicalId !== targetId);
    if (before !== liveTvEngine.channels.length) {
      persistLiveTvState();
    }
    res.json({ ok: true, removed: before - liveTvEngine.channels.length });
  });

  app.get('/api/livetv/diagnose-hidden', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const excludedSet = new Set(liveTvEngine.excludedIds);
    const hiddenReasons: Array<{
      id: string;
      name: string;
      reasons: string[];
      hasStream: boolean;
      publishStatus: string;
    }> = [];

    for (const c of liveTvEngine.channels) {
      const reasons: string[] = [];
      const pub = c.publishStatus || (c.isActive === false ? 'hidden' : 'published');
      if (excludedSet.has(c.id) || excludedSet.has(c.canonicalId)) reasons.push('excludedIds');
      if (c.isActive === false) reasons.push('isActive_false');
      if (pub !== 'published') reasons.push(`publishStatus_${pub}`);
      if (!c.streamUrl && !c.embedUrl && !(c.servers && c.servers.length > 0)) reasons.push('missing_stream_url');
      if (reasons.length > 0) {
        hiddenReasons.push({
          id: c.id,
          name: c.nameAr || c.nameEn,
          reasons,
          hasStream: Boolean(c.streamUrl || c.embedUrl || c.servers?.length),
          publishStatus: pub,
        });
      }
    }

    res.json({
      totalChannels: liveTvEngine.channels.length,
      hiddenCount: hiddenReasons.length,
      items: hiddenReasons.slice(0, 120),
    });
  });

  app.post('/api/livetv/repair-hidden', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    let repaired = 0;
    for (const c of liveTvEngine.channels) {
      const hasPlayable = Boolean(c.streamUrl || c.embedUrl || (c.servers && c.servers.some((s) => Boolean(s.url))));
      if (c.isManual || hasPlayable) {
        let changed = false;
        if (c.isActive === false || (c.publishStatus && c.publishStatus === 'hidden')) {
          c.isActive = true;
          c.publishStatus = 'published';
          changed = true;
        }
        if (liveTvEngine.excludedIds.includes(c.id) && c.isManual) {
          liveTvEngine.excludedIds = liveTvEngine.excludedIds.filter((x) => x !== c.id);
          changed = true;
        }
        if (changed) repaired += 1;
      }
    }
    persistLiveTvState();
    res.json({ ok: true, repaired });
  });

  app.post('/api/livetv/upload-m3u8', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as { fileName?: string; content?: string; categoryOverride?: LiveCategoryKey };
    const content = String(body.content || '').trim();
    if (!content || content.length > 512 * 1024) {
      res.status(400).json({ error: 'Provide valid .m3u or .m3u8 content under 512KB.' });
      return;
    }

    const isDirectHlsManifest =
      /#EXT-X-(?:TARGETDURATION|STREAM-INF|MEDIA-SEQUENCE|VERSION)/i.test(content) &&
      !/#EXTINF:[^\n]*tvg-/i.test(content);

    if (isDirectHlsManifest) {
      const safeName = String(body.fileName || 'channel')
        .replace(/\.[^.]+$/, '')
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 32) || 'channel';
      const outName = `${safeName}_${Date.now()}.m3u8`;
      fs.writeFileSync(path.join(playlistsDir, outName), content, 'utf-8');
      res.json({
        ok: true,
        kind: 'hls_playlist',
        streamUrl: `/uploads/playlists/${outName}`,
        streamType: 'hls' as const,
        entries: [],
      });
      return;
    }

    const entries = parseM3uPlaylistText(content, {
      sourceRegistry: String(body.fileName || 'Uploaded M3U').replace(/[^a-zA-Z0-9_.\-\s]/g, '').slice(0, 60) || 'Uploaded M3U',
      categoryOverride: body.categoryOverride,
    });
    const firstUrl = entries[0]?.streamUrl || '';
    res.json({
      ok: true,
      kind: 'channel_list',
      streamUrl: firstUrl,
      streamType: firstUrl ? detectLiveStreamFormat(firstUrl) : ('hls' as const),
      entries,
    });
  });

  app.post('/api/livetv/parse-m3u', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      url?: string;
      m3uText?: string;
      name?: string;
      categoryOverride?: LiveCategoryKey;
    };
    const rawUrl = String(body.url || '').trim();
    const rawText = String(body.m3uText || '').trim();
    if (!rawUrl && !rawText) {
      res.status(400).json({ error: 'Provide either M3U URL or M3U playlist text.' });
      return;
    }

    try {
      let playlistText = rawText;
      const registryName = String(body.name || 'Custom M3U').trim();
      if (rawUrl) {
        const safeUrl = await assertSafePublicUrl(rawUrl);
        const r = await fetch(safeUrl.toString(), { signal: AbortSignal.timeout(15000) });
        if (!r.ok) {
          res.status(502).json({ error: `M3U URL returned HTTP ${r.status}` });
          return;
        }
        playlistText = await r.text();
      }

      const entries = parseM3uPlaylistText(playlistText, {
        sourceRegistry: registryName,
        categoryOverride: body.categoryOverride,
        baseUrl: rawUrl || undefined,
      });

      const candidates = entries.slice(0, 1200).map((entry, idx) => {
        const countryMeta = getCountryInfo(entry.country);
        const cc = countryMeta.code === 'INT' ? '' : countryMeta.code;
        const classified = classifyLiveChannelCategories(
          entry.name,
          entry.groupTitle || body.categoryOverride || '',
          cc,
          entry.language ? [entry.language] : []
        );
        return {
          candidateId: `cand_${idx}_${Buffer.from(entry.streamUrl).toString('base64').replace(/[^a-zA-Z0-9]/g, '').slice(0, 10)}`,
          tvgId: entry.tvgId,
          name: entry.name,
          logoUrl: entry.logoUrl,
          country: cc || countryMeta.code,
          countryFlag: countryMeta.flag,
          countryNameAr: countryMeta.nameAr,
          countryNameEn: countryMeta.nameEn,
          category: body.categoryOverride || classified.primary,
          groupTitle: entry.groupTitle,
          language: entry.language,
          streamUrl: entry.streamUrl,
          streamType: detectLiveStreamFormat(entry.streamUrl),
          isSportsNetwork: classified.isSportsNetwork,
        };
      });

      res.json({
        ok: true,
        registryName,
        totalParsed: entries.length,
        candidates,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'M3U parse failed' });
    }
  });

  app.post('/api/livetv/import-selected', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      candidates?: Array<{
        tvgId?: string;
        name: string;
        logoUrl?: string;
        country?: string;
        groupTitle?: string;
        language?: string;
        streamUrl: string;
        category?: LiveCategoryKey;
      }>;
      sourceRegistry?: string;
      categoryOverride?: LiveCategoryKey;
    };
    const list = Array.isArray(body.candidates) ? body.candidates : [];
    if (list.length === 0) {
      res.status(400).json({ error: 'Select at least one channel candidate to import.' });
      return;
    }
    const registryName = String(body.sourceRegistry || 'Selected M3U').trim();
    let imported = 0;
    let updated = 0;
    let skipped = 0;

    for (const item of list.slice(0, 1200)) {
      const status = mergeDiscoveredChannelCandidate({
        tvgId: item.tvgId,
        nameAr: item.name,
        nameEn: item.name,
        logoUrl: item.logoUrl,
        country: item.country,
        groupTitle: item.groupTitle || item.category,
        languages: item.language ? [item.language] : [],
        streamUrl: item.streamUrl,
        sourceRegistry: registryName,
        categoryOverride: body.categoryOverride || item.category,
      });
      if (status === 'imported') imported += 1;
      else if (status === 'updated') updated += 1;
      else skipped += 1;
    }

    liveTvEngine.channels.sort((a, b) => a.sortOrder - b.sortOrder || a.nameEn.localeCompare(b.nameEn));
    liveTvEngine.channels.forEach((ch, idx) => {
      ch.channelNumber = idx + 1;
    });
    appendLiveSyncLog('import_m3u', imported, updated, skipped, `Imported ${imported} / updated ${updated} selected from ${registryName}`);
    persistLiveTvState();
    res.json({ ok: true, imported, updated, skipped, total: liveTvEngine.channels.length });
  });

  app.post('/api/livetv/import-m3u', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      url?: string;
      m3uText?: string;
      name?: string;
      categoryOverride?: LiveCategoryKey;
    };
    const rawUrl = String(body.url || '').trim();
    const rawText = String(body.m3uText || '').trim();
    if (!rawUrl && !rawText) {
      res.status(400).json({ error: 'Provide either M3U URL or M3U playlist text.' });
      return;
    }

    try {
      let playlistText = rawText;
      const registryName = String(body.name || 'Custom M3U').trim();
      if (rawUrl) {
        const safeUrl = await assertSafePublicUrl(rawUrl);
        const r = await fetch(safeUrl.toString(), { signal: AbortSignal.timeout(15000) });
        if (!r.ok) {
          res.status(502).json({ error: `M3U URL returned HTTP ${r.status}` });
          return;
        }
        playlistText = await r.text();
        if (!liveTvEngine.customM3uSources.some((s) => s.url === rawUrl)) {
          liveTvEngine.customM3uSources.push({
            id: `m3u_${Date.now()}`,
            name: registryName || safeUrl.hostname,
            url: rawUrl,
            enabled: true,
            lastSyncedAt: new Date().toISOString(),
          });
        }
      }

      const entries = parseM3uPlaylistText(playlistText, {
        sourceRegistry: registryName,
        categoryOverride: body.categoryOverride,
        baseUrl: rawUrl || undefined,
      });
      let imported = 0;
      let updated = 0;
      for (const entry of entries) {
        const status = mergeDiscoveredChannelCandidate({
          tvgId: entry.tvgId,
          nameAr: entry.name,
          nameEn: entry.name,
          logoUrl: entry.logoUrl,
          country: entry.country,
          groupTitle: entry.groupTitle,
          languages: entry.language ? [entry.language] : [],
          streamUrl: entry.streamUrl,
          sourceRegistry: registryName,
          categoryOverride: body.categoryOverride,
        });
        if (status === 'imported') imported += 1;
        else if (status === 'updated') updated += 1;
      }

      liveTvEngine.channels.sort((a, b) => a.sortOrder - b.sortOrder || a.nameEn.localeCompare(b.nameEn));
      liveTvEngine.channels.forEach((ch, idx) => {
        ch.channelNumber = idx + 1;
      });
      appendLiveSyncLog('import_m3u', imported, updated, 0, `Imported ${imported} / updated ${updated} from ${registryName}`);
      persistLiveTvState();
      res.json({ ok: true, parsed: entries.length, imported, updated });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'M3U import failed' });
    }
  });

  app.post('/api/livetv/import-epg', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    if (isLiveTvSyncingEpg) {
      res.json({ ok: true, message: 'EPG sync already running' });
      return;
    }
    const body = (req.body || {}) as { url?: string; xmlText?: string; name?: string };
    const rawUrl = String(body.url || '').trim();
    const rawXml = String(body.xmlText || '').trim();
    if (!rawUrl && !rawXml) {
      res.status(400).json({ error: 'Provide either XMLTV URL (.xml / .xml.gz) or XMLTV content.' });
      return;
    }

    isLiveTvSyncingEpg = true;
    try {
      if (rawUrl) {
        const stats = await importXmltvEpgFromUrl(rawUrl);
        if (!liveTvEngine.customEpgSources.some((s) => s.url === rawUrl)) {
          liveTvEngine.customEpgSources.push({
            id: `epgsrc_${Date.now()}`,
            name: String(body.name || 'XMLTV EPG Feed').trim(),
            url: rawUrl,
            enabled: true,
            lastSyncedAt: new Date().toISOString(),
          });
        }
        persistLiveTvState();
        res.json({ ok: true, ...stats });
      } else {
        const parsed = parseXmltvSafe(rawXml);
        for (const [chKey, programs] of Object.entries(parsed.byChannel)) {
          liveTvEngine.epgByChannel[chKey] = programs;
        }
        liveTvEngine.lastEpgSyncAt = new Date().toISOString();
        appendLiveSyncLog('import_epg', parsed.programCount, parsed.channelCount, 0, `Imported ${parsed.programCount} XMLTV programs`);
        persistLiveTvState();
        res.json({ ok: true, channels: parsed.channelCount, programs: parsed.programCount });
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'XMLTV EPG import failed' });
    } finally {
      isLiveTvSyncingEpg = false;
    }
  });

  app.post('/api/livetv/exclude', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const id = String((req.body as { id?: string; canonicalId?: string })?.canonicalId || (req.body as { id?: string })?.id || '').trim();
    if (id && !liveTvEngine.excludedIds.includes(id)) {
      liveTvEngine.excludedIds.push(id);
      persistLiveTvState();
    }
    res.json({ ok: true, excludedIds: liveTvEngine.excludedIds });
  });

  app.post('/api/livetv/restore', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const id = String((req.body as { id?: string })?.id || '').trim();
    liveTvEngine.excludedIds = liveTvEngine.excludedIds.filter((x) => x !== id);
    persistLiveTvState();
    res.json({ ok: true, excludedIds: liveTvEngine.excludedIds });
  });

  app.post('/api/livetv/pause', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    liveTvEngine.paused = true;
    persistLiveTvState();
    res.json({ ok: true, paused: true });
  });

  app.post('/api/livetv/resume', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    liveTvEngine.paused = false;
    liveTvEngine.autoDiscoveryEnabled = true;
    persistLiveTvState();
    res.json({ ok: true, paused: false });
  });

  app.post('/api/livetv/settings', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const body = (req.body || {}) as {
      autoDiscoveryEnabled?: boolean;
      discoveryIntervalMinutes?: number;
      healthIntervalMinutes?: number;
      epgIntervalMinutes?: number;
    };
    if (body.autoDiscoveryEnabled !== undefined) {
      liveTvEngine.autoDiscoveryEnabled = Boolean(body.autoDiscoveryEnabled);
    }
    if (body.discoveryIntervalMinutes !== undefined) {
      liveTvEngine.discoveryIntervalMinutes = Math.min(1440, Math.max(15, Number(body.discoveryIntervalMinutes) || 360));
    }
    if (body.healthIntervalMinutes !== undefined) {
      liveTvEngine.healthIntervalMinutes = Math.min(1440, Math.max(5, Number(body.healthIntervalMinutes) || 360));
    }
    if (body.epgIntervalMinutes !== undefined) {
      liveTvEngine.epgIntervalMinutes = Math.min(1440, Math.max(15, Number(body.epgIntervalMinutes) || 720));
    }
    persistLiveTvState();
    res.json({ ok: true });
  });

  app.get('/api/livetv/export.m3u', (_req: Request, res: Response) => {
    const excludedSet = new Set(liveTvEngine.excludedIds);
    const lines = ['#EXTM3U'];
    for (const ch of liveTvEngine.channels) {
      if (excludedSet.has(ch.id) || excludedSet.has(ch.canonicalId) || !ch.streamUrl) continue;
      lines.push(
        `#EXTINF:-1 tvg-id="${ch.tvgId || ch.canonicalId}" tvg-name="${ch.nameEn}" tvg-logo="${ch.logoUrl || ''}" group-title="${ch.category}",${ch.nameAr || ch.nameEn}`
      );
      lines.push(ch.streamUrl);
    }
    res.setHeader('Content-Type', 'audio/x-mpegurl; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="cinemax-livetv.m3u"');
    res.send(lines.join('\n'));
  });

  app.get('/api/livetv/export.json', (_req: Request, res: Response) => {
    const excludedSet = new Set(liveTvEngine.excludedIds);
    const exported = liveTvEngine.channels.filter(
      (ch) => !excludedSet.has(ch.id) && !excludedSet.has(ch.canonicalId)
    );
    res.setHeader('Content-Disposition', 'attachment; filename="cinemax-livetv.json"');
    res.json({ exportedAt: new Date().toISOString(), total: exported.length, channels: exported });
  });

  // 12. Real Services Diagnostics & Isolated Cache Clear
  app.get('/api/diagnostics/services', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }

    const now = new Date().toISOString();
    const probeService = async (
      key: string,
      name: string,
      fn: () => Promise<{ status: 'connected' | 'partial' | 'disconnected' | 'not_deployed'; message: string }>
    ) => {
      const t0 = Date.now();
      try {
        const out = await fn();
        return { key, name, ...out, latencyMs: Date.now() - t0, lastCheckedAt: now };
      } catch (err) {
        return {
          key,
          name,
          status: 'disconnected' as const,
          latencyMs: Date.now() - t0,
          lastCheckedAt: now,
          message: err instanceof Error ? err.message : 'Check failed',
        };
      }
    };

    const services = await Promise.all([
      probeService('tmdb', 'TMDB API v3/v4', async () => {
        if (!(process.env.TMDB_API_KEY || '').trim()) {
          return { status: 'disconnected', message: 'TMDB_API_KEY missing in server environment' };
        }
        await tmdbFetch('/configuration');
        return { status: 'connected', message: 'Live metadata, search & discovery connected' };
      }),
      probeService('trakt', 'Trakt API v2', async () => {
        if (!(process.env.TRAKT_CLIENT_ID || '').trim()) {
          return { status: 'disconnected', message: 'TRAKT_CLIENT_ID missing in server environment' };
        }
        await traktFetch('/movies/trending', { page: 1, limit: 1 });
        return { status: 'connected', message: 'Trending & popular lists connected' };
      }),
      probeService('anilist', 'AniList GraphQL API', async () => {
        const r = await fetch('https://graphql.anilist.co', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: '{ Page(perPage: 1) { media(type: ANIME) { id } } }' }),
          signal: AbortSignal.timeout(8000),
        });
        if (!r.ok) return { status: 'disconnected', message: `AniList HTTP ${r.status}` };
        return { status: 'connected', message: 'Anime catalog & airing schedule connected' };
      }),
      probeService('youtube', 'YouTube Data API v3', async () => {
        const ytKey = (process.env.YOUTUBE_API_KEY || '').trim();
        if (!ytKey) return { status: 'disconnected', message: 'YOUTUBE_API_KEY missing in server environment' };
        const r = await fetch(
          `https://www.googleapis.com/youtube/v3/videos?part=id&id=dQw4w9WgXcQ&key=${encodeURIComponent(ytKey)}`,
          { signal: AbortSignal.timeout(8000) }
        );
        if (!r.ok) return { status: 'partial', message: `YouTube API returned HTTP ${r.status}` };
        return { status: 'connected', message: 'Trailer & embeddable check connected' };
      }),
      probeService('firebase', 'Firebase Auth & Firestore Config', async () => {
        const cfgPath = path.resolve(__dirname, 'firebase-applet-config.json');
        if (!fs.existsSync(cfgPath)) {
          return { status: 'disconnected', message: 'firebase-applet-config.json not found' };
        }
        const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as { projectId?: string; firestoreDatabaseId?: string };
        return {
          status: 'connected',
          message: `Project ${cfg.projectId || 'unknown'} · DB ${cfg.firestoreDatabaseId || '(default)'}`,
        };
      }),
      probeService('iptv_org', 'Live TV Discovery (iptv-org)', async () => {
        const r = await fetch('https://iptv-org.github.io/api/countries.json', {
          method: 'HEAD',
          signal: AbortSignal.timeout(8000),
        });
        const total = liveTvEngine.channels.length;
        if (!r.ok) return { status: total > 0 ? 'partial' : 'disconnected', message: `Feed HTTP ${r.status} (${total} cached)` };
        return {
          status: 'connected',
          message: `${total} channels · ${computeCountryStats().length} countries indexed`,
        };
      }),
      probeService('xmltv_epg', 'XMLTV EPG Guide', async () => {
        const epgCount = Object.keys(liveTvEngine.epgByChannel).length;
        return epgCount > 0
          ? { status: 'connected', message: `${epgCount} channels with EPG schedules` }
          : { status: 'partial', message: 'No XMLTV feed loaded yet — add an XMLTV URL in Live TV Admin' };
      }),
      probeService('node_scheduler', 'Node Background Scheduler', async () => {
        return {
          status: 'connected',
          message: `Daily refresh ${dailyRefreshState.lastDailyRefreshAt.slice(0, 16)} · AutoImport=${importEngine.autoImportEnabled && !importEngine.paused} · LiveTV=${liveTvEngine.autoDiscoveryEnabled && !liveTvEngine.paused}`,
        };
      }),
      probeService('cloud_functions', 'Firebase Cloud Functions', async () => {
        return {
          status: 'not_deployed',
          message: 'Not deployed — background discovery, Live TV health checks & EPG sync run on the Node server scheduler.',
        };
      }),
    ]);

    res.json({ checkedAt: now, services });
  });

  app.post('/api/cache/clear', async (req: Request, res: Response) => {
    const auth = await verifyAdminBearerToken(req);
    if (!auth.ok) {
      res.status(auth.status).json({ error: auth.error });
      return;
    }
    const clearedEntries = apiCache.size;
    apiCache.clear();
    invalidateAdminCatalogServerCaches();
    checkAndRotateDailyRefresh(true);
    importEngine.cooldownUntilMs = 0;
    persistImportEngine();
    res.json({
      ok: true,
      clearedEntries,
      refreshedAt: dailyRefreshState.lastDailyRefreshAt,
    });
  });

  // Mount Vite middlewares in dev, or serve static dist in production
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req: Request, res: Response) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  // Daily scheduler + Background Auto-Import & Autonomous Live TV Loops
  const dailyTimer = setInterval(() => {
    checkAndRotateDailyRefresh(false);
    if (importEngine.autoImportEnabled && !importEngine.paused && importEngine.queue.length < 250) {
      const nextMs = importEngine.nextScheduledAt ? new Date(importEngine.nextScheduledAt).getTime() : 0;
      if (!nextMs || Date.now() >= nextMs) {
        void runCrawlerStep({ mode: 'all', batchSize: importEngine.batchSize });
      }
    }

    // Autonomous Live TV scheduler (Discovery 6h, Health Check 6h, EPG 12h)
    if (liveTvEngine.autoDiscoveryEnabled && !liveTvEngine.paused) {
      const lastDiscMs = liveTvEngine.lastDiscoveryAt ? new Date(liveTvEngine.lastDiscoveryAt).getTime() : 0;
      if (!lastDiscMs || Date.now() - lastDiscMs >= liveTvEngine.discoveryIntervalMinutes * 60 * 1000) {
        void runOpenSourceLiveDiscovery('all');
      }
      const lastHealthMs = liveTvEngine.lastHealthCheckAt ? new Date(liveTvEngine.lastHealthCheckAt).getTime() : 0;
      if (!lastHealthMs || Date.now() - lastHealthMs >= liveTvEngine.healthIntervalMinutes * 60 * 1000) {
        void runLiveTvHealthChecks(60, false);
      }
      const lastEpgMs = liveTvEngine.lastEpgSyncAt ? new Date(liveTvEngine.lastEpgSyncAt).getTime() : 0;
      if (
        liveTvEngine.customEpgSources.some((s) => s.enabled) &&
        (!lastEpgMs || Date.now() - lastEpgMs >= liveTvEngine.epgIntervalMinutes * 60 * 1000) &&
        !isLiveTvSyncingEpg
      ) {
        isLiveTvSyncingEpg = true;
        void (async () => {
          try {
            for (const feed of liveTvEngine.customEpgSources.filter((s) => s.enabled)) {
              try {
                await importXmltvEpgFromUrl(feed.url);
                feed.lastSyncedAt = new Date().toISOString();
              } catch {
                // ignore single EPG feed error
              }
            }
          } finally {
            isLiveTvSyncingEpg = false;
          }
        })();
      }
    }
  }, 60 * 1000);
  dailyTimer.unref();

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CineMax server listening on http://0.0.0.0:${PORT}`);
    // Non-blocking background cache warm-up so first visitors hit warm memory without delaying startup
    setTimeout(() => {
      const today = getTodayIsoDate();
      const currentYear = Number(today.slice(0, 4));
      void buildAndCacheDiscoveryOverview(`${currentYear - 1}-01-01`, today).catch(() => undefined);
      void buildAndCacheAniListSections().catch(() => undefined);
    }, 1200);
    // Non-blocking initial open-source Live TV discovery seed if empty on first startup
    if (liveTvEngine.channels.length === 0 && !liveTvEngine.paused) {
      setTimeout(() => {
        void runOpenSourceLiveDiscovery('all').then(() => runLiveTvHealthChecks(40, false));
      }, 2500);
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
