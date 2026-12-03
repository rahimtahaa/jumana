import React, { useEffect, useMemo, useState } from 'react';
import type { DocumentData, QueryDocumentSnapshot } from 'firebase/firestore';
import { Bookmark, Calendar, ChevronLeft, ChevronRight, Film, Loader2, RefreshCw, RotateCcw } from 'lucide-react';
import { AdSenseSlot } from '../components/AdSenseSlot';
import { MediaCard } from '../components/MediaCard';
import { useApp } from '../context/AppContext';
import { matchesCountryOrRegionFilter, WORLD_COUNTRIES } from '../lib/countries';
import { t } from '../lib/i18n';
import { fetchDiscoveryFeed, getDefaultDynamicDates } from '../services/discoveryService';
import { fetchCatalogCursorPage } from '../services/firestoreService';
import type {
  ContentStatus,
  DiscoveryMediaItem,
  DiscoverySectionId,
  DiscoverySortBy,
  Movie,
  Series,
} from '../types/streaming';

interface CatalogPageProps {
  mode: 'movies' | 'series' | 'new' | 'categories' | 'mylist';
  initialGenre?: string;
  initialSection?: DiscoverySectionId;
}

const DISCOVERY_TABS: Array<{ id: DiscoverySectionId; labelKey: Parameters<typeof t>[1] }> = [
  { id: 'latest_2026_movies', labelKey: 'latest2026Movies' },
  { id: 'latest_2026_series', labelKey: 'latest2026Series' },
  { id: 'arabic_movies', labelKey: 'arabMovies' },
  { id: 'arabic_series', labelKey: 'arabicSeries' },
  { id: 'ramadan_series', labelKey: 'ramadanSeries' },
  { id: 'turkish_movies', labelKey: 'turkishMovies' },
  { id: 'turkish_series', labelKey: 'turkishSeries' },
  { id: 'korean_movies', labelKey: 'koreanMovies' },
  { id: 'korean_series', labelKey: 'koreanSeries' },
  { id: 'indian_movies', labelKey: 'indianMovies' },
  { id: 'foreign_movies', labelKey: 'foreignMovies' },
  { id: 'foreign_series', labelKey: 'foreignSeries' },
  { id: 'latest_episodes', labelKey: 'latestEpisodes' },
  { id: 'top_10', labelKey: 'top10' },
  { id: 'movies_2026', labelKey: 'movies2026' },
  { id: 'movies_2025', labelKey: 'movies2025' },
  { id: 'new_series', labelKey: 'newSeries' },
  { id: 'coming_soon', labelKey: 'comingSoonCinema' },
  { id: 'trakt_trending_movies', labelKey: 'traktTrendingMovies' },
  { id: 'trakt_popular_movies', labelKey: 'traktPopularMovies' },
  { id: 'trakt_anticipated_movies', labelKey: 'traktAnticipatedMovies' },
  { id: 'trakt_trending_shows', labelKey: 'traktTrendingShows' },
  { id: 'trakt_popular_shows', labelKey: 'traktPopularShows' },
  { id: 'trakt_anticipated_shows', labelKey: 'traktAnticipatedShows' },
];

const REGIONAL_FILTER_PRESETS = [
  { code: '', ar: 'كل الدول والمناطق', en: 'All Countries & Regions' },
  { code: 'ARAB_ALL', ar: 'جميع الدول العربية', en: 'All Arab Countries' },
  { code: 'GULF', ar: 'دول الخليج', en: 'Gulf Countries' },
  { code: 'MAGHREB', ar: 'المغرب العربي', en: 'Maghreb Countries' },
];

const PRIORITY_ISO = ['EG', 'SA', 'AE', 'QA', 'KW', 'BH', 'OM', 'LB', 'SY', 'JO', 'MA', 'DZ', 'TN', 'TR', 'KR', 'IN', 'US', 'GB', 'JP', 'FR', 'ES', 'DE', 'IT'];

const COUNTRY_FILTER_OPTIONS = [
  ...REGIONAL_FILTER_PRESETS,
  ...PRIORITY_ISO
    .map((iso) => WORLD_COUNTRIES.find((c) => c.code === iso))
    .filter((c): c is NonNullable<typeof c> => Boolean(c))
    .map((c) => ({ code: c.code, ar: c.nameAr, en: c.nameEn })),
  ...WORLD_COUNTRIES
    .filter((c) => !PRIORITY_ISO.includes(c.code))
    .map((c) => ({ code: c.code, ar: c.nameAr, en: c.nameEn })),
];

const LANGUAGE_FILTER_OPTIONS = [
  { code: '', ar: 'كل اللغات', en: 'All Languages' },
  { code: 'ar', ar: 'العربية', en: 'Arabic' },
  { code: 'en', ar: 'الإنجليزية', en: 'English' },
  { code: 'tr', ar: 'التركية', en: 'Turkish' },
  { code: 'ko', ar: 'الكورية', en: 'Korean' },
  { code: 'hi', ar: 'الهندية', en: 'Hindi' },
  { code: 'ja', ar: 'اليابانية', en: 'Japanese' },
  { code: 'fr', ar: 'الفرنسية', en: 'French' },
  { code: 'es', ar: 'الإسبانية', en: 'Spanish' },
];

const GENRE_FILTER_OPTIONS = [
  { id: 0, slug: '', ar: 'كل التصنيفات', en: 'All Genres' },
  { id: 28, slug: 'action', ar: 'أكشن', en: 'Action' },
  { id: 12, slug: 'adventure', ar: 'مغامرات', en: 'Adventure' },
  { id: 35, slug: 'comedy', ar: 'كوميديا', en: 'Comedy' },
  { id: 18, slug: 'drama', ar: 'دراما', en: 'Drama' },
  { id: 27, slug: 'horror', ar: 'رعب', en: 'Horror' },
  { id: 878, slug: 'scifi', ar: 'خيال علمي', en: 'Sci-Fi' },
  { id: 53, slug: 'thriller', ar: 'إثارة', en: 'Thriller' },
  { id: 10749, slug: 'romance', ar: 'رومانسية', en: 'Romance' },
  { id: 16, slug: 'animation', ar: 'أنيميشن', en: 'Animation' },
  { id: 10751, slug: 'family', ar: 'عائلي', en: 'Family' },
  { id: 99, slug: 'documentary', ar: 'وثائقي', en: 'Documentary' },
];

export const CatalogPage: React.FC<CatalogPageProps> = ({ mode, initialGenre, initialSection }) => {
  const { lang, movies, series, categories, favorites, user, serverConfig, openAuthModal, navigate } = useApp();
  const [selectedSlug, setSelectedSlug] = useState<string>(
    initialGenre && !initialGenre.startsWith('country:') ? initialGenre : 'all'
  );

  // Modern Discovery & Filters State
  const defaultDates = useMemo(() => getDefaultDynamicDates(), []);
  const [activeSection, setActiveSection] = useState<DiscoverySectionId>(initialSection || 'latest_2026_movies');
  const [startDate, setStartDate] = useState<string>(defaultDates.startDate);
  const autoEndDate = serverConfig.serverDate || defaultDates.endDate;
  const [filterYear, setFilterYear] = useState<string>('all');
  const [minRating, setMinRating] = useState<number>(0);
  const [sortBy, setSortBy] = useState<DiscoverySortBy>('release_date');
  const [filterCountry, setFilterCountry] = useState<string>(
    initialGenre?.startsWith('country:') ? initialGenre.slice('country:'.length) : ''
  );
  const [filterLanguage, setFilterLanguage] = useState<string>('');
  const [filterGenreId, setFilterGenreId] = useState<number>(0);
  const [playableOnly, setPlayableOnly] = useState<boolean>(false);

  // Pagination state for New Releases discovery hub
  const [page, setPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [totalItems, setTotalItems] = useState<number>(0);
  const [discoveryItems, setDiscoveryItems] = useState<DiscoveryMediaItem[]>([]);
  const [feedLoading, setFeedLoading] = useState<boolean>(false);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  const [lastDailyRefreshAt, setLastDailyRefreshAt] = useState<string>('');
  const [visibleLimit, setVisibleLimit] = useState<number>(24);
  const [extraMovies, setExtraMovies] = useState<Movie[]>([]);
  const [extraSeries, setExtraSeries] = useState<Series[]>([]);
  const [movieCursor, setMovieCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [seriesCursor, setSeriesCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [hasMoreCatalog, setHasMoreCatalog] = useState<boolean>(true);
  const [loadingCatalogMore, setLoadingCatalogMore] = useState<boolean>(false);

  useEffect(() => {
    if (initialSection) {
      setActiveSection(initialSection);
      setPage(1);
    }
  }, [initialSection]);

  useEffect(() => {
    if (!initialGenre) return;
    if (initialGenre.startsWith('country:')) {
      setFilterCountry(initialGenre.slice('country:'.length));
      setSelectedSlug('all');
    } else {
      setSelectedSlug(initialGenre);
    }
  }, [initialGenre]);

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

  // Reset pagination when section/filters change in New Releases mode
  const loadDiscoveryPage = async (targetPage: number, append: boolean) => {
    if (mode !== 'new') return;
    if (append) setLoadingMore(true);
    else setFeedLoading(true);
    setFeedError(null);

    try {
      const yearNum = filterYear !== 'all' ? Number(filterYear) : undefined;
      const resp = await fetchDiscoveryFeed({
        section: activeSection,
        page: targetPage,
        limit: 20,
        startDate,
        endDate: autoEndDate,
        year: yearNum,
        minRating,
        sortBy,
        country: filterCountry || undefined,
        language: filterLanguage || undefined,
        genreId: filterGenreId || undefined,
      });

      setTotalPages(Math.max(1, resp.totalPages || 1));
      setTotalItems(resp.totalItems || resp.results.length);
      setLastDailyRefreshAt(resp.lastDailyRefreshAt || '');
      setPage(targetPage);

      if (append) {
        setDiscoveryItems((prev) => {
          const seen = new Set(prev.map((x) => `${x.mediaType}_${x.tmdbId}`));
          const merged = [...prev];
          for (const item of resp.results) {
            const key = `${item.mediaType}_${item.tmdbId}`;
            if (!seen.has(key)) {
              seen.add(key);
              merged.push(item);
            }
          }
          return merged;
        });
      } else {
        setDiscoveryItems(resp.results);
      }
    } catch (err) {
      setFeedError(err instanceof Error ? err.message : 'Failed to load releases');
      if (!append) setDiscoveryItems([]);
    } finally {
      setFeedLoading(false);
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (mode === 'new') {
      void loadDiscoveryPage(1, false);
    }
  }, [mode, activeSection, startDate, autoEndDate, filterYear, minRating, sortBy, filterCountry, filterLanguage, filterGenreId]);

  const activeCategory = categories.find((c) => c.slug === selectedSlug);

  const availableYears = useMemo(() => {
    const currentYr = Number(autoEndDate.slice(0, 4)) || 2026;
    const set = new Set<number>([currentYr, currentYr - 1, currentYr - 2, currentYr - 3]);
    movies.forEach((m) => set.add(m.releaseYear));
    series.forEach((s) => set.add(s.releaseYear));
    return Array.from(set).filter((y) => y >= 1950).sort((a, b) => b - a);
  }, [movies, series, autoEndDate]);

  const allMoviesPool = useMemo(() => {
    if (extraMovies.length === 0) return movies;
    const seen = new Set(movies.map((m) => m.id));
    return [...movies, ...extraMovies.filter((m) => !seen.has(m.id))];
  }, [movies, extraMovies]);

  const allSeriesPool = useMemo(() => {
    if (extraSeries.length === 0) return series;
    const seen = new Set(series.map((s) => s.id));
    return [...series, ...extraSeries.filter((s) => !seen.has(s.id))];
  }, [series, extraSeries]);

  const items = useMemo(() => {
    if (mode === 'mylist') {
      return favorites.map((f) => ({
        id: f.contentId,
        contentType: f.contentType,
        titleAr: f.titleAr || '',
        titleEn: f.titleEn || '',
        backdropPath: f.backdropPath,
        posterPath: f.posterPath,
        releaseYear: f.releaseYear,
        voteAverage: f.voteAverage,
        status: undefined as ContentStatus | undefined,
        releaseDate: '',
        popularity: 0,
      }));
    }

    if (mode === 'new') {
      return discoveryItems
        .map((d) => {
          const isSeries = d.mediaType === 'tv';
          const existing = isSeries ? seriesByTmdbId.get(d.tmdbId) : movieByTmdbId.get(d.tmdbId);
          return {
            id: existing ? existing.id : d.id,
            contentType: isSeries ? ('series' as const) : ('movie' as const),
            titleAr: existing?.titleAr || d.titleAr,
            titleEn: existing?.titleEn || d.titleEn,
            backdropPath: existing?.backdropPath || d.backdropPath,
            posterPath: existing?.posterPath || d.posterPath,
            releaseYear: existing?.releaseYear || d.releaseYear,
            voteAverage: existing?.voteAverage || d.voteAverage,
            status: existing?.status,
            releaseDate: d.releaseDate,
            popularity: d.popularity,
          };
        })
        .filter((card) => (!playableOnly ? true : card.status === 'Available'));
    }

    const filterByCategory = (genres: string[] | undefined) => {
      const selectedGenreObj = filterGenreId > 0 ? GENRE_FILTER_OPTIONS.find((g) => g.id === filterGenreId) : undefined;
      const gStr = (genres || []).join(' ').toLowerCase();
      if (selectedGenreObj) {
        const matchGen =
          gStr.includes(selectedGenreObj.en.toLowerCase()) ||
          gStr.includes(selectedGenreObj.ar.toLowerCase()) ||
          gStr.includes(selectedGenreObj.slug.toLowerCase());
        if (!matchGen) return false;
      }
      if (selectedSlug === 'all' || !activeCategory) return true;
      return (
        gStr.includes(activeCategory.nameEn.toLowerCase()) ||
        gStr.includes(activeCategory.nameAr.toLowerCase()) ||
        gStr.includes(activeCategory.slug.toLowerCase())
      );
    };

    const matchesCountryAndLang = (item: {
      countries?: string[];
      originalLanguage?: string;
      productionCountries?: string;
      originRegion?: string;
    }) => {
      if (filterLanguage && (item.originalLanguage || '').toLowerCase() !== filterLanguage.toLowerCase()) {
        return false;
      }
      if (filterCountry && !matchesCountryOrRegionFilter(item, filterCountry)) {
        return false;
      }
      return true;
    };

    const yearNum = filterYear !== 'all' ? Number(filterYear) : 0;

    const movieCards =
      mode === 'series'
        ? []
        : allMoviesPool
            .filter((m) => !m.isDraft)
            .filter((m) => filterByCategory(m.genres))
            .filter((m) => matchesCountryAndLang(m))
            .filter((m) => (yearNum ? m.releaseYear === yearNum : true))
            .filter((m) => (minRating > 0 ? (m.voteAverage || 0) >= minRating : true))
            .filter((m) => (playableOnly ? m.status === 'Available' : true))
            .map((m) => ({
              id: m.id,
              contentType: 'movie' as const,
              titleAr: m.titleAr,
              titleEn: m.titleEn,
              backdropPath: m.backdropPath,
              posterPath: m.posterPath,
              releaseYear: m.releaseYear,
              voteAverage: m.voteAverage || 0,
              status: m.status,
              releaseDate: m.releaseDate || `${m.releaseYear}-01-01`,
              popularity: m.popularity || 0,
            }));

    const seriesCards =
      mode === 'movies'
        ? []
        : allSeriesPool
            .filter((s) => !s.isDraft)
            .filter((s) => filterByCategory(s.genres))
            .filter((s) => matchesCountryAndLang(s))
            .filter((s) => (yearNum ? s.releaseYear === yearNum : true))
            .filter((s) => (minRating > 0 ? (s.voteAverage || 0) >= minRating : true))
            .filter((s) => (playableOnly ? s.status === 'Available' : true))
            .map((s) => ({
              id: s.id,
              contentType: 'series' as const,
              titleAr: s.titleAr,
              titleEn: s.titleEn,
              backdropPath: s.backdropPath,
              posterPath: s.posterPath,
              releaseYear: s.releaseYear,
              voteAverage: s.voteAverage || 0,
              status: s.status,
              releaseDate: s.firstAirDate || `${s.releaseYear}-01-01`,
              popularity: s.popularity || 0,
            }));

    const combined = [...movieCards, ...seriesCards];
    combined.sort((a, b) => {
      if (sortBy === 'rating') return (b.voteAverage || 0) - (a.voteAverage || 0);
      if (sortBy === 'popularity') return (b.popularity || 0) - (a.popularity || 0);
      return (b.releaseDate || '').localeCompare(a.releaseDate || '');
    });
    return combined;
  }, [
    mode,
    allMoviesPool,
    allSeriesPool,
    favorites,
    discoveryItems,
    movieByTmdbId,
    seriesByTmdbId,
    selectedSlug,
    activeCategory,
    filterYear,
    minRating,
    sortBy,
    filterCountry,
    filterLanguage,
    filterGenreId,
    playableOnly,
  ]);

  const pageTitle =
    mode === 'movies'
      ? t(lang, 'navMovies')
      : mode === 'series'
      ? t(lang, 'navSeries')
      : mode === 'new'
      ? t(lang, 'navNew')
      : mode === 'categories'
      ? t(lang, 'navCategories')
      : t(lang, 'navMyList');

  if (mode === 'mylist' && (!user || !user.emailVerified)) {
    return (
      <main className="min-h-screen bg-[#080808] pt-28 pb-24 px-4 sm:px-8 flex items-center justify-center">
        <div className="max-w-md w-full bg-[#121212] border border-white/10 rounded-2xl p-8 text-center space-y-4">
          <Bookmark className="w-10 h-10 text-[#E50914] mx-auto" />
          <h1 className="text-xl font-bold text-white">{t(lang, 'navMyList')}</h1>
          <p className="text-sm text-neutral-400">
            {lang === 'ar'
              ? 'سجّل الدخول لحفظ الأفلام والمسلسلات في قائمتك الخاصة.'
              : 'Sign in to save movies and series to your personal list.'}
          </p>
          <button
            type="button"
            onClick={openAuthModal}
            className="px-6 py-2.5 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-sm font-bold"
          >
            {t(lang, 'signIn')}
          </button>
        </div>
      </main>
    );
  }

  const displayedItems = mode === 'new' ? items : items.slice(0, visibleLimit);

  return (
    <main className="min-h-screen bg-[#080808] pt-24 pb-24 max-w-[1440px] mx-auto px-4 sm:px-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-white">{pageTitle}</h1>
          {mode === 'new' && (
            <p className="text-xs text-neutral-400 mt-1 tabular-nums flex flex-wrap items-center gap-2">
              <Calendar className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span>
                {startDate} → {autoEndDate}
              </span>
              {lastDailyRefreshAt && (
                <span>
                  · {t(lang, 'dailyAutoUpdateLabel')}: {lastDailyRefreshAt.slice(0, 10)}
                </span>
              )}
            </p>
          )}
        </div>
        <span className="text-xs text-neutral-400 tabular-nums">
          {mode === 'new' ? totalItems || items.length : items.length} {lang === 'ar' ? 'عمل' : 'titles'}
        </span>
      </div>

      {/* Discovery Section Tabs (mode === 'new') */}
      {mode === 'new' && (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-3 mb-4">
          {DISCOVERY_TABS.map((tabItem) => (
            <button
              key={tabItem.id}
              type="button"
              onClick={() => {
                setActiveSection(tabItem.id);
                setPage(1);
                setFilterYear(tabItem.id === 'movies_2025' ? '2025' : 'all');
              }}
              className={`px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                activeSection === tabItem.id
                  ? 'bg-[#E50914] text-white'
                  : 'bg-[#121212] text-neutral-300 border border-white/10 hover:text-white'
              }`}
            >
              {t(lang, tabItem.labelKey)}
            </button>
          ))}
        </div>
      )}

      {/* Category Pills (movies / series / categories) */}
      {mode !== 'mylist' && mode !== 'new' && categories.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-4 mb-4">
          <button
            type="button"
            onClick={() => setSelectedSlug('all')}
            className={`px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
              selectedSlug === 'all'
                ? 'bg-[#E50914] text-white'
                : 'bg-[#121212] text-neutral-300 border border-white/10 hover:text-white'
            }`}
          >
            {t(lang, 'filtersAll')}
          </button>
          {categories
            .filter((c) => c.isActive)
            .map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSelectedSlug(cat.slug)}
                className={`px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  selectedSlug === cat.slug
                    ? 'bg-[#E50914] text-white'
                    : 'bg-[#121212] text-neutral-300 border border-white/10 hover:text-white'
                }`}
              >
                {lang === 'ar' ? cat.nameAr : cat.nameEn}
              </button>
            ))}
        </div>
      )}

      {/* Year, Rating, Country, Language, Genre, Sort & Dynamic Date Filters */}
      {mode !== 'mylist' && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 mb-7 bg-[#121212] rounded-xl p-4">
          <select
            value={filterYear}
            onChange={(e) => setFilterYear(e.target.value)}
            aria-label={t(lang, 'filtersYear')}
            className="bg-[#080808] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-white/20 tabular-nums"
          >
            <option value="all">{t(lang, 'filtersYear')}: {t(lang, 'filtersAll')}</option>
            {availableYears.map((y) => (
              <option key={y} value={y}>
                {y}
              </option>
            ))}
          </select>

          <select
            value={minRating}
            onChange={(e) => setMinRating(Number(e.target.value))}
            aria-label={t(lang, 'filtersRating')}
            className="bg-[#080808] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-white/20 tabular-nums"
          >
            <option value={0}>{t(lang, 'filtersRating')}: {t(lang, 'filtersAll')}</option>
            <option value={5}>5.0+</option>
            <option value={6}>6.0+</option>
            <option value={7}>7.0+</option>
            <option value={8}>8.0+</option>
          </select>

          <select
            value={filterCountry}
            onChange={(e) => setFilterCountry(e.target.value)}
            aria-label={t(lang, 'filterByCountry')}
            className="bg-[#080808] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            {COUNTRY_FILTER_OPTIONS.map((c) => (
              <option key={c.code || 'all'} value={c.code}>
                {lang === 'ar' ? c.ar : c.en}
              </option>
            ))}
          </select>

          <select
            value={filterLanguage}
            onChange={(e) => setFilterLanguage(e.target.value)}
            aria-label={t(lang, 'filterByLanguage')}
            className="bg-[#080808] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            {LANGUAGE_FILTER_OPTIONS.map((l) => (
              <option key={l.code || 'all'} value={l.code}>
                {lang === 'ar' ? l.ar : l.en}
              </option>
            ))}
          </select>

          <select
            value={filterGenreId}
            onChange={(e) => setFilterGenreId(Number(e.target.value))}
            aria-label={t(lang, 'filterByGenre')}
            className="bg-[#080808] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            {GENRE_FILTER_OPTIONS.map((g) => (
              <option key={g.id} value={g.id}>
                {lang === 'ar' ? g.ar : g.en}
              </option>
            ))}
          </select>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as DiscoverySortBy)}
            aria-label={t(lang, 'sortByLabel')}
            className="bg-[#080808] rounded-lg px-3 py-2 text-xs text-white focus:outline-none focus:ring-1 focus:ring-white/20"
          >
            <option value="release_date">{t(lang, 'sortReleaseDate')}</option>
            <option value="popularity">{t(lang, 'sortPopularity')}</option>
            <option value="rating">{t(lang, 'sortRating')}</option>
            {mode === 'new' && <option value="trakt_rank">{t(lang, 'sortTraktRank')}</option>}
          </select>

          <label className="flex items-center justify-between gap-2 bg-[#080808] rounded-lg px-3 py-2 text-xs text-neutral-200 cursor-pointer">
            <span>{t(lang, 'playableOnly')}</span>
            <input
              type="checkbox"
              checked={playableOnly}
              onChange={(e) => setPlayableOnly(e.target.checked)}
              className="accent-[#E50914]"
            />
          </label>

          {mode === 'new' && (
            <>
              <div className="flex items-center gap-2 bg-[#080808] rounded-lg px-3 py-1.5 text-xs">
                <span className="text-neutral-400 shrink-0">{t(lang, 'startDateLabel')}:</span>
                <input
                  type="date"
                  value={startDate}
                  max={autoEndDate}
                  onChange={(e) => e.target.value && setStartDate(e.target.value)}
                  className="bg-transparent text-white text-xs w-full focus:outline-none tabular-nums"
                />
              </div>
              <div className="flex items-center justify-between gap-2 bg-[#080808] rounded-lg px-3 py-2 text-xs text-neutral-300 tabular-nums">
                <span className="text-neutral-400 truncate">{t(lang, 'endDateAutoLabel')}:</span>
                <span className="font-semibold text-[#D4AF37]">{autoEndDate}</span>
              </div>
            </>
          )}

          {(filterYear !== 'all' || minRating > 0 || filterCountry !== '' || filterLanguage !== '' || filterGenreId > 0 || playableOnly || selectedSlug !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setSelectedSlug('all');
                setFilterYear('all');
                setMinRating(0);
                setFilterCountry('');
                setFilterLanguage('');
                setFilterGenreId(0);
                setPlayableOnly(false);
              }}
              className="inline-flex items-center justify-center gap-1.5 bg-white/10 hover:bg-[#E50914] text-white rounded-lg px-3 py-2 text-xs font-semibold transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'إعادة ضبط' : 'Reset'}</span>
            </button>
          )}
        </div>
      )}

      {/* Results Area */}
      {mode === 'new' && feedLoading ? (
        <div className="bg-[#121212] rounded-2xl p-12 flex flex-col items-center justify-center gap-3 text-neutral-300">
          <Loader2 className="w-8 h-8 animate-spin text-[#E50914]" />
          <p className="text-xs text-neutral-400">
            {lang === 'ar' ? 'جاري جلب أحدث الإصدارات من TMDB وTrakt...' : 'Fetching live releases from TMDB & Trakt...'}
          </p>
        </div>
      ) : mode === 'new' && feedError ? (
        <div className="bg-[#121212] rounded-2xl p-8 text-center space-y-3">
          <p className="text-sm text-red-300">{feedError}</p>
          <button
            type="button"
            onClick={() => void loadDiscoveryPage(page, false)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>{t(lang, 'retry')}</span>
          </button>
        </div>
      ) : displayedItems.length === 0 ? (
        <div className="bg-[#121212] rounded-2xl p-12 text-center space-y-3">
          <Film className="w-10 h-10 text-neutral-600 mx-auto" />
          <p className="text-sm text-neutral-400">
            {mode === 'new' && activeSection.startsWith('trakt_') && !serverConfig.traktConfigured
              ? lang === 'ar'
                ? 'أضف TRAKT_CLIENT_ID في إعدادات البيئة (Secrets) لتفعيل قوائم Trakt المباشرة.'
                : 'Add TRAKT_CLIENT_ID in server Secrets to load live Trakt feeds.'
              : lang === 'ar'
              ? 'لا توجد أعمال مطابقة لهذا القسم حالياً.'
              : 'No titles available in this section yet.'}
          </p>
          <button
            type="button"
            onClick={() => navigate({ page: 'home' })}
            className="px-5 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white"
          >
            {t(lang, 'navHome')}
          </button>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
            {displayedItems.map((item) => (
              <MediaCard
                key={`${item.contentType}-${item.id}`}
                fluid
                id={item.id}
                contentType={item.contentType}
                titleAr={item.titleAr}
                titleEn={item.titleEn}
                backdropPath={item.backdropPath}
                posterPath={item.posterPath}
                releaseYear={item.releaseYear}
                voteAverage={item.voteAverage}
                status={item.status}
                subtitleLabel={
                  mode === 'new' && item.releaseDate
                    ? `${item.releaseDate}${item.voteAverage ? ` · ★ ${item.voteAverage.toFixed(1)}` : ''}`
                    : undefined
                }
              />
            ))}
          </div>

          {/* Pagination & Load More Controls */}
          {mode === 'new' ? (
            <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                disabled={page <= 1 || feedLoading || loadingMore}
                onClick={() => void loadDiscoveryPage(page - 1, false)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#121212] border border-white/10 hover:border-white/25 text-xs font-semibold text-white disabled:opacity-40"
              >
                {lang === 'ar' ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
                <span>{t(lang, 'prevPage')}</span>
              </button>

              <span className="text-xs text-neutral-400 tabular-nums px-2">
                {t(lang, 'pageOf')} {page} / {totalPages}
              </span>

              <button
                type="button"
                disabled={page >= totalPages || feedLoading || loadingMore}
                onClick={() => void loadDiscoveryPage(page + 1, false)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#121212] border border-white/10 hover:border-white/25 text-xs font-semibold text-white disabled:opacity-40"
              >
                <span>{t(lang, 'nextPage')}</span>
                {lang === 'ar' ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
              </button>

              {page < totalPages && (
                <button
                  type="button"
                  disabled={loadingMore}
                  onClick={() => void loadDiscoveryPage(page + 1, true)}
                  className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50"
                >
                  {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{t(lang, 'loadMoreResults')}</span>
                </button>
              )}
            </div>
          ) : items.length > visibleLimit || ((mode === 'movies' && movies.length >= 200 && hasMoreCatalog) || (mode === 'series' && series.length >= 200 && hasMoreCatalog)) ? (
            <div className="mt-8 flex justify-center">
              <button
                type="button"
                disabled={loadingCatalogMore}
                onClick={async () => {
                  const nextLimit = visibleLimit + 24;
                  setVisibleLimit(nextLimit);
                  if (nextLimit >= items.length && hasMoreCatalog && (mode === 'movies' || mode === 'series')) {
                    setLoadingCatalogMore(true);
                    try {
                      if (mode === 'movies') {
                        const pageRes = await fetchCatalogCursorPage<Movie>('movies', 100, movieCursor);
                        if (pageRes.items.length > 0) {
                          setExtraMovies((prev) => [...prev, ...pageRes.items]);
                        }
                        setMovieCursor(pageRes.lastDoc);
                        setHasMoreCatalog(pageRes.hasMore);
                      } else {
                        const pageRes = await fetchCatalogCursorPage<Series>('series', 100, seriesCursor);
                        if (pageRes.items.length > 0) {
                          setExtraSeries((prev) => [...prev, ...pageRes.items]);
                        }
                        setSeriesCursor(pageRes.lastDoc);
                        setHasMoreCatalog(pageRes.hasMore);
                      }
                    } finally {
                      setLoadingCatalogMore(false);
                    }
                  }
                }}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50"
              >
                {loadingCatalogMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{t(lang, 'loadMoreResults')}</span>
              </button>
            </div>
          ) : null}
        </>
      )}

      {(mode === 'categories' || mode === 'movies' || mode === 'series') && (
        <AdSenseSlot placement="category" />
      )}
    </main>
  );
};
