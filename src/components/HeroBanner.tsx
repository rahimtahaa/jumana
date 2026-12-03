import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Edit3, Film, Info, Play, Plus, Star, X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';
import type {
  AnimeItem,
  DiscoveryMediaItem,
  DiscoverySectionsOverviewResponse,
  FeaturedItem,
  HeroConfig,
  Language,
  Movie,
  Series,
  TrailerItem,
} from '../types/streaming';
import {
  getEffectiveNetworkTier,
  isImageKnownFailed,
  isImageKnownLoaded,
  markImageFailed,
  markImageLoaded,
  preloadImageOnce,
} from '../lib/imageMetrics';
import { buildTmdbSrcSet, upgradeTmdbImageSize } from './SmartImage';

export interface HeroSlide {
  id: string;
  contentType: 'movie' | 'series' | 'anime';
  titleAr: string;
  titleEn: string;
  overviewAr: string;
  overviewEn: string;
  backdropPath: string;
  posterPath: string;
  releaseYear: number;
  voteAverage: number;
  runtimeOrSeasons: string;
  genres: string[];
  status: string;
  trailerKey?: string;
  trailers?: TrailerItem[];
  publishedAtMs: number;
  isPinned?: boolean;
}

export const DEFAULT_HERO_CONFIG: HeroConfig = {
  mode: 'latest_movies',
  slideCount: 6,
  durationMs: 7000,
  categories: [],
  pinnedIds: [],
  excludedIds: [],
  refreshNonce: 0,
};

const VALID_HERO_MODES = new Set<HeroConfig['mode']>([
  'latest_movies',
  'latest_all',
  'trending',
  'hybrid',
  'auto',
  'manual',
]);

export function parseHeroConfig(raw?: string, fallbackDurationMs?: number): HeroConfig {
  const base: HeroConfig = {
    ...DEFAULT_HERO_CONFIG,
    durationMs:
      typeof fallbackDurationMs === 'number' && fallbackDurationMs >= 3000
        ? fallbackDurationMs
        : DEFAULT_HERO_CONFIG.durationMs,
  };
  if (!raw || !raw.trim()) return base;
  try {
    const parsed = JSON.parse(raw) as Partial<HeroConfig>;
    return {
      mode: parsed.mode && VALID_HERO_MODES.has(parsed.mode) ? parsed.mode : base.mode,
      slideCount:
        typeof parsed.slideCount === 'number' && parsed.slideCount >= 3 && parsed.slideCount <= 15
          ? Math.round(parsed.slideCount)
          : base.slideCount,
      durationMs:
        typeof parsed.durationMs === 'number' && parsed.durationMs >= 3000 && parsed.durationMs <= 25000
          ? Math.round(parsed.durationMs)
          : base.durationMs,
      categories: Array.isArray(parsed.categories) ? parsed.categories.map((x) => String(x)).filter(Boolean) : [],
      pinnedIds: Array.isArray(parsed.pinnedIds) ? parsed.pinnedIds.map((x) => String(x)).filter(Boolean) : [],
      excludedIds: Array.isArray(parsed.excludedIds) ? parsed.excludedIds.map((x) => String(x)).filter(Boolean) : [],
      refreshNonce: typeof parsed.refreshNonce === 'number' ? parsed.refreshNonce : 0,
    };
  } catch {
    return base;
  }
}

export function getHeroTimestampMs(value: unknown): number {
  if (!value) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') {
    const tMs = Date.parse(value);
    return Number.isFinite(tMs) ? tMs : 0;
  }
  if (typeof value === 'object') {
    const obj = value as { toMillis?: () => number; seconds?: number; _seconds?: number };
    if (typeof obj.toMillis === 'function') {
      try {
        const ms = obj.toMillis();
        return Number.isFinite(ms) ? ms : 0;
      } catch {
        return 0;
      }
    }
    const sec = typeof obj.seconds === 'number' ? obj.seconds : typeof obj._seconds === 'number' ? obj._seconds : 0;
    return sec > 0 ? sec * 1000 : 0;
  }
  return 0;
}

function extractYoutubeId(input?: string): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (host.includes('youtu.be')) {
      const id = u.pathname.split('/').filter(Boolean)[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (host.includes('youtube.com')) {
      const v = u.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      const embedIdx = parts.findIndex((p) => p === 'embed' || p === 'shorts' || p === 'live');
      if (embedIdx >= 0 && parts[embedIdx + 1]) return parts[embedIdx + 1];
    }
  } catch {
    // not a URL
  }
  return null;
}

function resolveSlideTrailer(slide: HeroSlide): { kind: 'youtube'; embedUrl: string } | { kind: 'video'; src: string } | null {
  const candidates: string[] = [];
  if (slide.trailerKey) candidates.push(slide.trailerKey);
  if (Array.isArray(slide.trailers)) {
    const official = slide.trailers.filter((tr) => tr.official !== false);
    const rest = slide.trailers.filter((tr) => tr.official === false);
    for (const tr of [...official, ...rest]) {
      if (tr.key) candidates.push(tr.key);
      if (tr.sourceUrl) candidates.push(tr.sourceUrl);
      if (tr.url) candidates.push(tr.url);
    }
  }
  for (const cand of candidates) {
    const ytId = extractYoutubeId(cand);
    if (ytId) {
      return {
        kind: 'youtube',
        embedUrl: `https://www.youtube.com/embed/${ytId}?autoplay=1&rel=0&modestbranding=1`,
      };
    }
    if (/^https?:\/\//i.test(cand) && /\.(mp4|webm|m3u8)(\?.*)?$/i.test(cand)) {
      return { kind: 'video', src: cand };
    }
  }
  return null;
}

export function computeHeroSlides(params: {
  movies: Movie[];
  series: Series[];
  animeList: AnimeItem[];
  featured: FeaturedItem[];
  discoverySections: DiscoverySectionsOverviewResponse | null;
  heroConfig: HeroConfig;
  lang: Language;
}): HeroSlide[] {
  const { movies, series, animeList, featured, discoverySections, heroConfig, lang } = params;
  const pool: HeroSlide[] = [];
  const seen = new Set<string>();
  const excludedSet = new Set(heroConfig.excludedIds);
  const pinnedSet = new Set(heroConfig.pinnedIds);
  const maxSlides = Math.max(3, Math.min(15, heroConfig.slideCount || 6));
  const catFilter = heroConfig.categories.map((c) => c.toLowerCase()).filter(Boolean);

  const pushCandidate = (slide: HeroSlide, skipCategoryCheck = false) => {
    const key = `${slide.contentType}_${slide.id}`;
    if (seen.has(key) || excludedSet.has(slide.id) || excludedSet.has(key)) return;
    if (!skipCategoryCheck && catFilter.length > 0) {
      const hay = `${slide.contentType} ${(slide.genres || []).join(' ')}`.toLowerCase();
      if (!catFilter.some((c) => hay.includes(c))) return;
    }
    seen.add(key);
    pool.push({
      ...slide,
      backdropPath: upgradeTmdbImageSize(slide.backdropPath || slide.posterPath, 'w1280'),
      posterPath: upgradeTmdbImageSize(slide.posterPath, 'w500'),
    });
  };

  const toMovieSlide = (m: Movie, overrideAr?: string, overrideEn?: string): HeroSlide => ({
    id: m.id,
    contentType: 'movie',
    titleAr: m.titleAr,
    titleEn: m.titleEn,
    overviewAr: overrideAr ?? m.overviewAr ?? '',
    overviewEn: overrideEn ?? m.overviewEn ?? '',
    backdropPath: m.heroImageUrl || m.backdropPath || m.posterPath || '',
    posterPath: m.posterPath || '',
    releaseYear: m.releaseYear,
    voteAverage: m.voteAverage || 0,
    runtimeOrSeasons: m.runtime ? `${m.runtime} ${t(lang, 'minutes')}` : '',
    genres: m.genres || [],
    status: m.status,
    trailerKey: m.trailerKey,
    trailers: m.trailers,
    publishedAtMs: getHeroTimestampMs(m.firstPublishedAt || m.createdAt),
    isPinned: pinnedSet.has(m.id) || pinnedSet.has(`movie_${m.id}`),
  });

  const toSeriesSlide = (s: Series, overrideAr?: string, overrideEn?: string): HeroSlide => ({
    id: s.id,
    contentType: 'series',
    titleAr: s.titleAr,
    titleEn: s.titleEn,
    overviewAr: overrideAr ?? s.overviewAr ?? '',
    overviewEn: overrideEn ?? s.overviewEn ?? '',
    backdropPath: s.heroImageUrl || s.backdropPath || s.posterPath || '',
    posterPath: s.posterPath || '',
    releaseYear: s.releaseYear,
    voteAverage: s.voteAverage || 0,
    runtimeOrSeasons: `${s.seasonsCount} ${t(lang, 'seasons')}`,
    genres: s.genres || [],
    status: s.status,
    trailerKey: s.trailerKey,
    trailers: s.trailers,
    publishedAtMs: getHeroTimestampMs(s.firstPublishedAt || s.createdAt),
    isPinned: pinnedSet.has(s.id) || pinnedSet.has(`series_${s.id}`),
  });

  const toAnimeSlide = (a: AnimeItem, overrideAr?: string, overrideEn?: string): HeroSlide => ({
    id: a.id,
    contentType: 'anime',
    titleAr: a.titleAr,
    titleEn: a.titleEn,
    overviewAr: overrideAr ?? a.overviewAr ?? '',
    overviewEn: overrideEn ?? a.overviewEn ?? '',
    backdropPath: a.heroImageUrl || a.backdropPath || a.posterPath || '',
    posterPath: a.posterPath || '',
    releaseYear: a.releaseYear,
    voteAverage: a.voteAverage || 0,
    runtimeOrSeasons: a.episodesCount ? `${a.episodesCount} ${t(lang, 'episodes')}` : '',
    genres: a.genres || [],
    status: a.status,
    trailerKey: a.trailerKey,
    trailers: a.trailers,
    publishedAtMs: getHeroTimestampMs(a.firstPublishedAt || a.createdAt),
    isPinned: pinnedSet.has(a.id) || pinnedSet.has(`anime_${a.id}`),
  });

  const movieMap = new Map(movies.map((m) => [m.id, m]));
  const seriesMap = new Map(series.map((s) => [s.id, s]));
  const animeMap = new Map(animeList.map((a) => [a.id, a]));
  const movieTmdbMap = new Map(movies.filter((m) => m.tmdbId > 0).map((m) => [m.tmdbId, m]));
  const seriesTmdbMap = new Map(series.filter((s) => s.tmdbId > 0).map((s) => [s.tmdbId, s]));

  // 1. Pinned IDs always appear first in admin-specified order (non-draft)
  for (const pinnedId of heroConfig.pinnedIds) {
    const cleanId = pinnedId.replace(/^(movie|series|anime)_/, '');
    const m = movieMap.get(pinnedId) || movieMap.get(cleanId);
    if (m && !m.isDraft) {
      pushCandidate(toMovieSlide(m), true);
      continue;
    }
    const s = seriesMap.get(pinnedId) || seriesMap.get(cleanId);
    if (s && !s.isDraft) {
      pushCandidate(toSeriesSlide(s), true);
      continue;
    }
    const a = animeMap.get(pinnedId) || animeMap.get(cleanId);
    if (a && !a.isDraft) {
      pushCandidate(toAnimeSlide(a), true);
    }
  }

  // 2. Latest Movies / Latest All sliding-window modes (sorted strictly by firstPublishedAt || createdAt DESC)
  if (heroConfig.mode === 'latest_movies') {
    const sortedMovies = movies
      .filter((m) => !m.isDraft && Boolean(m.heroImageUrl || m.backdropPath || m.posterPath))
      .sort((a, b) => {
        const diff = getHeroTimestampMs(b.firstPublishedAt || b.createdAt) - getHeroTimestampMs(a.firstPublishedAt || a.createdAt);
        if (diff !== 0) return diff;
        return (b.popularity || 0) - (a.popularity || 0);
      });
    for (const m of sortedMovies) {
      if (pool.length >= maxSlides) break;
      pushCandidate(toMovieSlide(m));
    }
    // Only fill with series/anime if catalog has fewer than maxSlides published movies
    if (pool.length < maxSlides) {
      const extra = [
        ...series.filter((s) => !s.isDraft && Boolean(s.heroImageUrl || s.backdropPath || s.posterPath)).map((s) => toSeriesSlide(s)),
        ...animeList.filter((a) => !a.isDraft && Boolean(a.heroImageUrl || a.backdropPath || a.posterPath)).map((a) => toAnimeSlide(a)),
      ].sort((a, b) => b.publishedAtMs - a.publishedAtMs);
      for (const item of extra) {
        if (pool.length >= maxSlides) break;
        pushCandidate(item);
      }
    }
    return pool.slice(0, maxSlides);
  }

  if (heroConfig.mode === 'latest_all') {
    const mergedAll: HeroSlide[] = [
      ...movies.filter((m) => !m.isDraft && Boolean(m.heroImageUrl || m.backdropPath || m.posterPath)).map((m) => toMovieSlide(m)),
      ...series.filter((s) => !s.isDraft && Boolean(s.heroImageUrl || s.backdropPath || s.posterPath)).map((s) => toSeriesSlide(s)),
      ...animeList.filter((a) => !a.isDraft && Boolean(a.heroImageUrl || a.backdropPath || a.posterPath)).map((a) => toAnimeSlide(a)),
    ].sort((a, b) => {
      const diff = b.publishedAtMs - a.publishedAtMs;
      if (diff !== 0) return diff;
      return b.voteAverage - a.voteAverage;
    });
    for (const item of mergedAll) {
      if (pool.length >= maxSlides) break;
      pushCandidate(item);
    }
    return pool.slice(0, maxSlides);
  }

  // 3. Manual / Featured content (skipped if mode === 'auto' or 'trending')
  if (heroConfig.mode === 'manual' || heroConfig.mode === 'hybrid') {
    for (const feat of featured.filter((f) => f.isActive)) {
      if (pool.length >= maxSlides) break;
      if (feat.contentType === 'movie') {
        const m = movieMap.get(feat.contentId);
        if (m && !m.isDraft) {
          pushCandidate(toMovieSlide(m, feat.customTaglineAr || undefined, feat.customTaglineEn || undefined), true);
        }
      } else if (feat.contentType === 'anime') {
        const a = animeMap.get(feat.contentId);
        if (a && !a.isDraft) {
          pushCandidate(toAnimeSlide(a, feat.customTaglineAr || undefined, feat.customTaglineEn || undefined), true);
        }
      } else {
        const s = seriesMap.get(feat.contentId);
        if (s && !s.isDraft) {
          pushCandidate(toSeriesSlide(s, feat.customTaglineAr || undefined, feat.customTaglineEn || undefined), true);
        }
      }
    }
  }

  // 4. Trending / Hybrid / Auto pool (or manual fallback if < 3 slides)
  if (heroConfig.mode !== 'manual' || pool.length < 3) {
    const autoSlides: HeroSlide[] = [];
    const addCatalogMovie = (m: Movie) => {
      if (m.isDraft || (!m.heroImageUrl && !m.backdropPath && !m.posterPath)) return;
      autoSlides.push(toMovieSlide(m));
    };
    const addCatalogSeries = (s: Series) => {
      if (s.isDraft || (!s.heroImageUrl && !s.backdropPath && !s.posterPath)) return;
      autoSlides.push(toSeriesSlide(s));
    };
    const addDiscovery = (d: DiscoveryMediaItem) => {
      if (!d.backdropPath && !d.posterPath) return;
      const isSeries = d.mediaType === 'tv';
      const existing = isSeries ? seriesTmdbMap.get(d.tmdbId) : movieTmdbMap.get(d.tmdbId);
      if (existing) {
        if (isSeries) addCatalogSeries(existing as Series);
        else addCatalogMovie(existing as Movie);
        return;
      }
      autoSlides.push({
        id: d.id,
        contentType: isSeries ? 'series' : 'movie',
        titleAr: d.titleAr,
        titleEn: d.titleEn,
        overviewAr: d.overviewAr || '',
        overviewEn: d.overviewEn || '',
        backdropPath: d.backdropPath || d.posterPath || '',
        posterPath: d.posterPath || '',
        releaseYear: d.releaseYear,
        voteAverage: d.voteAverage || 0,
        runtimeOrSeasons: d.runtime ? `${d.runtime} ${t(lang, 'minutes')}` : '',
        genres: d.genres || [],
        status: 'Unavailable',
        publishedAtMs: 0,
      });
    };

    movies
      .filter((m) => !m.isDraft && (m.isFeatured || (m.status === 'Available' && Boolean(m.backdropPath || m.heroImageUrl))))
      .slice(0, 6)
      .forEach(addCatalogMovie);
    series
      .filter((s) => !s.isDraft && (s.isFeatured || (s.status === 'Available' && Boolean(s.backdropPath || s.heroImageUrl))))
      .slice(0, 4)
      .forEach(addCatalogSeries);

    if (discoverySections?.sections) {
      const s = discoverySections.sections;
      const buckets = [
        s.traktTrendingMovies,
        s.latest2026Movies,
        s.latest2026Series,
        s.arabicMovies,
        s.ramadanSeries,
        s.turkishSeries,
        s.koreanSeries,
      ];
      for (let idx = 0; idx < 4; idx++) {
        for (const bucket of buckets) {
          if (bucket?.[idx]) addDiscovery(bucket[idx]);
        }
      }
    }

    animeList
      .filter((a) => !a.isDraft && Boolean(a.backdropPath || a.heroImageUrl))
      .slice(0, 3)
      .forEach((a) => autoSlides.push(toAnimeSlide(a)));

    movies.filter((m) => !m.isDraft && Boolean(m.backdropPath || m.heroImageUrl)).slice(0, 8).forEach(addCatalogMovie);
    series.filter((s) => !s.isDraft && Boolean(s.backdropPath || s.heroImageUrl)).slice(0, 6).forEach(addCatalogSeries);

    const nonce = Math.max(0, Number(heroConfig.refreshNonce || 0));
    const shift = autoSlides.length > 0 ? (nonce * 3) % autoSlides.length : 0;
    const rotated = [...autoSlides.slice(shift), ...autoSlides.slice(0, shift)];

    for (const cand of rotated) {
      if (pool.length >= maxSlides) break;
      pushCandidate(cand);
    }
  }

  return pool.slice(0, maxSlides);
}

export const HeroBanner: React.FC = () => {
  const { lang, isAdmin, openAdminEditor, movies, series, animeList, featured, discoverySections, settings, navigate, isFavorited, toggleFavorite } = useApp();
  const [activeIndex, setActiveIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const [trailerModalSlide, setTrailerModalSlide] = useState<HeroSlide | null>(null);
  const prevTopSlideIdRef = useRef<string | null>(null);
  const touchStartXRef = useRef<number | null>(null);

  const heroConfig = useMemo(
    () => parseHeroConfig(settings.heroConfigJson, settings.heroAutoAdvanceMs),
    [settings.heroConfigJson, settings.heroAutoAdvanceMs]
  );

  const slides: HeroSlide[] = useMemo(
    () =>
      computeHeroSlides({
        movies,
        series,
        animeList,
        featured,
        discoverySections,
        heroConfig,
        lang,
      }),
    [featured, movies, series, animeList, discoverySections, heroConfig, lang]
  );

  // Snap to slide 0 ONLY when a brand-new work enters slot 0 (e.g. fresh movie published);
  // keep user's current slide stable on routine metadata refreshes.
  useEffect(() => {
    const firstId = slides[0]?.id || null;
    if (prevTopSlideIdRef.current !== null && firstId && prevTopSlideIdRef.current !== firstId) {
      setActiveIndex(0);
    } else if (slides.length > 0 && activeIndex >= slides.length) {
      setActiveIndex(0);
    }
    prevTopSlideIdRef.current = firstId;
  }, [slides, activeIndex]);

  const targetSlide = slides.length > 0 ? slides[activeIndex % slides.length] : null;
  const isSmallViewport = typeof window !== 'undefined' && window.innerWidth < 768;
  const netTier = getEffectiveNetworkTier();
  const targetBackdropSize =
    netTier === 'slow' ? 'w500' : isSmallViewport ? 'w780' : 'w1280';
  const heroPrimaryUrl = targetSlide
    ? upgradeTmdbImageSize(
        targetSlide.backdropPath || targetSlide.posterPath || '',
        targetBackdropSize
      )
    : '';
  const heroLowResUrl = targetSlide
    ? upgradeTmdbImageSize(targetSlide.backdropPath || targetSlide.posterPath || '', 'w300')
    : '';
  const heroFallbackUrl = targetSlide
    ? upgradeTmdbImageSize(targetSlide.posterPath || '', 'w500')
    : '';

  const [prevBackdrop, setPrevBackdrop] = useState<string>('');
  const [activeBackdrop, setActiveBackdrop] = useState<string>(heroPrimaryUrl);
  const [backdropReady, setBackdropReady] = useState<boolean>(() =>
    Boolean(heroPrimaryUrl && isImageKnownLoaded(heroPrimaryUrl))
  );
  const heroImgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    if (!targetSlide) {
      setActiveBackdrop('');
      return;
    }
    const nextUrl =
      heroPrimaryUrl && !isImageKnownFailed(heroPrimaryUrl)
        ? heroPrimaryUrl
        : heroFallbackUrl && !isImageKnownFailed(heroFallbackUrl)
          ? heroFallbackUrl
          : '';
    if (nextUrl && nextUrl !== activeBackdrop) {
      if (activeBackdrop) setPrevBackdrop(activeBackdrop);
      setBackdropReady(isImageKnownLoaded(nextUrl));
      setActiveBackdrop(nextUrl);
    } else if (!nextUrl) {
      setPrevBackdrop('');
      setActiveBackdrop('');
      setBackdropReady(true);
    }
  }, [targetSlide?.id, heroPrimaryUrl, heroFallbackUrl]);

  useEffect(() => {
    const el = heroImgRef.current;
    if (activeBackdrop && el && el.complete && el.naturalWidth > 0) {
      markImageLoaded(activeBackdrop, 0);
      setBackdropReady(true);
    }
  }, [activeBackdrop]);

  // Prefetch only the next slide when network allows
  useEffect(() => {
    if (slides.length <= 1) return;
    const nextSlide = slides[(activeIndex + 1) % slides.length];
    const nextUrl = upgradeTmdbImageSize(
      nextSlide?.backdropPath || nextSlide?.posterPath || '',
      targetBackdropSize
    );
    if (nextUrl) preloadImageOnce(nextUrl);
  }, [activeIndex, slides, targetBackdropSize]);

  const autoAdvanceMs = Math.max(3000, Math.min(25000, Number(heroConfig.durationMs || settings.heroAutoAdvanceMs) || 7000));

  useEffect(() => {
    if (slides.length <= 1 || isPaused || trailerModalSlide) return;
    const timer = setInterval(() => {
      setActiveIndex((prev) => (prev + 1) % slides.length);
    }, autoAdvanceMs);
    return () => clearInterval(timer);
  }, [slides.length, isPaused, autoAdvanceMs, trailerModalSlide]);

  useEffect(() => {
    if (!trailerModalSlide) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTrailerModalSlide(null);
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [trailerModalSlide]);

  const current = targetSlide;
  if (!current) return null;

  const title = lang === 'ar' ? current.titleAr || current.titleEn : current.titleEn || current.titleAr;
  const overview = lang === 'ar' ? current.overviewAr || current.overviewEn : current.overviewEn || current.overviewAr;
  const favorited = isFavorited(current.id, current.contentType);
  const trailerMedia = resolveSlideTrailer(current);
  const modalTrailerMedia = trailerModalSlide ? resolveSlideTrailer(trailerModalSlide) : null;

  const goPrev = () => {
    if (slides.length <= 1) return;
    setActiveIndex((prev) => (prev - 1 + slides.length) % slides.length);
  };

  const goNext = () => {
    if (slides.length <= 1) return;
    setActiveIndex((prev) => (prev + 1) % slides.length);
  };

  return (
    <>
      <section
        tabIndex={0}
        aria-label={lang === 'ar' ? 'العروض المميزة' : 'Featured Titles'}
        onMouseEnter={() => setIsPaused(true)}
        onMouseLeave={() => setIsPaused(false)}
        onFocusCapture={() => setIsPaused(true)}
        onBlurCapture={() => setIsPaused(false)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft') {
            if (lang === 'ar') goNext();
            else goPrev();
          } else if (e.key === 'ArrowRight') {
            if (lang === 'ar') goPrev();
            else goNext();
          }
        }}
        onTouchStart={(e) => {
          touchStartXRef.current = e.changedTouches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          if (touchStartXRef.current === null) return;
          const deltaX = (e.changedTouches[0]?.clientX ?? 0) - touchStartXRef.current;
          touchStartXRef.current = null;
          if (Math.abs(deltaX) < 40) return;
          if (deltaX > 0) {
            if (lang === 'ar') goNext();
            else goPrev();
          } else {
            if (lang === 'ar') goPrev();
            else goNext();
          }
        }}
        className="relative w-full min-h-[68vh] sm:min-h-[76vh] md:min-h-[86vh] flex items-end overflow-hidden bg-[#050505] focus-visible:outline-none"
      >
        {/* Progressive w300 blur preview while full backdrop paints */}
        {heroLowResUrl && !backdropReady && (
          <img
            src={heroLowResUrl}
            alt=""
            aria-hidden="true"
            decoding="async"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover object-[center_20%] blur-md scale-105 opacity-70 pointer-events-none"
          />
        )}

        {/* Previous backdrop during smooth crossfade */}
        {prevBackdrop && (
          <img
            src={prevBackdrop}
            alt=""
            aria-hidden="true"
            decoding="async"
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover object-[center_20%] pointer-events-none"
          />
        )}

        {/* Crisp natural-color active backdrop with subtle Ken Burns animation */}
        {activeBackdrop ? (
          <img
            ref={heroImgRef}
            key={activeBackdrop}
            src={activeBackdrop}
            srcSet={buildTmdbSrcSet(activeBackdrop, ['w500', 'w780', 'w1280'])}
            sizes="100vw"
            alt={title}
            loading="eager"
            fetchPriority="high"
            decoding="async"
            referrerPolicy="no-referrer"
            onLoad={() => {
              markImageLoaded(activeBackdrop);
              setBackdropReady(true);
            }}
            onError={() => {
              markImageFailed(activeBackdrop);
              if (heroFallbackUrl && activeBackdrop !== heroFallbackUrl && !isImageKnownFailed(heroFallbackUrl)) {
                setActiveBackdrop(heroFallbackUrl);
              } else {
                setActiveBackdrop('');
                setBackdropReady(true);
              }
            }}
            className={`hero-ken-burns absolute inset-0 w-full h-full object-cover object-[center_20%] transition-opacity duration-300 ${
              backdropReady ? 'opacity-100' : 'opacity-0'
            }`}
          />
        ) : (
          <div className="absolute inset-0 bg-gradient-to-br from-[#1f0c10] via-[#121212] to-[#080808]" />
        )}

        {/* Light Bottom Edge Blend into #050505 */}
        <div className="absolute inset-x-0 bottom-0 h-44 bg-gradient-to-t from-[#050505] via-[#050505]/45 to-transparent pointer-events-none" />

        {/* Subtle Localized Cushion Strictly Behind Text Side Only */}
        <div
          className={`absolute inset-y-0 ${
            lang === 'ar'
              ? 'end-0 w-full md:w-[46%] bg-gradient-to-l from-[#050505]/78 via-[#050505]/28 to-transparent'
              : 'start-0 w-full md:w-[46%] bg-gradient-to-r from-[#050505]/78 via-[#050505]/28 to-transparent'
          } pointer-events-none`}
        />

        {/* Carousel Arrows */}
        {slides.length > 1 && (
          <>
            <button
              type="button"
              aria-label={lang === 'ar' ? 'العرض السابق' : 'Previous featured title'}
              onClick={goPrev}
              className="hidden md:flex absolute top-1/2 -translate-y-1/2 start-5 z-20 w-11 h-11 rounded-full bg-black/40 hover:bg-black/70 text-white items-center justify-center transition-colors backdrop-blur-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
            >
              {lang === 'ar' ? <ChevronRight className="w-5 h-5" /> : <ChevronLeft className="w-5 h-5" />}
            </button>
            <button
              type="button"
              aria-label={lang === 'ar' ? 'العرض التالي' : 'Next featured title'}
              onClick={goNext}
              className="hidden md:flex absolute top-1/2 -translate-y-1/2 end-5 z-20 w-11 h-11 rounded-full bg-black/40 hover:bg-black/70 text-white items-center justify-center transition-colors backdrop-blur-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
            >
              {lang === 'ar' ? <ChevronLeft className="w-5 h-5" /> : <ChevronRight className="w-5 h-5" />}
            </button>
          </>
        )}

        {/* Edge-anchored Text Block */}
        <div className="relative z-10 w-full max-w-[1440px] mx-auto px-4 sm:px-8 pb-12 pt-28">
          <div className="max-w-lg min-w-0 space-y-3.5">
            <h1
              className="text-2xl sm:text-5xl font-extrabold text-white leading-[1.12] tracking-tight break-words drop-shadow-[0_4px_16px_rgba(0,0,0,0.85)]"
              style={{ textWrap: 'balance' }}
            >
              {title}
            </h1>

            <div className="flex flex-wrap items-center gap-2.5 text-xs sm:text-sm text-white/95 font-medium tabular-nums drop-shadow-[0_2px_8px_rgba(0,0,0,0.9)]">
              {current.releaseYear > 0 && <span>{current.releaseYear}</span>}
              {current.voteAverage > 0 && (
                <>
                  <span aria-hidden="true" className="text-white/50">·</span>
                  <span className="inline-flex items-center gap-1 text-[#D4AF37] font-bold">
                    <Star className="w-3.5 h-3.5 fill-current" />
                    {current.voteAverage.toFixed(1)}
                  </span>
                </>
              )}
              {current.runtimeOrSeasons && (
                <>
                  <span aria-hidden="true" className="text-white/50">·</span>
                  <span>{current.runtimeOrSeasons}</span>
                </>
              )}
              {current.genres.slice(0, 3).length > 0 && (
                <>
                  <span aria-hidden="true" className="text-white/50">·</span>
                  <span>{current.genres.slice(0, 3).join(' · ')}</span>
                </>
              )}
            </div>

            {overview && (
              <p className="text-sm text-neutral-100/95 line-clamp-2 sm:line-clamp-3 leading-relaxed max-w-md drop-shadow-[0_2px_10px_rgba(0,0,0,0.95)]">
                {overview}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-3 pt-1.5">
              {current.status === 'Available' ? (
                <button
                  type="button"
                  onClick={() => navigate({ page: 'watch', contentType: current.contentType, id: current.id })}
                  className="inline-flex items-center gap-2.5 px-7 py-3 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-sm font-bold transition-all whitespace-nowrap shrink-0 shadow-[0_8px_24px_rgba(229,9,20,0.45)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>{t(lang, 'watchNow')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => navigate({ page: 'details', contentType: current.contentType, id: current.id })}
                  className="inline-flex items-center gap-2.5 px-7 py-3 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-sm font-bold transition-all whitespace-nowrap shrink-0 shadow-[0_8px_24px_rgba(229,9,20,0.45)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white"
                >
                  <Info className="w-4 h-4" />
                  <span>{t(lang, 'moreInfo')}</span>
                </button>
              )}

              {trailerMedia && (
                <button
                  type="button"
                  onClick={() => setTrailerModalSlide(current)}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-black/55 hover:bg-black/75 backdrop-blur-md text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 border border-white/20 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white"
                >
                  <Film className="w-4 h-4 text-[#D4AF37]" />
                  <span>{lang === 'ar' ? 'شاهد الإعلان' : 'Watch Trailer'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  void toggleFavorite({
                    contentId: current.id,
                    contentType: current.contentType,
                    titleAr: current.titleAr,
                    titleEn: current.titleEn,
                    posterPath: current.posterPath,
                    backdropPath: current.backdropPath,
                    releaseYear: current.releaseYear,
                    voteAverage: current.voteAverage,
                  })
                }
                className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-black/45 hover:bg-black/65 backdrop-blur-md text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 border border-white/15 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white"
              >
                {favorited ? <Check className="w-4 h-4 text-[#D4AF37]" /> : <Plus className="w-4 h-4" />}
                <span>{favorited ? t(lang, 'inMyList') : t(lang, 'addToMyList')}</span>
              </button>

              {current.status === 'Available' && (
                <button
                  type="button"
                  onClick={() => navigate({ page: 'details', contentType: current.contentType, id: current.id })}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-black/40 hover:bg-black/60 backdrop-blur-md text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0 border border-white/10 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-white"
                >
                  <Info className="w-4 h-4" />
                  <span>{t(lang, 'moreInfo')}</span>
                </button>
              )}

              {isAdmin && (
                <button
                  type="button"
                  onClick={() =>
                    openAdminEditor({
                      kind: current.contentType,
                      id: current.id,
                      titleAr: current.titleAr,
                      titleEn: current.titleEn,
                      posterPath: current.posterPath,
                      backdropPath: current.backdropPath,
                      releaseYear: current.releaseYear,
                      voteAverage: current.voteAverage,
                    })
                  }
                  className="inline-flex items-center gap-2 px-4 py-3 rounded-lg bg-[#D4AF37]/20 hover:bg-[#D4AF37]/35 border border-[#D4AF37]/50 backdrop-blur-md text-[#D4AF37] text-sm font-bold transition-colors whitespace-nowrap shrink-0"
                >
                  <Edit3 className="w-4 h-4" />
                  <span>{lang === 'ar' ? 'تعديل العمل' : 'Edit Work'}</span>
                </button>
              )}
            </div>
          </div>

          {slides.length > 1 && (
            <div className="flex items-center justify-center gap-2 mt-8">
              {slides.map((s, idx) => (
                <button
                  key={`${s.contentType}_${s.id}`}
                  type="button"
                  aria-label={`Slide ${idx + 1}`}
                  onClick={() => setActiveIndex(idx)}
                  className={`h-1.5 rounded-full transition-all duration-300 ${
                    idx === activeIndex % slides.length ? 'w-7 bg-[#E50914]' : 'w-2 bg-white/40 hover:bg-white/75'
                  }`}
                />
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Responsive Trailer Modal */}
      {trailerModalSlide && modalTrailerMedia && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lang === 'ar' ? 'مشاهدة الإعلان الرسمي' : 'Watch Official Trailer'}
          onClick={() => setTrailerModalSlide(null)}
          className="fixed inset-0 z-[120] bg-black/85 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-4xl bg-[#0b0b0b] border border-white/15 rounded-2xl overflow-hidden shadow-2xl"
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-bold text-white truncate">
                  {lang === 'ar'
                    ? trailerModalSlide.titleAr || trailerModalSlide.titleEn
                    : trailerModalSlide.titleEn || trailerModalSlide.titleAr}
                </h3>
                <p className="text-[11px] text-neutral-400">
                  {lang === 'ar' ? 'الإعلان الرسمي' : 'Official Trailer'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTrailerModalSlide(null)}
                aria-label={lang === 'ar' ? 'إغلاق الإعلان' : 'Close trailer'}
                className="p-2 rounded-lg bg-white/10 hover:bg-[#E50914] text-white transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="aspect-video bg-black w-full">
              {modalTrailerMedia.kind === 'youtube' ? (
                <iframe
                  src={modalTrailerMedia.embedUrl}
                  title="Official Trailer"
                  allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                  allowFullScreen
                  className="w-full h-full border-0"
                />
              ) : (
                <video
                  src={modalTrailerMedia.src}
                  controls
                  autoPlay
                  playsInline
                  className="w-full h-full bg-black"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
};
