import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Edit3,
  ExternalLink,
  Film,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Star,
  User,
  Users,
} from 'lucide-react';
import { AdSenseSlot } from '../components/AdSenseSlot';
import { MediaCard } from '../components/MediaCard';
import { MediaRow } from '../components/MediaRow';
import { SmartImage, upgradeTmdbImageSize } from '../components/SmartImage';
import { useApp } from '../context/AppContext';
import { formatCountryNames, resolveItemCountryCodes } from '../lib/countries';
import { t } from '../lib/i18n';
import { isSourcePlayableInApp } from '../lib/sourceSanitizer';
import {
  fetchEpisodesBySeries,
  fetchSeasonsBySeries,
  fetchVideoSourcesForContent,
} from '../services/firestoreService';
import type {
  AnimeItem,
  CastMember,
  Episode,
  Language,
  Movie,
  Season,
  Series,
  TmdbVideo,
  TrailerItem,
  VideoSource,
} from '../types/streaming';

interface DetailsPageProps {
  contentType: 'movie' | 'series' | 'anime';
  id: string;
}

function getLocalizedVideoType(type: string, lang: Language): string {
  if (type === 'Trailer') return t(lang, 'videoTypeTrailer');
  if (type === 'Teaser') return t(lang, 'videoTypeTeaser');
  if (type === 'Featurette') return t(lang, 'videoTypeFeaturette');
  return type;
}

function pickBestOfficialVideoKey(list: TmdbVideo[], lang: Language): string {
  if (!list.length) return '';
  const typeScore: Record<string, number> = { Trailer: 3, Teaser: 2, Featurette: 1 };
  const sorted = [...list].sort((a, b) => {
    const tDiff = (typeScore[b.type] || 0) - (typeScore[a.type] || 0);
    if (tDiff !== 0) return tDiff;
    if (Boolean(b.official) !== Boolean(a.official)) return b.official ? 1 : -1;
    const bMatchesLang = b.language === lang ? 1 : 0;
    const aMatchesLang = a.language === lang ? 1 : 0;
    if (bMatchesLang !== aMatchesLang) return bMatchesLang - aMatchesLang;
    return (b.size || 0) - (a.size || 0);
  });
  return sorted[0]?.key || '';
}

function getYoutubeThumbUrl(key: string, quality: 'maxresdefault' | 'hqdefault' = 'hqdefault'): string {
  return `https://i.ytimg.com/vi/${encodeURIComponent(key)}/${quality}.jpg`;
}

function formatDurationSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const mm = String(m).padStart(h > 0 ? 2 : 1, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function extractYoutubeKey(input?: string): string {
  if (!input) return '';
  const trimmed = input.trim();
  if (/^[a-zA-Z0-9_-]{6,20}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    if (host.includes('youtu.be')) {
      return u.pathname.split('/').filter(Boolean)[0] || '';
    }
    if (host.includes('youtube.com')) {
      const v = u.searchParams.get('v');
      if (v) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      const idx = parts.findIndex((p) => p === 'embed' || p === 'shorts' || p === 'live');
      if (idx >= 0 && parts[idx + 1]) return parts[idx + 1];
    }
  } catch {
    // ignore
  }
  return '';
}

function buildStoredTrailerVideos(item: Movie | Series | AnimeItem, lang: Language): TmdbVideo[] {
  const out: TmdbVideo[] = [];
  const seen = new Set<string>();
  const pushKey = (key: string, title?: string, type = 'Trailer', videoLang = lang, official = true) => {
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push({
      id: key,
      key,
      name: title || t(lang, 'watchTrailer'),
      site: 'YouTube',
      type,
      official,
      language: videoLang,
      size: 1080,
      embeddable: true,
      embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(key)}?rel=0&modestbranding=1&playsinline=1`,
    });
  };
  const storedList: TrailerItem[] = Array.isArray(item.trailers) ? item.trailers : [];
  for (const tr of storedList) {
    const k = extractYoutubeKey(tr.key || tr.url || tr.sourceUrl || tr.embedUrl);
    if (k) {
      const normalizedTrailerLang: Language = tr.language === 'ar' || tr.language === 'en' ? tr.language : lang;
      pushKey(k, tr.title, tr.type || 'Trailer', normalizedTrailerLang, tr.official !== false);
    }
  }
  if (item.trailerKey) {
    const k = extractYoutubeKey(item.trailerKey);
    if (k) pushKey(k, t(lang, 'watchTrailer'), 'Trailer', lang, true);
  }
  return out;
}

export const DetailsPage: React.FC<DetailsPageProps> = ({ contentType, id }) => {
  const {
    lang,
    isAdmin,
    openAdminEditor,
    settings,
    movies,
    series,
    animeList,
    watchProgress,
    watchHistory,
    navigate,
    isFavorited,
    toggleFavorite,
  } = useApp();

  // Strict canonical document resolution (prevents slug/id mismatch)
  const firestoreItem: Movie | Series | AnimeItem | undefined = useMemo(() => {
    if (contentType === 'movie') {
      const direct = movies.find((m) => m.id === id);
      if (direct) return direct;
      const tmdbMatch = id.match(/^tmdb_movie_(\d+)$/);
      if (tmdbMatch) {
        const tId = Number(tmdbMatch[1]);
        return movies.find((m) => Number(m.tmdbId) === tId);
      }
      return undefined;
    }
    if (contentType === 'series') {
      const direct = series.find((s) => s.id === id);
      if (direct) return direct;
      const tmdbMatch = id.match(/^tmdb_series_(\d+)$/);
      if (tmdbMatch) {
        const tId = Number(tmdbMatch[1]);
        return series.find((s) => Number(s.tmdbId) === tId);
      }
      return undefined;
    }
    const direct = animeList.find((a) => a.id === id);
    if (direct) return direct;
    const aniMatch = id.match(/^anilist_(\d+)$/);
    if (aniMatch) {
      const aId = Number(aniMatch[1]);
      return animeList.find((a) => Number(a.anilistId) === aId);
    }
    return undefined;
  }, [contentType, id, movies, series, animeList]);

  const resolvedId = firestoreItem?.id || id;

  const [liveItem, setLiveItem] = useState<Movie | Series | AnimeItem | null>(null);
  const [liveAnimeSimilar, setLiveAnimeSimilar] = useState<AnimeItem[]>([]);
  const [liveLoading, setLiveLoading] = useState<boolean>(false);

  const item = firestoreItem || liveItem || undefined;

  const [sources, setSources] = useState<VideoSource[]>([]);
  const [seasons, setSeasons] = useState<Season[]>([]);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [selectedSeason, setSelectedSeason] = useState<number>(1);

  // Official TMDB / AniList YouTube promotional videos state (strictly separate from full playback sources)
  const [videos, setVideos] = useState<TmdbVideo[]>([]);
  const [selectedVideoKey, setSelectedVideoKey] = useState<string>('');
  const [isTrailerPlaying, setIsTrailerPlaying] = useState<boolean>(false);
  const [thumbStage, setThumbStage] = useState<'maxres' | 'hq' | 'backdrop'>('maxres');
  const [videosLoading, setVideosLoading] = useState<boolean>(false);
  const [videosError, setVideosError] = useState<string | null>(null);
  const [trailerReloadTick, setTrailerReloadTick] = useState<number>(0);
  const [showAllCast, setShowAllCast] = useState<boolean>(false);
  const [resolvedPortraits, setResolvedPortraits] = useState<
    Record<string, { profilePath?: string; nameAr?: string; tmdbPersonId?: number }>
  >({});

  useEffect(() => {
    let active = true;
    setLiveItem(null);
    setLiveAnimeSimilar([]);
    setSources([]);
    setSeasons([]);
    setEpisodes([]);

    async function loadDetails() {
      if (firestoreItem) {
        if (contentType === 'movie') {
          const srcs = await fetchVideoSourcesForContent(resolvedId, {
            includeInactive: false,
            contentType: 'movie',
          });
          if (active) {
            setSources(srcs.filter((s) => s.contentId === resolvedId && s.isActive !== false));
          }
          return;
        }

        if (contentType === 'anime') {
          const [directAnimeSources, sList, epList] = await Promise.all([
            fetchVideoSourcesForContent(resolvedId, { includeInactive: false, contentType: 'anime' }),
            fetchSeasonsBySeries(resolvedId),
            fetchEpisodesBySeries(resolvedId),
          ]);
          if (!active) return;
          const activeEps = epList.filter((ep) => ep.isActive !== false);
          setSeasons(sList);
          setEpisodes(activeEps);
          if (sList.length > 0) setSelectedSeason(sList[0].seasonNumber);

          const exactDirect = directAnimeSources.filter(
            (s) => s.contentId === resolvedId && s.isActive !== false
          );
          if (exactDirect.length > 0) {
            setSources(exactDirect);
          } else if (activeEps.length > 0) {
            const firstPlayableEp =
              activeEps.find((e) => e.status === 'Available' || e.status === 'External') || activeEps[0];
            const epSrcs = await fetchVideoSourcesForContent(firstPlayableEp.id, {
              includeInactive: false,
              contentType: 'episode',
            });
            if (active) {
              setSources(epSrcs.filter((s) => s.contentId === firstPlayableEp.id && s.isActive !== false));
            }
          }
          return;
        }

        // Series
        const [sList, epList] = await Promise.all([
          fetchSeasonsBySeries(resolvedId),
          fetchEpisodesBySeries(resolvedId),
        ]);
        if (!active) return;
        const activeEps = epList.filter((ep) => ep.isActive !== false);
        setSeasons(sList);
        setEpisodes(activeEps);
        if (sList.length > 0) setSelectedSeason(sList[0].seasonNumber);
        if (activeEps.length > 0) {
          const firstPlayableEp =
            activeEps.find((e) => e.status === 'Available' || e.status === 'External') || activeEps[0];
          const srcs = await fetchVideoSourcesForContent(firstPlayableEp.id, {
            includeInactive: false,
            contentType: 'episode',
          });
          if (active) {
            setSources(srcs.filter((s) => s.contentId === firstPlayableEp.id && s.isActive !== false));
          }
        }
        return;
      }

      // Live AniList fallback when anime isn't yet imported to Firestore
      if (contentType === 'anime') {
        const aniMatch = id.match(/^anilist_(\d+)$/);
        const anilistId = aniMatch ? Number(aniMatch[1]) : 0;
        if (!anilistId) return;
        setLiveLoading(true);
        try {
          const resp = await fetch(`/api/anilist/details/${anilistId}`);
          if (!resp.ok || !active) return;
          const data = (await resp.json()) as { anime?: AnimeItem; similar?: AnimeItem[] };
          if (!active || !data.anime) return;
          setLiveItem({
            ...data.anime,
            id,
            status: 'Unavailable',
            viewsCount: 0,
            isFeatured: false,
          });
          setLiveAnimeSimilar(data.similar || []);
        } finally {
          if (active) setLiveLoading(false);
        }
        return;
      }

      // Live TMDB fallback for Movies / Series not yet saved in Firestore
      const tmdbMatch = id.match(/^tmdb_(?:movie|series)_(\d+)$/);
      const liveTmdbId = tmdbMatch ? Number(tmdbMatch[1]) : 0;
      if (!liveTmdbId) return;

      setLiveLoading(true);
      try {
        const apiType = contentType === 'movie' ? 'movie' : 'tv';
        const resp = await fetch(`/api/tmdb/details/${apiType}/${liveTmdbId}`);
        if (!resp.ok || !active) return;
        const det = await resp.json();
        if (!active) return;

        if (contentType === 'movie') {
          setLiveItem({
            id,
            tmdbId: det.tmdbId,
            imdbId: det.imdbId,
            titleAr: det.titleAr,
            titleEn: det.titleEn,
            overviewAr: det.overviewAr,
            overviewEn: det.overviewEn,
            posterPath: det.posterPath,
            backdropPath: det.backdropPath,
            releaseDate: det.releaseDate,
            releaseYear: det.releaseYear,
            runtime: det.runtime,
            voteAverage: det.voteAverage,
            popularity: det.popularity,
            originalLanguage: det.originalLanguage,
            productionCountries: det.productionCountries || '',
            originRegion: det.originRegion,
            genres: det.genres || [],
            cast: det.cast || [],
            castProfiles: Array.isArray(det.castProfiles) ? det.castProfiles : [],
            crewProfiles: Array.isArray(det.crewProfiles) ? det.crewProfiles : [],
            director: det.director || '',
            writer: det.writer || '',
            trailerKey: det.trailerKey || '',
            status: 'Unavailable',
            viewsCount: 0,
            isFeatured: false,
          });
        } else {
          setLiveItem({
            id,
            tmdbId: det.tmdbId,
            imdbId: det.imdbId,
            titleAr: det.titleAr,
            titleEn: det.titleEn,
            overviewAr: det.overviewAr,
            overviewEn: det.overviewEn,
            posterPath: det.posterPath,
            backdropPath: det.backdropPath,
            firstAirDate: det.releaseDate,
            releaseYear: det.releaseYear,
            voteAverage: det.voteAverage,
            popularity: det.popularity,
            originalLanguage: det.originalLanguage,
            productionCountries: det.productionCountries || '',
            originRegion: det.originRegion,
            genres: det.genres || [],
            cast: det.cast || [],
            castProfiles: Array.isArray(det.castProfiles) ? det.castProfiles : [],
            crewProfiles: Array.isArray(det.crewProfiles) ? det.crewProfiles : [],
            creator: det.creator || '',
            writer: det.writer || '',
            seasonsCount: det.seasonsCount || 0,
            episodesCount: det.episodesCount || 0,
            trailerKey: det.trailerKey || '',
            status: 'Unavailable',
            viewsCount: 0,
            isFeatured: false,
          });
          const rawSeasons = Array.isArray(det.seasons) ? det.seasons : [];
          const mappedSeasons: Season[] = rawSeasons.map((s: Record<string, unknown>) => ({
            id: `${id}_s${s.seasonNumber}`,
            seriesId: id,
            seasonNumber: Number(s.seasonNumber || 1),
            nameAr: String(s.nameAr || ''),
            nameEn: String(s.nameEn || ''),
            overviewAr: String(s.overviewAr || ''),
            overviewEn: String(s.overviewEn || ''),
            posterPath: String(s.posterPath || ''),
            airDate: String(s.airDate || ''),
            episodeCount: Number(s.episodeCount || 0),
          }));
          const mappedEpisodes: Episode[] = rawSeasons.flatMap((s: Record<string, unknown>) => {
            const sNum = Number(s.seasonNumber || 1);
            const eps = Array.isArray(s.episodes) ? s.episodes : [];
            return eps.map((ep: Record<string, unknown>) => ({
              id: `${id}_s${sNum}_e${ep.episodeNumber}`,
              seriesId: id,
              seasonId: `${id}_s${sNum}`,
              seasonNumber: sNum,
              episodeNumber: Number(ep.episodeNumber || 1),
              nameAr: String(ep.nameAr || ''),
              nameEn: String(ep.nameEn || ''),
              overviewAr: String(ep.overviewAr || ''),
              overviewEn: String(ep.overviewEn || ''),
              stillPath: String(ep.stillPath || ''),
              runtime: Number(ep.runtime || 45),
              airDate: String(ep.airDate || ''),
              isActive: true,
              status: 'Unavailable' as const,
            }));
          });
          setSeasons(mappedSeasons);
          setEpisodes(mappedEpisodes);
          if (mappedSeasons.length > 0) setSelectedSeason(mappedSeasons[0].seasonNumber);
        }
      } finally {
        if (active) setLiveLoading(false);
      }
    }
    void loadDetails();
    return () => {
      active = false;
    };
  }, [contentType, id, resolvedId, firestoreItem?.id]);

  // Also load AniList recommendations when viewing an imported Anime that matches an anilistId
  useEffect(() => {
    if (contentType !== 'anime' || !firestoreItem) return;
    const aniId = (firestoreItem as AnimeItem).anilistId;
    if (!aniId) return;
    let active = true;
    fetch(`/api/anilist/details/${aniId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { similar?: AnimeItem[] } | null) => {
        if (active && data?.similar) setLiveAnimeSimilar(data.similar);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [contentType, firestoreItem?.id]);

  // Reset trailer playback & load verified official trailers/teasers/featurettes
  useEffect(() => {
    if (!item) return;
    let active = true;
    setIsTrailerPlaying(false);
    setThumbStage('maxres');
    setVideos([]);
    setSelectedVideoKey('');

    const tmdbId = Number(item.tmdbId) || 0;
    const storedVideos = buildStoredTrailerVideos(item, lang);

    if (tmdbId <= 0 || contentType === 'anime') {
      if (storedVideos.length > 0) {
        setVideos(storedVideos);
        setSelectedVideoKey(storedVideos[0].key);
      }
      setVideosLoading(false);
      setVideosError(null);
      return;
    }

    async function loadTmdbVideos() {
      setVideosLoading(true);
      setVideosError(null);
      try {
        const endpoint =
          contentType === 'movie'
            ? `/api/tmdb/movie/${tmdbId}/videos`
            : `/api/tmdb/tv/${tmdbId}/videos`;
        const resp = await fetch(endpoint);
        const payload = (await resp.json()) as { videos?: TmdbVideo[]; error?: string };
        if (!resp.ok) {
          throw new Error(payload.error || `HTTP ${resp.status}`);
        }
        if (!active) return;
        const verified = (payload.videos || []).filter((v) => v.embeddable && Boolean(v.key));
        const mergedMap = new Map<string, TmdbVideo>();
        for (const v of [...storedVideos, ...verified]) {
          if (!mergedMap.has(v.key)) mergedMap.set(v.key, v);
        }
        const combined = Array.from(mergedMap.values());
        setVideos(combined);
        setSelectedVideoKey(pickBestOfficialVideoKey(combined, lang));
      } catch (err) {
        if (!active) return;
        if (storedVideos.length > 0) {
          setVideos(storedVideos);
          setSelectedVideoKey(storedVideos[0].key);
          setVideosError(null);
        } else {
          setVideos([]);
          setSelectedVideoKey('');
          setVideosError(err instanceof Error ? err.message : 'Failed to load TMDB videos');
        }
      } finally {
        if (active) setVideosLoading(false);
      }
    }

    void loadTmdbVideos();
    return () => {
      active = false;
    };
  }, [item?.id, item?.tmdbId, item?.trailerKey, item?.trailers, contentType, trailerReloadTick]);

  useEffect(() => {
    setThumbStage('maxres');
  }, [selectedVideoKey]);

  // Lazy-resolve missing portraits for existing/legacy works where names have no profilePath
  useEffect(() => {
    if (!item) return;
    let active = true;
    const candidatesToResolve: Array<{ key: string; name: string; personId?: number }> = [];
    const seen = new Set<string>();

    const queueCandidate = (name?: string, personId?: number, existingPath?: string) => {
      const cleanName = String(name || '').trim();
      if (existingPath || (!cleanName && !personId)) return;
      const key = personId ? `pid:${personId}` : `name:${cleanName.toLowerCase()}`;
      if (seen.has(key) || resolvedPortraits[key]) return;
      seen.add(key);
      candidatesToResolve.push({ key, name: cleanName, personId });
    };

    const crewList: CastMember[] = Array.isArray(item.crewProfiles) ? item.crewProfiles : [];
    for (const c of crewList) queueCandidate(c.name || c.nameAr, c.tmdbPersonId, c.profilePath);

    if (crewList.length === 0) {
      const dirRaw =
        contentType === 'movie'
          ? (item as Movie).director
          : contentType === 'series'
            ? (item as Series).creator
            : '';
      for (const n of String(dirRaw || '').split(/[,،/]/).map((s) => s.trim()).filter(Boolean)) {
        queueCandidate(n);
      }
      for (const n of String((item as Movie | Series).writer || '').split(/[,،/]/).map((s) => s.trim()).filter(Boolean)) {
        queueCandidate(n);
      }
    }

    const castList: CastMember[] = Array.isArray(item.castProfiles) ? item.castProfiles : [];
    for (const c of castList.slice(0, 12)) {
      queueCandidate(c.name || c.nameAr, c.tmdbPersonId, c.profilePath);
    }
    if (castList.length === 0) {
      for (const n of ((item as Movie | Series).cast || []).slice(0, 12)) {
        queueCandidate(n);
      }
    }

    if (candidatesToResolve.length === 0) return;

    const batch = candidatesToResolve.slice(0, 16);
    Promise.allSettled(
      batch.map(async (entry) => {
        const url = entry.personId
          ? `/api/tmdb/person/${entry.personId}`
          : `/api/tmdb/person/0?name=${encodeURIComponent(entry.name)}`;
        const resp = await fetch(url);
        if (!resp.ok) return null;
        const p = (await resp.json()) as { profilePath?: string; nameAr?: string; tmdbPersonId?: number };
        if (!p.profilePath && !p.nameAr) return null;
        return { key: entry.key, data: { profilePath: p.profilePath, nameAr: p.nameAr, tmdbPersonId: p.tmdbPersonId } };
      })
    ).then((results) => {
      if (!active) return;
      const updates: Record<string, { profilePath?: string; nameAr?: string; tmdbPersonId?: number }> = {};
      for (const res of results) {
        if (res.status === 'fulfilled' && res.value) {
          updates[res.value.key] = res.value.data;
        }
      }
      if (Object.keys(updates).length > 0) {
        setResolvedPortraits((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      active = false;
    };
  }, [item?.id, contentType]);

  const { similarMovies, similarSeries, similarAnime } = useMemo(() => {
    if (!item) {
      return {
        similarMovies: [] as Movie[],
        similarSeries: [] as Series[],
        similarAnime: [] as AnimeItem[],
      };
    }
    const targetGenres = new Set((item.genres || []).map((g) => g.toLowerCase()));
    const targetRegion = (item as Movie | Series).originRegion;

    const scoreCandidate = (candGenres: string[] | undefined, candRegion?: string, rating = 0) => {
      const genreMatches = (candGenres || []).filter((g) => targetGenres.has(g.toLowerCase())).length;
      const regionBonus = targetRegion && candRegion === targetRegion ? 1 : 0;
      return genreMatches * 10 + regionBonus * 3 + rating * 0.1;
    };

    const simMovies = movies
      .filter((m) => !(contentType === 'movie' && m.id === item.id))
      .map((m) => ({
        item: m,
        score: scoreCandidate(m.genres, m.originRegion, m.voteAverage || 0),
        hasOverlap:
          (m.genres || []).some((g) => targetGenres.has(g.toLowerCase())) || m.originRegion === targetRegion,
      }))
      .sort((a, b) => Number(b.hasOverlap) - Number(a.hasOverlap) || b.score - a.score)
      .slice(0, 12)
      .map((x) => x.item);

    const simSeries = series
      .filter((s) => !(contentType === 'series' && s.id === item.id))
      .map((s) => ({
        item: s,
        score: scoreCandidate(s.genres, s.originRegion, s.voteAverage || 0),
        hasOverlap:
          (s.genres || []).some((g) => targetGenres.has(g.toLowerCase())) || s.originRegion === targetRegion,
      }))
      .sort((a, b) => Number(b.hasOverlap) - Number(a.hasOverlap) || b.score - a.score)
      .slice(0, 12)
      .map((x) => x.item);

    const animePoolMap = new Map<string, AnimeItem>();
    for (const a of [...liveAnimeSimilar, ...animeList]) {
      if (a.id !== item.id && !animePoolMap.has(a.id)) animePoolMap.set(a.id, a);
    }
    const simAnime = Array.from(animePoolMap.values())
      .map((a) => ({
        item: a,
        score: scoreCandidate(a.genres, undefined, a.voteAverage || 0),
        hasOverlap: (a.genres || []).some((g) => targetGenres.has(g.toLowerCase())),
      }))
      .sort((a, b) => Number(b.hasOverlap) - Number(a.hasOverlap) || b.score - a.score)
      .slice(0, 12)
      .map((x) => x.item);

    return { similarMovies: simMovies, similarSeries: simSeries, similarAnime: simAnime };
  }, [item, contentType, movies, series, animeList, liveAnimeSimilar]);

  // Match active Watch Progress for Continue Watching / Rewatch UX
  const currentProgress = useMemo(() => {
    const targetIds = new Set([id, resolvedId]);
    const prog = watchProgress.find((p) => targetIds.has(p.contentId) && p.contentType === contentType);
    if (prog) {
      return {
        progressSeconds: prog.progressSeconds,
        durationSeconds: prog.durationSeconds,
        progressPercent:
          typeof prog.progressPercent === 'number'
            ? prog.progressPercent
            : prog.durationSeconds > 0
              ? Math.round((prog.progressSeconds / prog.durationSeconds) * 100)
              : 0,
        completed: Boolean(prog.completed),
        episodeId: prog.episodeId,
      };
    }
    const hist = watchHistory.find((h) => targetIds.has(h.contentId) && h.contentType === contentType);
    if (hist) {
      const pct =
        hist.durationSeconds > 0 ? Math.round((hist.progressSeconds / hist.durationSeconds) * 100) : 0;
      return {
        progressSeconds: hist.progressSeconds,
        durationSeconds: hist.durationSeconds,
        progressPercent: pct,
        completed: Boolean(hist.completed || pct >= 90),
        episodeId: hist.episodeId,
      };
    }
    return null;
  }, [watchProgress, watchHistory, id, resolvedId, contentType]);

  if (!item && liveLoading) {
    return (
      <main className="min-h-screen bg-[#080808] pt-28 px-4 sm:px-8 max-w-[1440px] mx-auto space-y-6">
        <div className="h-[55vh] rounded-2xl cinemax-shimmer" />
        <div className="h-40 rounded-2xl cinemax-shimmer" />
      </main>
    );
  }

  if (!item) {
    return (
      <main className="min-h-screen bg-[#080808] pt-28 px-4 sm:px-8 flex items-center justify-center">
        <div className="text-center space-y-4">
          <p className="text-neutral-400">
            {lang === 'ar' ? 'لم يتم العثور على العمل المطلوب.' : 'Title not found.'}
          </p>
          <button
            type="button"
            onClick={() => navigate({ page: 'home' })}
            className="px-5 py-2.5 rounded-lg bg-[#E50914] text-white text-sm font-semibold"
          >
            {t(lang, 'navHome')}
          </button>
        </div>
      </main>
    );
  }

  const primaryTitle = lang === 'ar' ? item.titleAr || item.titleEn : item.titleEn || item.titleAr;
  const secondaryTitle = lang === 'ar' ? item.titleEn : item.titleAr;
  const overview = lang === 'ar' ? item.overviewAr || item.overviewEn : item.overviewEn || item.overviewAr;
  const favorited = isFavorited(item.id, contentType);

  const playableEmbedOrDirect = sources.find((s) =>
    isSourcePlayableInApp(s, settings?.iframeProfilesJson)
  );
  const externalSource = sources.find(
    (s) =>
      s.isActive !== false &&
      !isSourcePlayableInApp(s, settings?.iframeProfilesJson) &&
      Boolean(s.externalUrl || s.embedUrl || s.sourceUrl)
  );
  const seasonEpisodes = episodes
    .filter((ep) => ep.seasonNumber === selectedSeason && ep.isActive !== false)
    .sort((a, b) => a.episodeNumber - b.episodeNumber);

  // Strictly require active usable sources belonging to THIS resolved content before showing Watch Now
  const hasPlayableEpisodes =
    (contentType === 'series' || contentType === 'anime') &&
    episodes.some((ep) => ep.isActive !== false && ep.status === 'Available');
  const hasExternalEpisodes =
    (contentType === 'series' || contentType === 'anime') &&
    episodes.some((ep) => ep.isActive !== false && ep.status === 'External');

  const hasFullPlayableFilm = Boolean(playableEmbedOrDirect) || hasPlayableEpisodes;
  const hasExternalWatch = !hasFullPlayableFilm && (Boolean(externalSource) || hasExternalEpisodes);

  const activeTrailerVideo = videos.find((v) => v.key === selectedVideoKey) || videos[0];

  const backdropHeroUrl = upgradeTmdbImageSize(item.backdropPath || item.posterPath, 'w1280');
  const posterCardUrl = upgradeTmdbImageSize(item.posterPath || item.backdropPath, 'w500');

  const activeThumbnailSrc = activeTrailerVideo
    ? thumbStage === 'maxres'
      ? getYoutubeThumbUrl(activeTrailerVideo.key, 'maxresdefault')
      : thumbStage === 'hq'
        ? getYoutubeThumbUrl(activeTrailerVideo.key, 'hqdefault')
        : backdropHeroUrl
    : '';

  const scrollToTrailers = () => {
    document.getElementById('official-trailers-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const resumedEpisode =
    currentProgress?.episodeId ? episodes.find((e) => e.id === currentProgress.episodeId) : undefined;
  const watchTargetEpisode =
    resumedEpisode ||
    seasonEpisodes.find((e) => e.status === 'Available' || e.status === 'External') ||
    seasonEpisodes[0] ||
    episodes[0];

  const isCompletedProgress = Boolean(
    currentProgress && (currentProgress.completed || currentProgress.progressPercent >= 90)
  );
  const isResumableProgress = Boolean(
    currentProgress && !isCompletedProgress && currentProgress.progressSeconds > 5
  );

  const primaryWatchLabel = isCompletedProgress
    ? t(lang, 'rewatch')
    : isResumableProgress
      ? t(lang, 'continueWatching')
      : t(lang, 'watchNow');

  return (
    <main className="min-h-screen bg-[#080808] pb-24">
      {/* Hero Backdrop & Metadata */}
      <section className="relative w-full min-h-[72vh] flex items-end overflow-hidden pt-28 pb-14">
        <SmartImage
          src={backdropHeroUrl}
          fallbackSrc={posterCardUrl}
          alt={primaryTitle}
          priority="high"
          widths={['w780', 'w1280']}
          sizes="100vw"
          objectPosition="center 22%"
          className="absolute inset-0 w-full h-full"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#080808] via-[#080808]/45 to-transparent pointer-events-none" />
        <div
          className={`absolute inset-y-0 ${
            lang === 'ar'
              ? 'end-0 w-full md:w-[68%] bg-gradient-to-l from-[#080808]/92 via-[#080808]/45 to-transparent'
              : 'start-0 w-full md:w-[68%] bg-gradient-to-r from-[#080808]/92 via-[#080808]/45 to-transparent'
          } pointer-events-none`}
        />

        <div className="relative z-10 w-full max-w-[1440px] mx-auto px-4 sm:px-8 flex flex-col md:flex-row items-start md:items-end gap-7 sm:gap-9">
          {/* Crisp Vertical 2:3 Poster Card */}
          <div className="w-40 sm:w-52 aspect-[2/3] rounded-xl overflow-hidden bg-[#121212] shrink-0 cinema-card-shadow">
            <SmartImage
              src={posterCardUrl}
              fallbackSrc={backdropHeroUrl}
              alt={primaryTitle}
              fallbackTitle={primaryTitle}
              priority="high"
              widths={['w185', 'w342', 'w500']}
              sizes="(max-width: 640px) 160px, 210px"
              objectPosition="center top"
              className="w-full h-full"
            />
          </div>

          <div className="flex-1 space-y-3.5 max-w-3xl">
            <h1 className="text-3xl sm:text-5xl font-extrabold text-white tracking-tight" style={{ textWrap: 'balance' }}>
              {primaryTitle}
            </h1>
            {secondaryTitle && secondaryTitle !== primaryTitle && (
              <p className="text-sm sm:text-base text-neutral-400 font-medium">{secondaryTitle}</p>
            )}
            {contentType === 'anime' && ((item as AnimeItem).titleRomaji || (item as AnimeItem).titleNative) && (
              <p className="text-xs sm:text-sm text-neutral-400 font-medium">
                {[(item as AnimeItem).titleRomaji, (item as AnimeItem).titleNative]
                  .filter((v, i, arr) => Boolean(v) && v !== primaryTitle && v !== secondaryTitle && arr.indexOf(v) === i)
                  .join(' · ')}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2.5 text-xs sm:text-sm text-neutral-200 tabular-nums">
              {item.voteAverage ? (
                <span className="inline-flex items-center gap-1 text-[#D4AF37] font-bold">
                  <Star className="w-4 h-4 fill-current" />
                  {item.voteAverage.toFixed(1)}
                </span>
              ) : null}
              <span aria-hidden="true" className="text-neutral-500">·</span>
              <span>{item.releaseYear}</span>
              {contentType === 'movie' && (item as Movie).runtime ? (
                <>
                  <span aria-hidden="true" className="text-neutral-500">·</span>
                  <span>{(item as Movie).runtime} {t(lang, 'minutes')}</span>
                </>
              ) : null}
              {contentType === 'series' ? (
                <>
                  <span aria-hidden="true" className="text-neutral-500">·</span>
                  <span>{(item as Series).seasonsCount} {t(lang, 'seasons')}</span>
                  <span aria-hidden="true" className="text-neutral-500">·</span>
                  <span>{(item as Series).episodesCount} {t(lang, 'episodes')}</span>
                </>
              ) : null}
              {contentType === 'anime' ? (
                <>
                  <span aria-hidden="true" className="text-neutral-500">·</span>
                  <span>{(item as AnimeItem).format || 'TV'}</span>
                  <span aria-hidden="true" className="text-neutral-500">·</span>
                  <span>{(item as AnimeItem).seasonsCount || seasons.length || 1} {t(lang, 'seasons')}</span>
                  <span aria-hidden="true" className="text-neutral-500">·</span>
                  <span>{(item as AnimeItem).episodesCount || 12} {t(lang, 'episodes')}</span>
                  {(item as AnimeItem).airingStatus && (
                    <>
                      <span aria-hidden="true" className="text-neutral-500">·</span>
                      <span className="px-2 py-0.5 rounded bg-white/10 text-neutral-200 text-xs font-semibold">
                        {(item as AnimeItem).airingStatus === 'FINISHED'
                          ? t(lang, 'statusFinished')
                          : (item as AnimeItem).airingStatus === 'RELEASING'
                            ? t(lang, 'statusReleasing')
                            : (item as AnimeItem).airingStatus === 'HIATUS'
                              ? t(lang, 'statusHiatus')
                              : (item as AnimeItem).airingStatus === 'CANCELLED'
                                ? t(lang, 'statusCancelled')
                                : (item as AnimeItem).airingStatus === 'NOT_YET_RELEASED'
                                  ? t(lang, 'statusUpcoming')
                                  : (item as AnimeItem).airingStatus}
                      </span>
                    </>
                  )}
                </>
              ) : null}
              {(item.genres || []).length > 0 && (
                <>
                  <span aria-hidden="true" className="text-neutral-500">·</span>
                  <span>{(item.genres || []).slice(0, 4).join(' · ')}</span>
                </>
              )}
              {isCompletedProgress && (
                <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-500/20 text-emerald-300 text-xs font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {t(lang, 'completedBadge')}
                </span>
              )}
            </div>

            {overview && (
              <p className="text-sm sm:text-base text-neutral-200 leading-relaxed max-w-2xl">
                {overview}
              </p>
            )}

            {/* Cast, Country, Language & Director/Creator/Studios */}
            <div className="text-xs text-neutral-400 space-y-1 pt-1">
              {contentType !== 'anime' && (() => {
                const mediaItem = item as Movie | Series;
                const countryCodes = resolveItemCountryCodes(mediaItem);
                if (countryCodes.length === 0 && !mediaItem.productionCountries && !mediaItem.originalLanguage) {
                  return null;
                }
                return (
                  <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    {(countryCodes.length > 0 || mediaItem.productionCountries) && (
                      <span>
                        <strong className="text-neutral-200">{t(lang, 'countryLabel')}:</strong>{' '}
                        {countryCodes.length > 0
                          ? formatCountryNames(countryCodes, lang)
                          : mediaItem.productionCountries}
                      </span>
                    )}
                    {mediaItem.originalLanguage && (
                      <span>
                        <strong className="text-neutral-200">{t(lang, 'languageLabelMeta')}:</strong>{' '}
                        {mediaItem.originalLanguage.toUpperCase()}
                      </span>
                    )}
                  </p>
                );
              })()}
              {contentType === 'movie' && ((item as Movie).director || (item as Movie).writer || (item as Movie).productionCompany) && (
                <p className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  {(item as Movie).director && (
                    <span>
                      <strong className="text-neutral-200">{t(lang, 'director')}:</strong> {(item as Movie).director}
                    </span>
                  )}
                  {(item as Movie).writer && (
                    <span>
                      <strong className="text-neutral-200">{lang === 'ar' ? 'التأليف' : 'Writer'}:</strong> {(item as Movie).writer}
                    </span>
                  )}
                  {(item as Movie).productionCompany && (
                    <span>
                      <strong className="text-neutral-200">{lang === 'ar' ? 'الإنتاج' : 'Studio'}:</strong> {(item as Movie).productionCompany}
                    </span>
                  )}
                </p>
              )}
              {contentType === 'series' && (item as Series).creator && (
                <p>
                  <strong className="text-neutral-200">{t(lang, 'creator')}:</strong> {(item as Series).creator}
                </p>
              )}
              {contentType === 'anime' && ((item as AnimeItem).studios || []).length > 0 && (
                <p>
                  <strong className="text-neutral-200">Studio:</strong> {((item as AnimeItem).studios || []).join(' · ')}
                </p>
              )}
            </div>

            {/* Watch Progress Bar if partially watched */}
            {isResumableProgress && currentProgress && (
              <div className="max-w-sm space-y-1.5 pt-1">
                <div className="flex items-center justify-between text-xs text-neutral-300 tabular-nums">
                  <span>
                    {t(lang, 'resumeAt')} {formatDurationSeconds(currentProgress.progressSeconds)}
                  </span>
                  <span className="text-[#D4AF37] font-semibold">{currentProgress.progressPercent}%</span>
                </div>
                <div className="h-1.5 bg-white/15 rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#E50914] transition-all"
                    style={{ width: `${Math.min(100, Math.max(4, currentProgress.progressPercent))}%` }}
                  />
                </div>
              </div>
            )}

            {/* Clean Action Buttons — Watch Now ONLY renders when active usable sources exist for THIS work */}
            <div className="flex flex-wrap items-center gap-3 pt-3">
              {hasFullPlayableFilm ? (
                <button
                  type="button"
                  data-tv-focus="true"
                  onClick={() =>
                    navigate({
                      page: 'watch',
                      contentType,
                      id: item.id,
                      episodeId: contentType !== 'movie' ? watchTargetEpisode?.id : undefined,
                    })
                  }
                  className="inline-flex items-center gap-2 px-7 py-3 rounded-lg bg-[#E50914] hover:bg-[#B20710] text-white text-sm font-bold transition-colors whitespace-nowrap shrink-0 shadow-[0_8px_24px_rgba(229,9,20,0.4)]"
                >
                  {isCompletedProgress ? <RotateCcw className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current" />}
                  <span>{primaryWatchLabel}</span>
                </button>
              ) : hasExternalWatch ? (
                <button
                  type="button"
                  data-tv-focus="true"
                  onClick={() =>
                    navigate({
                      page: 'watch',
                      contentType,
                      id: item.id,
                      episodeId: contentType !== 'movie' ? watchTargetEpisode?.id : undefined,
                    })
                  }
                  className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-[#E50914] hover:bg-[#B20710] text-white text-sm font-bold transition-colors whitespace-nowrap shrink-0 shadow-[0_8px_24px_rgba(229,9,20,0.4)]"
                >
                  <ExternalLink className="w-4 h-4" />
                  <span>{t(lang, 'watchOnOfficialSource')}</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-tv-focus="true"
                  onClick={() => {
                    setIsTrailerPlaying(true);
                    scrollToTrailers();
                  }}
                  className="inline-flex items-center gap-2 px-7 py-3 rounded-lg bg-[#E50914] hover:bg-[#B20710] text-white text-sm font-bold transition-colors whitespace-nowrap shrink-0 shadow-[0_8px_24px_rgba(229,9,20,0.4)]"
                >
                  <Film className="w-4 h-4" />
                  <span>{t(lang, 'watchTrailer')}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() =>
                  void toggleFavorite({
                    contentId: item.id,
                    contentType,
                    titleAr: item.titleAr,
                    titleEn: item.titleEn,
                    posterPath: item.posterPath,
                    backdropPath: item.backdropPath,
                    releaseYear: item.releaseYear,
                    voteAverage: item.voteAverage,
                  })
                }
                className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-white/15 hover:bg-white/25 backdrop-blur-md text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                {favorited ? <Check className="w-4 h-4 text-[#D4AF37]" /> : <Plus className="w-4 h-4" />}
                <span>{favorited ? t(lang, 'inMyList') : t(lang, 'addToMyList')}</span>
              </button>

              {(hasFullPlayableFilm || hasExternalWatch) && (
                <button
                  type="button"
                  onClick={scrollToTrailers}
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-white/10 hover:bg-white/20 backdrop-blur-md text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
                >
                  <Film className="w-4 h-4 text-[#D4AF37]" />
                  <span>{t(lang, 'watchTrailer')}</span>
                </button>
              )}

              {isAdmin && (
                <button
                  type="button"
                  onClick={() =>
                    openAdminEditor({
                      kind: contentType,
                      id: item.id,
                      tmdbId: 'tmdbId' in item ? item.tmdbId : undefined,
                      anilistId: 'anilistId' in item ? item.anilistId : undefined,
                      titleAr: item.titleAr,
                      titleEn: item.titleEn,
                      posterPath: item.posterPath,
                      backdropPath: item.backdropPath,
                      releaseYear: item.releaseYear,
                      voteAverage: item.voteAverage,
                      status: item.status,
                      work: item,
                    })
                  }
                  className="inline-flex items-center gap-2 px-4 py-3 rounded-lg bg-[#D4AF37]/20 hover:bg-[#D4AF37]/35 border border-[#D4AF37]/50 backdrop-blur-md text-[#D4AF37] text-sm font-bold transition-colors whitespace-nowrap shrink-0"
                >
                  <Edit3 className="w-4 h-4" />
                  <span>{lang === 'ar' ? 'تعديل مباشر' : 'Edit Content'}</span>
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Embedded Promotional Trailers Section (Strictly separated from full playback sources) */}
      <section id="official-trailers-section" className="max-w-[1440px] mx-auto px-4 sm:px-8 py-8">
        <div className="bg-[#121212] rounded-2xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
            <div className="space-y-1">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Film className="w-5 h-5 text-[#E50914]" />
                <span>{t(lang, 'officialTrailersSection')}</span>
              </h2>
              <p className="text-xs text-neutral-400">{t(lang, 'trailerNotice')}</p>
            </div>
            {videos.length > 0 && activeTrailerVideo && (
              <span className="text-xs text-[#D4AF37] font-semibold tabular-nums">
                {getLocalizedVideoType(activeTrailerVideo.type, lang)} · {activeTrailerVideo.language.toUpperCase()}
                {activeTrailerVideo.official ? ` · ${t(lang, 'officialLabel')}` : ''}
              </span>
            )}
          </div>

          {videosLoading ? (
            <div className="aspect-video max-h-[460px] w-full rounded-xl cinemax-shimmer flex flex-col items-center justify-center gap-3 text-neutral-300">
              <Loader2 className="w-8 h-8 animate-spin text-[#E50914]" />
              <p className="text-sm">{t(lang, 'loadingTrailers')}</p>
            </div>
          ) : videosError ? (
            <div className="rounded-xl bg-[#080808] p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold text-white">{t(lang, 'trailerLoadError')}</p>
                  <p className="text-xs text-neutral-400">{videosError}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setTrailerReloadTick((n) => n + 1)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold shrink-0"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{t(lang, 'retry')}</span>
              </button>
            </div>
          ) : activeTrailerVideo ? (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2 space-y-2.5">
                <div className="relative w-full aspect-video bg-black rounded-xl overflow-hidden shadow-2xl">
                  {isTrailerPlaying ? (
                    <iframe
                      key={activeTrailerVideo.key}
                      src={`${activeTrailerVideo.embedUrl}${activeTrailerVideo.embedUrl.includes('?') ? '&' : '?'}autoplay=1`}
                      title={activeTrailerVideo.name}
                      referrerPolicy="strict-origin-when-cross-origin"
                      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
                      className="w-full h-full border-0"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => setIsTrailerPlaying(true)}
                      aria-label={t(lang, 'playTrailer')}
                      className="group relative w-full h-full block text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
                    >
                      {activeThumbnailSrc ? (
                        <img
                          src={activeThumbnailSrc}
                          alt={activeTrailerVideo.name}
                          referrerPolicy="no-referrer"
                          onError={() => {
                            if (thumbStage === 'maxres') setThumbStage('hq');
                            else if (thumbStage === 'hq') setThumbStage('backdrop');
                          }}
                          className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-105"
                        />
                      ) : null}
                      <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/35 to-black/30" />

                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-4">
                        <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-full bg-[#E50914] group-hover:bg-[#f0131e] text-white flex items-center justify-center shadow-[0_0_35px_rgba(229,9,20,0.55)] ring-4 ring-white/15 transition-all duration-200 group-hover:scale-105">
                          <Play className="w-7 h-7 sm:w-8 sm:h-8 fill-current ms-1" />
                        </div>
                        <span className="px-4 py-1.5 rounded-lg bg-black/75 text-xs sm:text-sm font-bold text-white backdrop-blur-sm">
                          {t(lang, 'playTrailer')}
                        </span>
                      </div>

                      <div className="absolute inset-x-0 bottom-0 p-4 sm:p-5 flex flex-wrap items-end justify-between gap-2">
                        <div className="min-w-0">
                          <p className="text-sm sm:text-base font-bold text-white truncate">
                            {activeTrailerVideo.name}
                          </p>
                          <p className="text-xs text-neutral-300 mt-0.5">{t(lang, 'trailerMutedHint')}</p>
                        </div>
                        <span className="text-xs font-semibold text-[#D4AF37] tabular-nums shrink-0">
                          {getLocalizedVideoType(activeTrailerVideo.type, lang)} · {activeTrailerVideo.language.toUpperCase()}
                        </span>
                      </div>
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-white">{activeTrailerVideo.name}</p>
                  <div className="flex items-center gap-3">
                    <a
                      href={`https://www.youtube.com/watch?v=${encodeURIComponent(activeTrailerVideo.key)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 text-xs text-neutral-300 hover:text-[#D4AF37] transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>{t(lang, 'openOnYoutube')}</span>
                    </a>
                    <span className="text-xs text-neutral-400 tabular-nums">
                      {videos.length} {lang === 'ar' ? 'فيديو متاح' : 'videos available'}
                    </span>
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-xs font-bold text-neutral-400 uppercase tracking-wider">
                  {t(lang, 'morePromoVideos')} ({videos.length})
                </h3>
                <div className="space-y-2 max-h-[400px] overflow-y-auto pe-1">
                  {videos.map((vid) => {
                    const isActive = vid.key === activeTrailerVideo.key;
                    return (
                      <button
                        key={vid.key}
                        type="button"
                        onClick={() => {
                          setSelectedVideoKey(vid.key);
                          setIsTrailerPlaying(true);
                        }}
                        className={`w-full text-start p-2.5 rounded-xl transition-colors flex items-center gap-3 ${
                          isActive
                            ? 'bg-[#E50914]/20 ring-1 ring-[#E50914] text-white'
                            : 'bg-[#080808] text-neutral-300 hover:bg-white/5'
                        }`}
                      >
                        <div className="relative w-24 aspect-video rounded-lg overflow-hidden bg-neutral-900 shrink-0">
                          <img
                            src={getYoutubeThumbUrl(vid.key, 'hqdefault')}
                            alt={vid.name}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute inset-0 bg-black/35 flex items-center justify-center">
                            <Play
                              className={`w-4 h-4 ${
                                isActive ? 'text-[#E50914] fill-current' : 'text-white fill-current'
                              }`}
                            />
                          </div>
                        </div>
                        <div className="min-w-0 flex-1 space-y-1">
                          <p className="text-xs font-bold line-clamp-2">{vid.name}</p>
                          <p className="text-[11px] text-neutral-400 tabular-nums">
                            {getLocalizedVideoType(vid.type, lang)} · {vid.language.toUpperCase()}
                            {vid.official ? ` · ${t(lang, 'officialLabel')}` : ''}
                          </p>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-xl bg-[#080808] p-8 text-center space-y-2">
              <Film className="w-8 h-8 text-neutral-500 mx-auto" />
              <p className="text-sm font-semibold text-neutral-200">{t(lang, 'noTrailerAvailable')}</p>
            </div>
          )}
        </div>
      </section>

      {/* Directors, Writers & Creators Photo Cards Section */}
      {(() => {
        const storedCrew: CastMember[] = Array.isArray(item.crewProfiles) ? item.crewProfiles : [];
        const fallbackCrew: CastMember[] = [];
        if (storedCrew.length > 0) {
          fallbackCrew.push(...storedCrew);
        } else {
          const dirStr =
            contentType === 'movie'
              ? (item as Movie).director
              : contentType === 'series'
                ? (item as Series).creator
                : '';
          for (const n of String(dirStr || '').split(/[,،/]/).map((s) => s.trim()).filter(Boolean)) {
            fallbackCrew.push({
              id: encodeURIComponent(n),
              name: n,
              character: contentType === 'series' ? (lang === 'ar' ? 'المبتكر / المخرج' : 'Creator') : (lang === 'ar' ? 'المخرج' : 'Director'),
              department: 'Directing',
              order: fallbackCrew.length,
            });
          }
          for (const n of String((item as Movie | Series).writer || '').split(/[,،/]/).map((s) => s.trim()).filter(Boolean)) {
            fallbackCrew.push({
              id: `writer_${encodeURIComponent(n)}`,
              name: n,
              character: lang === 'ar' ? 'المؤلف / الكاتب' : 'Writer',
              department: 'Writing',
              order: fallbackCrew.length,
            });
          }
        }
        if (fallbackCrew.length === 0) return null;

        return (
          <section className="max-w-[1440px] mx-auto px-4 sm:px-8 py-4 space-y-4">
            <h2 className="text-xl font-bold text-white flex items-center gap-2">
              <Film className="w-5 h-5 text-[#E50914]" />
              <span>{lang === 'ar' ? 'المخرجون والمؤلفون' : 'Directors & Writers'}</span>
              <span className="text-xs font-normal text-neutral-400 tabular-nums">({fallbackCrew.length})</span>
            </h2>

            <div className="flex overflow-x-auto snap-x snap-mandatory gap-3 pb-2 no-scrollbar sm:grid sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 sm:overflow-visible">
              {fallbackCrew.slice(0, 12).map((crewMember, idx) => {
                const lookupKey = crewMember.tmdbPersonId
                  ? `pid:${crewMember.tmdbPersonId}`
                  : `name:${(crewMember.name || crewMember.nameAr || '').trim().toLowerCase()}`;
                const resolved = resolvedPortraits[lookupKey];
                const finalPhoto = crewMember.profilePath || resolved?.profilePath || '';
                const crewName =
                  lang === 'ar'
                    ? crewMember.nameAr || resolved?.nameAr || crewMember.name
                    : crewMember.name || crewMember.nameAr || '';
                const targetCrewId = String(
                  crewMember.tmdbPersonId || resolved?.tmdbPersonId || crewMember.id || encodeURIComponent(crewMember.name)
                );
                const roleDisplay =
                  crewMember.character === 'Director' && lang === 'ar'
                    ? 'إخراج'
                    : crewMember.character === 'Writer' && lang === 'ar'
                      ? 'تأليف وسيناريو'
                      : crewMember.character === 'Screenplay' && lang === 'ar'
                        ? 'سيناريو'
                        : crewMember.character === 'Creator' && lang === 'ar'
                          ? 'مبتكر العمل'
                          : crewMember.character || (lang === 'ar' ? 'صانع العمل' : 'Crew');

                return (
                  <button
                    key={`crew_${targetCrewId}_${idx}`}
                    type="button"
                    onClick={() => navigate({ page: 'actor', id: targetCrewId, name: crewMember.name })}
                    className="group flex-shrink-0 w-[135px] sm:w-auto snap-start text-start bg-[#121212] hover:bg-[#191919] border border-white/10 hover:border-[#D4AF37]/60 rounded-xl overflow-hidden transition-all"
                  >
                    <div className="aspect-[3/4] w-full bg-[#0b0b0b] overflow-hidden relative">
                      {finalPhoto ? (
                        <SmartImage
                          src={upgradeTmdbImageSize(finalPhoto, 'w342')}
                          widths={['w185', 'w342']}
                          sizes="(max-width: 640px) 135px, 180px"
                          alt={crewName}
                          objectPosition="center top"
                          className="w-full h-full transition-transform duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#1d1510] to-[#0c0c0c] text-neutral-400">
                          <User className="w-8 h-8 text-[#D4AF37]/70 mb-1" />
                          <span className="text-xs font-bold text-white/60">
                            {crewName.slice(0, 2).toUpperCase()}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="p-2.5 space-y-0.5">
                      <p className="text-xs font-bold text-white truncate group-hover:text-[#D4AF37] transition-colors">
                        {crewName}
                      </p>
                      <p className="text-[11px] text-[#D4AF37]/90 truncate">{roleDisplay}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })()}

      {/* Main Cast Cards Section (Clickable -> #/actor/:id) */}
      {(() => {
        const storedProfiles: CastMember[] = Array.isArray(item.castProfiles) ? item.castProfiles : [];
        const fallbackCast: CastMember[] =
          storedProfiles.length > 0
            ? storedProfiles
            : ((item as Movie | Series).cast || []).map((name, idx) => ({
                id: encodeURIComponent(name),
                name,
                order: idx,
              }));
        if (fallbackCast.length === 0) return null;
        const displayedCast = showAllCast ? fallbackCast : fallbackCast.slice(0, 12);
        return (
          <section className="max-w-[1440px] mx-auto px-4 sm:px-8 py-4 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-bold text-white flex items-center gap-2">
                <Users className="w-5 h-5 text-[#D4AF37]" />
                <span>{lang === 'ar' ? 'طاقم التمثيل الرئيسي' : 'Main Cast'}</span>
                <span className="text-xs font-normal text-neutral-400 tabular-nums">({fallbackCast.length})</span>
              </h2>
              {fallbackCast.length > 12 && (
                <button
                  type="button"
                  onClick={() => setShowAllCast((v) => !v)}
                  className="text-xs font-semibold text-[#D4AF37] hover:text-white transition-colors"
                >
                  {showAllCast
                    ? lang === 'ar'
                      ? 'عرض أقل'
                      : 'Show Less'
                    : lang === 'ar'
                      ? `إظهار الكل (${fallbackCast.length})`
                      : `Show All (${fallbackCast.length})`}
                </button>
              )}
            </div>

            <div className="flex overflow-x-auto snap-x snap-mandatory gap-3 pb-2 no-scrollbar sm:grid sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 sm:overflow-visible">
              {displayedCast.map((actor, idx) => {
                const lookupKey = actor.tmdbPersonId
                  ? `pid:${actor.tmdbPersonId}`
                  : `name:${(actor.name || actor.nameAr || '').trim().toLowerCase()}`;
                const resolved = resolvedPortraits[lookupKey];
                const finalPhoto = actor.profilePath || resolved?.profilePath || '';
                const actorName =
                  lang === 'ar'
                    ? actor.nameAr || resolved?.nameAr || actor.name
                    : actor.name || actor.nameAr || '';
                const targetActorId = String(
                  actor.tmdbPersonId || resolved?.tmdbPersonId || actor.id || encodeURIComponent(actor.name)
                );
                return (
                  <button
                    key={`${targetActorId}_${idx}`}
                    type="button"
                    onClick={() => navigate({ page: 'actor', id: targetActorId, name: actor.name })}
                    className="group flex-shrink-0 w-[135px] sm:w-auto snap-start text-start bg-[#121212] hover:bg-[#191919] border border-white/10 hover:border-[#E50914]/50 rounded-xl overflow-hidden transition-all"
                  >
                    <div className="aspect-[3/4] w-full bg-[#0b0b0b] overflow-hidden relative">
                      {finalPhoto ? (
                        <SmartImage
                          src={upgradeTmdbImageSize(finalPhoto, 'w342')}
                          widths={['w185', 'w342']}
                          sizes="(max-width: 640px) 135px, 180px"
                          alt={actorName}
                          objectPosition="center top"
                          className="w-full h-full transition-transform duration-300 group-hover:scale-105"
                        />
                      ) : (
                        <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#1d1113] to-[#0c0c0c] text-neutral-400">
                          <User className="w-8 h-8 text-neutral-500 mb-1" />
                          <span className="text-xs font-bold text-white/60">
                            {actorName.slice(0, 2).toUpperCase()}
                          </span>
                        </div>
                      )}
                    </div>
                    <div className="p-2.5 space-y-0.5">
                      <p className="text-xs font-bold text-white truncate group-hover:text-[#E50914] transition-colors">
                        {actorName}
                      </p>
                      {actor.character && (
                        <p className="text-[11px] text-neutral-400 truncate">{actor.character}</p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })()}

      {/* Seasons & Ordered Episodes Section (Series & Anime with seasons/episodes) */}
      {contentType !== 'movie' && seasons.length > 0 && (
        <section className="max-w-[1440px] mx-auto px-4 sm:px-8 py-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
            <h2 className="text-xl font-bold text-white">{t(lang, 'episodes')}</h2>
            <select
              value={selectedSeason}
              onChange={(e) => setSelectedSeason(Number(e.target.value))}
              className="bg-[#121212] rounded-lg px-4 py-2 text-sm text-white focus:outline-none focus:ring-1 focus:ring-white/25"
            >
              {seasons.map((s) => (
                <option key={s.id} value={s.seasonNumber}>
                  {lang === 'ar' ? s.nameAr : s.nameEn} ({s.episodeCount})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {seasonEpisodes.map((ep) => {
              const epPlayable = ep.status === 'Available';
              const epExternal = ep.status === 'External';
              const epWatched = currentProgress?.episodeId === ep.id && isCompletedProgress;
              const epPct =
                currentProgress?.episodeId === ep.id ? currentProgress.progressPercent : 0;

              return (
                <div
                  key={ep.id}
                  className="bg-[#121212] rounded-xl overflow-hidden flex flex-col cinema-card-shadow"
                >
                  <div className="relative aspect-video bg-neutral-900">
                    <SmartImage
                      src={ep.stillPath || backdropHeroUrl}
                      fallbackSrc={backdropHeroUrl}
                      widths={['w342', 'w500', 'w780']}
                      sizes="(max-width: 640px) 100vw, 320px"
                      alt={lang === 'ar' ? ep.nameAr : ep.nameEn}
                      className="w-full h-full"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-transparent" />
                    <span className="absolute bottom-2 start-2 text-xs font-bold text-white tabular-nums">
                      {t(lang, 'episode')} {ep.episodeNumber}
                    </span>
                    {ep.runtime ? (
                      <span className="absolute bottom-2 end-2 text-[11px] text-neutral-300 tabular-nums">
                        {ep.runtime} {t(lang, 'minutes')}
                      </span>
                    ) : null}
                    {epWatched && (
                      <span className="absolute top-2 end-2 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-600/90 text-white text-[10px] font-bold">
                        <CheckCircle2 className="w-3 h-3" />
                        {t(lang, 'completedBadge')}
                      </span>
                    )}
                    {epPct > 0 && !epWatched && (
                      <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
                        <div className="h-full bg-[#E50914]" style={{ width: `${Math.min(100, epPct)}%` }} />
                      </div>
                    )}
                  </div>
                  <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-bold text-white line-clamp-1">
                        {lang === 'ar' ? ep.nameAr : ep.nameEn}
                      </h3>
                      <p className="text-xs text-neutral-400 line-clamp-2 mt-1">
                        {lang === 'ar' ? ep.overviewAr || ep.overviewEn : ep.overviewEn || ep.overviewAr}
                      </p>
                    </div>
                    {epPlayable ? (
                      <button
                        type="button"
                        onClick={() => navigate({ page: 'watch', contentType, id: item.id, episodeId: ep.id })}
                        className="w-full py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        <span>{epWatched ? t(lang, 'rewatch') : t(lang, 'watchNow')}</span>
                      </button>
                    ) : epExternal ? (
                      <button
                        type="button"
                        onClick={() => navigate({ page: 'watch', contentType, id: item.id, episodeId: ep.id })}
                        className="w-full py-2 rounded-lg bg-[#D4AF37]/15 hover:bg-[#D4AF37]/25 text-[#D4AF37] text-xs font-bold flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{t(lang, 'watchOnOfficialSource')}</span>
                      </button>
                    ) : null}
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() =>
                          openAdminEditor({
                            kind: contentType,
                            id: item.id,
                            tmdbId: 'tmdbId' in item ? item.tmdbId : undefined,
                            anilistId: 'anilistId' in item ? item.anilistId : undefined,
                            titleAr: item.titleAr,
                            titleEn: item.titleEn,
                            work: item,
                          })
                        }
                        className="w-full py-1.5 rounded-lg bg-white/5 hover:bg-white/15 text-[#D4AF37] text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Edit3 className="w-3 h-3" />
                        <span>{lang === 'ar' ? 'تعديل المسلسل / الحلقات' : 'Edit Series / Episodes'}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
      {contentType === 'anime' && seasons.length === 0 && (
        <section className="max-w-[1440px] mx-auto px-4 sm:px-8 py-3">
          <div className="bg-[#121212] border border-white/10 rounded-2xl px-6 py-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-white">{t(lang, 'episodes')}</h2>
              <p className="text-xs text-neutral-400 mt-1">
                {lang === 'ar'
                  ? `عدد الحلقات المعلنة: ${(item as AnimeItem).episodesCount || 12} — الحلقات ومصادر التشغيل تُدار من لوحة الإدارة.`
                  : `${(item as AnimeItem).episodesCount || 12} total episodes — episodes and playback servers are managed from Admin Console.`}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* Active Playback Sources Section */}
      {sources.length > 0 && (
        <section className="max-w-[1440px] mx-auto px-4 sm:px-8 py-4">
          <div className="bg-[#121212] rounded-2xl p-6 space-y-4">
            <h2 className="text-lg font-bold text-white">{t(lang, 'availableSources')}</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {sources.map((src) => {
                const isDirectOrEmbed =
                  src.allowEmbed &&
                  (src.verificationStatus === 'valid' ||
                    src.verificationStatus === 'unverified' ||
                    ((src.sourceType === 'direct' || src.sourceType === 'embed') &&
                      Boolean(src.playbackUrl || src.embedUrl || src.sourceUrl)));
                const targetExternal = src.externalUrl || src.sourceUrl;
                return (
                  <div
                    key={src.id}
                    className="bg-[#080808] rounded-xl p-4 flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-white truncate">
                        {src.providerName}
                        {src.isDefault ? ` · ${t(lang, 'defaultSource')}` : ''}
                      </p>
                      <p className="text-xs text-neutral-400 tabular-nums truncate">
                        {(src.sourceType || src.streamType).toUpperCase()} · {src.quality || 'HD'} ·{' '}
                        {(src.language || 'EN').toUpperCase()}
                        {src.subtitle ? ` · ${src.subtitle.startsWith('http') ? 'SUB' : src.subtitle}` : ''}
                      </p>
                    </div>
                    {isDirectOrEmbed ? (
                      <button
                        type="button"
                        onClick={() =>
                          navigate({
                            page: 'watch',
                            contentType,
                            id: item.id,
                            episodeId: contentType !== 'movie' ? watchTargetEpisode?.id : undefined,
                          })
                        }
                        className="px-3.5 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold shrink-0"
                      >
                        {t(lang, 'watchNow')}
                      </button>
                    ) : targetExternal ? (
                      <a
                        href={targetExternal}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-[#D4AF37] text-xs font-bold shrink-0 inline-flex items-center gap-1"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{t(lang, 'watchOnOfficialSource')}</span>
                      </a>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      <AdSenseSlot placement="details" />

      {/* Similar Works */}
      {contentType === 'anime' ? (
        <>
          {similarAnime.length > 0 && (
            <MediaRow title={t(lang, 'similarWorks')}>
              {similarAnime.map((sim) => (
                <MediaCard
                  key={sim.id}
                  id={sim.id}
                  contentType="anime"
                  titleAr={sim.titleAr}
                  titleEn={sim.titleEn}
                  backdropPath={sim.backdropPath}
                  posterPath={sim.posterPath}
                  releaseYear={sim.releaseYear}
                  voteAverage={sim.voteAverage}
                  status={sim.status}
                />
              ))}
            </MediaRow>
          )}
        </>
      ) : contentType === 'movie' ? (
        <>
          {similarMovies.length > 0 && (
            <MediaRow title={t(lang, 'similarMovies')}>
              {similarMovies.map((sim) => (
                <MediaCard
                  key={sim.id}
                  id={sim.id}
                  contentType="movie"
                  titleAr={sim.titleAr}
                  titleEn={sim.titleEn}
                  backdropPath={sim.backdropPath}
                  posterPath={sim.posterPath}
                  releaseYear={sim.releaseYear}
                  voteAverage={sim.voteAverage}
                  status={sim.status}
                />
              ))}
            </MediaRow>
          )}
          {similarSeries.length > 0 && (
            <MediaRow title={t(lang, 'similarSeries')}>
              {similarSeries.map((sim) => (
                <MediaCard
                  key={sim.id}
                  id={sim.id}
                  contentType="series"
                  titleAr={sim.titleAr}
                  titleEn={sim.titleEn}
                  backdropPath={sim.backdropPath}
                  posterPath={sim.posterPath}
                  releaseYear={sim.releaseYear}
                  voteAverage={sim.voteAverage}
                  status={sim.status}
                />
              ))}
            </MediaRow>
          )}
        </>
      ) : (
        <>
          {similarSeries.length > 0 && (
            <MediaRow title={t(lang, 'similarSeries')}>
              {similarSeries.map((sim) => (
                <MediaCard
                  key={sim.id}
                  id={sim.id}
                  contentType="series"
                  titleAr={sim.titleAr}
                  titleEn={sim.titleEn}
                  backdropPath={sim.backdropPath}
                  posterPath={sim.posterPath}
                  releaseYear={sim.releaseYear}
                  voteAverage={sim.voteAverage}
                  status={sim.status}
                />
              ))}
            </MediaRow>
          )}
          {similarMovies.length > 0 && (
            <MediaRow title={t(lang, 'similarMovies')}>
              {similarMovies.map((sim) => (
                <MediaCard
                  key={sim.id}
                  id={sim.id}
                  contentType="movie"
                  titleAr={sim.titleAr}
                  titleEn={sim.titleEn}
                  backdropPath={sim.backdropPath}
                  posterPath={sim.posterPath}
                  releaseYear={sim.releaseYear}
                  voteAverage={sim.voteAverage}
                  status={sim.status}
                />
              ))}
            </MediaRow>
          )}
        </>
      )}
    </main>
  );
};
