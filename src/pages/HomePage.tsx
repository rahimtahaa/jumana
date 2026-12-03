import React, { useEffect, useMemo, useState } from 'react';
import { Film, Lock, Play, Radio, Shield, Trophy, Tv } from 'lucide-react';
import { AdSenseSlot } from '../components/AdSenseSlot';
import { HeroBanner } from '../components/HeroBanner';
import { MediaCard } from '../components/MediaCard';
import { MediaRow } from '../components/MediaRow';
import { useApp } from '../context/AppContext';
import { matchesCountryOrRegionFilter } from '../lib/countries';
import { DEFAULT_HOME_SECTIONS } from '../lib/homeSections';
import { t } from '../lib/i18n';
import { isImageKnownFailed, markImageFailed, markImageLoaded } from '../lib/imageMetrics';
import { readAniListSnapshot, writeAniListSnapshot } from '../services/discoveryService';
import { importArchiveCatalogMovies, normalizeTitleKey } from '../services/firestoreService';
import type {
  AnimeItem,
  ContentStatus,
  DiscoveryMediaItem,
  DiscoverySectionId,
  HomeSectionConfigItem,
  Movie,
  Series,
} from '../types/streaming';

interface ShowcaseCardItem {
  id: string;
  contentType: 'movie' | 'series';
  tmdbId?: number;
  imdbId?: string;
  traktId?: number;
  titleAr: string;
  titleEn: string;
  backdropPath?: string;
  posterPath?: string;
  releaseYear?: number;
  releaseDate?: string;
  voteAverage?: number;
  popularity?: number;
  status?: ContentStatus;
  subtitleLabel?: string;
}

export { DEFAULT_HOME_SECTIONS };

function parseHomeSectionsConfig(jsonStr?: string): HomeSectionConfigItem[] {
  if (!jsonStr) return DEFAULT_HOME_SECTIONS;
  try {
    const parsed = JSON.parse(jsonStr) as HomeSectionConfigItem[];
    if (!Array.isArray(parsed) || parsed.length === 0) return DEFAULT_HOME_SECTIONS;
    const byId = new Map(parsed.map((item) => [item.id, item]));
    const merged: HomeSectionConfigItem[] = DEFAULT_HOME_SECTIONS.map((def) => {
      const override = byId.get(def.id);
      return override
        ? {
            id: def.id,
            enabled: override.enabled !== false,
            order: typeof override.order === 'number' ? override.order : def.order,
            titleAr: override.titleAr || def.titleAr,
            titleEn: override.titleEn || def.titleEn,
          }
        : def;
    });
    return merged.sort((a, b) => a.order - b.order);
  } catch {
    return DEFAULT_HOME_SECTIONS;
  }
}

function sortByActualReleaseDate<
  T extends { releaseDate?: string; firstAirDate?: string; releaseYear: number; popularity?: number }
>(list: T[]): T[] {
  return [...list].sort((a, b) => {
    const da = a.releaseDate || a.firstAirDate || `${a.releaseYear || 0}-01-01`;
    const db = b.releaseDate || b.firstAirDate || `${b.releaseYear || 0}-01-01`;
    const cmp = db.localeCompare(da);
    if (cmp !== 0) return cmp;
    return (b.popularity || 0) - (a.popularity || 0);
  });
}

function deduplicateShowcase(items: ShowcaseCardItem[]): ShowcaseCardItem[] {
  const seen = new Set<string>();
  const out: ShowcaseCardItem[] = [];
  for (const item of items) {
    const typePrefix = item.contentType;
    const tmdbKey = item.tmdbId && item.tmdbId > 0 ? `${typePrefix}_tmdb_${item.tmdbId}` : '';
    const imdbKey = item.imdbId ? `${typePrefix}_imdb_${item.imdbId.toLowerCase()}` : '';
    const normTitle = normalizeTitleKey(item.titleEn || item.titleAr);
    const titleKey =
      normTitle && item.releaseYear
        ? `${typePrefix}_ty_${normTitle}_${item.releaseYear}`
        : `${typePrefix}_id_${item.id}`;

    if ((tmdbKey && seen.has(tmdbKey)) || (imdbKey && seen.has(imdbKey)) || seen.has(titleKey)) {
      continue;
    }
    if (tmdbKey) seen.add(tmdbKey);
    if (imdbKey) seen.add(imdbKey);
    seen.add(titleKey);
    out.push(item);
  }
  return out;
}

const HomeChannelLogoImg: React.FC<{
  url?: string;
  alt: string;
  fallback: React.ReactNode;
}> = ({ url, alt, fallback }) => {
  const cleanUrl = String(url || '').trim();
  const [broken, setBroken] = useState(() => !cleanUrl || isImageKnownFailed(cleanUrl));

  useEffect(() => {
    setBroken(!cleanUrl || isImageKnownFailed(cleanUrl));
  }, [cleanUrl]);

  if (broken || !cleanUrl) return <>{fallback}</>;

  return (
    <img
      src={cleanUrl}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={() => markImageLoaded(cleanUrl)}
      onError={() => {
        markImageFailed(cleanUrl);
        setBroken(true);
      }}
      className="relative z-10 max-h-14 max-w-[65%] object-contain drop-shadow-md"
    />
  );
};

export const HomePage: React.FC = () => {
  const {
    lang,
    movies,
    series,
    animeList,
    liveChannels,
    favorites,
    watchProgress,
    watchHistory,
    catalogLoading,
    discoverySections,
    discoveryLoading,
    settings,
    isAdmin,
    navigate,
    openAuthModal,
  } = useApp();

  const [importing, setImporting] = useState(false);
  const [importNote, setImportNote] = useState('');
  const [anilistTrending, setAnilistTrending] = useState<AnimeItem[]>(() => readAniListSnapshot());

  useEffect(() => {
    let cancelled = false;
    fetch('/api/anilist/sections')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { sections?: { trending?: AnimeItem[]; latest?: AnimeItem[] } } | null) => {
        if (!cancelled && data?.sections) {
          const items = (data.sections.trending || data.sections.latest || []).slice(0, 14);
          setAnilistTrending(items);
          writeAniListSnapshot(items);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const activeChannels = useMemo(
    () => liveChannels.filter((c) => c.isActive !== false),
    [liveChannels]
  );

  const sportsChannels = useMemo(
    () =>
      activeChannels.filter(
        (c) =>
          c.category === 'sports' ||
          c.isSportsNetwork ||
          (c.categories || []).includes('sports')
      ),
    [activeChannels]
  );

  const favoriteChannels = useMemo(() => {
    const favSet = new Set(
      favorites.filter((f) => f.contentType === 'live').map((f) => f.contentId)
    );
    if (favSet.size === 0) return [];
    return activeChannels.filter((ch) => favSet.has(ch.id));
  }, [activeChannels, favorites]);

  const continueWatchingItems = useMemo(() => {
    const source =
      watchProgress.length > 0
        ? watchProgress
        : watchHistory.map((h) => ({
            ...h,
            progressPercent:
              h.durationSeconds > 0
                ? Math.min(100, Math.round((h.progressSeconds / h.durationSeconds) * 100))
                : 15,
          }));
    return [...source]
      .filter((x) => x.progressSeconds > 0 || x.completed)
      .sort((a, b) => Number(a.completed) - Number(b.completed))
      .slice(0, 14);
  }, [watchProgress, watchHistory]);

  const movieByTmdbId = useMemo(() => {
    const map = new Map<number, Movie>();
    for (const m of movies) if (m.tmdbId > 0) map.set(m.tmdbId, m);
    return map;
  }, [movies]);

  const seriesByTmdbId = useMemo(() => {
    const map = new Map<number, Series>();
    for (const s of series) if (s.tmdbId > 0) map.set(s.tmdbId, s);
    return map;
  }, [series]);

  const mapMovieCard = (m: Movie): ShowcaseCardItem => ({
    id: m.id,
    contentType: 'movie',
    tmdbId: m.tmdbId,
    imdbId: m.imdbId,
    traktId: m.traktId,
    titleAr: m.titleAr,
    titleEn: m.titleEn,
    backdropPath: m.backdropPath,
    posterPath: m.posterPath,
    releaseYear: m.releaseYear,
    releaseDate: m.releaseDate,
    voteAverage: m.voteAverage,
    popularity: m.popularity,
    status: m.status,
  });

  const mapSeriesCard = (s: Series): ShowcaseCardItem => ({
    id: s.id,
    contentType: 'series',
    tmdbId: s.tmdbId,
    imdbId: s.imdbId,
    traktId: s.traktId,
    titleAr: s.titleAr,
    titleEn: s.titleEn,
    backdropPath: s.backdropPath,
    posterPath: s.posterPath,
    releaseYear: s.releaseYear,
    releaseDate: s.firstAirDate,
    voteAverage: s.voteAverage,
    popularity: s.popularity,
    status: s.status,
  });

  const mapDiscoveryCard = (d: DiscoveryMediaItem): ShowcaseCardItem => {
    const isSeries = d.mediaType === 'tv';
    const existing = isSeries ? seriesByTmdbId.get(d.tmdbId) : movieByTmdbId.get(d.tmdbId);
    return {
      id: existing ? existing.id : d.id,
      contentType: isSeries ? 'series' : 'movie',
      tmdbId: d.tmdbId,
      imdbId: existing?.imdbId || d.imdbId,
      traktId: existing?.traktId || d.traktId,
      titleAr: existing?.titleAr || d.titleAr,
      titleEn: existing?.titleEn || d.titleEn,
      backdropPath: existing?.backdropPath || d.backdropPath,
      posterPath: existing?.posterPath || d.posterPath,
      releaseYear: existing?.releaseYear || d.releaseYear,
      releaseDate: d.releaseDate,
      voteAverage: existing?.voteAverage || d.voteAverage,
      popularity: existing?.popularity || d.popularity,
      status: existing?.status,
    };
  };

  const sectionPools = useMemo(() => {
    const sec = discoverySections?.sections;

    const latestMovies = deduplicateShowcase([
      ...(sec?.latest2026Movies || []).map(mapDiscoveryCard),
      ...sortByActualReleaseDate(movies).slice(0, 16).map(mapMovieCard),
    ]).slice(0, 18);

    const latestSeries = deduplicateShowcase([
      ...(sec?.latest2026Series || []).map(mapDiscoveryCard),
      ...(sec?.newSeries || []).map(mapDiscoveryCard),
      ...sortByActualReleaseDate(series).slice(0, 16).map(mapSeriesCard),
    ]).slice(0, 18);

    const latestEpisodes = deduplicateShowcase([
      ...(sec?.latestEpisodes || []).map((d) => ({
        ...mapDiscoveryCard(d),
        subtitleLabel: d.latestEpisodeAirDate
          ? `${d.latestEpisodeAirDate}${d.voteAverage ? ` · ★ ${d.voteAverage.toFixed(1)}` : ''}`
          : undefined,
      })),
      ...sortByActualReleaseDate(series)
        .filter((s) => s.episodesCount > 0)
        .slice(0, 12)
        .map(mapSeriesCard),
    ]).slice(0, 18);

    const egyptianMovies = deduplicateShowcase([
      ...movies
        .filter((m) => !m.isDraft && matchesCountryOrRegionFilter(m, 'EG'))
        .map(mapMovieCard),
    ]).slice(0, 18);

    const arabicMovies = deduplicateShowcase([
      ...movies
        .filter((m) => !m.isDraft && matchesCountryOrRegionFilter(m, 'arab'))
        .map(mapMovieCard),
      ...(sec?.arabicMovies || []).map(mapDiscoveryCard),
    ]).slice(0, 18);

    const arabicSeries = deduplicateShowcase([
      ...series
        .filter((s) => !s.isDraft && matchesCountryOrRegionFilter(s, 'arab'))
        .map(mapSeriesCard),
      ...(sec?.arabicSeries || []).map(mapDiscoveryCard),
    ]).slice(0, 18);

    const foreignMovies = deduplicateShowcase([
      ...movies
        .filter((m) => !m.isDraft && matchesCountryOrRegionFilter(m, 'foreign'))
        .slice(0, 16)
        .map(mapMovieCard),
      ...(sec?.foreignMovies || []).map(mapDiscoveryCard),
    ]).slice(0, 18);

    const foreignSeries = deduplicateShowcase([
      ...series
        .filter((s) => !s.isDraft && matchesCountryOrRegionFilter(s, 'foreign'))
        .slice(0, 16)
        .map(mapSeriesCard),
      ...(sec?.foreignSeries || []).map(mapDiscoveryCard),
    ]).slice(0, 18);

    const turkishMovies = deduplicateShowcase([
      ...movies
        .filter((m) => !m.isDraft && matchesCountryOrRegionFilter(m, 'TR'))
        .map(mapMovieCard),
      ...(sec?.turkishMovies || []).map(mapDiscoveryCard),
    ]).slice(0, 18);

    const turkishSeries = deduplicateShowcase([
      ...series
        .filter((s) => !s.isDraft && matchesCountryOrRegionFilter(s, 'TR'))
        .map(mapSeriesCard),
      ...(sec?.turkishSeries || []).map(mapDiscoveryCard),
    ]).slice(0, 18);

    const koreanMovies = deduplicateShowcase([
      ...movies
        .filter((m) => !m.isDraft && matchesCountryOrRegionFilter(m, 'KR'))
        .map(mapMovieCard),
      ...(sec?.koreanMovies || []).map(mapDiscoveryCard),
    ]).slice(0, 18);

    const koreanSeries = deduplicateShowcase([
      ...series
        .filter((s) => !s.isDraft && matchesCountryOrRegionFilter(s, 'KR'))
        .map(mapSeriesCard),
      ...(sec?.koreanSeries || []).map(mapDiscoveryCard),
    ]).slice(0, 18);

    const indianMovies = deduplicateShowcase([
      ...movies
        .filter((m) => !m.isDraft && matchesCountryOrRegionFilter(m, 'IN'))
        .map(mapMovieCard),
      ...(sec?.indianMovies || []).map(mapDiscoveryCard),
    ]).slice(0, 18);

    const ramadanSeries = deduplicateShowcase([
      ...(sec?.ramadanSeries || []).map(mapDiscoveryCard),
      ...series
        .filter(
          (s) =>
            !s.isDraft &&
            (s.isRamadan ||
              matchesCountryOrRegionFilter(s, 'arab'))
        )
        .map(mapSeriesCard),
    ]).slice(0, 18);

    const top10 = deduplicateShowcase([
      ...(sec?.top10 || []).map(mapDiscoveryCard),
      ...(sec?.traktTrendingMovies || []).map(mapDiscoveryCard),
      ...[...movies].sort((a, b) => (b.viewsCount || 0) - (a.viewsCount || 0) || (b.popularity || 0) - (a.popularity || 0)).map(mapMovieCard),
    ]).slice(0, 10);

    const topRated = deduplicateShowcase([
      ...[...movies].sort((a, b) => (b.voteAverage || 0) - (a.voteAverage || 0)).slice(0, 14).map(mapMovieCard),
      ...[...series].sort((a, b) => (b.voteAverage || 0) - (a.voteAverage || 0)).slice(0, 8).map(mapSeriesCard),
    ])
      .sort((a, b) => (b.voteAverage || 0) - (a.voteAverage || 0))
      .slice(0, 18);

    const movies2026 = deduplicateShowcase([
      ...(sec?.movies2026 || []).map(mapDiscoveryCard),
      ...movies.filter((m) => m.releaseYear === 2026).map(mapMovieCard),
    ]).slice(0, 18);

    const comingSoon = deduplicateShowcase([
      ...(sec?.comingSoon || []).map(mapDiscoveryCard),
      ...(sec?.traktAnticipatedMovies || []).map(mapDiscoveryCard),
    ]).slice(0, 18);

    return {
      latestMovies,
      latestSeries,
      latestEpisodes,
      egyptianMovies,
      arabicMovies,
      arabicSeries,
      foreignMovies,
      foreignSeries,
      turkishMovies,
      turkishSeries,
      koreanMovies,
      koreanSeries,
      indianMovies,
      ramadanSeries,
      top10,
      topRated,
      movies2026,
      comingSoon,
    };
  }, [movies, series, discoverySections, movieByTmdbId, seriesByTmdbId]);

  const orderedSections = useMemo(
    () => parseHomeSectionsConfig(settings.homeSectionsJson),
    [settings.homeSectionsJson]
  );

  // Adjacent deduplication on ShowcaseCardItem rows while preserving dual placement for Egyptian + Arabic
  const resolvedRows = useMemo(() => {
    const viewAllMap: Record<string, () => void> = {
      latestMovies: () => navigate({ page: 'new', section: 'latest_2026_movies' }),
      latestSeries: () => navigate({ page: 'new', section: 'latest_2026_series' }),
      latestEpisodes: () => navigate({ page: 'new', section: 'latest_episodes' }),
      egyptianMovies: () => navigate({ page: 'movies', filterGenre: 'country:EG' }),
      arabicMovies: () => navigate({ page: 'new', section: 'arabic_movies' }),
      arabicSeries: () => navigate({ page: 'new', section: 'arabic_series' }),
      foreignMovies: () => navigate({ page: 'new', section: 'foreign_movies' }),
      foreignSeries: () => navigate({ page: 'new', section: 'foreign_series' }),
      turkishMovies: () => navigate({ page: 'new', section: 'turkish_movies' }),
      turkishSeries: () => navigate({ page: 'new', section: 'turkish_series' }),
      koreanMovies: () => navigate({ page: 'new', section: 'korean_movies' }),
      koreanSeries: () => navigate({ page: 'new', section: 'korean_series' }),
      indianMovies: () => navigate({ page: 'new', section: 'indian_movies' }),
      ramadanSeries: () => navigate({ page: 'new', section: 'ramadan_series' }),
      top10: () => navigate({ page: 'new', section: 'top_10' }),
      topRated: () => navigate({ page: 'movies' }),
      movies2026: () => navigate({ page: 'new', section: 'movies_2026' }),
      comingSoon: () => navigate({ page: 'new', section: 'coming_soon' as DiscoverySectionId }),
    };

    const defaultTitleMap: Record<string, string> = {
      latestMovies: t(lang, 'latestMovies'),
      latestSeries: t(lang, 'latestSeries'),
      latestEpisodes: t(lang, 'latestEpisodes'),
      egyptianMovies: lang === 'ar' ? 'أفلام مصرية' : 'Egyptian Movies',
      arabicMovies: t(lang, 'arabMovies'),
      arabicSeries: t(lang, 'arabicSeries'),
      foreignMovies: t(lang, 'foreignMovies'),
      foreignSeries: t(lang, 'foreignSeries'),
      turkishMovies: t(lang, 'turkishMovies'),
      turkishSeries: t(lang, 'turkishSeries'),
      koreanMovies: t(lang, 'koreanMovies'),
      koreanSeries: t(lang, 'koreanSeries'),
      indianMovies: t(lang, 'indianMovies'),
      ramadanSeries: t(lang, 'ramadanSeries'),
      top10: t(lang, 'top10'),
      topRated: t(lang, 'topRated'),
      movies2026: t(lang, 'movies2026'),
      comingSoon: t(lang, 'comingSoonCinema'),
    };

    let prevKeys = new Set<string>();
    return orderedSections
      .filter((cfg) => cfg.enabled)
      .map((cfg) => {
        if (
          cfg.id === 'continueWatching' ||
          cfg.id === 'favoriteChannels' ||
          cfg.id === 'liveTv' ||
          cfg.id === 'sportsChannels' ||
          cfg.id === 'anime'
        ) {
          return { cfg, kind: cfg.id as 'continueWatching' | 'favoriteChannels' | 'liveTv' | 'sportsChannels' | 'anime', items: [] as ShowcaseCardItem[] };
        }
        const rawPool = sectionPools[cfg.id as keyof typeof sectionPools] || [];
        let items = rawPool;
        if (
          prevKeys.size > 0 &&
          rawPool.length > 6 &&
          cfg.id !== 'top10' &&
          cfg.id !== 'egyptianMovies' &&
          cfg.id !== 'arabicMovies'
        ) {
          const filtered = rawPool.filter((it) => !prevKeys.has(`${it.contentType}_${it.id}`));
          if (filtered.length >= 4) items = filtered;
        }
        prevKeys = new Set(items.map((it) => `${it.contentType}_${it.id}`));
        const title =
          lang === 'ar'
            ? cfg.titleAr || defaultTitleMap[cfg.id] || cfg.id
            : cfg.titleEn || defaultTitleMap[cfg.id] || cfg.id;
        return {
          cfg,
          kind: 'showcase' as const,
          title,
          items,
          onViewAll: viewAllMap[cfg.id],
          isTop10: cfg.id === 'top10',
          adAfter: cfg.id === 'topRated',
        };
      });
  }, [orderedSections, sectionPools, lang, navigate]);

  const handleQuickArchiveImport = async () => {
    setImporting(true);
    setImportNote('');
    try {
      const res = await importArchiveCatalogMovies(1, 'feature_films');
      setImportNote(
        lang === 'ar'
          ? `تم استيراد ${res.imported} فيلماً مرخصاً من أرشيف الإنترنت بنجاح.`
          : `Successfully imported ${res.imported} licensed films from Internet Archive.`
      );
    } catch (err) {
      setImportNote(err instanceof Error ? err.message : 'Import failed');
    } finally {
      setImporting(false);
    }
  };

  if (
    catalogLoading &&
    discoveryLoading &&
    movies.length === 0 &&
    series.length === 0 &&
    !discoverySections
  ) {
    return (
      <div className="min-h-screen bg-[#080808] pt-20 px-4 sm:px-8 max-w-[1440px] mx-auto space-y-10">
        <div className="w-full h-[68vh] rounded-2xl cinemax-shimmer" />
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-4">
          {[1, 2, 3, 4, 5, 6].map((n) => (
            <div key={n} className="aspect-[2/3] rounded-lg cinemax-shimmer" />
          ))}
        </div>
      </div>
    );
  }

  const hasAnyShowcase = resolvedRows.some((r) => r.kind === 'showcase' && r.items.length > 0);
  if (movies.length === 0 && series.length === 0 && !hasAnyShowcase) {
    return (
      <div className="min-h-screen bg-[#080808] pt-28 pb-20 px-4 sm:px-8 flex items-center justify-center">
        <div className="max-w-xl w-full bg-[#121212] rounded-2xl p-8 text-center space-y-5 shadow-2xl">
          <div className="w-14 h-14 mx-auto rounded-2xl bg-[#E50914]/15 flex items-center justify-center text-[#E50914]">
            <Film className="w-7 h-7" />
          </div>
          <h1 className="text-2xl font-bold text-white">{t(lang, 'emptyCatalogTitle')}</h1>
          <p className="text-sm text-neutral-400 leading-relaxed">{t(lang, 'emptyCatalogSubtitle')}</p>
          {importNote && <p className="text-xs text-emerald-400">{importNote}</p>}
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            {isAdmin ? (
              <>
                <button
                  type="button"
                  disabled={importing}
                  onClick={() => void handleQuickArchiveImport()}
                  className="px-6 py-3 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-sm font-bold transition-colors disabled:opacity-50"
                >
                  {importing ? '...' : t(lang, 'importArchiveNow')}
                </button>
                <button
                  type="button"
                  onClick={() => navigate({ page: 'admin' })}
                  className="px-5 py-3 rounded-xl bg-white/10 hover:bg-white/15 text-white text-sm font-semibold transition-colors"
                >
                  {t(lang, 'navAdmin')}
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={openAuthModal}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-sm font-bold transition-colors"
              >
                <Shield className="w-4 h-4" />
                <span>{t(lang, 'signIn')}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <main className="min-h-screen bg-[#080808] pb-24">
      <HeroBanner />

      <div className="-mt-6 relative z-20 space-y-1">
        {(() => {
          let firstShowcaseSeen = false;
          return resolvedRows.map((entry) => {
          if (entry.kind === 'continueWatching') {
            if (continueWatchingItems.length === 0) return null;
            return (
              <MediaRow key="sec-continueWatching" title={t(lang, 'continueWatching')}>
                {continueWatchingItems.map((item, idx) => {
                  const pct = item.progressPercent || 0;
                  const isCompleted = item.completed || pct >= 90;
                  const episodeText =
                    (item.contentType === 'series' || item.contentType === 'anime') && item.seasonNumber
                      ? `${t(lang, 'season')} ${item.seasonNumber} · ${t(lang, 'episode')} ${item.episodeNumber}`
                      : '';
                  const subtitle = isCompleted
                    ? `${t(lang, 'rewatch')}${episodeText ? ` · ${episodeText}` : ''}`
                    : `${pct}%${episodeText ? ` · ${episodeText}` : ` · ${t(lang, 'resumeFromWhereYouLeft')}`}`;

                  return (
                    <MediaCard
                      key={item.id}
                      id={item.contentId}
                      contentType={item.contentType}
                      titleAr={item.titleAr || ''}
                      titleEn={item.titleEn || ''}
                      backdropPath={item.backdropPath}
                      posterPath={item.posterPath}
                      progressPercent={pct}
                      priority={idx < 4 ? 'high' : 'normal'}
                      status={isCompleted ? undefined : 'Available'}
                      subtitleLabel={subtitle}
                    />
                  );
                })}
              </MediaRow>
            );
          }

          if (entry.kind === 'favoriteChannels') {
            if (favoriteChannels.length === 0) return null;
            return (
              <MediaRow
                key="sec-favoriteChannels"
                title={t(lang, 'favoriteChannels')}
                onViewAll={() => navigate({ page: 'live', category: 'favorites' })}
              >
                {favoriteChannels.slice(0, 12).map((ch) => {
                  const name = lang === 'ar' ? ch.nameAr || ch.nameEn : ch.nameEn || ch.nameAr;
                  return (
                    <button
                      key={`fav-live-${ch.id}`}
                      type="button"
                      data-tv-focus="true"
                      onClick={() => navigate({ page: 'watchLive', channelId: ch.id })}
                      className="group flex-shrink-0 w-[210px] sm:w-[240px] rounded-xl overflow-hidden bg-[#121212] border border-[#E50914]/35 hover:border-[#E50914] text-start transition-all"
                    >
                      <div className="relative aspect-video bg-[#0b0b0b] flex items-center justify-center overflow-hidden">
                        <HomeChannelLogoImg
                          url={ch.logoUrl}
                          alt={name}
                          fallback={<Tv className="relative z-10 w-8 h-8 text-neutral-400" />}
                        />
                        <span className="absolute top-2 start-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#E50914] text-[10px] font-bold text-white">
                          <Radio className="w-3 h-3" />
                          {t(lang, 'liveBadge')}
                        </span>
                      </div>
                      <div className="p-3">
                        <p className="text-xs font-bold text-white truncate">
                          {ch.countryFlag ? `${ch.countryFlag} ` : ''}{name}
                        </p>
                        {ch.currentProgram?.title && (
                          <p className="text-[11px] text-neutral-400 truncate mt-0.5">{ch.currentProgram.title}</p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </MediaRow>
            );
          }

          if (entry.kind === 'liveTv') {
            if (activeChannels.length === 0) return null;
            return (
              <MediaRow key="sec-liveTv" title={t(lang, 'liveTvTitle')} onViewAll={() => navigate({ page: 'live' })}>
                {activeChannels.slice(0, 14).map((ch) => {
                  const name = lang === 'ar' ? ch.nameAr || ch.nameEn : ch.nameEn || ch.nameAr;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => navigate({ page: 'watchLive', channelId: ch.id })}
                      className="group flex-shrink-0 w-[210px] sm:w-[240px] rounded-xl overflow-hidden bg-[#121212] border border-white/10 hover:border-[#E50914]/60 text-start transition-all"
                    >
                      <div className="relative aspect-video bg-[#0b0b0b] flex items-center justify-center overflow-hidden">
                        {ch.backdropUrl && (
                          <img
                            src={ch.backdropUrl}
                            alt={name}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).style.display = 'none';
                            }}
                            className="absolute inset-0 w-full h-full object-cover opacity-50 group-hover:scale-105 transition-transform duration-500"
                          />
                        )}
                        <HomeChannelLogoImg
                          url={ch.logoUrl}
                          alt={name}
                          fallback={<Tv className="relative z-10 w-8 h-8 text-neutral-400" />}
                        />
                        <span className="absolute top-2 start-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black/75 text-[10px] font-bold text-white">
                          <Radio className="w-3 h-3 text-[#E50914]" />
                          {t(lang, 'liveBadge')}
                        </span>
                        <span className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center z-10">
                          <Play className="w-8 h-8 text-white fill-current" />
                        </span>
                      </div>
                      <div className="p-3">
                        <p className="text-xs font-bold text-white truncate">
                          {ch.countryFlag ? `${ch.countryFlag} ` : ''}{name}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </MediaRow>
            );
          }

          if (entry.kind === 'sportsChannels') {
            if (sportsChannels.length === 0) return null;
            return (
              <MediaRow
                key="sec-sportsChannels"
                title={t(lang, 'sportsChannelsRow')}
                onViewAll={() => navigate({ page: 'live', category: 'sports' })}
              >
                {sportsChannels.slice(0, 16).map((ch) => {
                  const name = lang === 'ar' ? ch.nameAr || ch.nameEn : ch.nameEn || ch.nameAr;
                  const isSub = ch.officialSourceOnly || ch.accessType === 'subscription_required';
                  return (
                    <button
                      key={`sport-${ch.id}`}
                      type="button"
                      onClick={() => navigate({ page: 'watchLive', channelId: ch.id })}
                      className="group flex-shrink-0 w-[210px] sm:w-[240px] rounded-xl overflow-hidden bg-[#121212] border border-white/10 hover:border-[#D4AF37]/60 text-start transition-all"
                    >
                      <div className="relative aspect-video bg-[#0b0b0b] flex items-center justify-center overflow-hidden">
                        <HomeChannelLogoImg
                          url={ch.logoUrl}
                          alt={name}
                          fallback={<Trophy className="relative z-10 w-8 h-8 text-[#D4AF37]" />}
                        />
                        <span
                          className={`absolute top-2 start-2 z-10 inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold ${
                            isSub
                              ? 'bg-[#D4AF37]/90 text-black'
                              : 'bg-emerald-600/90 text-white'
                          }`}
                        >
                          {isSub ? <Lock className="w-2.5 h-2.5" /> : <Radio className="w-2.5 h-2.5" />}
                          {isSub ? t(lang, 'sportsSubscription') : t(lang, 'sportsFree')}
                        </span>
                      </div>
                      <div className="p-3">
                        <p className="text-xs font-bold text-white truncate">
                          {ch.countryFlag ? `${ch.countryFlag} ` : ''}{name}
                        </p>
                        <p className="text-[10px] text-neutral-400 truncate mt-0.5">
                          {lang === 'ar' ? ch.countryNameAr || ch.country || '' : ch.countryNameEn || ch.country || ''}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </MediaRow>
            );
          }

          if (entry.kind === 'anime') {
            const itemsToShow = animeList.length > 0 ? animeList.slice(0, 14) : anilistTrending;
            if (itemsToShow.length === 0) return null;
            return (
              <MediaRow key="sec-anime" title={t(lang, 'animeTrending')} onViewAll={() => navigate({ page: 'anime' })}>
                {itemsToShow.map((a) => (
                  <MediaCard
                    key={`home-anime-${a.id}`}
                    id={a.id}
                    contentType="anime"
                    titleAr={a.titleAr || a.titleEn}
                    titleEn={a.titleEn || a.titleAr}
                    backdropPath={a.backdropPath}
                    posterPath={a.posterPath}
                    releaseYear={a.releaseYear}
                    voteAverage={a.voteAverage}
                    status={a.status}
                  />
                ))}
              </MediaRow>
            );
          }

          if (entry.items.length === 0) return null;
          const isFirstShowcaseRow = !firstShowcaseSeen;
          firstShowcaseSeen = true;

          return (
            <div
              key={`sec-${entry.cfg.id}`}
              className={
                !isFirstShowcaseRow
                  ? '[content-visibility:auto] [contain-intrinsic-size:1px_340px]'
                  : undefined
              }
            >
              <MediaRow title={entry.title || ''} onViewAll={entry.onViewAll}>
                {entry.items.map((item, idx) => (
                  <MediaCard
                    key={`${entry.cfg.id}-${item.contentType}-${item.id}`}
                    id={item.id}
                    contentType={item.contentType}
                    titleAr={item.titleAr}
                    titleEn={item.titleEn}
                    backdropPath={item.backdropPath}
                    posterPath={item.posterPath}
                    releaseYear={item.releaseYear}
                    voteAverage={item.voteAverage}
                    status={item.status}
                    priority={isFirstShowcaseRow && idx < 6 ? 'high' : 'normal'}
                    subtitleLabel={item.subtitleLabel}
                    rankBadge={entry.isTop10 ? idx + 1 : undefined}
                  />
                ))}
              </MediaRow>
              {entry.adAfter && <AdSenseSlot placement="home" />}
            </div>
          );
        });
        })()}
      </div>
    </main>
  );
};
