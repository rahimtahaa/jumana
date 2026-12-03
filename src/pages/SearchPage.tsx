import React, { useEffect, useMemo, useState } from 'react';
import { Clock, Edit3, Loader2, Play, Radio, RotateCcw, Search, Tv, X } from 'lucide-react';
import { MediaCard } from '../components/MediaCard';
import { useApp } from '../context/AppContext';
import { matchesCountryOrRegionFilter, WORLD_COUNTRIES } from '../lib/countries';
import { t } from '../lib/i18n';
import type { AnimeItem, ContentStatus, DiscoverySortBy, LiveChannel } from '../types/streaming';

const SEARCH_HISTORY_KEY = 'cinemax_search_history';

function normalizeSearchText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .trim();
}

interface SearchPageProps {
  initialQuery?: string;
}

interface LiveSearchItem {
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  titleAr: string;
  titleEn: string;
  posterPath?: string;
  backdropPath?: string;
  releaseYear: number;
  voteAverage: number;
}

export const SearchPage: React.FC<SearchPageProps> = ({ initialQuery = '' }) => {
  const { lang, isAdmin, openAdminEditor, movies, series, animeList, liveChannels, categories, navigate } = useApp();
  const [queryText, setQueryText] = useState(initialQuery);
  const [mediaType, setMediaType] = useState<'all' | 'movie' | 'series' | 'anime' | 'live'>('all');
  const [genre, setGenre] = useState('all');
  const [year, setYear] = useState('all');
  const [minRating, setMinRating] = useState(0);
  const [countryFilter, setCountryFilter] = useState('all');
  const [languageFilter, setLanguageFilter] = useState('all');
  const [playableOnly, setPlayableOnly] = useState(false);
  const [sortBy, setSortBy] = useState<DiscoverySortBy>('release_date');
  const [liveResults, setLiveResults] = useState<LiveSearchItem[]>([]);
  const [liveAnimeResults, setLiveAnimeResults] = useState<AnimeItem[]>([]);
  const [liveChannelResults, setLiveChannelResults] = useState<LiveChannel[]>([]);
  const [searchingLive, setSearchingLive] = useState(false);
  const [visibleCount, setVisibleCount] = useState(24);
  const [recentQueries, setRecentQueries] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(SEARCH_HISTORY_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });

  const recordSearchTerm = (term: string) => {
    const clean = term.trim();
    if (clean.length < 2) return;
    setRecentQueries((prev) => {
      const next = [clean, ...prev.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 8);
      try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  useEffect(() => {
    const trimmed = queryText.trim();
    if (trimmed.length < 2 && mediaType !== 'live') {
      setLiveResults([]);
      setLiveAnimeResults([]);
      setLiveChannelResults([]);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      setSearchingLive(true);
      try {
        const liveUrl = trimmed
          ? `/api/livetv/channels?search=${encodeURIComponent(trimmed)}&limit=30&compact=1`
          : `/api/livetv/channels?limit=30&compact=1`;
        const [tmdbRes, anilistRes, chRes] = await Promise.allSettled([
          trimmed.length >= 2
            ? fetch(`/api/tmdb/search?query=${encodeURIComponent(trimmed)}`, { signal: controller.signal })
            : Promise.reject(new Error('skip')),
          trimmed.length >= 2
            ? fetch(`/api/anilist/search?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal })
            : Promise.reject(new Error('skip')),
          mediaType === 'all' || mediaType === 'live'
            ? fetch(liveUrl, { signal: controller.signal })
            : Promise.reject(new Error('skip')),
        ]);
        if (controller.signal.aborted) return;
        if (tmdbRes.status === 'fulfilled' && tmdbRes.value.ok) {
          const data = (await tmdbRes.value.json()) as { results?: LiveSearchItem[] };
          setLiveResults(data.results || []);
        }
        if (anilistRes.status === 'fulfilled' && anilistRes.value.ok) {
          const data = (await anilistRes.value.json()) as { results?: AnimeItem[] };
          setLiveAnimeResults(data.results || []);
        }
        if (chRes.status === 'fulfilled' && chRes.value.ok) {
          const data = (await chRes.value.json()) as { channels?: LiveChannel[] };
          setLiveChannelResults(data.channels || []);
        }
        if (trimmed.length >= 2) recordSearchTerm(trimmed);
      } catch {
        // Non-blocking
      } finally {
        if (!controller.signal.aborted) setSearchingLive(false);
      }
    }, 300);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [queryText, mediaType]);

  const matchingChannels = useMemo(() => {
    if (mediaType !== 'all' && mediaType !== 'live') return [];
    const q = normalizeSearchText(queryText);
    const merged = new Map<string, LiveChannel>();
    for (const c of [...liveChannels, ...liveChannelResults]) {
      if (c.isActive === false) continue;
      merged.set(c.id, c);
    }
    return Array.from(merged.values()).filter((c) => {
      if (!q) return mediaType === 'live';
      const hay = normalizeSearchText(`${c.nameAr} ${c.nameEn} ${c.description || ''} ${c.category} ${c.country || ''}`);
      return hay.includes(q);
    });
  }, [liveChannels, liveChannelResults, queryText, mediaType]);

  const availableYears = useMemo(() => {
    const currentYear = new Date().getFullYear();
    const years = new Set<number>([currentYear, currentYear - 1, currentYear - 2]);
    movies.forEach((m) => years.add(m.releaseYear));
    series.forEach((s) => years.add(s.releaseYear));
    animeList.forEach((a) => years.add(a.releaseYear));
    liveResults.forEach((r) => {
      if (r.releaseYear >= 1900) years.add(r.releaseYear);
    });
    return Array.from(years).sort((a, b) => b - a);
  }, [movies, series, animeList, liveResults]);

  const filtered = useMemo(() => {
    if (mediaType === 'live') return [];
    const q = normalizeSearchText(queryText);
    const existingTmdbSet = new Set<string>();
    const existingAnimeSet = new Set<number>();

    const pool = [
      ...(mediaType !== 'all' && mediaType !== 'movie'
        ? []
        : movies
            .filter((m) => !m.isDraft)
            .map((m) => {
              if (m.tmdbId > 0) existingTmdbSet.add(`movie_${m.tmdbId}`);
              return {
                id: m.id,
                contentType: 'movie' as const,
                titleAr: m.titleAr,
                titleEn: m.titleEn,
                alternateNames: m.alternateNames || [],
                backdropPath: m.backdropPath,
                posterPath: m.posterPath,
                releaseYear: m.releaseYear,
                releaseDate: m.releaseDate || `${m.releaseYear}-01-01`,
                voteAverage: m.voteAverage || 0,
                popularity: m.popularity || 0,
                originalLanguage: m.originalLanguage || 'en',
                countries: m.countries,
                productionCountries: m.productionCountries,
                originRegion: m.originRegion,
                genres: m.genres || [],
                cast: [
                  ...(m.cast || []),
                  ...((m.castProfiles || []).flatMap((cp) => [cp.name, cp.nameAr || '']).filter(Boolean)),
                ],
                credit: `${m.director || ''} ${m.writer || ''} ${m.productionCompany || ''}`.trim(),
                status: m.status as ContentStatus | undefined,
              };
            })),
      ...(mediaType !== 'all' && mediaType !== 'series'
        ? []
        : series
            .filter((s) => !s.isDraft)
            .map((s) => {
              if (s.tmdbId > 0) existingTmdbSet.add(`tv_${s.tmdbId}`);
              return {
                id: s.id,
                contentType: 'series' as const,
                titleAr: s.titleAr,
                titleEn: s.titleEn,
                alternateNames: s.alternateNames || [],
                backdropPath: s.backdropPath,
                posterPath: s.posterPath,
                releaseYear: s.releaseYear,
                releaseDate: s.firstAirDate || `${s.releaseYear}-01-01`,
                voteAverage: s.voteAverage || 0,
                popularity: s.popularity || 0,
                originalLanguage: s.originalLanguage || 'en',
                countries: s.countries,
                productionCountries: s.productionCountries,
                originRegion: s.originRegion,
                genres: s.genres || [],
                cast: [
                  ...(s.cast || []),
                  ...((s.castProfiles || []).flatMap((cp) => [cp.name, cp.nameAr || '']).filter(Boolean)),
                ],
                credit: s.creator || '',
                status: s.status as ContentStatus | undefined,
              };
            })),
      ...(mediaType !== 'all' && mediaType !== 'anime'
        ? []
        : animeList
            .filter((a) => !a.isDraft)
            .map((a) => {
              if (a.anilistId > 0) existingAnimeSet.add(a.anilistId);
              return {
                id: a.id,
                contentType: 'anime' as const,
                titleAr: a.titleAr || a.titleEn,
                titleEn: a.titleEn || a.titleAr,
                alternateNames: [a.titleRomaji || '', a.titleNative || '', ...(a.alternateNames || [])].filter(Boolean),
                backdropPath: a.backdropPath,
                posterPath: a.posterPath,
                releaseYear: a.releaseYear,
                releaseDate: a.releaseDate || `${a.releaseYear}-01-01`,
                voteAverage: a.voteAverage || 0,
                popularity: a.popularity || 0,
                originalLanguage: 'ja',
                countries: a.countries || ['JP'],
                productionCountries: 'Japan',
                originRegion: 'animation',
                genres: a.genres || [],
                cast: (a.castProfiles || []).map((cp) => cp.name).filter(Boolean),
                credit: (a.studios || []).join(', '),
                status: a.status as ContentStatus | undefined,
              };
            })),
    ];

    if (q.length >= 2 && !playableOnly) {
      for (const live of liveResults) {
        if (mediaType === 'movie' && live.mediaType !== 'movie') continue;
        if (mediaType === 'series' && live.mediaType !== 'tv') continue;
        if (mediaType === 'anime') continue;
        if (existingTmdbSet.has(`${live.mediaType}_${live.tmdbId}`)) continue;
        existingTmdbSet.add(`${live.mediaType}_${live.tmdbId}`);
        pool.push({
          id: live.mediaType === 'movie' ? `tmdb_movie_${live.tmdbId}` : `tmdb_series_${live.tmdbId}`,
          contentType: live.mediaType === 'tv' ? 'series' : 'movie',
          titleAr: live.titleAr || live.titleEn,
          titleEn: live.titleEn || live.titleAr,
          alternateNames: [],
          backdropPath: live.backdropPath,
          posterPath: live.posterPath,
          releaseYear: live.releaseYear,
          releaseDate: `${live.releaseYear}-01-01`,
          voteAverage: live.voteAverage || 0,
          popularity: 0,
          originalLanguage: 'en',
          countries: undefined,
          productionCountries: undefined,
          originRegion: undefined,
          genres: [],
          cast: [],
          credit: '',
          status: undefined,
        });
      }

      if (mediaType === 'all' || mediaType === 'anime') {
        for (const a of liveAnimeResults) {
          if (existingAnimeSet.has(a.anilistId)) continue;
          existingAnimeSet.add(a.anilistId);
          pool.push({
            id: a.id,
            contentType: 'anime',
            titleAr: a.titleAr || a.titleEn,
            titleEn: a.titleEn || a.titleAr,
            alternateNames: [a.titleRomaji || '', a.titleNative || ''].filter(Boolean),
            backdropPath: a.backdropPath,
            posterPath: a.posterPath,
            releaseYear: a.releaseYear,
            releaseDate: a.releaseDate || `${a.releaseYear}-01-01`,
            voteAverage: a.voteAverage || 0,
            popularity: a.popularity || 0,
            originalLanguage: 'ja',
            countries: ['JP'],
            productionCountries: 'Japan',
            originRegion: 'animation',
            genres: a.genres || [],
            cast: [],
            credit: (a.studios || []).join(', '),
            status: undefined,
          });
        }
      }
    }

    const matches = pool.filter((item) => {
      if (playableOnly && item.status !== 'Available') return false;
      if (minRating > 0 && item.voteAverage < minRating) return false;
      if (year !== 'all' && item.releaseYear !== Number(year)) return false;
      if (languageFilter !== 'all' && item.originalLanguage !== languageFilter) return false;
      if (countryFilter !== 'all' && !matchesCountryOrRegionFilter(item, countryFilter)) return false;
      if (genre !== 'all') {
        const gText = item.genres.join(' ').toLowerCase();
        if (!gText.includes(genre.toLowerCase())) return false;
      }
      if (!q) return true;

      return (
        normalizeSearchText(item.titleAr).includes(q) ||
        normalizeSearchText(item.titleEn).includes(q) ||
        item.alternateNames.some((n) => normalizeSearchText(n).includes(q)) ||
        normalizeSearchText(item.credit).includes(q) ||
        normalizeSearchText(item.productionCountries || '').includes(q) ||
        item.cast.some((c) => normalizeSearchText(c).includes(q)) ||
        item.genres.some((g) => normalizeSearchText(g).includes(q)) ||
        String(item.releaseYear).includes(q) ||
        item.id.startsWith('tmdb_') ||
        item.id.startsWith('anilist_')
      );
    });

    matches.sort((a, b) => {
      if (sortBy === 'rating') return (b.voteAverage || 0) - (a.voteAverage || 0);
      if (sortBy === 'popularity') return (b.popularity || 0) - (a.popularity || 0);
      return (b.releaseDate || '').localeCompare(a.releaseDate || '');
    });

    return matches;
  }, [queryText, mediaType, genre, year, minRating, countryFilter, languageFilter, playableOnly, sortBy, movies, series, animeList, liveResults, liveAnimeResults]);

  const displayed = filtered.slice(0, visibleCount);

  return (
    <main className="min-h-screen bg-[#050505] pt-24 pb-24 max-w-[1440px] mx-auto px-4 sm:px-8">
      <div className="max-w-3xl mb-6 space-y-3">
        <h1 className="text-2xl sm:text-3xl font-extrabold text-white">{t(lang, 'navSearch')}</h1>
        <div className="relative">
          <input
            type="search"
            value={queryText}
            onChange={(e) => {
              setQueryText(e.target.value);
              setVisibleCount(24);
            }}
            placeholder={t(lang, 'searchPlaceholder')}
            className="w-full bg-[#121212] border border-white/15 focus:border-[#E50914] rounded-xl py-3.5 ps-11 pe-10 text-sm text-white placeholder:text-neutral-500 focus:outline-none"
          />
          <Search className="w-5 h-5 text-neutral-400 absolute top-1/2 -translate-y-1/2 start-3.5" />
          {searchingLive && (
            <Loader2 className="w-4 h-4 text-[#E50914] animate-spin absolute top-1/2 -translate-y-1/2 end-3.5" />
          )}
        </div>

        {recentQueries.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className="inline-flex items-center gap-1 text-[11px] text-neutral-400">
              <Clock className="w-3 h-3" />
              <span>{t(lang, 'recentSearches')}:</span>
            </span>
            {recentQueries.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => {
                  setQueryText(term);
                  setVisibleCount(24);
                }}
                className="px-2.5 py-1 rounded-lg bg-[#141414] hover:bg-[#1e1e1e] border border-white/10 text-[11px] text-neutral-200 transition-colors"
              >
                {term}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setRecentQueries([]);
                try {
                  localStorage.removeItem(SEARCH_HISTORY_KEY);
                } catch {
                  // ignore
                }
              }}
              className="inline-flex items-center gap-1 text-[11px] text-neutral-500 hover:text-red-400 ms-1"
            >
              <X className="w-3 h-3" />
              <span>{t(lang, 'clearHistory')}</span>
            </button>
          </div>
        )}
      </div>

      {/* Filters Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-8 gap-3 mb-8 bg-[#121212] border border-white/10 rounded-xl p-4">
        <select
          value={mediaType}
          onChange={(e) => setMediaType(e.target.value as 'all' | 'movie' | 'series' | 'anime' | 'live')}
          className="bg-[#080808] border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none"
        >
          <option value="all">{t(lang, 'filtersType')}: {t(lang, 'filtersAll')}</option>
          <option value="movie">{t(lang, 'navMovies')}</option>
          <option value="series">{t(lang, 'navSeries')}</option>
          <option value="anime">{t(lang, 'navAnime')}</option>
          <option value="live">{t(lang, 'navLiveTv')}</option>
        </select>

        <select
          value={genre}
          onChange={(e) => setGenre(e.target.value)}
          className="bg-[#080808] border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none"
        >
          <option value="all">{t(lang, 'filtersGenre')}: {t(lang, 'filtersAll')}</option>
          {categories.map((c) => (
            <option key={c.id} value={c.nameEn}>
              {lang === 'ar' ? c.nameAr : c.nameEn}
            </option>
          ))}
        </select>

        <select
          value={year}
          onChange={(e) => setYear(e.target.value)}
          className="bg-[#080808] border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none tabular-nums"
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
          className="bg-[#080808] border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none tabular-nums"
        >
          <option value={0}>{t(lang, 'filtersRating')}: {t(lang, 'filtersAll')}</option>
          <option value={6}>6.0+</option>
          <option value={7}>7.0+</option>
          <option value={8}>8.0+</option>
        </select>

        <select
          value={countryFilter}
          onChange={(e) => setCountryFilter(e.target.value)}
          aria-label={t(lang, 'filterByCountry')}
          className="bg-[#080808] border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none"
        >
          <option value="all">{t(lang, 'countryLabel')}: {t(lang, 'filtersAll')}</option>
          <option value="ARAB_ALL">{lang === 'ar' ? 'جميع الدول العربية' : 'All Arab Countries'}</option>
          <option value="GULF">{lang === 'ar' ? 'دول الخليج' : 'Gulf Countries'}</option>
          <option value="MAGHREB">{lang === 'ar' ? 'المغرب العربي' : 'Maghreb'}</option>
          {WORLD_COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {lang === 'ar' ? c.nameAr : c.nameEn}
            </option>
          ))}
        </select>

        <select
          value={languageFilter}
          onChange={(e) => setLanguageFilter(e.target.value)}
          className="bg-[#080808] border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none"
        >
          <option value="all">{t(lang, 'filtersLanguage')}: {t(lang, 'filtersAll')}</option>
          <option value="ar">العربية</option>
          <option value="en">English</option>
          <option value="ja">日本語</option>
          <option value="tr">Türkçe</option>
          <option value="ko">한국어</option>
        </select>

        <select
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value as DiscoverySortBy)}
          aria-label={t(lang, 'sortByLabel')}
          className="bg-[#080808] border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none"
        >
          <option value="release_date">{t(lang, 'sortReleaseDate')}</option>
          <option value="popularity">{t(lang, 'sortPopularity')}</option>
          <option value="rating">{t(lang, 'sortRating')}</option>
        </select>

        <div className="flex items-center gap-2">
          <label className="flex-1 flex items-center gap-2 px-3 py-2 bg-[#080808] border border-white/10 rounded-lg text-xs text-neutral-200 cursor-pointer">
            <input
              type="checkbox"
              checked={playableOnly}
              onChange={(e) => setPlayableOnly(e.target.checked)}
              className="accent-[#E50914]"
            />
            <span className="truncate">{t(lang, 'filtersPlayableOnly')}</span>
          </label>
          {(mediaType !== 'all' || genre !== 'all' || year !== 'all' || minRating > 0 || countryFilter !== 'all' || languageFilter !== 'all' || playableOnly || queryText.trim()) && (
            <button
              type="button"
              title={lang === 'ar' ? 'إعادة ضبط الفلاتر' : 'Reset Filters'}
              onClick={() => {
                setQueryText('');
                setMediaType('all');
                setGenre('all');
                setYear('all');
                setMinRating(0);
                setCountryFilter('all');
                setLanguageFilter('all');
                setPlayableOnly(false);
              }}
              className="p-2 rounded-lg bg-white/10 hover:bg-[#E50914] text-white transition-colors shrink-0"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Live Channels Search Matches */}
      {matchingChannels.length > 0 && (
        <section className="mb-8 space-y-3">
          <h2 className="text-base font-bold text-white flex items-center gap-2">
            <Radio className="w-4 h-4 text-[#E50914]" />
            <span>{t(lang, 'navLiveTv')}</span>
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {matchingChannels.map((ch) => {
              const name = lang === 'ar' ? ch.nameAr || ch.nameEn : ch.nameEn || ch.nameAr;
              return (
                <div key={ch.id} className="relative group/chcard">
                  <button
                    type="button"
                    onClick={() => navigate({ page: 'watchLive', channelId: ch.id })}
                    className="w-full flex items-center gap-3 p-3.5 rounded-xl bg-[#121212] hover:bg-[#1a1a1a] border border-white/10 text-start transition-colors"
                  >
                    <div className="w-12 h-12 rounded-lg bg-black/50 flex items-center justify-center shrink-0 overflow-hidden p-1">
                      {ch.logoUrl ? (
                        <img src={ch.logoUrl} alt={name} loading="lazy" decoding="async" referrerPolicy="no-referrer" className="w-full h-full object-contain" />
                      ) : (
                        <Tv className="w-5 h-5 text-neutral-400" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-white truncate">{name}</p>
                      <p className="text-[11px] text-red-400 font-semibold">{t(lang, 'liveBadge')}</p>
                    </div>
                    <Play className="w-4 h-4 text-[#E50914] shrink-0" />
                  </button>
                  {isAdmin && (
                    <button
                      type="button"
                      aria-label={lang === 'ar' ? `تعديل ${name}` : `Edit ${name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        openAdminEditor({ kind: 'live', id: ch.id, work: ch });
                      }}
                      className="absolute top-2 end-2 p-1.5 rounded-lg bg-black/85 hover:bg-[#D4AF37] text-[#D4AF37] hover:text-black border border-[#D4AF37]/40 transition-colors"
                    >
                      <Edit3 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {displayed.length === 0 && matchingChannels.length === 0 ? (
        <div className="bg-[#121212] rounded-2xl p-12 text-center text-sm text-neutral-400">
          {lang === 'ar' ? 'لا توجد نتائج مطابقة لبحثك.' : 'No matching titles found.'}
        </div>
      ) : displayed.length > 0 ? (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
            {displayed.map((item) => (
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
              />
            ))}
          </div>

          {filtered.length > visibleCount && (
            <div className="mt-8 flex justify-center">
              <button
                type="button"
                onClick={() => setVisibleCount((c) => c + 24)}
                className="px-6 py-2.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold"
              >
                {t(lang, 'loadMoreResults')}
              </button>
            </div>
          )}
        </>
      ) : null}
    </main>
  );
};
