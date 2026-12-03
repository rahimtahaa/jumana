import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Edit3,
  Flag,
  Loader2,
  Maximize,
  Minimize,
  RefreshCw,
  Server,
  SkipBack,
  SkipForward,
  Star,
  Subtitles,
  X,
} from 'lucide-react';
import { MediaCard } from '../components/MediaCard';
import { MediaRow } from '../components/MediaRow';
import { SmartImage, upgradeTmdbImageSize } from '../components/SmartImage';
import {
  UniversalPlayer,
  type UniversalPlayerDiagnostics,
  type UniversalPlayerErrorCode,
} from '../components/UniversalPlayer';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';
import { detectSourceMediaKind } from '../lib/sourceSanitizer';
import {
  fetchEpisodesBySeries,
  fetchSeasonsBySeries,
  fetchVideoSourcesForContent,
  incrementContentViewCount,
  saveWatchProgress,
  submitServerReport,
} from '../services/firestoreService';
import type {
  AnimeItem,
  Episode,
  Movie,
  Season,
  Series,
  VideoSource,
} from '../types/streaming';

interface WatchPageProps {
  contentType: 'movie' | 'series' | 'anime';
  id: string;
  episodeId?: string;
}

type ServerRuntimeStatus = 'verified' | 'failed' | 'loading' | 'unverified';

function isOpaqueEmbedSource(src: VideoSource): boolean {
  return detectSourceMediaKind(src) === 'embed';
}

function getWorkingServerStorageKey(contentId: string): string {
  return `cinemax_pref_src_${contentId}`;
}

function readPreferredServerId(contentId: string): string {
  try {
    return localStorage.getItem(getWorkingServerStorageKey(contentId)) || '';
  } catch {
    return '';
  }
}

function writePreferredServerId(contentId: string, sourceId: string): void {
  try {
    if (contentId && sourceId) {
      localStorage.setItem(getWorkingServerStorageKey(contentId), sourceId);
    }
  } catch {
    // ignore storage quota errors
  }
}

function pickInitialSourceId(list: VideoSource[], contentId: string): string {
  if (list.length === 0) return '';
  const savedId = readPreferredServerId(contentId);
  if (savedId) {
    const matchedSaved = list.find((s) => s.id === savedId && s.verificationStatus !== 'broken');
    if (matchedSaved) return matchedSaved.id;
  }
  const runnable = list.find((s) => detectSourceMediaKind(s) !== 'external');
  return runnable?.id || list[0]?.id || '';
}

export const WatchPage: React.FC<WatchPageProps> = ({ contentType, id, episodeId }) => {
  const { lang, isAdmin, openAdminEditor, movies, series, animeList, user, openAuthModal, watchProgress, watchHistory, settings, navigate } = useApp();

  // Strict canonical Firestore resolution (prevents slug vs ID mismatch)
  const firestoreItem: Movie | Series | AnimeItem | undefined = useMemo(() => {
    if (contentType === 'movie') {
      return (
        movies.find((m) => m.id === id) ||
        (() => {
          const m = id.match(/^tmdb_movie_(\d+)$/);
          return m ? movies.find((x) => Number(x.tmdbId) === Number(m[1])) : undefined;
        })()
      );
    }
    if (contentType === 'series') {
      return (
        series.find((s) => s.id === id) ||
        (() => {
          const m = id.match(/^tmdb_series_(\d+)$/);
          return m ? series.find((x) => Number(x.tmdbId) === Number(m[1])) : undefined;
        })()
      );
    }
    return (
      animeList.find((a) => a.id === id) ||
      (() => {
        const m = id.match(/^anilist_(\d+)$/);
        return m ? animeList.find((x) => Number(x.anilistId) === Number(m[1])) : undefined;
      })()
    );
  }, [contentType, id, movies, series, animeList]);

  const resolvedId = firestoreItem?.id || id;

  const [liveItem, setLiveItem] = useState<Movie | Series | AnimeItem | null>(null);
  const item = firestoreItem || liveItem || undefined;

  const [seasons, setSeasons] = useState<Season[]>([]);
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [activeEpisodeId, setActiveEpisodeId] = useState<string | undefined>(episodeId);
  const [sources, setSources] = useState<VideoSource[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string>('');
  const [loadingSources, setLoadingSources] = useState(true);
  const [serverStates, setServerStates] = useState<Record<string, ServerRuntimeStatus>>({});
  const [autoSwitchNotice, setAutoSwitchNotice] = useState<string | null>(null);

  const playerWrapperRef = useRef<HTMLDivElement>(null);
  const watchProgressRef = useRef(watchProgress);
  watchProgressRef.current = watchProgress;
  const watchHistoryRef = useRef(watchHistory);
  watchHistoryRef.current = watchHistory;
  const failedSourceIdsRef = useRef<Set<string>>(new Set());
  const preservedPositionRef = useRef<number>(0);
  const lastPlaybackSnapshotRef = useRef<{ currentTime: number; duration: number }>({
    currentTime: 0,
    duration: 0,
  });

  const [isPlaying, setIsPlaying] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showNextPrompt, setShowNextPrompt] = useState(false);
  const [autoplayNext, setAutoplayNext] = useState(true);
  const [nextCountdown, setNextCountdown] = useState(5);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState('broken');
  const [reportNote, setReportNote] = useState('');
  const [reportSubmitting, setReportSubmitting] = useState(false);
  const [reportFeedback, setReportFeedback] = useState<string | null>(null);
  const viewCountedRef = useRef<string>('');

  // Reset player state cleanly when target content or episode changes
  useEffect(() => {
    setIsPlaying(false);
    setAutoSwitchNotice(null);
    preservedPositionRef.current = 0;
    lastPlaybackSnapshotRef.current = { currentTime: 0, duration: 0 };
    setShowNextPrompt(false);
    setSources([]);
    setSelectedSourceId('');
    setServerStates({});
    setLoadingSources(true);
    setLiveItem(null);
    failedSourceIdsRef.current.clear();
  }, [contentType, resolvedId, episodeId]);

  // Live fallback if opened directly from discovery slug
  useEffect(() => {
    if (firestoreItem) return;
    let active = true;

    if (contentType === 'anime') {
      const m = id.match(/^anilist_(\d+)$/);
      const anilistId = m ? Number(m[1]) : 0;
      if (!anilistId) return;
      fetch(`/api/anilist/details/${anilistId}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data: { anime?: AnimeItem } | null) => {
          if (active && data?.anime) {
            setLiveItem({ ...data.anime, id, status: 'Unavailable', viewsCount: 0, isFeatured: false });
          }
        })
        .catch(() => {});
      return () => {
        active = false;
      };
    }

    const match = id.match(/^tmdb_(?:movie|series)_(\d+)$/);
    const tmdbId = match ? Number(match[1]) : 0;
    if (!tmdbId) return;

    (async () => {
      try {
        const apiType = contentType === 'movie' ? 'movie' : 'tv';
        const resp = await fetch(`/api/tmdb/details/${apiType}/${tmdbId}`);
        if (!resp.ok || !active) return;
        const det = await resp.json();
        if (!active) return;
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
          originRegion: det.originRegion,
          genres: det.genres || [],
          cast: det.cast || [],
          director: det.director || '',
          creator: det.creator || '',
          seasonsCount: det.seasonsCount || 0,
          episodesCount: det.episodesCount || 0,
          trailerKey: det.trailerKey || '',
          status: 'Unavailable',
          viewsCount: 0,
          isFeatured: false,
        } as Movie | Series);
      } catch {
        // non-blocking
      }
    })();

    return () => {
      active = false;
    };
  }, [contentType, id, firestoreItem]);

  useEffect(() => {
    const onFsChange = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  // Load seasons & active ordered episodes if series or anime
  useEffect(() => {
    let active = true;
    async function loadSeriesData() {
      if (contentType === 'movie') {
        setSeasons([]);
        setEpisodes([]);
        setActiveEpisodeId(undefined);
        return;
      }
      const [sList, epList] = await Promise.all([
        fetchSeasonsBySeries(resolvedId),
        fetchEpisodesBySeries(resolvedId),
      ]);
      if (!active) return;
      const activeEps = epList.filter((ep) => ep.isActive !== false);
      setSeasons(sList);
      setEpisodes(activeEps);
      if (!episodeId && activeEps.length > 0) {
        const preferred =
          activeEps.find((e) => e.status === 'Available' || e.status === 'External') || activeEps[0];
        setActiveEpisodeId(preferred.id);
      } else {
        setActiveEpisodeId(episodeId);
      }
    }
    void loadSeriesData();
    return () => {
      active = false;
    };
  }, [contentType, resolvedId, episodeId]);

  const activeEpisode = useMemo(() => {
    if (contentType === 'movie') return undefined;
    return episodes.find((e) => e.id === activeEpisodeId) || episodes[0];
  }, [contentType, episodes, activeEpisodeId]);

  const prevEpisode = useMemo(() => {
    if (!activeEpisode || episodes.length === 0) return undefined;
    const idx = episodes.findIndex((e) => e.id === activeEpisode.id);
    return idx > 0 ? episodes[idx - 1] : undefined;
  }, [activeEpisode, episodes]);

  const nextEpisode = useMemo(() => {
    if (!activeEpisode || episodes.length === 0) return undefined;
    const idx = episodes.findIndex((e) => e.id === activeEpisode.id);
    return idx >= 0 && idx + 1 < episodes.length ? episodes[idx + 1] : undefined;
  }, [activeEpisode, episodes]);

  // Load active usable sources strictly for THIS exact contentId (movie, episode, or direct anime)
  useEffect(() => {
    let active = true;
    async function loadSources() {
      if (contentType === 'movie') {
        setLoadingSources(true);
        const list = await fetchVideoSourcesForContent(resolvedId, {
          includeInactive: false,
          contentType: 'movie',
        });
        if (!active) return;
        const verifiedExact = list.filter((s) => s.contentId === resolvedId && s.isActive !== false);
        setSources(verifiedExact);
        setSelectedSourceId(pickInitialSourceId(verifiedExact, resolvedId));
        const initialStates: Record<string, ServerRuntimeStatus> = {};
        verifiedExact.forEach((s) => {
          initialStates[s.id] = isOpaqueEmbedSource(s)
            ? 'unverified'
            : s.verificationStatus === 'valid'
              ? 'verified'
              : s.verificationStatus === 'broken'
                ? 'failed'
                : 'unverified';
        });
        setServerStates(initialStates);
        setLoadingSources(false);
        return;
      }

      if (contentType === 'anime' && !activeEpisode?.id) {
        setLoadingSources(true);
        const directAnime = await fetchVideoSourcesForContent(resolvedId, {
          includeInactive: false,
          contentType: 'anime',
        });
        if (!active) return;
        const verifiedExact = directAnime.filter((s) => s.contentId === resolvedId && s.isActive !== false);
        setSources(verifiedExact);
        setSelectedSourceId(pickInitialSourceId(verifiedExact, resolvedId));
        const initialStates: Record<string, ServerRuntimeStatus> = {};
        verifiedExact.forEach((s) => {
          initialStates[s.id] = isOpaqueEmbedSource(s)
            ? 'unverified'
            : s.verificationStatus === 'valid'
              ? 'verified'
              : 'unverified';
        });
        setServerStates(initialStates);
        setLoadingSources(false);
        return;
      }

      const targetId = activeEpisode?.id;
      if (!targetId) {
        if (episodes.length === 0) setLoadingSources(false);
        return;
      }

      setLoadingSources(true);
      const list = await fetchVideoSourcesForContent(targetId, {
        includeInactive: false,
        contentType: 'episode',
      });
      if (!active) return;
      const verifiedExact = list.filter((s) => s.contentId === targetId && s.isActive !== false);
      setSources(verifiedExact);
      setSelectedSourceId(pickInitialSourceId(verifiedExact, targetId));
      const initialStates: Record<string, ServerRuntimeStatus> = {};
      verifiedExact.forEach((s) => {
        initialStates[s.id] = isOpaqueEmbedSource(s)
          ? 'unverified'
          : s.verificationStatus === 'valid'
            ? 'verified'
            : 'unverified';
      });
      setServerStates(initialStates);
      setLoadingSources(false);
    }
    void loadSources();
    return () => {
      active = false;
    };
  }, [contentType, resolvedId, activeEpisode?.id, episodes.length]);

  const activeSource = useMemo(() => {
    return sources.find((s) => s.id === selectedSourceId) || sources[0];
  }, [sources, selectedSourceId]);

  const activePlaybackTargetId = activeEpisode?.id || resolvedId;

  const persistProgressSnapshot = useCallback(
    (forceSec?: number, forceDuration?: number) => {
      const snap = lastPlaybackSnapshotRef.current;
      const dur = forceDuration !== undefined ? forceDuration : snap.duration;
      const sec = forceSec !== undefined ? forceSec : snap.currentTime;
      if (!user || !user.emailVerified || !item || !dur || !Number.isFinite(dur) || dur <= 0) {
        return;
      }
      void saveWatchProgress(user.uid, {
        contentId: item.id,
        contentType,
        seasonId: activeEpisode?.seasonId,
        seasonNumber: activeEpisode?.seasonNumber,
        episodeId: activeEpisode?.id,
        episodeNumber: activeEpisode?.episodeNumber,
        sourceId: activeSource?.id,
        titleAr: item.titleAr,
        titleEn: item.titleEn,
        posterPath: item.posterPath,
        backdropPath: item.backdropPath,
        progressSeconds: sec,
        durationSeconds: dur,
      });
    },
    [user, item, contentType, activeEpisode, activeSource?.id]
  );

  // Save current position right before user manually switches server
  const handleSelectServer = useCallback((nextServer: VideoSource) => {
    failedSourceIdsRef.current.delete(nextServer.id);
    if (lastPlaybackSnapshotRef.current.currentTime > 3) {
      preservedPositionRef.current = lastPlaybackSnapshotRef.current.currentTime;
    }
    setAutoSwitchNotice(null);
    if (nextServer.id === activeSource?.id) {
      setRetryTick((n) => n + 1);
      return;
    }
    setSelectedSourceId(nextServer.id);
  }, [activeSource?.id]);

  const handleFatalStreamFailure = useCallback(
    (_code: UniversalPlayerErrorCode, _errMessage: string) => {
      const curSource = activeSource;
      if (lastPlaybackSnapshotRef.current.currentTime > 3) {
        preservedPositionRef.current = lastPlaybackSnapshotRef.current.currentTime;
      }

      if (curSource) {
        failedSourceIdsRef.current.add(curSource.id);
        setServerStates((prev) => ({ ...prev, [curSource.id]: 'failed' }));
      }

      const untried = sources.filter(
        (s) => s.id !== curSource?.id && !failedSourceIdsRef.current.has(s.id)
      );
      const nextFallback =
        untried.find((s) => detectSourceMediaKind(s) !== 'external') || untried[0];

      if (nextFallback) {
        setAutoSwitchNotice(
          `${t(lang, 'autoFallbackSwitching')} (${nextFallback.providerName})`
        );
        setSelectedSourceId(nextFallback.id);
        return;
      }

      setAutoSwitchNotice(null);
      setIsPlaying(false);
    },
    [activeSource, sources, lang]
  );

  const handlePlayerDiagnostics = useCallback(
    (diag: UniversalPlayerDiagnostics) => {
      if (!activeSource) return;
      if (diag.status === 'ready') {
        setServerStates((prev) => ({ ...prev, [activeSource.id]: 'verified' }));
        writePreferredServerId(activePlaybackTargetId, activeSource.id);
      } else if (diag.status === 'external_unknown') {
        setServerStates((prev) => ({ ...prev, [activeSource.id]: 'unverified' }));
        writePreferredServerId(activePlaybackTargetId, activeSource.id);
      } else if (diag.status === 'connecting' || diag.status === 'loading' || diag.status === 'buffering') {
        setServerStates((prev) => ({ ...prev, [activeSource.id]: 'loading' }));
      } else if (diag.status === 'error') {
        setServerStates((prev) => ({ ...prev, [activeSource.id]: 'failed' }));
      }
    },
    [activeSource?.id, activePlaybackTargetId]
  );

  const handlePlayerProgress = useCallback(
    (ct: number, dur: number, eventKind?: 'tick' | 'pause' | 'ended') => {
      lastPlaybackSnapshotRef.current = { currentTime: ct, duration: dur };
      if (ct > 3) preservedPositionRef.current = ct;
      if (eventKind === 'pause') {
        persistProgressSnapshot(ct, dur);
      } else if (eventKind === 'ended') {
        persistProgressSnapshot(dur, dur);
        if (nextEpisode) setShowNextPrompt(true);
      }
    },
    [persistProgressSnapshot, nextEpisode]
  );

  const savedResumeSeconds = useMemo(() => {
    if (preservedPositionRef.current > 3) return preservedPositionRef.current;
    const prog = watchProgress.find(
      (p) => (p.contentId === resolvedId || p.contentId === id) && p.contentType === contentType
    );
    const hist = watchHistory.find(
      (h) => (h.contentId === resolvedId || h.contentId === id) && h.contentType === contentType
    );
    if (
      prog &&
      !prog.completed &&
      prog.progressSeconds > 5 &&
      (!activeEpisode || prog.episodeId === activeEpisode.id)
    ) {
      return prog.progressSeconds;
    }
    if (
      hist &&
      !hist.completed &&
      hist.progressSeconds > 5 &&
      (!activeEpisode || hist.episodeId === activeEpisode.id)
    ) {
      return hist.progressSeconds;
    }
    return 0;
  }, [watchProgress, watchHistory, resolvedId, id, contentType, activeEpisode?.id, activeSource?.id]);

  // Increment real view counter once per session per item
  useEffect(() => {
    if (!item || !activeSource) return;
    const key = `${contentType}_${item.id}`;
    if (viewCountedRef.current === key) return;
    viewCountedRef.current = key;
    if (user && user.emailVerified && firestoreItem) {
      void incrementContentViewCount(contentType, item.id, item.viewsCount || 0);
    }
  }, [item, activeSource, contentType, user, firestoreItem]);

  // Periodic watch progress saving (12s interval + visibility change + unmount flush)
  useEffect(() => {
    if (!user || !user.emailVerified || !item || !isPlaying) return;
    const interval = setInterval(() => {
      persistProgressSnapshot();
    }, 12000);
    return () => {
      clearInterval(interval);
    };
  }, [user, item, isPlaying, persistProgressSnapshot]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') {
        persistProgressSnapshot();
      }
    };
    const onUnload = () => persistProgressSnapshot();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('beforeunload', onUnload);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('beforeunload', onUnload);
      persistProgressSnapshot();
    };
  }, [persistProgressSnapshot]);

  // Next Episode Autoplay Countdown on end
  useEffect(() => {
    if (!showNextPrompt || !nextEpisode || !autoplayNext) return;
    setNextCountdown(5);
    const timer = setInterval(() => {
      setNextCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          navigate({ page: 'watch', contentType, id: item?.id || id, episodeId: nextEpisode.id });
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [showNextPrompt, nextEpisode?.id, autoplayNext, contentType, item?.id, id, navigate]);

  const toggleFullscreen = async () => {
    const el = playerWrapperRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignore fullscreen rejection in restricted iframes
    }
  };

  const similarItems = useMemo(() => {
    if (!item) return [];
    const targetGenres = new Set((item.genres || []).map((g) => g.toLowerCase()));
    if (contentType === 'movie') {
      const matched = movies.filter(
        (m) => m.id !== item.id && (m.genres || []).some((g) => targetGenres.has(g.toLowerCase()))
      );
      return (matched.length > 0 ? matched : movies.filter((m) => m.id !== item.id)).slice(0, 12);
    }
    if (contentType === 'anime') {
      const matched = animeList.filter(
        (a) => a.id !== item.id && (a.genres || []).some((g) => targetGenres.has(g.toLowerCase()))
      );
      return (matched.length > 0 ? matched : animeList.filter((a) => a.id !== item.id)).slice(0, 12);
    }
    const matched = series.filter(
      (s) => s.id !== item.id && (s.genres || []).some((g) => targetGenres.has(g.toLowerCase()))
    );
    return (matched.length > 0 ? matched : series.filter((s) => s.id !== item.id)).slice(0, 12);
  }, [item, contentType, movies, series, animeList]);

  if (!item) {
    return (
      <main className="min-h-screen bg-[#080808] pt-28 px-4 flex items-center justify-center">
        <button
          type="button"
          onClick={() => navigate({ page: 'home' })}
          className="px-6 py-3 rounded-lg bg-[#E50914] text-white text-sm font-bold"
        >
          {t(lang, 'navHome')}
        </button>
      </main>
    );
  }

  const title = lang === 'ar' ? item.titleAr || item.titleEn : item.titleEn || item.titleAr;
  const overview = lang === 'ar' ? item.overviewAr || item.overviewEn : item.overviewEn || item.overviewAr;
  const episodeOverview = activeEpisode
    ? lang === 'ar'
      ? activeEpisode.overviewAr || activeEpisode.overviewEn
      : activeEpisode.overviewEn || activeEpisode.overviewAr
    : '';
  const subtitleIsVttUrl = Boolean(activeSource?.subtitle && /^https?:\/\//i.test(activeSource.subtitle));

  const activeIndex = sources.findIndex((s) => s.id === activeSource?.id);
  const nextAvailableServer =
    sources.length > 1
      ? sources[(activeIndex + 1 + sources.length) % sources.length]
      : undefined;

  return (
    <main className="min-h-screen bg-[#050505] pt-20 pb-24">
      <div className="max-w-[1380px] mx-auto px-4 sm:px-8 space-y-5">
        {/* Top Player Header */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              data-tv-focus="true"
              onClick={() => navigate({ page: 'details', contentType, id: item.id })}
              className="p-2.5 rounded-xl bg-[#141414] hover:bg-[#1f1f1f] text-white transition-colors shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
              aria-label={t(lang, 'backToDetails')}
            >
              {lang === 'ar' ? <ArrowRight className="w-5 h-5" /> : <ArrowLeft className="w-5 h-5" />}
            </button>
            <div className="min-w-0">
              <h1 className="text-lg sm:text-2xl font-bold text-white truncate">{title}</h1>
              <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400 tabular-nums mt-0.5">
                {activeEpisode && (
                  <span className="text-neutral-200 font-medium">
                    {t(lang, 'season')} {activeEpisode.seasonNumber} · {t(lang, 'episode')}{' '}
                    {activeEpisode.episodeNumber} —{' '}
                    {lang === 'ar' ? activeEpisode.nameAr : activeEpisode.nameEn}
                  </span>
                )}
                {activeSource && (
                  <>
                    {activeEpisode && <span>·</span>}
                    <span className="text-white font-semibold">{activeSource.providerName}</span>
                    <span>·</span>
                    <span className="text-[#E50914] font-semibold">{activeSource.quality || 'HD'}</span>
                    <span>·</span>
                    <span>{(activeSource.language || 'en').toUpperCase()}</span>
                    {activeSource.subtitle && (
                      <>
                        <span>·</span>
                        <span className="inline-flex items-center gap-1 text-neutral-300">
                          <Subtitles className="w-3.5 h-3.5" />
                          {subtitleIsVttUrl ? 'VTT' : activeSource.subtitle}
                        </span>
                      </>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-tv-focus="true"
              onClick={() => void toggleFullscreen()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#141414] hover:bg-[#1f1f1f] text-xs text-neutral-200 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914]"
            >
              {isFullscreen ? <Minimize className="w-3.5 h-3.5" /> : <Maximize className="w-3.5 h-3.5" />}
              <span className="hidden sm:inline">{isFullscreen ? 'Exit' : 'Fullscreen'}</span>
            </button>
            {prevEpisode && (
              <button
                type="button"
                data-tv-focus="true"
                onClick={() => navigate({ page: 'watch', contentType, id: item.id, episodeId: prevEpisode.id })}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#141414] hover:bg-[#1f1f1f] border border-white/10 text-white text-xs font-semibold transition-colors"
              >
                <SkipBack className="w-3.5 h-3.5" />
                <span>{t(lang, 'previousEpisode')}</span>
              </button>
            )}
            {nextEpisode && (
              <button
                type="button"
                data-tv-focus="true"
                onClick={() => navigate({ page: 'watch', contentType, id: item.id, episodeId: nextEpisode.id })}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E50914] hover:bg-[#B20710] text-white text-xs font-bold transition-colors"
              >
                <span>{t(lang, 'nextEpisode')}</span>
                <SkipForward className="w-3.5 h-3.5" />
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
                    work: item,
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#D4AF37]/20 hover:bg-[#D4AF37]/35 border border-[#D4AF37]/50 text-[#D4AF37] text-xs font-bold transition-colors"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>{lang === 'ar' ? 'تعديل العمل / السيرفرات' : 'Edit Content'}</span>
              </button>
            )}
          </div>
        </div>

        {/* Full-Width 16:9 Unified Universal Cinema Player Viewport */}
        <div ref={playerWrapperRef} className="w-full">
          {loadingSources ? (
            <div className="relative w-full aspect-video bg-black rounded-2xl overflow-hidden shadow-2xl border border-white/10 flex flex-col items-center justify-center gap-3 text-sm text-neutral-300">
              <Loader2 className="w-8 h-8 animate-spin text-[#E50914]" />
              <span>{lang === 'ar' ? 'جارٍ تجهيز مصدر التشغيل...' : 'Loading playback source...'}</span>
            </div>
          ) : (
            <UniversalPlayer
              key={`${activePlaybackTargetId}:${activeSource?.id || 'none'}:${retryTick}`}
              contentId={activePlaybackTargetId}
              contentType={contentType}
              title={title}
              lang={lang}
              source={activeSource}
              customProfilesJson={settings?.iframeProfilesJson}
              resumeSeconds={savedResumeSeconds}
              retryTrigger={retryTick}
              autoSwitchNotice={autoSwitchNotice}
              onDismissNotice={() => setAutoSwitchNotice(null)}
              nextEpisodeLabel={
                nextEpisode
                  ? `${t(lang, 'episode')} ${nextEpisode.episodeNumber}: ${
                      lang === 'ar' ? nextEpisode.nameAr : nextEpisode.nameEn
                    }`
                  : undefined
              }
              autoplayNext={autoplayNext}
              nextCountdown={nextCountdown}
              showNextPrompt={showNextPrompt}
              onNextEpisode={
                nextEpisode
                  ? () => navigate({ page: 'watch', contentType, id: item.id, episodeId: nextEpisode.id })
                  : undefined
              }
              onToggleAutoplayNext={setAutoplayNext}
              onDismissNextPrompt={() => {
                setAutoplayNext(false);
                setShowNextPrompt(false);
              }}
              onProgress={handlePlayerProgress}
              onPlayStateChange={setIsPlaying}
              onPlaybackStateChange={handlePlayerDiagnostics}
              onFatalFailure={handleFatalStreamFailure}
              allServersForRetry={sources}
              onSelectServer={handleSelectServer}
              onServerSwitchFallback={
                nextAvailableServer ? () => handleSelectServer(nextAvailableServer) : undefined
              }
            />
          )}
        </div>

        {/* Watch Servers Horizontal Bar — Directly BELOW Video Player */}
        <section
          aria-label={t(lang, 'watchServersTitle')}
          className="bg-[#0D0D0D] border border-white/10 rounded-2xl px-4 py-4 sm:px-5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Server className="w-4 h-4 text-[#E50914] shrink-0" />
              <h2 className="text-sm sm:text-base font-bold text-white">
                {t(lang, 'watchServersTitle')}
              </h2>
              <span className="px-2 py-0.5 rounded-md bg-white/10 text-xs font-bold text-white tabular-nums">
                {sources.length}
              </span>
              <span className="hidden md:inline text-xs text-neutral-400 ms-2">
                {t(lang, 'serverFallbackHint')}
              </span>
            </div>

            {sources.length > 0 && activeSource && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-tv-focus="true"
                  onClick={() => {
                    failedSourceIdsRef.current.delete(activeSource.id);
                    setRetryTick((n) => n + 1);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#181818] hover:bg-[#222222] border border-white/10 text-xs text-neutral-200 hover:text-white transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-[#E50914]" />
                  <span>{t(lang, 'retry')}</span>
                </button>
                {nextAvailableServer && (
                  <button
                    type="button"
                    data-tv-focus="true"
                    onClick={() => handleSelectServer(nextAvailableServer)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#181818] hover:bg-[#222222] border border-white/10 text-xs text-neutral-200 hover:text-white transition-colors"
                  >
                    <SkipForward className="w-3.5 h-3.5 text-[#E50914]" />
                    <span>{t(lang, 'playerTryNextSource')}</span>
                  </button>
                )}
                <button
                  type="button"
                  data-tv-focus="true"
                  onClick={() => {
                    if (!user || !user.emailVerified) {
                      openAuthModal();
                      return;
                    }
                    setReportFeedback(null);
                    setReportOpen((v) => !v);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#181818] hover:bg-[#222222] border border-white/10 text-xs text-neutral-300 hover:text-white transition-colors"
                >
                  <Flag className="w-3.5 h-3.5 text-[#E50914]" />
                  <span>{t(lang, 'reportBrokenServer')}</span>
                </button>
              </div>
            )}
          </div>

          {sources.length === 0 ? (
            <p className="text-xs text-neutral-400">{t(lang, 'noSourcesAttached')}</p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {sources.map((src) => {
                const isSelected = src.id === activeSource?.id;
                const runtimeStatus: ServerRuntimeStatus =
                  serverStates[src.id] ||
                  (isOpaqueEmbedSource(src)
                    ? 'unverified'
                    : src.verificationStatus === 'valid'
                      ? 'verified'
                      : 'unverified');

                const isOpaque = isOpaqueEmbedSource(src);
                const dotColor =
                  runtimeStatus === 'verified'
                    ? 'bg-emerald-400'
                    : runtimeStatus === 'failed'
                      ? 'bg-red-500'
                      : runtimeStatus === 'loading'
                        ? 'bg-amber-400 animate-pulse'
                        : isOpaque
                          ? 'bg-sky-400'
                          : 'bg-neutral-400';

                const dotLabel =
                  runtimeStatus === 'verified'
                    ? lang === 'ar' ? 'تم التحقق من التشغيل' : 'Verified playback'
                    : runtimeStatus === 'failed'
                      ? lang === 'ar' ? 'فشل التشغيل' : 'Playback failed'
                      : runtimeStatus === 'loading'
                        ? lang === 'ar' ? 'جاري التحميل' : 'Connecting'
                        : isOpaque
                          ? lang === 'ar' ? 'تضمين خارجي (غير مؤكد عبر Cross-Origin)' : 'External iframe (Cross-Origin unverified)'
                          : lang === 'ar' ? 'غير مختبر' : 'Unverified';

                return (
                  <button
                    key={src.id}
                    type="button"
                    data-tv-focus="true"
                    tabIndex={0}
                    aria-pressed={isSelected}
                    title={dotLabel}
                    onClick={() => handleSelectServer(src)}
                    className={`shrink-0 rounded-xl px-4 py-2.5 text-start transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] flex items-center gap-2.5 ${
                      isSelected
                        ? 'bg-gradient-to-l from-[#E50914] to-[#B20710] text-white shadow-[0_6px_20px_rgba(229,9,20,0.4)] ring-1 ring-white/25'
                        : 'bg-[#181818] text-neutral-200 hover:bg-[#222222] hover:text-white border border-white/10'
                    }`}
                  >
                    <Server className="w-3.5 h-3.5 shrink-0 opacity-90" />
                    <span className="text-xs sm:text-sm font-bold whitespace-nowrap">
                      {src.providerName}
                    </span>
                    {src.isDefault && (
                      <Star className="w-3 h-3 text-[#F5C518] fill-current shrink-0" aria-label={t(lang, 'defaultSource')} />
                    )}
                    <span className="text-[11px] opacity-85 tabular-nums whitespace-nowrap">
                      {src.quality || 'HD'} · {(src.language || 'en').toUpperCase()}
                    </span>
                    <span className={`w-2 h-2 rounded-full shrink-0 ${dotColor}`} aria-label={dotLabel} />
                  </button>
                );
              })}
            </div>
          )}

          {reportFeedback && (
            <div className="rounded-lg bg-emerald-500/15 border border-emerald-500/30 px-3 py-2 text-xs text-emerald-300 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{reportFeedback}</span>
            </div>
          )}

          {reportOpen && activeSource && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!user || !user.emailVerified || reportSubmitting) return;
                setReportSubmitting(true);
                try {
                  const reasonText =
                    reportReason === 'broken'
                      ? t(lang, 'reportReasonBroken')
                      : reportReason === 'slow'
                        ? t(lang, 'reportReasonSlow')
                        : t(lang, 'reportReasonWrong');
                  await submitServerReport({
                    contentId: activeEpisode ? activeEpisode.id : item.id,
                    contentType: activeEpisode ? 'episode' : contentType === 'anime' ? 'anime' : 'movie',
                    contentTitle: title,
                    episodeId: activeEpisode?.id,
                    episodeLabel: activeEpisode ? `S${activeEpisode.seasonNumber} · E${activeEpisode.episodeNumber}` : undefined,
                    sourceId: activeSource.id,
                    providerName: activeSource.providerName,
                    reason: reasonText,
                    note: reportNote,
                    reporterUid: user.uid,
                    reporterName: user.displayName || user.email?.split('@')[0] || 'Viewer',
                  });
                  setReportOpen(false);
                  setReportNote('');
                  setReportFeedback(t(lang, 'reportSubmitted'));
                } catch {
                  // error logged via firestore handler
                } finally {
                  setReportSubmitting(false);
                }
              }}
              className="rounded-xl bg-[#050505] border border-white/10 p-3.5 flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
            >
              <select
                value={reportReason}
                onChange={(e) => setReportReason(e.target.value)}
                className="bg-[#181818] rounded-lg px-3 py-2 text-xs text-white focus:outline-none"
              >
                <option value="broken">{t(lang, 'reportReasonBroken')}</option>
                <option value="slow">{t(lang, 'reportReasonSlow')}</option>
                <option value="wrong">{t(lang, 'reportReasonWrong')}</option>
              </select>
              <input
                type="text"
                value={reportNote}
                onChange={(e) => setReportNote(e.target.value)}
                placeholder={t(lang, 'reportNotePlaceholder')}
                className="flex-1 bg-[#181818] rounded-lg px-3 py-2 text-xs text-white placeholder-neutral-500 focus:outline-none"
              />
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={reportSubmitting}
                  className="px-4 py-2 rounded-lg bg-[#E50914] hover:bg-[#B20710] text-white text-xs font-bold disabled:opacity-50 whitespace-nowrap"
                >
                  {reportSubmitting ? '...' : t(lang, 'reportSubmitBtn')}
                </button>
                <button
                  type="button"
                  onClick={() => setReportOpen(false)}
                  aria-label="Close"
                  className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-neutral-400 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            </form>
          )}
        </section>

        {/* Series / Anime Ordered Episode Quick Switcher */}
        {contentType !== 'movie' && episodes.length > 0 && (
          <section className="bg-[#121212] rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-white">
                {t(lang, 'episodes')} ({seasons.length} {t(lang, 'seasons')})
              </h2>
            </div>
            <div className="flex items-center gap-3 overflow-x-auto no-scrollbar pb-2">
              {episodes.map((ep) => {
                const isCurrent = ep.id === activeEpisode?.id;
                return (
                  <button
                    key={ep.id}
                    type="button"
                    onClick={() => navigate({ page: 'watch', contentType, id: item.id, episodeId: ep.id })}
                    className={`flex-shrink-0 w-52 rounded-xl p-3 text-start transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
                      isCurrent
                        ? 'bg-[#E50914]/20 ring-1 ring-[#E50914] text-white'
                        : 'bg-[#080808] text-neutral-300 hover:bg-white/5'
                    }`}
                  >
                    <p className="text-[11px] text-neutral-400 tabular-nums">
                      S{ep.seasonNumber} · E{ep.episodeNumber}
                    </p>
                    <p className="text-xs font-semibold truncate mt-0.5">
                      {lang === 'ar' ? ep.nameAr : ep.nameEn}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {/* Full Movie / Episode Info Section Below Player */}
        <section className="bg-[#121212] rounded-2xl p-6 flex flex-col md:flex-row gap-6 items-start">
          <div className="w-28 sm:w-36 aspect-[2/3] rounded-xl overflow-hidden bg-[#080808] shrink-0 cinema-card-shadow">
            <SmartImage
              src={upgradeTmdbImageSize(item.posterPath || item.backdropPath, 'w500')}
              fallbackSrc={upgradeTmdbImageSize(item.backdropPath, 'w780')}
              alt={title}
              fallbackTitle={title}
              objectPosition="center top"
              className="w-full h-full"
            />
          </div>
          <div className="flex-1 space-y-3 min-w-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xl sm:text-2xl font-bold text-white">{title}</h2>
              <button
                type="button"
                onClick={() => navigate({ page: 'details', contentType, id: item.id })}
                className="text-xs font-semibold text-[#D4AF37] hover:underline shrink-0"
              >
                {t(lang, 'moreInfo')}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 text-xs text-neutral-300 tabular-nums">
              {item.voteAverage ? (
                <span className="inline-flex items-center gap-1 text-[#D4AF37] font-bold">
                  <Star className="w-3.5 h-3.5 fill-current" />
                  {item.voteAverage.toFixed(1)}
                </span>
              ) : null}
              <span>{item.releaseYear}</span>
              {contentType === 'movie' && (item as Movie).runtime ? (
                <>
                  <span className="text-neutral-600">·</span>
                  <span>
                    {(item as Movie).runtime} {t(lang, 'minutes')}
                  </span>
                </>
              ) : null}
              {(item.genres || []).length > 0 && (
                <>
                  <span className="text-neutral-600">·</span>
                  <span className="text-neutral-400">{(item.genres || []).slice(0, 4).join(' · ')}</span>
                </>
              )}
            </div>

            {(episodeOverview || overview) && (
              <p className="text-sm text-neutral-300 leading-relaxed max-w-3xl">
                {episodeOverview || overview}
              </p>
            )}

            <div className="text-xs text-neutral-400 space-y-1 pt-1">
              {contentType === 'movie' && (item as Movie).director && (
                <p>
                  <strong className="text-neutral-200">{t(lang, 'director')}:</strong> {(item as Movie).director}
                </p>
              )}
              {contentType === 'series' && (item as Series).creator && (
                <p>
                  <strong className="text-neutral-200">{t(lang, 'creator')}:</strong> {(item as Series).creator}
                </p>
              )}
              {contentType !== 'anime' && ((item as Movie | Series).cast || []).length > 0 && (
                <p>
                  <strong className="text-neutral-200">{t(lang, 'cast')}:</strong>{' '}
                  {((item as Movie | Series).cast || []).slice(0, 8).join('، ')}
                </p>
              )}
            </div>
          </div>
        </section>
      </div>

      {/* Similar Works */}
      {similarItems.length > 0 && (
        <div className="mt-8">
          <MediaRow title={t(lang, 'similarWorks')}>
            {similarItems.map((sim) => (
              <MediaCard
                key={sim.id}
                id={sim.id}
                contentType={contentType}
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
        </div>
      )}
    </main>
  );
};
