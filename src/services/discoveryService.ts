import { upsertMovieRecord, upsertSeriesWithSeasons } from './firestoreService';
import type {
  AnimeItem,
  DiscoveryFeedResponse,
  DiscoveryMediaItem,
  DiscoverySectionId,
  DiscoverySectionsOverviewResponse,
  DiscoverySortBy,
  Movie,
  MovieRegion,
  Series,
  SeriesRegion,
} from '../types/streaming';

const DISCOVERY_SNAPSHOT_KEY = 'cinemax_discovery_snapshot_v1';
const ANILIST_SNAPSHOT_KEY = 'cinemax_anilist_snapshot_v1';
const SNAPSHOT_TTL_MS = 6 * 60 * 60 * 1000;

interface StoredDiscoverySnapshot {
  savedAt: number;
  cacheVersion?: string | number;
  data: DiscoverySectionsOverviewResponse;
}

interface StoredAniListSnapshot {
  savedAt: number;
  items: AnimeItem[];
}

export function readDiscoverySnapshot(
  expectedCacheVersion?: string | number
): DiscoverySectionsOverviewResponse | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(DISCOVERY_SNAPSHOT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredDiscoverySnapshot;
    if (!parsed?.savedAt || !parsed?.data?.sections) return null;
    if (Date.now() - parsed.savedAt > SNAPSHOT_TTL_MS) return null;
    if (
      expectedCacheVersion !== undefined &&
      expectedCacheVersion !== '' &&
      parsed.cacheVersion !== undefined &&
      parsed.cacheVersion !== '' &&
      String(parsed.cacheVersion) !== String(expectedCacheVersion)
    ) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeDiscoverySnapshot(
  data: DiscoverySectionsOverviewResponse,
  cacheVersion?: string | number
): void {
  if (typeof window === 'undefined' || !data?.sections) return;
  try {
    const payload: StoredDiscoverySnapshot = {
      savedAt: Date.now(),
      cacheVersion,
      data,
    };
    window.localStorage.setItem(DISCOVERY_SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage quota or private-mode restrictions
  }
}

export function clearDiscoverySnapshot(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(DISCOVERY_SNAPSHOT_KEY);
    window.localStorage.removeItem(ANILIST_SNAPSHOT_KEY);
  } catch {
    // Ignore storage restrictions
  }
}

export function readAniListSnapshot(): AnimeItem[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(ANILIST_SNAPSHOT_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as StoredAniListSnapshot;
    if (!parsed?.savedAt || !Array.isArray(parsed.items)) return [];
    if (Date.now() - parsed.savedAt > SNAPSHOT_TTL_MS) return [];
    return parsed.items;
  } catch {
    return [];
  }
}

export function writeAniListSnapshot(items: AnimeItem[]): void {
  if (typeof window === 'undefined' || !Array.isArray(items) || items.length === 0) return;
  try {
    const payload: StoredAniListSnapshot = {
      savedAt: Date.now(),
      items: items.slice(0, 14),
    };
    window.localStorage.setItem(ANILIST_SNAPSHOT_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage restrictions
  }
}

export function getDefaultDynamicDates(): { startDate: string; endDate: string } {
  const today = new Date().toISOString().slice(0, 10);
  const currentYear = Number(today.slice(0, 4));
  return {
    startDate: `${currentYear - 1}-01-01`,
    endDate: today,
  };
}

export async function fetchDiscoverySectionsOverview(
  startDate?: string
): Promise<DiscoverySectionsOverviewResponse> {
  const url = new URL('/api/discover/sections', window.location.origin);
  if (startDate) url.searchParams.set('startDate', startDate);
  const resp = await fetch(url.pathname + url.search);
  if (!resp.ok) {
    const errBody = await resp.json().catch(() => ({}));
    throw new Error(errBody.error || `Discovery error HTTP ${resp.status}`);
  }
  return (await resp.json()) as DiscoverySectionsOverviewResponse;
}

export async function fetchDiscoveryFeed(params: {
  section: DiscoverySectionId;
  page?: number;
  limit?: number;
  startDate?: string;
  endDate?: string;
  year?: number;
  minRating?: number;
  sortBy?: DiscoverySortBy;
  country?: string;
  language?: string;
  genreId?: number;
}): Promise<DiscoveryFeedResponse> {
  const url = new URL('/api/discover/releases', window.location.origin);
  url.searchParams.set('section', params.section);
  url.searchParams.set('page', String(params.page || 1));
  url.searchParams.set('limit', String(params.limit || 20));
  if (params.startDate) url.searchParams.set('startDate', params.startDate);
  if (params.endDate) url.searchParams.set('endDate', params.endDate);
  if (params.year && params.year >= 1900) url.searchParams.set('year', String(params.year));
  if (params.minRating && params.minRating > 0) url.searchParams.set('minRating', String(params.minRating));
  if (params.sortBy) url.searchParams.set('sortBy', params.sortBy);
  if (params.country) url.searchParams.set('country', params.country);
  if (params.language) url.searchParams.set('language', params.language);
  if (params.genreId && params.genreId > 0) url.searchParams.set('genreId', String(params.genreId));

  const resp = await fetch(url.pathname + url.search);
  const data = (await resp.json().catch(() => ({}))) as DiscoveryFeedResponse & { error?: string };
  if (!resp.ok) {
    throw new Error(data.error || `Feed error HTTP ${resp.status}`);
  }
  return data;
}

export async function triggerServerDailyRefresh(): Promise<{ refreshed: boolean; lastDailyRefreshAt: string; serverDate: string }> {
  const resp = await fetch('/api/discover/daily-refresh', { method: 'POST' });
  if (!resp.ok) throw new Error('Daily refresh failed');
  return (await resp.json()) as { refreshed: boolean; lastDailyRefreshAt: string; serverDate: string };
}

export async function syncDiscoveryItemsToFirestore(
  items: DiscoveryMediaItem[],
  existingMovies: Movie[],
  existingSeries: Series[],
  options: { maxItems?: number } = {}
): Promise<{ importedMovies: number; importedSeries: number; skippedDuplicates: number }> {
  const maxItems = options.maxItems ?? 12;
  const existingMovieTmdb = new Set(existingMovies.map((m) => m.tmdbId).filter((id) => id > 0));
  const existingMovieImdb = new Set(existingMovies.map((m) => (m.imdbId || '').toLowerCase()).filter(Boolean));
  const existingMovieTrakt = new Set(existingMovies.map((m) => Number(m.traktId || 0)).filter((id) => id > 0));
  const existingSeriesTmdb = new Set(existingSeries.map((s) => s.tmdbId).filter((id) => id > 0));
  const existingSeriesImdb = new Set(existingSeries.map((s) => (s.imdbId || '').toLowerCase()).filter(Boolean));
  const existingSeriesTrakt = new Set(existingSeries.map((s) => Number(s.traktId || 0)).filter((id) => id > 0));
  const seenBatch = new Set<string>();

  let importedMovies = 0;
  let importedSeries = 0;
  let skippedDuplicates = 0;

  for (const item of items) {
    if (importedMovies + importedSeries >= maxItems) break;
    const dedupKey = `${item.mediaType}_${item.tmdbId}`;
    if (!item.tmdbId || seenBatch.has(dedupKey)) {
      skippedDuplicates += 1;
      continue;
    }
    seenBatch.add(dedupKey);

    if (item.mediaType === 'movie') {
      const imdb = (item.imdbId || '').toLowerCase();
      if (
        existingMovieTmdb.has(item.tmdbId) ||
        (imdb && existingMovieImdb.has(imdb)) ||
        (item.traktId && existingMovieTrakt.has(item.traktId))
      ) {
        skippedDuplicates += 1;
        continue;
      }
    }
    if (item.mediaType === 'tv') {
      const imdb = (item.imdbId || '').toLowerCase();
      if (
        existingSeriesTmdb.has(item.tmdbId) ||
        (imdb && existingSeriesImdb.has(imdb)) ||
        (item.traktId && existingSeriesTrakt.has(item.traktId))
      ) {
        skippedDuplicates += 1;
        continue;
      }
    }

    try {
      const detResp = await fetch(`/api/tmdb/details/${item.mediaType}/${item.tmdbId}`);
      if (!detResp.ok) continue;
      const det = await detResp.json();

      if (item.mediaType === 'movie') {
        await upsertMovieRecord(
          {
            tmdbId: det.tmdbId,
            imdbId: det.imdbId || item.imdbId,
            traktId: item.traktId || 0,
            titleAr: det.titleAr || item.titleAr,
            titleEn: det.titleEn || item.titleEn,
            overviewAr: det.overviewAr || item.overviewAr,
            overviewEn: det.overviewEn || item.overviewEn,
            posterPath: det.posterPath || item.posterPath,
            backdropPath: det.backdropPath || item.backdropPath,
            releaseDate: det.releaseDate || item.releaseDate,
            releaseYear: det.releaseYear || item.releaseYear,
            runtime: det.runtime || item.runtime || 0,
            voteAverage: det.voteAverage ?? item.voteAverage,
            popularity: det.popularity ?? item.popularity,
            originalLanguage: det.originalLanguage || item.originalLanguage,
            originRegion: (det.originRegion || item.originRegion || 'foreign') as MovieRegion,
            genres: det.genres?.length ? det.genres : item.genres,
            cast: det.cast || [],
            director: det.director || '',
            trailerKey: det.trailerKey || '',
            status: 'Pending',
            viewsCount: 0,
            isFeatured: false,
          },
          { preserveExistingStatus: true }
        );
        existingMovieTmdb.add(det.tmdbId);
        importedMovies += 1;
      } else {
        await upsertSeriesWithSeasons(
          {
            tmdbId: det.tmdbId,
            imdbId: det.imdbId || item.imdbId,
            traktId: item.traktId || 0,
            titleAr: det.titleAr || item.titleAr,
            titleEn: det.titleEn || item.titleEn,
            overviewAr: det.overviewAr || item.overviewAr,
            overviewEn: det.overviewEn || item.overviewEn,
            posterPath: det.posterPath || item.posterPath,
            backdropPath: det.backdropPath || item.backdropPath,
            firstAirDate: det.releaseDate || item.releaseDate,
            releaseYear: det.releaseYear || item.releaseYear,
            voteAverage: det.voteAverage ?? item.voteAverage,
            popularity: det.popularity ?? item.popularity,
            originalLanguage: det.originalLanguage || item.originalLanguage,
            originRegion: (det.originRegion || item.originRegion || 'foreign') as SeriesRegion,
            genres: det.genres?.length ? det.genres : item.genres,
            cast: det.cast || [],
            creator: det.creator || '',
            seasonsCount: det.seasonsCount || 0,
            episodesCount: det.episodesCount || 0,
            trailerKey: det.trailerKey || '',
            status: 'Pending',
            viewsCount: 0,
            isFeatured: false,
            isRamadan: Boolean(item.isRamadan),
          },
          det.seasons || [],
          { preserveExistingStatus: true }
        );
        existingSeriesTmdb.add(det.tmdbId);
        importedSeries += 1;
      }
    } catch {
      continue;
    }
  }

  return { importedMovies, importedSeries, skippedDuplicates };
}
