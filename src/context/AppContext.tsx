import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut } from 'firebase/auth';
import type { User } from 'firebase/auth';
import { auth, PRIMARY_ADMIN_EMAIL } from '../lib/firebase';
import {
  appendImportLog,
  DEFAULT_SETTINGS,
  ensureAdminDefaults,
  mergeOrCreateContent,
  saveImportJobState,
  subscribeAnime,
  subscribeCategories,
  subscribeFeaturedContent,
  subscribeLatestMovies,
  subscribeLatestSeries,
  subscribeLiveChannels,
  subscribeMovies,
  subscribeSeries,
  subscribeSystemSettings,
  subscribeUserFavorites,
  subscribeUserWatchHistory,
  subscribeUserWatchProgress,
  syncUserProfile,
  toggleFavoriteItem,
  updateUserProfileSettings,
  upsertAnimeRecord,
} from '../services/firestoreService';
import {
  clearDiscoverySnapshot,
  fetchDiscoverySectionsOverview,
  readDiscoverySnapshot,
  syncDiscoveryItemsToFirestore,
  writeDiscoverySnapshot,
} from '../services/discoveryService';
import type {
  AnimeItem,
  CategoryItem,
  ContentStatus,
  DiscoverySectionId,
  DiscoverySectionsOverviewResponse,
  FavoriteItem,
  FeaturedItem,
  ImportEngineStatus,
  ImportQueueItem,
  Language,
  LiveChannel,
  Movie,
  MovieRegion,
  Series,
  SeriesRegion,
  ServerConfigStatus,
  SystemSettings,
  UserProfile,
  WatchHistoryItem,
  WatchProgressItem,
} from '../types/streaming';

export interface AdminEditorTarget {
  kind: 'movie' | 'series' | 'anime' | 'live';
  id: string;
  titleAr?: string;
  titleEn?: string;
  posterPath?: string;
  backdropPath?: string;
  tmdbId?: number;
  anilistId?: number;
  releaseYear?: number;
  voteAverage?: number;
  status?: ContentStatus;
  work?: Movie | Series | AnimeItem | LiveChannel;
}

export type AppRoute =
  | { page: 'home' }
  | { page: 'movies'; filterGenre?: string }
  | { page: 'series'; filterGenre?: string }
  | { page: 'anime'; genre?: string }
  | { page: 'live'; category?: string }
  | { page: 'watchLive'; channelId: string }
  | { page: 'new'; section?: DiscoverySectionId }
  | { page: 'categories'; slug?: string }
  | { page: 'mylist' }
  | { page: 'search'; query?: string }
  | { page: 'details'; contentType: 'movie' | 'series' | 'anime'; id: string }
  | { page: 'watch'; contentType: 'movie' | 'series' | 'anime'; id: string; episodeId?: string }
  | { page: 'actor'; id: string; name?: string }
  | { page: 'profile' }
  | { page: 'admin' };

function parseHashToRoute(): AppRoute {
  const hash = window.location.hash.replace(/^#\/?/, '');
  if (!hash) return { page: 'home' };
  const [segment, arg1, arg2, arg3] = hash.split('/').map((s) => decodeURIComponent(s));
  switch (segment) {
    case 'movies':
      return { page: 'movies', filterGenre: arg1 || undefined };
    case 'series':
      return { page: 'series', filterGenre: arg1 || undefined };
    case 'anime':
      return { page: 'anime', genre: arg1 || undefined };
    case 'live':
      return { page: 'live', category: arg1 || undefined };
    case 'watch-live':
      if (arg1) return { page: 'watchLive', channelId: arg1 };
      return { page: 'live' };
    case 'new':
      return { page: 'new', section: (arg1 as DiscoverySectionId) || undefined };
    case 'categories':
      return { page: 'categories', slug: arg1 || undefined };
    case 'mylist':
      return { page: 'mylist' };
    case 'search':
      return { page: 'search', query: arg1 || '' };
    case 'details':
      if ((arg1 === 'movie' || arg1 === 'series' || arg1 === 'anime') && arg2) {
        return { page: 'details', contentType: arg1, id: arg2 };
      }
      return { page: 'home' };
    case 'watch':
      if ((arg1 === 'movie' || arg1 === 'series' || arg1 === 'anime') && arg2) {
        return { page: 'watch', contentType: arg1, id: arg2, episodeId: arg3 || undefined };
      }
      return { page: 'home' };
    case 'actor':
      if (arg1) return { page: 'actor', id: arg1, name: arg2 || undefined };
      return { page: 'home' };
    case 'profile':
      return { page: 'profile' };
    case 'admin':
      return { page: 'admin' };
    default:
      return { page: 'home' };
  }
}

function routeToHash(r: AppRoute): string {
  switch (r.page) {
    case 'home':
      return '#/';
    case 'movies':
      return r.filterGenre ? `#/movies/${encodeURIComponent(r.filterGenre)}` : '#/movies';
    case 'series':
      return r.filterGenre ? `#/series/${encodeURIComponent(r.filterGenre)}` : '#/series';
    case 'anime':
      return r.genre ? `#/anime/${encodeURIComponent(r.genre)}` : '#/anime';
    case 'live':
      return r.category ? `#/live/${encodeURIComponent(r.category)}` : '#/live';
    case 'watchLive':
      return `#/watch-live/${encodeURIComponent(r.channelId)}`;
    case 'new':
      return r.section ? `#/new/${encodeURIComponent(r.section)}` : '#/new';
    case 'categories':
      return r.slug ? `#/categories/${encodeURIComponent(r.slug)}` : '#/categories';
    case 'mylist':
      return '#/mylist';
    case 'search':
      return r.query ? `#/search/${encodeURIComponent(r.query)}` : '#/search';
    case 'details':
      return `#/details/${r.contentType}/${encodeURIComponent(r.id)}`;
    case 'watch':
      return r.episodeId
        ? `#/watch/${r.contentType}/${encodeURIComponent(r.id)}/${encodeURIComponent(r.episodeId)}`
        : `#/watch/${r.contentType}/${encodeURIComponent(r.id)}`;
    case 'actor':
      return r.name
        ? `#/actor/${encodeURIComponent(r.id)}/${encodeURIComponent(r.name)}`
        : `#/actor/${encodeURIComponent(r.id)}`;
    case 'profile':
      return '#/profile';
    case 'admin':
      return '#/admin';
  }
}

interface AppContextValue {
  user: User | null;
  userProfile: UserProfile | null;
  authReady: boolean;
  isAdmin: boolean;
  lang: Language;
  setLanguage: (lang: Language) => Promise<void>;
  route: AppRoute;
  navigate: (next: AppRoute) => void;
  authModalOpen: boolean;
  openAuthModal: () => void;
  closeAuthModal: () => void;
  movies: Movie[];
  series: Series[];
  animeList: AnimeItem[];
  liveChannels: LiveChannel[];
  excludedLiveChannelIds: string[];
  refreshLiveChannels: () => Promise<void>;
  categories: CategoryItem[];
  featured: FeaturedItem[];
  settings: SystemSettings;
  favorites: FavoriteItem[];
  watchHistory: WatchHistoryItem[];
  watchProgress: WatchProgressItem[];
  catalogLoading: boolean;
  discoverySections: DiscoverySectionsOverviewResponse | null;
  discoveryLoading: boolean;
  refreshDiscoverySections: (startDate?: string) => Promise<void>;
  serverConfig: ServerConfigStatus;
  refreshServerConfig: () => Promise<void>;
  isFavorited: (contentId: string, contentType: 'movie' | 'series' | 'anime' | 'live') => boolean;
  toggleFavorite: (item: {
    contentId: string;
    contentType: 'movie' | 'series' | 'anime' | 'live';
    titleAr: string;
    titleEn: string;
    posterPath?: string;
    backdropPath?: string;
    releaseYear?: number;
    voteAverage?: number;
  }) => Promise<void>;
  flushImportQueueBatch: (
    limitCount?: number
  ) => Promise<{ imported: number; skipped: number; failed: number; remaining: number }>;
  adminEditorTarget: AdminEditorTarget | null;
  openAdminEditor: (target: AdminEditorTarget) => void;
  closeAdminEditor: () => void;
  logout: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [lang, setLangState] = useState<Language>(() => {
    try {
      const saved = localStorage.getItem('cinemax_lang');
      return saved === 'en' ? 'en' : 'ar';
    } catch {
      return 'ar';
    }
  });
  const [route, setRoute] = useState<AppRoute>(() => parseHashToRoute());
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [popMovies, setPopMovies] = useState<Movie[]>([]);
  const [latestMovies, setLatestMovies] = useState<Movie[]>([]);
  const [popSeries, setPopSeries] = useState<Series[]>([]);
  const [latestSeries, setLatestSeries] = useState<Series[]>([]);
  const [animeList, setAnimeList] = useState<AnimeItem[]>([]);

  const movies = useMemo(() => {
    const map = new Map<string, Movie>();
    for (const m of popMovies) map.set(m.id, m);
    for (const m of latestMovies) map.set(m.id, m);
    return Array.from(map.values());
  }, [popMovies, latestMovies]);

  const series = useMemo(() => {
    const map = new Map<string, Series>();
    for (const s of popSeries) map.set(s.id, s);
    for (const s of latestSeries) map.set(s.id, s);
    return Array.from(map.values());
  }, [popSeries, latestSeries]);
  const [firestoreLiveChannels, setFirestoreLiveChannels] = useState<LiveChannel[]>([]);
  const [discoveredLiveChannels, setDiscoveredLiveChannels] = useState<LiveChannel[]>([]);
  const [excludedLiveChannelIds, setExcludedLiveChannelIds] = useState<string[]>([]);
  const [categories, setCategories] = useState<CategoryItem[]>([]);
  const [featured, setFeatured] = useState<FeaturedItem[]>([]);
  const [settings, setSettings] = useState<SystemSettings>(DEFAULT_SETTINGS);
  const [favorites, setFavorites] = useState<FavoriteItem[]>([]);
  const [watchHistory, setWatchHistory] = useState<WatchHistoryItem[]>([]);
  const [watchProgress, setWatchProgress] = useState<WatchProgressItem[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [adminEditorTarget, setAdminEditorTarget] = useState<AdminEditorTarget | null>(null);
  const [discoverySections, setDiscoverySections] = useState<DiscoverySectionsOverviewResponse | null>(() =>
    readDiscoverySnapshot()
  );
  const [discoveryLoading, setDiscoveryLoading] = useState<boolean>(() => !readDiscoverySnapshot());
  const hasDiscoveryRef = useRef<boolean>(Boolean(discoverySections));
  const lastCacheVersionRef = useRef<string | number | undefined>(undefined);
  const [serverConfig, setServerConfig] = useState<ServerConfigStatus>({
    tmdbConfigured: false,
    traktConfigured: false,
    youtubeConfigured: false,
    internetArchiveReady: true,
  });

  const refreshLiveChannels = useCallback(async () => {
    try {
      const [generalRes, sportsRes] = await Promise.all([
        fetch('/api/livetv/channels?limit=24&compact=1'),
        fetch('/api/livetv/channels?category=sports&limit=16&compact=1'),
      ]);
      const combined = new Map<string, LiveChannel>();
      let excluded: string[] = [];

      if (generalRes.ok) {
        const json = (await generalRes.json()) as {
          channels?: LiveChannel[];
          excludedIds?: string[];
        };
        if (Array.isArray(json.channels)) {
          for (const ch of json.channels) {
            combined.set(ch.canonicalId || ch.id, ch);
          }
        }
        if (Array.isArray(json.excludedIds)) {
          excluded = json.excludedIds;
        }
      }
      if (sportsRes.ok) {
        const sJson = (await sportsRes.json()) as {
          channels?: LiveChannel[];
          excludedIds?: string[];
        };
        if (Array.isArray(sJson.channels)) {
          for (const ch of sJson.channels) {
            const key = ch.canonicalId || ch.id;
            if (!combined.has(key)) combined.set(key, ch);
          }
        }
        if (excluded.length === 0 && Array.isArray(sJson.excludedIds)) {
          excluded = sJson.excludedIds;
        }
      }

      if (combined.size > 0) {
        setDiscoveredLiveChannels(Array.from(combined.values()));
      }
      if (excluded.length > 0) {
        setExcludedLiveChannelIds(excluded);
      }
    } catch {
      // Non-blocking fallback to Firestore channels
    }
  }, []);

  const liveChannels = useMemo(() => {
    const excludedSet = new Set(excludedLiveChannelIds);
    const mergedMap = new Map<string, LiveChannel>();

    // First insert auto-discovered channels
    for (const ch of discoveredLiveChannels) {
      if (excludedSet.has(ch.id) || (ch.canonicalId && excludedSet.has(ch.canonicalId))) continue;
      mergedMap.set(ch.canonicalId || ch.id, ch);
    }

    // Firestore admin-managed channels take precedence (manualLock / custom servers)
    for (const fsCh of firestoreLiveChannels) {
      const key = fsCh.canonicalId || fsCh.id;
      if (excludedSet.has(fsCh.id) || excludedSet.has(key)) continue;
      const existingDiscovered = mergedMap.get(key);
      const hasAuthoritativeServers = Boolean(
        fsCh.manualLock || fsCh.isManual || Array.isArray(fsCh.servers)
      );
      if (existingDiscovered && !hasAuthoritativeServers) {
        // Only merge discovered servers when the Firestore override does not specify its own servers array
        const combinedServers = [
          ...(fsCh.servers || []),
          ...(existingDiscovered.servers || []),
        ].filter(
          (srv, idx, arr) => arr.findIndex((x) => x.url === srv.url) === idx
        );
        mergedMap.set(key, {
          ...existingDiscovered,
          ...fsCh,
          logoUrl: fsCh.logoUrl || existingDiscovered.logoUrl,
          epgId: fsCh.epgId || existingDiscovered.epgId,
          currentProgram: existingDiscovered.currentProgram,
          nextProgram: existingDiscovered.nextProgram,
          servers: combinedServers,
        });
      } else if (existingDiscovered) {
        mergedMap.set(key, {
          ...existingDiscovered,
          ...fsCh,
          logoUrl: fsCh.logoUrl || existingDiscovered.logoUrl,
          epgId: fsCh.epgId || existingDiscovered.epgId,
          currentProgram: existingDiscovered.currentProgram,
          nextProgram: existingDiscovered.nextProgram,
          servers: Array.isArray(fsCh.servers) ? fsCh.servers : existingDiscovered.servers,
        });
      } else {
        mergedMap.set(key, fsCh);
      }
    }

    return Array.from(mergedMap.values())
      .sort((a, b) => (a.sortOrder ?? 999) - (b.sortOrder ?? 999))
      .map((ch, idx) => ({
        ...ch,
        channelNumber: ch.channelNumber || idx + 1,
      }));
  }, [discoveredLiveChannels, firestoreLiveChannels, excludedLiveChannelIds]);

  useEffect(() => {
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.lang = lang;
    document.title = `${settings.platformName} — ${lang === 'ar' ? settings.platformTaglineAr || 'منصة البث السينمائية' : settings.platformTaglineEn || 'Premium Streaming'}`;
  }, [lang, settings.platformName, settings.platformTaglineAr, settings.platformTaglineEn]);

  useEffect(() => {
    const onHash = () => setRoute(parseHashToRoute());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const navigate = useCallback((next: AppRoute) => {
    window.location.hash = routeToHash(next);
    setRoute(next);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const refreshServerConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/config/status');
      if (res.ok) {
        const data = (await res.json()) as ServerConfigStatus;
        setServerConfig(data);
      }
    } catch {
      // ignore offline
    }
  }, []);

  const refreshDiscoverySections = useCallback(
    async (startDate?: string) => {
      if (!hasDiscoveryRef.current) {
        setDiscoveryLoading(true);
      }
      try {
        const overview = await fetchDiscoverySectionsOverview(startDate);
        hasDiscoveryRef.current = true;
        setDiscoverySections(overview);
        writeDiscoverySnapshot(overview, settings.cacheVersion);
      } catch {
        // Non-blocking fallback
      } finally {
        setDiscoveryLoading(false);
      }
    },
    [settings.cacheVersion]
  );

  useEffect(() => {
    void refreshServerConfig();
    void refreshDiscoverySections();
    void refreshLiveChannels();
  }, [refreshServerConfig, refreshDiscoverySections, refreshLiveChannels]);

  useEffect(() => {
    const nextVer = settings.cacheVersion;
    if (nextVer === undefined || nextVer === null || nextVer === '') return;
    if (
      lastCacheVersionRef.current !== undefined &&
      String(lastCacheVersionRef.current) !== String(nextVer)
    ) {
      clearDiscoverySnapshot();
      void refreshDiscoverySections();
    } else {
      const cached = readDiscoverySnapshot(nextVer);
      if (!cached && hasDiscoveryRef.current) {
        clearDiscoverySnapshot();
        void refreshDiscoverySections();
      }
    }
    lastCacheVersionRef.current = nextVer;
  }, [settings.cacheVersion, refreshDiscoverySections]);

  // Public Catalog Subscriptions (popularity + latest createdAt merged in realtime so newly published works enter Hero immediately)
  useEffect(() => {
    const failSafeTimer = window.setTimeout(() => {
      setCatalogLoading(false);
    }, 1200);
    const unsubMovies = subscribeMovies((list) => {
      setPopMovies(list);
      setCatalogLoading(false);
    });
    const unsubLatestMovies = subscribeLatestMovies((list) => {
      setLatestMovies(list);
      setCatalogLoading(false);
    }, 30);
    const unsubSeries = subscribeSeries(setPopSeries);
    const unsubLatestSeries = subscribeLatestSeries(setLatestSeries, 24);
    const unsubAnime = subscribeAnime(setAnimeList);
    const unsubLive = subscribeLiveChannels(setFirestoreLiveChannels);
    const unsubCategories = subscribeCategories(setCategories);
    const unsubFeatured = subscribeFeaturedContent(setFeatured);
    const unsubSettings = subscribeSystemSettings(setSettings);

    return () => {
      window.clearTimeout(failSafeTimer);
      unsubMovies();
      unsubLatestMovies();
      unsubSeries();
      unsubLatestSeries();
      unsubAnime();
      unsubLive();
      unsubCategories();
      unsubFeatured();
      unsubSettings();
    };
  }, []);

  // Auth Listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (firebaseUser) => {
      setUser(firebaseUser);
      if (firebaseUser && firebaseUser.emailVerified) {
        try {
          const profile = await syncUserProfile(firebaseUser, lang);
          setUserProfile(profile);
          if (profile.preferredLang === 'ar' || profile.preferredLang === 'en') {
            setLangState(profile.preferredLang);
          }
          const adminAccess =
            profile.role === 'admin' ||
            firebaseUser.email?.toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase();
          if (adminAccess) {
            void ensureAdminDefaults();
          }
        } catch (err) {
          console.error('Failed to sync profile:', err);
        }
      } else {
        setUserProfile(null);
        setFavorites([]);
        setWatchHistory([]);
        setWatchProgress([]);
      }
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  // User-Scoped Subscriptions
  useEffect(() => {
    if (!authReady || !user || !user.emailVerified) {
      setFavorites([]);
      setWatchHistory([]);
      setWatchProgress([]);
      return;
    }
    const unsubFav = subscribeUserFavorites(user.uid, setFavorites);
    const unsubHist = subscribeUserWatchHistory(user.uid, setWatchHistory);
    const unsubProg = subscribeUserWatchProgress(user.uid, setWatchProgress);
    return () => {
      unsubFav();
      unsubHist();
      unsubProg();
    };
  }, [authReady, user]);

  const isAdmin = useMemo(() => {
    if (!user || !user.emailVerified) return false;
    return (
      userProfile?.role === 'admin' ||
      user.email?.toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase()
    );
  }, [user, userProfile]);

  useEffect(() => {
    if (!isAdmin || !settings.autoDiscoveryEnabled || !discoverySections || catalogLoading) return;
    try {
      const lastSync = Number(localStorage.getItem('cinemax_last_daily_firestore_sync') || 0);
      const todayKey = new Date().toISOString().slice(0, 10);
      const lastDateKey = localStorage.getItem('cinemax_last_daily_sync_date') || '';
      if (lastDateKey === todayKey && Date.now() - lastSync < 24 * 60 * 60 * 1000) return;

      localStorage.setItem('cinemax_last_daily_firestore_sync', String(Date.now()));
      localStorage.setItem('cinemax_last_daily_sync_date', todayKey);

      const batchCandidates = [
        ...discoverySections.sections.latest2026Movies.slice(0, 4),
        ...discoverySections.sections.latest2026Series.slice(0, 3),
        ...discoverySections.sections.traktTrendingMovies.slice(0, 3),
        ...discoverySections.sections.traktTrendingShows.slice(0, 2),
      ];
      if (batchCandidates.length > 0) {
        void syncDiscoveryItemsToFirestore(batchCandidates, movies, series, { maxItems: 6 });
      }
    } catch {
      // Ignore storage / background sync limits
    }
  }, [isAdmin, settings.autoDiscoveryEnabled, discoverySections, catalogLoading]);

  const flushingQueueRef = useRef(false);

  const flushImportQueueBatch = useCallback(
    async (
      limitCount = 20
    ): Promise<{ imported: number; skipped: number; failed: number; remaining: number }> => {
      if (!user || !isAdmin || flushingQueueRef.current) {
        return { imported: 0, skipped: 0, failed: 0, remaining: 0 };
      }
      flushingQueueRef.current = true;
      try {
        const token = await user.getIdToken();
        const queueRes = await fetch(`/api/import/queue?limit=${Math.min(60, Math.max(1, limitCount))}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!queueRes.ok) {
          return { imported: 0, skipped: 0, failed: 0, remaining: 0 };
        }
        const queueJson = (await queueRes.json()) as { queue?: ImportQueueItem[]; queueLength?: number };
        const batch = queueJson.queue || [];
        if (batch.length === 0) {
          return { imported: 0, skipped: 0, failed: 0, remaining: 0 };
        }

        const existingMovieTmdb = new Set(movies.map((m) => Number(m.tmdbId)).filter((n) => n > 0));
        const existingSeriesTmdb = new Set(series.map((s) => Number(s.tmdbId)).filter((n) => n > 0));
        const existingAnimeIds = new Set(animeList.map((a) => Number(a.anilistId)).filter((n) => n > 0));

        const importedKeys: Array<{ queueKey: string; bucket?: string }> = [];
        const skippedKeys: Array<{ queueKey: string; bucket?: string }> = [];
        const failedKeys: Array<{ queueKey: string; bucket?: string }> = [];
        const bucketCounts = new Map<string, { imported: number; skipped: number; failed: number }>();
        const trackBucket = (bucket: string, field: 'imported' | 'skipped' | 'failed') => {
          const cur = bucketCounts.get(bucket) || { imported: 0, skipped: 0, failed: 0 };
          cur[field] += 1;
          bucketCounts.set(bucket, cur);
        };

        for (const qItem of batch) {
          try {
            if (qItem.kind === 'movie' && qItem.tmdbId) {
              if (existingMovieTmdb.has(Number(qItem.tmdbId))) {
                skippedKeys.push({ queueKey: qItem.queueKey, bucket: qItem.bucket });
                trackBucket(qItem.bucket, 'skipped');
                continue;
              }
              await mergeOrCreateContent(
                'movie',
                {
                  tmdbId: Number(qItem.tmdbId),
                  imdbId: qItem.imdbId || '',
                  traktId: Number(qItem.traktId || 0),
                  titleAr: qItem.titleAr || qItem.titleEn,
                  titleEn: qItem.titleEn || qItem.titleAr,
                  overviewAr: qItem.overviewAr || qItem.overviewEn || '',
                  overviewEn: qItem.overviewEn || qItem.overviewAr || '',
                  posterPath: qItem.posterPath || '',
                  backdropPath: qItem.backdropPath || '',
                  releaseDate: qItem.releaseDate || '',
                  releaseYear: Number(qItem.releaseYear) || 2025,
                  runtime: Number(qItem.runtime) || 100,
                  voteAverage: Number(qItem.voteAverage) || 0,
                  popularity: Number(qItem.popularity) || 10,
                  originalLanguage: qItem.originalLanguage || 'en',
                  productionCountries: qItem.productionCountries || '',
                  countries: qItem.countries || [],
                  originRegion: (qItem.originRegion || 'foreign') as MovieRegion,
                  genres: qItem.genres || [],
                  cast: [],
                  director: '',
                  trailerKey: qItem.trailerKey || '',
                  status: 'Pending',
                  viewsCount: 0,
                  isFeatured: false,
                },
                [],
                { preserveExistingStatus: true }
              );
              existingMovieTmdb.add(Number(qItem.tmdbId));
              importedKeys.push({ queueKey: qItem.queueKey, bucket: qItem.bucket });
              trackBucket(qItem.bucket, 'imported');
            } else if (qItem.kind === 'series' && qItem.tmdbId) {
              if (existingSeriesTmdb.has(Number(qItem.tmdbId))) {
                skippedKeys.push({ queueKey: qItem.queueKey, bucket: qItem.bucket });
                trackBucket(qItem.bucket, 'skipped');
                continue;
              }
              await mergeOrCreateContent(
                'series',
                {
                  tmdbId: Number(qItem.tmdbId),
                  imdbId: qItem.imdbId || '',
                  traktId: Number(qItem.traktId || 0),
                  titleAr: qItem.titleAr || qItem.titleEn,
                  titleEn: qItem.titleEn || qItem.titleAr,
                  overviewAr: qItem.overviewAr || qItem.overviewEn || '',
                  overviewEn: qItem.overviewEn || qItem.overviewAr || '',
                  posterPath: qItem.posterPath || '',
                  backdropPath: qItem.backdropPath || '',
                  firstAirDate: qItem.releaseDate || '',
                  releaseYear: Number(qItem.releaseYear) || 2025,
                  voteAverage: Number(qItem.voteAverage) || 0,
                  popularity: Number(qItem.popularity) || 10,
                  originalLanguage: qItem.originalLanguage || 'en',
                  productionCountries: qItem.productionCountries || '',
                  countries: qItem.countries || [],
                  originRegion: (qItem.originRegion || 'foreign') as SeriesRegion,
                  genres: qItem.genres || [],
                  cast: [],
                  creator: '',
                  seasonsCount: Number(qItem.seasonsCount || 1),
                  episodesCount: Number(qItem.episodesCount || 10),
                  trailerKey: qItem.trailerKey || '',
                  status: 'Pending',
                  viewsCount: 0,
                  isFeatured: false,
                },
                [],
                { preserveExistingStatus: true }
              );
              existingSeriesTmdb.add(Number(qItem.tmdbId));
              importedKeys.push({ queueKey: qItem.queueKey, bucket: qItem.bucket });
              trackBucket(qItem.bucket, 'imported');
            } else if (qItem.kind === 'anime' && qItem.anilistId) {
              if (existingAnimeIds.has(Number(qItem.anilistId))) {
                skippedKeys.push({ queueKey: qItem.queueKey, bucket: qItem.bucket });
                trackBucket(qItem.bucket, 'skipped');
                continue;
              }
              await upsertAnimeRecord(
                {
                  anilistId: Number(qItem.anilistId),
                  malId: Number(qItem.malId || 0),
                  titleAr: qItem.titleAr || qItem.titleEn,
                  titleEn: qItem.titleEn || qItem.titleAr,
                  titleRomaji: qItem.titleRomaji || '',
                  titleNative: qItem.titleNative || '',
                  overviewAr: qItem.overviewAr || qItem.overviewEn || '',
                  overviewEn: qItem.overviewEn || qItem.overviewAr || '',
                  posterPath: qItem.posterPath || '',
                  backdropPath: qItem.backdropPath || '',
                  releaseDate: qItem.releaseDate || '',
                  releaseYear: Number(qItem.releaseYear) || 2025,
                  season: qItem.season || '',
                  format: qItem.format || 'TV',
                  airingStatus: qItem.airingStatus || '',
                  episodesCount: Number(qItem.episodesCount || 12),
                  seasonsCount: Number(qItem.seasonsCount || 1),
                  runtime: Number(qItem.runtime || 24),
                  voteAverage: Number(qItem.voteAverage || 0),
                  popularity: Number(qItem.popularity || 0),
                  genres: qItem.genres || [],
                  studios: qItem.studios || [],
                  trailerKey: qItem.trailerKey || '',
                  status: 'Pending',
                  viewsCount: 0,
                  isFeatured: false,
                },
                { preserveExistingStatus: true }
              );
              existingAnimeIds.add(Number(qItem.anilistId));
              importedKeys.push({ queueKey: qItem.queueKey, bucket: qItem.bucket });
              trackBucket(qItem.bucket, 'imported');
            } else {
              skippedKeys.push({ queueKey: qItem.queueKey, bucket: qItem.bucket });
              trackBucket(qItem.bucket, 'skipped');
            }
          } catch {
            failedKeys.push({ queueKey: qItem.queueKey, bucket: qItem.bucket });
            trackBucket(qItem.bucket, 'failed');
          }
        }

        const ackRes = await fetch('/api/import/ack', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ importedKeys, skippedKeys, failedKeys }),
        });
        const ackData = ackRes.ok
          ? ((await ackRes.json()) as {
              queueLength?: number;
              totalAcknowledged?: number;
              totalSkipped?: number;
              totalFailed?: number;
            })
          : {};

        const summaryBucket = Array.from(bucketCounts.keys()).join(', ') || 'all';
        await appendImportLog({
          bucket: summaryBucket.slice(0, 64),
          mode: 'queue_flush',
          imported: importedKeys.length,
          skipped: skippedKeys.length,
          failed: failedKeys.length,
          message: `Synced ${importedKeys.length} items, skipped ${skippedKeys.length} duplicates`,
          adminUid: user.uid,
        }).catch(() => {});

        const statusRes = await fetch('/api/import/status').catch(() => null);
        if (statusRes?.ok) {
          const st = (await statusRes.json()) as ImportEngineStatus;
          await saveImportJobState({
            autoImportEnabled: st.autoImportEnabled,
            paused: st.paused,
            intervalMinutes: st.intervalMinutes,
            batchSize: st.batchSize,
            totalImported: ackData.totalAcknowledged ?? st.totalAcknowledged,
            totalSkipped: ackData.totalSkipped ?? st.totalSkipped,
            totalFailed: ackData.totalFailed ?? st.totalFailed,
            lastRunAt: st.lastRunAt || new Date().toISOString(),
            status: st.paused ? 'paused' : st.autoImportEnabled ? 'active' : 'idle',
          }).catch(() => {});
        }

        return {
          imported: importedKeys.length,
          skipped: skippedKeys.length,
          failed: failedKeys.length,
          remaining: ackData.queueLength ?? Math.max(0, (queueJson.queueLength || batch.length) - batch.length),
        };
      } finally {
        flushingQueueRef.current = false;
      }
    },
    [user, isAdmin, movies, series, animeList]
  );

  useEffect(() => {
    if (!isAdmin || catalogLoading) return;
    const drainIfScheduled = async () => {
      try {
        const res = await fetch('/api/import/status');
        if (!res.ok) return;
        const st = (await res.json()) as ImportEngineStatus;
        if (st.autoImportEnabled && !st.paused && st.queueLength > 0) {
          await flushImportQueueBatch(st.batchSize || 20);
        }
      } catch {
        // non-blocking
      }
    };
    void drainIfScheduled();
    const timer = setInterval(() => {
      void drainIfScheduled();
    }, 3 * 60 * 1000);
    return () => clearInterval(timer);
  }, [isAdmin, catalogLoading, flushImportQueueBatch]);

  const setLanguage = useCallback(
    async (nextLang: Language) => {
      setLangState(nextLang);
      try {
        localStorage.setItem('cinemax_lang', nextLang);
      } catch {
        // ignore storage errors
      }
      if (user && user.emailVerified) {
        await updateUserProfileSettings(user.uid, { preferredLang: nextLang });
        setUserProfile((prev) => (prev ? { ...prev, preferredLang: nextLang } : prev));
      }
    },
    [user]
  );

  const isFavorited = useCallback(
    (contentId: string, contentType: 'movie' | 'series' | 'anime' | 'live') => {
      return favorites.some((f) => f.contentId === contentId && f.contentType === contentType);
    },
    [favorites]
  );

  const toggleFavorite = useCallback(
    async (item: {
      contentId: string;
      contentType: 'movie' | 'series' | 'anime' | 'live';
      titleAr: string;
      titleEn: string;
      posterPath?: string;
      backdropPath?: string;
      releaseYear?: number;
      voteAverage?: number;
    }) => {
      if (!user || !user.emailVerified) {
        setAuthModalOpen(true);
        return;
      }
      const currently = isFavorited(item.contentId, item.contentType);
      await toggleFavoriteItem(user.uid, item, currently);
    },
    [user, isFavorited]
  );

  const openAdminEditor = useCallback(
    (target: AdminEditorTarget) => {
      if (!isAdmin) return;
      setAdminEditorTarget(target);
    },
    [isAdmin]
  );

  const closeAdminEditor = useCallback(() => {
    setAdminEditorTarget(null);
  }, []);

  const logout = useCallback(async () => {
    setAdminEditorTarget(null);
    await signOut(auth);
    setUserProfile(null);
    navigate({ page: 'home' });
  }, [navigate]);

  const value: AppContextValue = {
    user,
    userProfile,
    authReady,
    isAdmin,
    lang,
    setLanguage,
    route,
    navigate,
    authModalOpen,
    openAuthModal: () => setAuthModalOpen(true),
    closeAuthModal: () => setAuthModalOpen(false),
    movies,
    series,
    animeList,
    liveChannels,
    excludedLiveChannelIds,
    refreshLiveChannels,
    categories,
    featured,
    settings,
    favorites,
    watchHistory,
    watchProgress,
    catalogLoading,
    discoverySections,
    discoveryLoading,
    refreshDiscoverySections,
    serverConfig,
    refreshServerConfig,
    isFavorited,
    toggleFavorite,
    flushImportQueueBatch,
    adminEditorTarget,
    openAdminEditor,
    closeAdminEditor,
    logout,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
