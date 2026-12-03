import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  Clock,
  Database,
  Download,
  Edit3,
  ExternalLink,
  Film,
  Flag,
  Globe,
  Layers,
  Link2,
  ListVideo,
  Lock,
  Pause,
  Play,
  Plus,
  Power,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Sliders,
  Sparkles,
  Star,
  Trash2,
  Tv,
  Upload,
  Users,
  Video,
  Wrench,
  X,
} from 'lucide-react';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { computeHeroSlides, DEFAULT_HERO_CONFIG, parseHeroConfig } from '../components/HeroBanner';
import { PlayerCompatibilityPanel } from '../components/PlayerCompatibilityPanel';
import { SmartImage } from '../components/SmartImage';
import { UnifiedContentEditorModal } from '../components/UnifiedContentEditorModal';
import { UniversalPlayer, type UniversalPlayerDiagnostics } from '../components/UniversalPlayer';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';
import {
  DEFAULT_IFRAME_PROFILES,
  detectSourceKindFromInput,
  extractSourceDetails,
  parseIframeProfilesJson,
  redactUrlSecretsForDiagnostics,
  resolveIframeCompatibilityProfile,
  sanitizeAdminSourceInput,
  serializeIframeProfilesJson,
} from '../lib/sourceSanitizer';
import { DEFAULT_HOME_SECTIONS } from '../lib/homeSections';
import {
  clearImageFailedCache,
  getImageMetricsSnapshot,
  type ImageMetricsSnapshot,
} from '../lib/imageMetrics';
import { AdminLiveChannelsPanel } from '../components/AdminLiveChannelsPanel';
import {
  applyContentClassificationsRepair,
  applyContentVisibilityDiagnosticFix,
  type AdminUidInspectionResult,
  type AdminWriteDiagnosticsReport,
  type BatchEnrichProgress,
  type ClassificationRepairPreviewItem,
  clearBatchEnrichCheckpoint,
  type ContentVisibilityDiagnosticItem,
  type ContentVisibilityDiagnosticReport,
  deleteAnimeRecord,
  deleteCatalogItem,
  deleteCategory,
  deleteEpisodeRecord,
  deleteSeasonRecord,
  deleteServerReport,
  deleteVideoProvider,
  deleteVideoSourceRecord,
  discoverAndSaveSources,
  fetchAllVideoSources,
  fetchEpisodeCountsBySeriesMap,
  fetchEpisodesBySeries,
  fetchImportLogs,
  fetchSeasonsBySeries,
  fetchServerReports,
  fetchSourceAuditLogs,
  fetchVideoProviders,
  fetchVideoSourcesForContent,
  getFirestoreDocByCanonicalId,
  grantOrRevokeAdminByUid,
  importArchiveCatalogMovies,
  inspectUserAdminStatusByUid,
  invalidateFullAdminCatalogCache,
  invalidateServerAdminCatalogCache,
  listAllUsers,
  listStoredActors,
  normalizeSearchText,
  previewContentClassificationsRepair,
  refreshTmdbCatalogMetadata,
  relinkVideoSourceRecord,
  resolveCanonicalWorkId,
  reverifySourcesBatch,
  runAdminWriteDiagnostics,
  runBatchLibraryMetadataAndCastEnrichment,
  runContentVisibilityDiagnostics,
  saveCategory,
  saveImportJobState,
  saveSystemSettings,
  saveVideoSourceRecord,
  searchAdminCatalogOnServer,
  setDefaultVideoSource,
  swapEpisodeOrder,
  testVideoSourceOnServer,
  toggleFeaturedContent,
  toggleUserAdminRole,
  toggleUserBan,
  toggleVideoSourceActive,
  updateServerReportStatus,
  updateVideoSourceSortOrders,
  upsertAnimeRecord,
  upsertEpisodeRecord,
  upsertMovieRecord,
  upsertSeasonRecord,
  upsertSeriesWithSeasons,
  upsertVideoProvider,
  type AdminSearchLightItem,
} from '../services/firestoreService';
import {
  fetchDiscoveryFeed,
  syncDiscoveryItemsToFirestore,
  triggerServerDailyRefresh,
} from '../services/discoveryService';
import type {
  ActorProfile,
  AdminSourceType,
  AnimeItem,
  CastMember,
  ContentStatus,
  DiscoveryMediaItem,
  DiscoverySectionId,
  Episode,
  HeroConfig,
  HomeSectionConfigItem,
  IframeCompatibilityMode,
  IframeProviderProfile,
  ImportEngineStatus,
  ImportLogRecord,
  LiveChannel,
  LiveCountrySummary,
  LiveTvEngineStatus,
  Movie,
  MovieRegion,
  ProviderType,
  Season,
  Series,
  SeriesRegion,
  ServerReport,
  ServicesDiagnosticsResponse,
  SourceAuditLog,
  SourceTestResult,
  SystemSettings,
  UserProfile,
  VideoProvider,
  VideoSource,
} from '../types/streaming';

type AdminTab =
  | 'overview'
  | 'content'
  | 'animeLibrary'
  | 'importCenter'
  | 'episodes'
  | 'sources'
  | 'liveChannels'
  | 'providers'
  | 'users'
  | 'settings';

export const AdminDashboard: React.FC = () => {
  const {
    user,
    isAdmin,
    lang,
    setLanguage,
    navigate,
    movies,
    series,
    animeList,
    featured,
    discoverySections,
    liveChannels,
    excludedLiveChannelIds,
    refreshLiveChannels,
    categories,
    settings,
    serverConfig,
    refreshServerConfig,
    refreshDiscoverySections,
    flushImportQueueBatch,
    openAuthModal,
  } = useApp();

  const [tab, setTab] = useState<AdminTab>('overview');
  const [usersList, setUsersList] = useState<UserProfile[]>([]);
  const [providers, setProviders] = useState<VideoProvider[]>([]);
  const [allSources, setAllSources] = useState<VideoSource[]>([]);
  const [allEpisodesIndex, setAllEpisodesIndex] = useState<Map<string, Episode>>(new Map());
  const [auditLogs, setAuditLogs] = useState<SourceAuditLog[]>([]);
  const [serverReports, setServerReports] = useState<ServerReport[]>([]);
  const [reportFilter, setReportFilter] = useState<'all' | 'open' | 'resolved' | 'dismissed'>('all');
  const [reportsLoading, setReportsLoading] = useState(false);

  // Persistent Auto-Import Center state
  const [importStatus, setImportStatus] = useState<ImportEngineStatus | null>(null);
  const [importLogs, setImportLogs] = useState<ImportLogRecord[]>([]);
  const [importLoading, setImportLoading] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importIntervalDraft, setImportIntervalDraft] = useState(60);
  const [importBatchDraft, setImportBatchDraft] = useState(20);
  const [importCountryFilter, setImportCountryFilter] = useState('all');
  const [importGenreFilter, setImportGenreFilter] = useState<number>(28);
  const [importYearFilter, setImportYearFilter] = useState<number>(2026);

  const [statusBanner, setStatusBanner] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // TMDB Importer state
  const [tmdbType, setTmdbType] = useState<'movie' | 'tv'>('movie');
  const [tmdbRegion, setTmdbRegion] = useState<string>('all');
  const [tmdbPage, setTmdbPage] = useState<number>(1);
  const [runDiscoveryOnImport, setRunDiscoveryOnImport] = useState<boolean>(true);
  const [tmdbHealth, setTmdbHealth] = useState<{ ok: boolean; error?: string } | null>(null);

  // Trakt + Modern Discovery Importer state
  const [traktHealth, setTraktHealth] = useState<{ ok: boolean; error?: string } | null>(null);
  const [modernSection, setModernSection] = useState<DiscoverySectionId>('trakt_trending_movies');
  const [modernPage, setModernPage] = useState<number>(1);

  // Archive Importer state
  const [archivePage, setArchivePage] = useState<number>(1);
  const [archiveCollection, setArchiveCollection] = useState<'feature_films' | 'animationandcartoons'>('feature_films');

  // AniList Quick Importer state
  const [aniQuery, setAniQuery] = useState('');
  const [aniPreview, setAniPreview] = useState<AnimeItem[]>([]);

  // Full Paginated ANIME LIBRARY tab state
  const [aniLibQuery, setAniLibQuery] = useState('');
  const [aniLibSort, setAniLibSort] = useState<'POPULARITY_DESC' | 'SCORE_DESC' | 'START_DATE_DESC' | 'TRENDING_DESC'>('POPULARITY_DESC');
  const [aniLibGenre, setAniLibGenre] = useState('');
  const [aniLibYear, setAniLibYear] = useState('');
  const [aniLibStatus, setAniLibStatus] = useState('');
  const [aniLibPage, setAniLibPage] = useState(1);
  const [aniLibItems, setAniLibItems] = useState<AnimeItem[]>([]);
  const [aniLibPageInfo, setAniLibPageInfo] = useState<{
    total: number;
    perPage: number;
    currentPage: number;
    lastPage: number;
    hasNextPage: boolean;
  }>({ total: 0, perPage: 24, currentPage: 1, lastPage: 1, hasNextPage: false });
  const [aniLibGenres, setAniLibGenres] = useState<string[]>([
    'Action',
    'Adventure',
    'Comedy',
    'Drama',
    'Fantasy',
    'Horror',
    'Mystery',
    'Psychological',
    'Romance',
    'Sci-Fi',
    'Slice of Life',
    'Sports',
    'Supernatural',
    'Thriller',
  ]);
  const [aniLibLoading, setAniLibLoading] = useState(false);
  const [aniLibSelectedIds, setAniLibSelectedIds] = useState<Set<number>>(new Set());
  const [aniLibImportingIds, setAniLibImportingIds] = useState<Set<number>>(new Set());
  const [aniLibBulkBusy, setAniLibBulkBusy] = useState(false);
  const [aniLibEpisodeCounts, setAniLibEpisodeCounts] = useState<Record<string, number>>({});
  const aniLibFetchSeqRef = useRef(0);

  // Category form
  const [catSlug, setCatSlug] = useState('');
  const [catNameAr, setCatNameAr] = useState('');
  const [catNameEn, setCatNameEn] = useState('');

  // Provider form
  const [provName, setProvName] = useState('');
  const [provKey, setProvKey] = useState('');
  const [provType, setProvType] = useState<ProviderType>('hls_feed');
  const [provUrl, setProvUrl] = useState('');
  const [provDesc, setProvDesc] = useState('');

  // Settings form & V7.2 Hero / Home Sections / Services Diagnostics state
  const [settingsDraft, setSettingsDraft] = useState<SystemSettings>(settings);
  const [heroCfgDraft, setHeroCfgDraft] = useState<HeroConfig>({
    ...DEFAULT_HERO_CONFIG,
    durationMs: settings.heroAutoAdvanceMs || 7000,
  });
  const [homeSectionsDraft, setHomeSectionsDraft] = useState<HomeSectionConfigItem[]>(DEFAULT_HOME_SECTIONS);
  const [servicesDiag, setServicesDiag] = useState<ServicesDiagnosticsResponse | null>(null);
  const [servicesDiagLoading, setServicesDiagLoading] = useState(false);

  // V8.5/V8.8 Dual-Admin UID Authorization & Firestore Save/Publish Diagnostics
  const [uidLookupInput, setUidLookupInput] = useState('');
  const [uidInspectBusy, setUidInspectBusy] = useState(false);
  const [uidInspectResult, setUidInspectResult] = useState<AdminUidInspectionResult | null>(null);
  const [uidActionBusy, setUidActionBusy] = useState(false);
  const [writeDiagBusy, setWriteDiagBusy] = useState(false);
  const [writeDiagReport, setWriteDiagReport] = useState<AdminWriteDiagnosticsReport | null>(null);

  // Unified 8-Tab Content Editor + Global Admin Search Engine + Diagnostics state
  const [unifiedEditorState, setUnifiedEditorState] = useState<{
    open: boolean;
    kind: 'movie' | 'series';
    work: Movie | Series | null;
    isPersisted?: boolean;
  }>({ open: false, kind: 'movie', work: null, isPersisted: true });
  const [adminSearchQuery, setAdminSearchQuery] = useState('');
  const [debouncedAdminSearch, setDebouncedAdminSearch] = useState('');
  const [globalSearchFilter, setGlobalSearchFilter] = useState<'all' | 'movie' | 'series' | 'anime' | 'live' | 'external'>('all');
  const [serverSearchItems, setServerSearchItems] = useState<AdminSearchLightItem[]>([]);
  const [serverSearchTotal, setServerSearchTotal] = useState(0);
  const [serverSearchNextCursor, setServerSearchNextCursor] = useState<number | null>(null);
  const [serverSearchHasMore, setServerSearchHasMore] = useState(false);
  const [serverSearchCounts, setServerSearchCounts] = useState<{ local: number; ui_external: number; remote_external: number }>({
    local: 0,
    ui_external: 0,
    remote_external: 0,
  });
  const [serverSearchLoading, setServerSearchLoading] = useState(false);
  const [serverSearchLoadingMore, setServerSearchLoadingMore] = useState(false);
  const [serverSearchError, setServerSearchError] = useState('');
  const searchAbortRef = useRef<AbortController | null>(null);
  const globalSearchClientCacheRef = useRef(
    new Map<string, { expiresAt: number; items: AdminSearchLightItem[]; total: number; nextCursor: number | null; hasMore: boolean; counts: { local: number; ui_external: number; remote_external: number } }>()
  );
  const [anilistUiItems, setAnilistUiItems] = useState<AnimeItem[]>([]);
  const [openingExternalKey, setOpeningExternalKey] = useState<string | null>(null);
  const [storedActors, setStoredActors] = useState<ActorProfile[]>([]);
  const [repairPreview, setRepairPreview] = useState<ClassificationRepairPreviewItem[] | null>(null);
  const [repairBusy, setRepairBusy] = useState(false);
  const [visDiagReport, setVisDiagReport] = useState<ContentVisibilityDiagnosticReport | null>(null);
  const [visDiagLoading, setVisDiagLoading] = useState(false);
  const [visDiagBusyId, setVisDiagBusyId] = useState<string | null>(null);
  const [visDiagFilter, setVisDiagFilter] = useState<'all' | ContentVisibilityDiagnosticItem['type']>('all');
  const [backfillBusy, setBackfillBusy] = useState(false);
  const [enrichProgress, setEnrichProgress] = useState<BatchEnrichProgress | null>(null);
  const enrichAbortRef = useRef<AbortController | null>(null);
  const [imagePerfSnap, setImagePerfSnap] = useState<ImageMetricsSnapshot>(() => getImageMetricsSnapshot());

  // Catalog table filter & server-side cursor pagination
  const [catalogSearch, setCatalogSearch] = useState('');
  const [debouncedCatalogSearch, setDebouncedCatalogSearch] = useState('');
  const [catalogFilterKind, setCatalogFilterKind] = useState<'all' | 'movie' | 'series' | 'anime'>('all');
  const [catalogCursor, setCatalogCursor] = useState(0);
  const [catalogCursorStack, setCatalogCursorStack] = useState<number[]>([]);
  const [catalogNextCursor, setCatalogNextCursor] = useState<number | null>(null);
  const [catalogServerItems, setCatalogServerItems] = useState<AdminSearchLightItem[]>([]);
  const [catalogServerTotal, setCatalogServerTotal] = useState(0);
  const [catalogServerLoading, setCatalogServerLoading] = useState(false);
  const [catalogReloadSeq, setCatalogReloadSeq] = useState(0);
  const [catalogForceRefreshNext, setCatalogForceRefreshNext] = useState(false);
  const catalogAbortRef = useRef<AbortController | null>(null);

  // Manual Add / Edit Anime modal state
  const [animeDraft, setAnimeDraft] = useState<{
    id?: string;
    anilistId: number;
    titleAr: string;
    titleEn: string;
    titleRomaji: string;
    titleNative: string;
    airingStatus: string;
    seasonsCount: number;
    episodesCount: number;
    releaseYear: number;
    genres: string;
    overviewAr: string;
    overviewEn: string;
    posterPath: string;
    backdropPath: string;
    trailerKey: string;
    status: ContentStatus;
  } | null>(null);
  const [animeSaving, setAnimeSaving] = useState(false);

  // Video Sources Manager + Diagnostics state (P0 Fix: NO silent fallback to movies[0])
  const [sourcesView, setSourcesView] = useState<'manage' | 'diagnostics' | 'reports'>('manage');
  const [srcContentType, setSrcContentType] = useState<'movie' | 'series' | 'anime'>('movie');
  const [srcWorkSearch, setSrcWorkSearch] = useState('');
  const [srcWorkId, setSrcWorkId] = useState('');
  const [srcEpisodes, setSrcEpisodes] = useState<Episode[]>([]);
  const [srcEpisodesLoading, setSrcEpisodesLoading] = useState(false);
  const [srcEpisodeId, setSrcEpisodeId] = useState('');
  const [srcAttached, setSrcAttached] = useState<VideoSource[]>([]);
  const [srcLoading, setSrcLoading] = useState(false);
  const [editingSourceId, setEditingSourceId] = useState<string | null>(null);
  const [srcProviderName, setSrcProviderName] = useState('Server 1');
  const [srcType, setSrcType] = useState<AdminSourceType>('direct');
  const [srcUrl, setSrcUrl] = useState('');
  const [srcQuality, setSrcQuality] = useState('1080p');
  const [srcLanguage, setSrcLanguage] = useState('ar');
  const [srcSubtitle, setSrcSubtitle] = useState('');
  const [srcSortOrder, setSrcSortOrder] = useState(10);
  const [srcNotes, setSrcNotes] = useState('');
  const [srcIframeMode, setSrcIframeMode] = useState<IframeCompatibilityMode>('auto');
  const [srcSandboxNote, setSrcSandboxNote] = useState('');
  const [srcIsActive, setSrcIsActive] = useState(true);
  const [srcIsDefault, setSrcIsDefault] = useState(false);
  const [srcTesting, setSrcTesting] = useState(false);
  const [srcSaving, setSrcSaving] = useState(false);
  const [srcTestResult, setSrcTestResult] = useState<SourceTestResult | null>(null);
  const [srcPreviewOpen, setSrcPreviewOpen] = useState(false);
  const [srcPreviewDiag, setSrcPreviewDiag] = useState<UniversalPlayerDiagnostics | null>(null);
  const [testModalSource, setTestModalSource] = useState<VideoSource | null>(null);
  const [testModalDiag, setTestModalDiag] = useState<UniversalPlayerDiagnostics | null>(null);
  const loadSourcesSeqRef = useRef(0);
  const loadEpisodesSeqRef = useRef(0);

  // V4.0 Iframe Compatibility Manager state
  const [iframeProfilesDraft, setIframeProfilesDraft] = useState<IframeProviderProfile[]>(DEFAULT_IFRAME_PROFILES);
  const [iframeHostInput, setIframeHostInput] = useState('');
  const [iframeModeInput, setIframeModeInput] = useState<IframeCompatibilityMode>('strict_sandbox');
  const [iframeNoteInput, setIframeNoteInput] = useState('');
  const [iframeTestUrlInput, setIframeTestUrlInput] = useState('');
  const [iframeTestBusy, setIframeTestBusy] = useState(false);
  const [iframeTestResult, setIframeTestResult] = useState<SourceTestResult | null>(null);

  // Manual Re-link Modal State (Diagnostics)
  const [relinkTarget, setRelinkTarget] = useState<VideoSource | null>(null);
  const [relinkKind, setRelinkKind] = useState<'movie' | 'series' | 'anime'>('movie');
  const [relinkWorkId, setRelinkWorkId] = useState('');
  const [relinkEpisodes, setRelinkEpisodes] = useState<Episode[]>([]);
  const [relinkEpisodeId, setRelinkEpisodeId] = useState('');
  const [relinkReason, setRelinkReason] = useState('');
  const [relinkBusy, setRelinkBusy] = useState(false);

  // Seasons & Episodes Manager State
  const [epMgrKind, setEpMgrKind] = useState<'series' | 'anime'>('series');
  const [epMgrSeriesId, setEpMgrSeriesId] = useState('');
  const [epMgrSeasons, setEpMgrSeasons] = useState<Season[]>([]);
  const [epMgrEpisodes, setEpMgrEpisodes] = useState<Episode[]>([]);
  const [epMgrLoading, setEpMgrLoading] = useState(false);
  const [seasonNumInput, setSeasonNumInput] = useState(1);
  const [seasonNameArInput, setSeasonNameArInput] = useState('');
  const [seasonNameEnInput, setSeasonNameEnInput] = useState('');
  const [editingEpisodeId, setEditingEpisodeId] = useState<string | null>(null);
  const [epSeasonIdInput, setEpSeasonIdInput] = useState('');
  const [epNumberInput, setEpNumberInput] = useState(1);
  const [epNameArInput, setEpNameArInput] = useState('');
  const [epNameEnInput, setEpNameEnInput] = useState('');
  const [epStillInput, setEpStillInput] = useState('');
  const [epRuntimeInput, setEpRuntimeInput] = useState(45);
  const [epOverviewArInput, setEpOverviewArInput] = useState('');
  const [epIsActiveInput, setEpIsActiveInput] = useState(true);

  // Live TV Engine Status & Global Search selection
  const [liveEngineStatus, setLiveEngineStatus] = useState<LiveTvEngineStatus | null>(null);
  const [liveEngineLoading, setLiveEngineLoading] = useState(false);
  const [liveEngineBusy, setLiveEngineBusy] = useState(false);
  const [liveCountries, setLiveCountries] = useState<LiveCountrySummary[]>([]);
  const [selectedGlobalLiveChannel, setSelectedGlobalLiveChannel] = useState<LiveChannel | null>(null);

  useEffect(() => {
    setSettingsDraft(settings);
    setHeroCfgDraft(parseHeroConfig(settings.heroConfigJson, settings.heroAutoAdvanceMs));
    try {
      if (settings.homeSectionsJson) {
        const parsedHome = JSON.parse(settings.homeSectionsJson) as HomeSectionConfigItem[];
        if (Array.isArray(parsedHome) && parsedHome.length > 0) {
          const map = new Map(parsedHome.map((s) => [s.id, s]));
          const merged = DEFAULT_HOME_SECTIONS.map((def) => {
            const ov = map.get(def.id);
            return ov ? { ...def, enabled: ov.enabled !== false, order: typeof ov.order === 'number' ? ov.order : def.order } : def;
          }).sort((a, b) => a.order - b.order);
          setHomeSectionsDraft(merged);
        }
      }
    } catch {
      // keep existing draft
    }
    const parsedProfiles = parseIframeProfilesJson(settings.iframeProfilesJson);
    setIframeProfilesDraft(parsedProfiles.length > 0 ? parsedProfiles : DEFAULT_IFRAME_PROFILES);
  }, [settings]);

  // Clear srcWorkId ONLY when user switches contentType explicitly; never auto-fallback to movies[0]
  const selectedWork = useMemo(() => {
    if (!srcWorkId) return undefined;
    if (srcContentType === 'movie') return movies.find((m) => m.id === srcWorkId);
    if (srcContentType === 'series') return series.find((s) => s.id === srcWorkId);
    return animeList.find((a) => a.id === srcWorkId);
  }, [srcContentType, srcWorkId, movies, series, animeList]);

  // Load episodes when series or anime is selected in Sources Manager
  useEffect(() => {
    if (srcContentType === 'movie' || !srcWorkId) {
      setSrcEpisodes([]);
      setSrcEpisodeId('');
      return;
    }
    const seq = ++loadEpisodesSeqRef.current;
    setSrcEpisodesLoading(true);
    fetchEpisodesBySeries(srcWorkId)
      .then((eps) => {
        if (seq !== loadEpisodesSeqRef.current) return;
        setSrcEpisodes(eps);
        setSrcEpisodeId((prev) => (eps.some((e) => e.id === prev) ? prev : eps[0]?.id || ''));
      })
      .catch(() => {
        if (seq === loadEpisodesSeqRef.current) {
          setSrcEpisodes([]);
          setSrcEpisodeId('');
        }
      })
      .finally(() => {
        if (seq === loadEpisodesSeqRef.current) setSrcEpisodesLoading(false);
      });
  }, [srcContentType, srcWorkId]);

  const activeSourceTargetId =
    srcContentType === 'movie'
      ? srcWorkId
      : srcContentType === 'series'
        ? srcEpisodeId
        : srcEpisodeId || srcWorkId;

  const activeSourceTargetType: 'movie' | 'episode' | 'anime' =
    srcContentType === 'movie'
      ? 'movie'
      : srcContentType === 'series'
        ? 'episode'
        : srcEpisodeId
          ? 'episode'
          : 'anime';

  const loadAttachedSources = async (contentId: string) => {
    const seq = ++loadSourcesSeqRef.current;
    if (!contentId) {
      setSrcAttached([]);
      setSrcLoading(false);
      return;
    }
    setSrcLoading(true);
    try {
      const list = await fetchVideoSourcesForContent(contentId, { includeInactive: true });
      if (seq !== loadSourcesSeqRef.current) return;
      const exactList = list.filter((s) => s.contentId === contentId);
      setSrcAttached(exactList);
      if (!editingSourceId) {
        setSrcProviderName(`Server ${exactList.length + 1}`);
        setSrcSortOrder((exactList.length + 1) * 10);
        setSrcIsDefault(exactList.length === 0);
      }
    } catch (err) {
      console.error('Failed loading sources:', err);
      if (seq === loadSourcesSeqRef.current) setSrcAttached([]);
    } finally {
      if (seq === loadSourcesSeqRef.current) setSrcLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'sources' && sourcesView === 'manage') {
      void loadAttachedSources(activeSourceTargetId);
    }
  }, [tab, sourcesView, activeSourceTargetId]);

  // Seasons & Episodes Manager loader
  const loadEpManagerData = async (seriesId: string) => {
    if (!seriesId) {
      setEpMgrSeasons([]);
      setEpMgrEpisodes([]);
      return;
    }
    setEpMgrLoading(true);
    try {
      const [sList, eList] = await Promise.all([
        fetchSeasonsBySeries(seriesId),
        fetchEpisodesBySeries(seriesId),
      ]);
      setEpMgrSeasons(sList);
      setEpMgrEpisodes(eList);
      if (sList.length > 0 && !sList.some((s) => s.id === epSeasonIdInput)) {
        setEpSeasonIdInput(sList[0].id);
      }
    } finally {
      setEpMgrLoading(false);
    }
  };

  useEffect(() => {
    if (tab === 'episodes' && epMgrSeriesId) {
      void loadEpManagerData(epMgrSeriesId);
    }
  }, [tab, epMgrSeriesId]);

  // Diagnostics helper: index episodes across Firestore when viewing diagnostics
  const loadDiagnosticsData = async () => {
    try {
      const [sList, logs, epSnap] = await Promise.all([
        fetchAllVideoSources(),
        fetchSourceAuditLogs(),
        getDocs(collection(db, 'episodes')),
      ]);
      setAllSources(sList);
      setAuditLogs(logs);
      const map = new Map<string, Episode>();
      for (const d of epSnap.docs) {
        map.set(d.id, { ...(d.data() as Omit<Episode, 'id'>), id: d.id });
      }
      setAllEpisodesIndex(map);
    } catch (err) {
      console.error('Diagnostics load failed:', err);
    }
  };

  useEffect(() => {
    if (tab === 'sources' && sourcesView === 'diagnostics' && isAdmin) {
      void loadDiagnosticsData();
    }
  }, [tab, sourcesView, isAdmin]);

  // Relink modal episodes loader
  useEffect(() => {
    if (!relinkTarget || relinkKind === 'movie' || !relinkWorkId) {
      setRelinkEpisodes([]);
      setRelinkEpisodeId('');
      return;
    }
    fetchEpisodesBySeries(relinkWorkId)
      .then((eps) => {
        setRelinkEpisodes(eps);
        setRelinkEpisodeId(eps[0]?.id || '');
      })
      .catch(() => {
        setRelinkEpisodes([]);
        setRelinkEpisodeId('');
      });
  }, [relinkTarget?.id, relinkKind, relinkWorkId]);

  const loadReportsData = async () => {
    setReportsLoading(true);
    try {
      const list = await fetchServerReports();
      setServerReports(list);
    } catch (err) {
      console.error('Failed loading reports:', err);
    } finally {
      setReportsLoading(false);
    }
  };

  const loadImportCenterData = async () => {
    setImportLoading(true);
    try {
      const [statusResp, logsList] = await Promise.all([
        fetch('/api/import/status').then((r) => (r.ok ? (r.json() as Promise<ImportEngineStatus>) : null)),
        fetchImportLogs(),
      ]);
      if (statusResp) {
        setImportStatus(statusResp);
        setImportIntervalDraft(statusResp.intervalMinutes || 60);
        setImportBatchDraft(statusResp.batchSize || 20);
      }
      setImportLogs(logsList);
    } catch (err) {
      console.error('Import center load failed:', err);
    } finally {
      setImportLoading(false);
    }
  };

  const loadAdminData = async () => {
    try {
      const [uList, pList, sList, rList, aList] = await Promise.all([
        listAllUsers(),
        fetchVideoProviders(),
        fetchAllVideoSources(),
        fetchServerReports(),
        listStoredActors(),
      ]);
      setUsersList(uList);
      setProviders(pList);
      setAllSources(sList);
      setServerReports(rList);
      setStoredActors(aList);
    } catch (err) {
      console.error('Admin load error:', err);
    }
  };

  const checkTmdbHealth = async () => {
    try {
      const resp = await fetch('/api/tmdb/health');
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      setTmdbHealth({ ok: Boolean(resp.ok && data.ok), error: data.error });
    } catch (err) {
      setTmdbHealth({ ok: false, error: err instanceof Error ? err.message : 'Health check failed' });
    }
  };

  const checkTraktHealth = async () => {
    try {
      const resp = await fetch('/api/trakt/health');
      const data = (await resp.json()) as { ok?: boolean; error?: string };
      setTraktHealth({ ok: Boolean(resp.ok && data.ok), error: data.error });
    } catch (err) {
      setTraktHealth({ ok: false, error: err instanceof Error ? err.message : 'Trakt health check failed' });
    }
  };

  const loadAnimeLibrary = async (targetPage = aniLibPage, overrideQuery?: string) => {
    const seq = ++aniLibFetchSeqRef.current;
    setAniLibLoading(true);
    try {
      const qVal = overrideQuery !== undefined ? overrideQuery : aniLibQuery;
      const params = new URLSearchParams({
        page: String(Math.max(1, targetPage)),
        perPage: '24',
        sort: aniLibSort,
      });
      if (qVal.trim()) params.set('q', qVal.trim());
      if (aniLibGenre) params.set('genre', aniLibGenre);
      if (aniLibYear.trim()) params.set('year', aniLibYear.trim());
      if (aniLibStatus) params.set('status', aniLibStatus);

      const [browseResp, epCounts] = await Promise.all([
        fetch(`/api/anilist/browse?${params.toString()}`),
        fetchEpisodeCountsBySeriesMap(),
      ]);
      if (seq !== aniLibFetchSeqRef.current) return;
      setAniLibEpisodeCounts(epCounts);
      if (!browseResp.ok) {
        const errBody = (await browseResp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errBody.error || 'Failed to load AniList catalog');
      }
      const data = (await browseResp.json()) as {
        results?: AnimeItem[];
        pageInfo?: {
          total: number;
          perPage: number;
          currentPage: number;
          lastPage: number;
          hasNextPage: boolean;
        };
        genres?: string[];
      };
      setAniLibItems(data.results || []);
      if (data.pageInfo) setAniLibPageInfo(data.pageInfo);
      if (data.genres?.length) setAniLibGenres(data.genres);
    } catch (err) {
      if (seq === aniLibFetchSeqRef.current) {
        setStatusBanner({
          type: 'err',
          text: err instanceof Error ? err.message : 'AniList browse failed',
        });
      }
    } finally {
      if (seq === aniLibFetchSeqRef.current) setAniLibLoading(false);
    }
  };

  const loadLiveEngineStatus = async () => {
    setLiveEngineLoading(true);
    try {
      const [statusResp, countriesResp] = await Promise.all([
        fetch('/api/livetv/status'),
        fetch('/api/livetv/countries'),
      ]);
      if (statusResp.ok) {
        const data = (await statusResp.json()) as LiveTvEngineStatus;
        setLiveEngineStatus(data);
      }
      if (countriesResp.ok) {
        const cData = (await countriesResp.json()) as { countries?: LiveCountrySummary[] };
        if (Array.isArray(cData.countries)) setLiveCountries(cData.countries);
      }
    } catch {
      // ignore non-fatal
    } finally {
      setLiveEngineLoading(false);
    }
  };

  const loadServicesDiagnostics = async () => {
    if (!user) return;
    setServicesDiagLoading(true);
    try {
      const idToken = await user.getIdToken();
      const resp = await fetch('/api/diagnostics/services', {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      if (resp.ok) {
        const data = (await resp.json()) as ServicesDiagnosticsResponse;
        setServicesDiag(data);
      }
    } catch {
      // non-fatal
    } finally {
      setServicesDiagLoading(false);
    }
  };

  const callLiveEngineAction = async (endpoint: string, body?: Record<string, unknown>) => {
    if (!user) return null;
    setLiveEngineBusy(true);
    setStatusBanner(null);
    try {
      const idToken = await user.getIdToken();
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify(body || {}),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        imported?: number;
        updated?: number;
        total?: number;
        programs?: number;
        programsStored?: number;
        channelsMatched?: number;
        checked?: number;
        healthy?: number;
        retried?: number;
        fixed?: number;
        countriesCount?: number;
        message?: string;
      };
      if (!resp.ok) {
        throw new Error(data.error || `Request failed (${resp.status})`);
      }
      await Promise.all([loadLiveEngineStatus(), refreshLiveChannels()]);
      return data;
    } catch (err) {
      setStatusBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Live TV engine request failed',
      });
      return null;
    } finally {
      setLiveEngineBusy(false);
    }
  };

  useEffect(() => {
    if (isAdmin) {
      void loadAdminData();
      void loadImportCenterData();
      void loadLiveEngineStatus();
      void refreshServerConfig();
      void checkTmdbHealth();
      void checkTraktHealth();
    }
  }, [isAdmin]);

  useEffect(() => {
    if (tab === 'importCenter' && isAdmin) {
      void loadImportCenterData();
    } else if (tab === 'liveChannels' && isAdmin) {
      void loadLiveEngineStatus();
    } else if (tab === 'sources' && sourcesView === 'reports' && isAdmin) {
      void loadReportsData();
    } else if (tab === 'animeLibrary' && isAdmin) {
      void loadAnimeLibrary(aniLibPage);
    } else if (tab === 'settings' && isAdmin) {
      void loadServicesDiagnostics();
    }
  }, [tab, sourcesView, isAdmin, aniLibPage, aniLibSort, aniLibGenre, aniLibYear, aniLibStatus]);

  const analytics = useMemo(() => {
    const totalMovies = movies.length;
    const totalSeries = series.length;
    const totalAnime = animeList.length;
    const totalUsers = usersList.length;
    const totalViews =
      movies.reduce((acc, m) => acc + (m.viewsCount || 0), 0) +
      series.reduce((acc, s) => acc + (s.viewsCount || 0), 0) +
      animeList.reduce((acc, a) => acc + (a.viewsCount || 0), 0);
    const playableCount =
      movies.filter((m) => m.status === 'Available').length +
      series.filter((s) => s.status === 'Available').length +
      animeList.filter((a) => a.status === 'Available').length;
    const unavailableCount =
      movies.filter((m) => m.status === 'Unavailable' || m.status === 'Pending').length +
      series.filter((s) => s.status === 'Unavailable' || s.status === 'Pending').length;
    const topWatchedMovie = [...movies].sort((a, b) => (b.viewsCount || 0) - (a.viewsCount || 0))[0];
    const coveragePct =
      totalMovies + totalSeries + totalAnime > 0
        ? Math.round((playableCount / (totalMovies + totalSeries + totalAnime)) * 100)
        : 0;

    return {
      totalMovies,
      totalSeries,
      totalAnime,
      totalUsers,
      totalViews,
      playableCount,
      unavailableCount,
      topWatchedMovie,
      coveragePct,
    };
  }, [movies, series, animeList, usersList]);

  if (!user || !user.emailVerified) {
    return (
      <main className="min-h-screen bg-[#080808] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#121212] border border-white/10 rounded-2xl p-8 text-center space-y-4">
          <Shield className="w-10 h-10 text-[#E50914] mx-auto" />
          <h1 className="text-xl font-bold text-white">{t(lang, 'adminTitle')}</h1>
          <p className="text-xs text-neutral-400">
            {lang === 'ar' ? 'يرجى تسجيل الدخول بحساب الإدارة للمتابعة.' : 'Sign in with an Administrator account to continue.'}
          </p>
          <button
            type="button"
            onClick={openAuthModal}
            className="px-6 py-2.5 rounded-xl bg-[#E50914] text-white text-sm font-bold"
          >
            {t(lang, 'signIn')}
          </button>
        </div>
      </main>
    );
  }

  if (!isAdmin) {
    return (
      <main className="min-h-screen bg-[#080808] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#121212] border border-white/10 rounded-2xl p-8 text-center space-y-4">
          <Shield className="w-10 h-10 text-[#E50914] mx-auto" />
          <h1 className="text-xl font-bold text-white">
            {lang === 'ar' ? 'صلاحية الإدارة مطلوبة' : 'Administrator Access Required'}
          </h1>
          <p className="text-xs text-neutral-400">
            {lang === 'ar'
              ? 'هذا الحساب لا يملك صلاحية الوصول إلى لوحة التحكم.'
              : 'This account does not have administrator privileges.'}
          </p>
          <button
            type="button"
            onClick={() => navigate({ page: 'home' })}
            className="px-6 py-2.5 rounded-xl bg-white/10 text-white text-sm font-semibold"
          >
            {t(lang, 'navHome')}
          </button>
        </div>
      </main>
    );
  }

  const handleImportArchive = async () => {
    setBusy(true);
    setStatusBanner(null);
    try {
      const res = await importArchiveCatalogMovies(archivePage, archiveCollection);
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم استيراد ${res.imported} فيلماً حقيقياً من Internet Archive مع التحقق من روابط التشغيل.`
            : `Imported ${res.imported} verified films from Internet Archive.`,
      });
      await loadAdminData();
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Archive import error' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportTMDB = async () => {
    setBusy(true);
    setStatusBanner(null);
    try {
      const url = `/api/tmdb/discover?type=${tmdbType}&page=${tmdbPage}&region=${encodeURIComponent(
        tmdbRegion === 'all' ? '' : tmdbRegion
      )}`;
      const resp = await fetch(url);
      const data = (await resp.json()) as {
        code?: string;
        error?: string;
        results?: Array<{ tmdbId: number }>;
      };
      if (!resp.ok) {
        setStatusBanner({
          type: 'err',
          text:
            data.code === 'TMDB_KEY_MISSING'
              ? lang === 'ar'
                ? 'مفتاح TMDB_API_KEY غير مضاف في إعدادات الخادم (Secrets).'
                : 'TMDB_API_KEY is not configured in server Secrets.'
              : data.error || 'TMDB request failed',
        });
        return;
      }

      const existingMovieIds = new Set(movies.map((m) => m.tmdbId));
      const existingSeriesIds = new Set(series.map((s) => s.tmdbId));
      let importedCount = 0;
      let discoveredCount = 0;

      for (const item of (data.results || []).slice(0, 8)) {
        if (tmdbType === 'movie' && existingMovieIds.has(item.tmdbId)) continue;
        if (tmdbType === 'tv' && existingSeriesIds.has(item.tmdbId)) continue;

        const detResp = await fetch(`/api/tmdb/details/${tmdbType}/${item.tmdbId}`);
        if (!detResp.ok) continue;
        const det = await detResp.json();

        if (tmdbType === 'movie') {
          const movieId = await upsertMovieRecord({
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
            originRegion: det.originRegion as MovieRegion,
            genres: det.genres,
            cast: det.cast,
            director: det.director,
            trailerKey: det.trailerKey,
            status: 'Pending',
            viewsCount: 0,
            isFeatured: importedCount === 0,
          });
          importedCount += 1;

          if (runDiscoveryOnImport) {
            const disc = await discoverAndSaveSources(
              {
                contentId: movieId,
                contentType: 'movie',
                titleEn: det.titleEn,
                titleAr: det.titleAr,
                releaseYear: det.releaseYear,
                tmdbId: det.tmdbId,
                imdbId: det.imdbId,
              },
              providers
            );
            if (disc.sourcesFound > 0) discoveredCount += 1;
          }
        } else {
          await upsertSeriesWithSeasons(
            {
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
              originRegion: det.originRegion as SeriesRegion,
              genres: det.genres,
              cast: det.cast,
              creator: det.creator,
              seasonsCount: det.seasonsCount || 0,
              episodesCount: det.episodesCount || 0,
              trailerKey: det.trailerKey,
              status: 'Pending',
              viewsCount: 0,
              isFeatured: importedCount === 0,
            },
            det.seasons || []
          );
          importedCount += 1;
        }
      }

      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم استيراد ${importedCount} عمل جديد من TMDB (دون تكرار) واكتشاف مصادر تشغيل لـ ${discoveredCount} عمل.`
            : `Imported ${importedCount} new TMDB titles (deduplicated) and discovered sources for ${discoveredCount}.`,
      });
      await loadAdminData();
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'TMDB import failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleRefreshTmdbMetadata = async () => {
    setBusy(true);
    setStatusBanner(null);
    try {
      await checkTmdbHealth();
      const res = await refreshTmdbCatalogMetadata(movies, series);
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم تحديث بيانات وصور وإعلانات ${res.updatedMovies} فيلم و${res.updatedSeries} مسلسل من TMDB.`
            : `Refreshed TMDB metadata, images, and trailers for ${res.updatedMovies} movies and ${res.updatedSeries} series.`,
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'TMDB metadata refresh failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportModernSection = async () => {
    setBusy(true);
    setStatusBanner(null);
    try {
      const feed = await fetchDiscoveryFeed({
        section: modernSection,
        page: modernPage,
        limit: 16,
      });
      if (!feed.results.length) {
        setStatusBanner({
          type: 'err',
          text:
            modernSection.startsWith('trakt_') && !feed.traktConfigured
              ? lang === 'ar'
                ? 'مفتاح TRAKT_CLIENT_ID غير مضبوط في إعدادات الخادم (Secrets).'
                : 'TRAKT_CLIENT_ID is not configured in server Secrets.'
              : lang === 'ar'
                ? 'لا توجد نتائج جديدة في هذه الصفحة.'
                : 'No results returned on this page.',
        });
        return;
      }
      const res = await syncDiscoveryItemsToFirestore(feed.results, movies, series, { maxItems: 10 });
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم استيراد ${res.importedMovies} فيلم و${res.importedSeries} مسلسل (تم تخطي ${res.skippedDuplicates} مكرر حسب TMDB ID).`
            : `Imported ${res.importedMovies} movies and ${res.importedSeries} series (${res.skippedDuplicates} TMDB duplicates skipped).`,
      });
      await loadAdminData();
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Modern import failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleDailyDiscoverySync = async () => {
    setBusy(true);
    setStatusBanner(null);
    try {
      await checkTraktHealth();
      await triggerServerDailyRefresh();
      await refreshDiscoverySections();
      const [mFeed, sFeed] = await Promise.all([
        fetchDiscoveryFeed({ section: 'latest_2026_movies', page: 1, limit: 12 }),
        fetchDiscoveryFeed({ section: 'latest_2026_series', page: 1, limit: 12 }),
      ]);
      const res = await syncDiscoveryItemsToFirestore(
        [...mFeed.results, ...sFeed.results],
        movies,
        series,
        { maxItems: 10 }
      );
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم التحديث اليومي بنجاح: إضافة ${res.importedMovies} فيلم و${res.importedSeries} مسلسل لعام 2026.`
            : `Daily sync complete: added ${res.importedMovies} movies and ${res.importedSeries} series.`,
      });
      await loadAdminData();
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Daily sync failed' });
    } finally {
      setBusy(false);
    }
  };

  const importAnimeCandidate = async (item: AnimeItem, makeFeatured = false): Promise<string> => {
    return upsertAnimeRecord(
      {
        ...item,
        id: `anilist_${item.anilistId}`,
        status: 'Pending',
        viewsCount: 0,
        isFeatured: makeFeatured,
      },
      { preserveExistingStatus: true }
    );
  };

  const handleSearchOrImportAnime = async (mode: 'search' | 'trending') => {
    setBusy(true);
    setStatusBanner(null);
    try {
      let candidates: AnimeItem[] = [];
      if (mode === 'search' && aniQuery.trim()) {
        const resp = await fetch(`/api/anilist/search?perPage=24&q=${encodeURIComponent(aniQuery.trim())}`);
        const data = (await resp.json()) as { results?: AnimeItem[] };
        candidates = data.results || [];
      } else {
        const resp = await fetch('/api/anilist/browse?perPage=24&sort=TRENDING_DESC');
        const data = (await resp.json()) as { results?: AnimeItem[] };
        candidates = data.results || [];
      }
      setAniPreview(candidates);
      let imported = 0;
      const existingIds = new Set(animeList.map((a) => a.anilistId));
      for (const item of candidates) {
        if (existingIds.has(item.anilistId)) continue;
        await importAnimeCandidate(item, imported === 0 && animeList.length === 0);
        existingIds.add(item.anilistId);
        imported += 1;
      }
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم استيراد ${imported} أنيمي جديد من أصل ${candidates.length} نتيجة من AniList بدون تكرار.`
            : `Imported ${imported} new anime titles out of ${candidates.length} AniList results (deduplicated).`,
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'AniList import failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportSingleAnimeCard = async (item: AnimeItem) => {
    setAniLibImportingIds((prev) => new Set(prev).add(item.anilistId));
    setStatusBanner(null);
    try {
      const savedId = await importAnimeCandidate(item, animeList.length === 0);
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم استيراد "${item.titleEn || item.titleAr}" إلى Firebase (${savedId}).`
            : `Imported "${item.titleEn || item.titleAr}" to Firebase (${savedId}).`,
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Anime import failed' });
    } finally {
      setAniLibImportingIds((prev) => {
        const next = new Set(prev);
        next.delete(item.anilistId);
        return next;
      });
    }
  };

  const handleBulkImportSelectedAnime = async () => {
    const selectedItems = aniLibItems.filter((a) => aniLibSelectedIds.has(a.anilistId));
    if (selectedItems.length === 0) return;
    setAniLibBulkBusy(true);
    setStatusBanner(null);
    let imported = 0;
    let skipped = 0;
    try {
      const existingIds = new Set(animeList.map((a) => a.anilistId));
      for (const item of selectedItems) {
        if (existingIds.has(item.anilistId)) {
          skipped += 1;
          continue;
        }
        await importAnimeCandidate(item, imported === 0 && animeList.length === 0);
        existingIds.add(item.anilistId);
        imported += 1;
      }
      setAniLibSelectedIds(new Set());
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم استيراد ${imported} أنيمي إلى مكتبة المنصة وتخطي ${skipped} موجود مسبقاً.`
            : `Batch imported ${imported} anime titles (${skipped} already in Firestore).`,
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Batch anime import failed' });
    } finally {
      setAniLibBulkBusy(false);
    }
  };

  const handleManageAnimeFromLibrary = async (item: AnimeItem) => {
    setAniLibImportingIds((prev) => new Set(prev).add(item.anilistId));
    try {
      const existing = animeList.find((a) => a.anilistId === item.anilistId || a.id === `anilist_${item.anilistId}`);
      const targetId = existing?.id || (await importAnimeCandidate(item, false));
      const src = existing || item;
      setAnimeDraft({
        id: targetId,
        anilistId: src.anilistId || item.anilistId,
        titleAr: src.titleAr || src.titleEn,
        titleEn: src.titleEn || src.titleAr,
        titleRomaji: src.titleRomaji || '',
        titleNative: src.titleNative || '',
        airingStatus: src.airingStatus || 'RELEASING',
        seasonsCount: src.seasonsCount || 1,
        episodesCount: src.episodesCount || 12,
        releaseYear: src.releaseYear || 2025,
        genres: (src.genres || []).join(', '),
        overviewAr: src.overviewAr || src.overviewEn || '',
        overviewEn: src.overviewEn || '',
        posterPath: src.posterPath || '',
        backdropPath: src.backdropPath || '',
        trailerKey: src.trailerKey || '',
        status: existing?.status || 'Pending',
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Manage anime failed' });
    } finally {
      setAniLibImportingIds((prev) => {
        const next = new Set(prev);
        next.delete(item.anilistId);
        return next;
      });
    }
  };

  const handleAddEpisodeFromAnimeLibrary = async (item: AnimeItem) => {
    setAniLibImportingIds((prev) => new Set(prev).add(item.anilistId));
    setStatusBanner(null);
    try {
      const existing = animeList.find((a) => a.anilistId === item.anilistId || a.id === `anilist_${item.anilistId}`);
      const animeId = existing?.id || (await importAnimeCandidate(item, false));
      const existingSeasons = await fetchSeasonsBySeries(animeId);
      let firstSeasonId = existingSeasons[0]?.id || '';
      if (!firstSeasonId) {
        firstSeasonId = await upsertSeasonRecord({
          seriesId: animeId,
          seasonNumber: 1,
          nameAr: 'الموسم 1',
          nameEn: 'Season 1',
        });
      }
      setEpMgrKind('anime');
      setEpMgrSeriesId(animeId);
      setEpSeasonIdInput(firstSeasonId);
      setEditingEpisodeId(null);
      setTab('episodes');
      await loadEpManagerData(animeId);
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Prepare episode editor failed' });
    } finally {
      setAniLibImportingIds((prev) => {
        const next = new Set(prev);
        next.delete(item.anilistId);
        return next;
      });
    }
  };

  const handleBatchDiscovery = async () => {
    setBusy(true);
    setStatusBanner(null);
    try {
      const targets = movies.filter((m) => m.status === 'Pending' || m.status === 'Unavailable').slice(0, 12);
      let foundTotal = 0;
      for (const m of targets) {
        const res = await discoverAndSaveSources(
          {
            contentId: m.id,
            contentType: 'movie',
            titleEn: m.titleEn,
            titleAr: m.titleAr,
            releaseYear: m.releaseYear,
            tmdbId: m.tmdbId,
            imdbId: m.imdbId,
          },
          providers
        );
        if (res.sourcesFound > 0) foundTotal += 1;
      }
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `اكتمل فحص ${targets.length} أعمال، وتم العثور على مصادر مرخصة لـ ${foundTotal} منها.`
            : `Scanned ${targets.length} titles and verified licensed sources for ${foundTotal}.`,
      });
      await loadAdminData();
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Discovery failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleReverifyAll = async () => {
    setBusy(true);
    setStatusBanner(null);
    try {
      const updated = await reverifySourcesBatch(allSources.slice(0, 30));
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تمت إعادة فحص ${updated} مصدر تشغيل وتحديث حالة التضمين والصلاحية.`
            : `Re-verified ${updated} playback sources.`,
      });
      await loadAdminData();
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Verify failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!catSlug.trim() || !catNameAr.trim() || !catNameEn.trim()) return;
    await saveCategory({
      slug: catSlug.trim(),
      nameAr: catNameAr.trim(),
      nameEn: catNameEn.trim(),
      mediaType: 'both',
      sortOrder: categories.length + 1,
      isActive: true,
    });
    setCatSlug('');
    setCatNameAr('');
    setCatNameEn('');
  };

  const handleAddProvider = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!provName.trim() || !provKey.trim()) return;
    await upsertVideoProvider({
      name: provName.trim(),
      providerKey: provKey.trim(),
      type: provType,
      apiBaseUrl: provUrl.trim(),
      requiresApiKey: false,
      supportsEmbed: true,
      isEnabled: true,
      priority: providers.length + 1,
      description: provDesc.trim(),
    });
    setProvName('');
    setProvKey('');
    setProvUrl('');
    setProvDesc('');
    await loadAdminData();
  };

  const buildSafeSettingsPayload = (override?: Partial<SystemSettings>): SystemSettings => {
    const rawCache = Number(override?.cacheVersion ?? settingsDraft.cacheVersion ?? 1);
    const boundedCache = String(
      Number.isFinite(rawCache) && rawCache >= 1 ? Math.min(100000, Math.floor(rawCache)) : 1
    );
    return {
      ...settingsDraft,
      heroAutoAdvanceMs: heroCfgDraft.durationMs || settingsDraft.heroAutoAdvanceMs || 7000,
      heroConfigJson: JSON.stringify(heroCfgDraft).slice(0, 15000),
      homeSectionsJson: JSON.stringify(
        homeSectionsDraft.map((s, idx) => ({ ...s, order: idx + 1 }))
      ).slice(0, 15000),
      iframeProfilesJson: serializeIframeProfilesJson(iframeProfilesDraft).slice(0, 15000),
      ...override,
      cacheVersion: boundedCache,
    };
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const payload = buildSafeSettingsPayload();
      setSettingsDraft(payload);
      await saveSystemSettings(payload);
      setStatusBanner({
        type: 'ok',
        text: lang === 'ar' ? 'تم حفظ إعدادات المنصة والبانر والأقسام بنجاح' : 'Platform settings saved',
      });
    } catch (err) {
      setStatusBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save settings',
      });
    } finally {
      setBusy(false);
    }
  };

  // Sources form helpers (scoped to target work)
  const resetSourceForm = (nextTargetSourceCount = srcAttached.length) => {
    setEditingSourceId(null);
    setSrcProviderName(`Server ${nextTargetSourceCount + 1}`);
    setSrcType('direct');
    setSrcUrl('');
    setSrcQuality('1080p');
    setSrcLanguage('ar');
    setSrcSubtitle('');
    setSrcSortOrder((nextTargetSourceCount + 1) * 10);
    setSrcNotes('');
    setSrcIframeMode('auto');
    setSrcSandboxNote('');
    setSrcIsActive(true);
    setSrcIsDefault(nextTargetSourceCount === 0);
    setSrcTestResult(null);
    setSrcPreviewDiag(null);
  };

  const openManageSourcesFor = (
    kind: 'movie' | 'series' | 'anime',
    id: string,
    explicitEpisodeId?: string
  ) => {
    setSourcesView('manage');
    setSrcContentType(kind);
    setSrcWorkId(id);
    setSrcEpisodeId(explicitEpisodeId || '');
    resetSourceForm(0);
    setTab('sources');
  };

  const startEditingSource = (s: VideoSource) => {
    const resolvedType: AdminSourceType =
      s.sourceType ||
      (s.streamType === 'external' || s.verificationStatus === 'external_only'
        ? 'external'
        : s.streamType === 'embed' || s.streamType === 'youtube'
          ? 'embed'
          : 'direct');
    setEditingSourceId(s.id);
    setSrcProviderName(s.providerName || 'Server 1');
    setSrcType(resolvedType);
    setSrcUrl(s.sourceUrl || s.playbackUrl || s.embedUrl || s.externalUrl || '');
    setSrcQuality(s.quality || '1080p');
    setSrcLanguage(s.language || 'ar');
    setSrcSubtitle(s.subtitle || '');
    setSrcSortOrder(typeof s.sortOrder === 'number' ? s.sortOrder : 10);
    setSrcNotes(s.adminNotes || '');
    setSrcIframeMode(s.iframeMode || 'auto');
    setSrcSandboxNote(s.sandboxNote || '');
    setSrcIsActive(s.isActive !== false);
    setSrcIsDefault(Boolean(s.isDefault));
    setSrcTestResult(null);
    setSrcPreviewDiag(null);
  };

  const handleApproveIframeHost = async (
    hostPattern: string,
    mode: Exclude<IframeCompatibilityMode, 'auto'> = 'verified_unsandboxed'
  ) => {
    const cleanHost = hostPattern.trim().toLowerCase();
    if (!cleanHost) return;
    const nextProfiles = [
      ...iframeProfilesDraft.filter((p) => p.hostPattern.toLowerCase() !== cleanHost),
      {
        hostPattern: cleanHost,
        mode,
        note: 'Approved via Admin Test Player',
        updatedAt: new Date().toISOString(),
      },
    ];
    setIframeProfilesDraft(nextProfiles);
    const payload = buildSafeSettingsPayload({
      iframeProfilesJson: serializeIframeProfilesJson(nextProfiles).slice(0, 15000),
    });
    setSettingsDraft(payload);
    await saveSystemSettings(payload);
    setStatusBanner({
      type: 'ok',
      text:
        lang === 'ar'
          ? `تم اعتماد النطاق (${cleanHost}) بوضع ${mode} وحفظه في الإعدادات.`
          : `Approved host (${cleanHost}) with mode ${mode}.`,
    });
  };

  const handleTestSourceUrl = async (overrideUrl?: string, overrideType?: AdminSourceType) => {
    const urlToTest = (overrideUrl ?? srcUrl).trim();
    const typeToTest = overrideType ?? srcType;
    if (!urlToTest) return;
    setSrcTesting(true);
    setSrcTestResult(null);
    try {
      const res = await testVideoSourceOnServer(urlToTest, typeToTest);
      setSrcTestResult(res);
    } catch (err) {
      setSrcTestResult({
        ok: false,
        isVerified: false,
        allowEmbed: false,
        verificationStatus: 'broken',
        detectedStreamType: 'external',
        normalizedUrl: urlToTest,
        message: err instanceof Error ? err.message : 'Test failed',
      });
    } finally {
      setSrcTesting(false);
    }
  };

  const handleSaveVideoSource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSourceTargetId || !selectedWork || !srcUrl.trim() || !user) {
      setStatusBanner({
        type: 'err',
        text:
          lang === 'ar'
            ? 'يرجى اختيار العمل المستهدف والتأكد من مطابقة المعرف قبل حفظ مصدر المشاهدة.'
            : 'Please select a valid target work before saving a video source.',
      });
      return;
    }

    setSrcSaving(true);
    setStatusBanner(null);
    try {
      const targetDisplayTitle =
        (lang === 'ar' ? selectedWork.titleAr : selectedWork.titleEn) ||
        selectedWork.titleEn ||
        selectedWork.titleAr;

      const verifStatus: 'valid' | 'broken' | 'external_only' | 'unverified' =
        srcTestResult &&
        !srcTestResult.ok &&
        srcTestResult.serverCheckStatus !== 'http_403_waf' &&
        srcType !== 'external'
          ? 'broken'
          : srcType === 'external'
            ? 'external_only'
            : srcType === 'embed'
              ? srcTestResult?.ok
                ? 'valid'
                : 'unverified'
              : 'valid';

      const result = await saveVideoSourceRecord(
        {
          id: editingSourceId || undefined,
          contentId: activeSourceTargetId,
          contentType: activeSourceTargetType,
          parentSeriesId: srcContentType !== 'movie' ? srcWorkId : undefined,
          tmdbId: selectedWork.tmdbId,
          imdbId: selectedWork.imdbId,
          providerId: 'manual_admin',
          providerName: srcProviderName.trim() || `Server ${srcAttached.length + 1}`,
          sourceType: srcType,
          sourceUrl: srcUrl.trim(),
          quality: srcQuality.trim() || '1080p',
          language: srcLanguage.trim() || 'ar',
          subtitle: srcSubtitle.trim(),
          isActive: srcIsActive,
          isDefault: srcIsDefault,
          sortOrder: srcSortOrder,
          adminNotes: srcNotes.trim(),
          iframeMode: srcIframeMode,
          sandboxNote: srcSandboxNote.trim() || undefined,
          matchedTitle: selectedWork.titleEn || selectedWork.titleAr,
          matchedYear: selectedWork.releaseYear,
          verificationStatus: verifStatus,
          isVerified:
            srcType === 'direct'
              ? !srcTestResult || srcTestResult.ok || srcTestResult.serverCheckStatus === 'http_403_waf'
              : Boolean(srcTestResult?.ok),
        },
        user.uid
      );

      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم ربط مصدر التشغيل بالعمل: "${targetDisplayTitle}" (${result.contentId}) — الحالة: ${result.status}`
            : `Saved & linked source (${result.id}) to "${targetDisplayTitle}" (${result.contentId}) — Status: ${result.status}`,
      });
      resetSourceForm(srcAttached.length + (editingSourceId ? 0 : 1));
      await Promise.all([loadAttachedSources(activeSourceTargetId), loadAdminData()]);
    } catch (err) {
      setStatusBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save video source',
      });
    } finally {
      setSrcSaving(false);
    }
  };

  const handleReorderAttachedSource = async (index: number, delta: -1 | 1) => {
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= srcAttached.length) return;
    const copy = [...srcAttached];
    const [moved] = copy.splice(index, 1);
    copy.splice(nextIdx, 0, moved);
    setSrcAttached(copy);
    await updateVideoSourceSortOrders(copy);
    await loadAttachedSources(activeSourceTargetId);
  };

  // Diagnostics Mapping Resolver
  const resolveSourceMapping = (src: VideoSource) => {
    if (src.contentType === 'movie') {
      const m = movies.find((x) => x.id === src.contentId);
      if (m) {
        return {
          valid: true,
          resolvedLabel: `${lang === 'ar' ? m.titleAr : m.titleEn} (${m.releaseYear})`,
        };
      }
      return { valid: false, resolvedLabel: lang === 'ar' ? 'فيلم غير موجود' : 'Missing Movie Doc' };
    }
    if (src.contentType === 'anime') {
      const a = animeList.find((x) => x.id === src.contentId);
      if (a) {
        return {
          valid: true,
          resolvedLabel: `${lang === 'ar' ? a.titleAr : a.titleEn} (${a.releaseYear})`,
        };
      }
      return { valid: false, resolvedLabel: lang === 'ar' ? 'أنيمي غير موجود' : 'Missing Anime Doc' };
    }
    const ep = allEpisodesIndex.get(src.contentId);
    if (ep) {
      const parent = series.find((s) => s.id === ep.seriesId) || animeList.find((a) => a.id === ep.seriesId);
      return {
        valid: true,
        resolvedLabel: `${parent ? (lang === 'ar' ? parent.titleAr : parent.titleEn) : ep.seriesId} · S${ep.seasonNumber}E${ep.episodeNumber}`,
      };
    }
    return { valid: false, resolvedLabel: lang === 'ar' ? 'حلقة غير موجودة' : 'Missing Episode Doc' };
  };

  const handleConfirmRelink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!relinkTarget || !user || !relinkWorkId) return;
    const nextContentId =
      relinkKind === 'movie'
        ? relinkWorkId
        : relinkKind === 'series'
          ? relinkEpisodeId
          : relinkEpisodeId || relinkWorkId;
    const nextContentType: 'movie' | 'episode' | 'anime' =
      relinkKind === 'movie' ? 'movie' : relinkKind === 'series' ? 'episode' : relinkEpisodeId ? 'episode' : 'anime';

    if (!nextContentId) return;
    setRelinkBusy(true);
    try {
      const targetWork =
        relinkKind === 'movie'
          ? movies.find((m) => m.id === relinkWorkId)
          : relinkKind === 'series'
            ? series.find((s) => s.id === relinkWorkId)
            : animeList.find((a) => a.id === relinkWorkId);

      await relinkVideoSourceRecord(
        relinkTarget,
        nextContentId,
        nextContentType,
        user.uid,
        relinkReason.trim() || 'Manual Admin Diagnostics Re-link',
        targetWork?.titleEn || targetWork?.titleAr
      );
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم إعادة ربط المصدر (${relinkTarget.providerName}) إلى ${nextContentId} وتسجيل العملية في سجل التدقيق.`
            : `Re-linked ${relinkTarget.providerName} to ${nextContentId} and recorded audit log.`,
      });
      setRelinkTarget(null);
      setRelinkReason('');
      await loadDiagnosticsData();
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Re-link failed' });
    } finally {
      setRelinkBusy(false);
    }
  };

  // Seasons & Episodes Handlers
  const handleSaveSeason = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!epMgrSeriesId) return;
    setBusy(true);
    try {
      await upsertSeasonRecord({
        seriesId: epMgrSeriesId,
        seasonNumber: seasonNumInput,
        nameAr: seasonNameArInput || `الموسم ${seasonNumInput}`,
        nameEn: seasonNameEnInput || `Season ${seasonNumInput}`,
      });
      setSeasonNameArInput('');
      setSeasonNameEnInput('');
      await loadEpManagerData(epMgrSeriesId);
      setStatusBanner({
        type: 'ok',
        text: lang === 'ar' ? `تم حفظ الموسم ${seasonNumInput} مع الحفاظ على الحلقات والمصادر.` : `Saved Season ${seasonNumInput}.`,
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Season save failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEpisode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!epMgrSeriesId || !epSeasonIdInput) return;
    setBusy(true);
    try {
      const seasonObj = epMgrSeasons.find((s) => s.id === epSeasonIdInput);
      await upsertEpisodeRecord({
        id: editingEpisodeId || undefined,
        seriesId: epMgrSeriesId,
        seasonId: epSeasonIdInput,
        seasonNumber: seasonObj?.seasonNumber || 1,
        episodeNumber: epNumberInput,
        nameAr: epNameArInput || `الحلقة ${epNumberInput}`,
        nameEn: epNameEnInput || `Episode ${epNumberInput}`,
        overviewAr: epOverviewArInput,
        stillPath: epStillInput,
        runtime: epRuntimeInput,
        isActive: epIsActiveInput,
      });
      setEditingEpisodeId(null);
      setEpNumberInput((n) => n + 1);
      setEpNameArInput('');
      setEpNameEnInput('');
      setEpStillInput('');
      setEpOverviewArInput('');
      setEpIsActiveInput(true);
      await loadEpManagerData(epMgrSeriesId);
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? 'تم حفظ الحلقة مع الحفاظ على createdAt ومصادر المشاهدة المرتبطة بها.'
            : 'Saved episode while preserving createdAt and existing video sources.',
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Episode save failed' });
    } finally {
      setBusy(false);
    }
  };

  // Live TV actions are encapsulated in AdminLiveChannelsPanel component.

  // Debounce Global Admin Search & load complete Firestore catalog on demand
  useEffect(() => {
    const tmr = window.setTimeout(() => {
      setDebouncedAdminSearch(adminSearchQuery.trim());
    }, 260);
    return () => window.clearTimeout(tmr);
  }, [adminSearchQuery]);

  useEffect(() => {
    const tmr = window.setTimeout(() => {
      setDebouncedCatalogSearch(catalogSearch.trim());
      setCatalogCursor(0);
      setCatalogCursorStack([]);
    }, 260);
    return () => window.clearTimeout(tmr);
  }, [catalogSearch]);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    fetch('/api/anilist/sections')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { sections?: Record<string, AnimeItem[]> } | null) => {
        if (cancelled || !data?.sections) return;
        const map = new Map<number, AnimeItem>();
        for (const list of Object.values(data.sections)) {
          if (!Array.isArray(list)) continue;
          for (const a of list) {
            if (a.anilistId && !map.has(a.anilistId)) map.set(a.anilistId, a);
          }
        }
        setAnilistUiItems(Array.from(map.values()));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isAdmin]);

  // Server-Side Scaled Global Admin Search (Indexed Firestore + UI Feeds + TMDB/AniList, AbortController + Search Cache)
  useEffect(() => {
    const q = debouncedAdminSearch.trim();
    if (q.length < 2) {
      searchAbortRef.current?.abort();
      setServerSearchItems([]);
      setServerSearchTotal(0);
      setServerSearchNextCursor(null);
      setServerSearchHasMore(false);
      setServerSearchCounts({ local: 0, ui_external: 0, remote_external: 0 });
      setServerSearchError('');
      setServerSearchLoading(false);
      return;
    }

    const cacheKey = `${globalSearchFilter}:${normalizeSearchText(q)}`;
    const clientHit = globalSearchClientCacheRef.current.get(cacheKey);
    if (clientHit && Date.now() < clientHit.expiresAt) {
      setServerSearchItems(clientHit.items);
      setServerSearchTotal(clientHit.total);
      setServerSearchNextCursor(clientHit.nextCursor);
      setServerSearchHasMore(clientHit.hasMore);
      setServerSearchCounts(clientHit.counts);
      setServerSearchError('');
      setServerSearchLoading(false);
      return;
    }

    searchAbortRef.current?.abort();
    const controller = new AbortController();
    searchAbortRef.current = controller;
    setServerSearchLoading(true);
    setServerSearchError('');

    searchAdminCatalogOnServer({
      query: q,
      kindFilter: globalSearchFilter,
      limit: 36,
      cursor: 0,
      includeRemote: true,
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        setServerSearchItems(res.items);
        setServerSearchTotal(res.totalMatched);
        setServerSearchNextCursor(res.nextCursor);
        setServerSearchHasMore(res.hasMore);
        setServerSearchCounts(res.countsBySection);
        if (globalSearchClientCacheRef.current.size > 40) {
          const oldest = globalSearchClientCacheRef.current.keys().next().value;
          if (oldest) globalSearchClientCacheRef.current.delete(oldest);
        }
        globalSearchClientCacheRef.current.set(cacheKey, {
          expiresAt: Date.now() + 25_000,
          items: res.items,
          total: res.totalMatched,
          nextCursor: res.nextCursor,
          hasMore: res.hasMore,
          counts: res.countsBySection,
        });
      })
      .catch((err) => {
        if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) return;
        setServerSearchError(err instanceof Error ? err.message : 'Search failed');
      })
      .finally(() => {
        if (!controller.signal.aborted) setServerSearchLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [debouncedAdminSearch, globalSearchFilter]);

  const handleLoadMoreGlobalSearch = async () => {
    if (!serverSearchHasMore || serverSearchNextCursor === null || serverSearchLoadingMore) return;
    const q = debouncedAdminSearch.trim();
    if (q.length < 2) return;
    setServerSearchLoadingMore(true);
    try {
      const res = await searchAdminCatalogOnServer({
        query: q,
        kindFilter: globalSearchFilter,
        limit: 36,
        cursor: serverSearchNextCursor,
        includeRemote: true,
      });
      setServerSearchItems((prev) => {
        const seen = new Set(prev.map((x) => `${x.section}_${x.kind}_${x.id}`));
        const appended = res.items.filter((x) => !seen.has(`${x.section}_${x.kind}_${x.id}`));
        return [...prev, ...appended];
      });
      setServerSearchNextCursor(res.nextCursor);
      setServerSearchHasMore(res.hasMore);
    } catch (err) {
      setServerSearchError(err instanceof Error ? err.message : 'Load more failed');
    } finally {
      setServerSearchLoadingMore(false);
    }
  };

  // Server-Side Cursor-Paginated Unified Catalog Table (tab === 'content')
  useEffect(() => {
    if (!isAdmin || tab !== 'content') return;
    catalogAbortRef.current?.abort();
    const controller = new AbortController();
    catalogAbortRef.current = controller;
    setCatalogServerLoading(true);
    const shouldRefresh = catalogForceRefreshNext;
    if (shouldRefresh) setCatalogForceRefreshNext(false);

    searchAdminCatalogOnServer({
      query: debouncedCatalogSearch,
      kindFilter: catalogFilterKind,
      limit: 40,
      cursor: catalogCursor,
      includeRemote: false,
      refresh: shouldRefresh,
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        setCatalogServerItems(res.items);
        setCatalogServerTotal(res.totalMatched);
        setCatalogNextCursor(res.nextCursor);
      })
      .catch(() => {
        // Fallback smoothly to in-context loaded catalog slice on abort/transient failure
        if (controller.signal.aborted) return;
      })
      .finally(() => {
        if (!controller.signal.aborted) setCatalogServerLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [isAdmin, tab, debouncedCatalogSearch, catalogFilterKind, catalogCursor, catalogReloadSeq, catalogForceRefreshNext]);

  const openExternalWorkInUnifiedEditor = async (entry: {
    kind: 'movie' | 'series' | 'anime';
    id: string;
    tmdbId?: number;
    anilistId?: number;
    payload?: DiscoveryMediaItem | AnimeItem;
  }) => {
    setOpeningExternalKey(`${entry.kind}_${entry.id}`);
    setAdminSearchQuery('');
    try {
      const lookup = await getFirestoreDocByCanonicalId(
        entry.kind,
        entry.id,
        entry.kind === 'anime' ? entry.anilistId : entry.tmdbId
      );
      if (lookup.exists && lookup.item) {
        if (entry.kind === 'anime') {
          const a = lookup.item as AnimeItem;
          setAnimeDraft({
            id: a.id,
            anilistId: a.anilistId || 0,
            titleAr: a.titleAr || '',
            titleEn: a.titleEn || '',
            titleRomaji: a.titleRomaji || '',
            titleNative: a.titleNative || '',
            airingStatus: a.airingStatus || '',
            seasonsCount: a.seasonsCount || 1,
            episodesCount: a.episodesCount || 12,
            releaseYear: a.releaseYear || 2025,
            genres: (a.genres || []).join(', '),
            overviewAr: a.overviewAr || '',
            overviewEn: a.overviewEn || '',
            posterPath: a.posterPath || '',
            backdropPath: a.backdropPath || '',
            trailerKey: a.trailerKey || '',
            status: a.status,
          });
        } else {
          setUnifiedEditorState({
            open: true,
            kind: entry.kind,
            work: lookup.item as Movie | Series,
            isPersisted: true,
          });
        }
        return;
      }

      if (entry.kind === 'anime' && entry.anilistId) {
        const detResp = await fetch(`/api/anilist/details/${entry.anilistId}`);
        const det = detResp.ok ? ((await detResp.json()) as Partial<AnimeItem>) : (entry.payload as Partial<AnimeItem>);
        setAnimeDraft({
          id: resolveCanonicalWorkId('anime', { anilistId: entry.anilistId }),
          anilistId: entry.anilistId,
          titleAr: det?.titleAr || det?.titleEn || '',
          titleEn: det?.titleEn || det?.titleAr || '',
          titleRomaji: det?.titleRomaji || '',
          titleNative: det?.titleNative || '',
          airingStatus: det?.airingStatus || 'FINISHED',
          seasonsCount: Number(det?.seasonsCount || 1),
          episodesCount: Number(det?.episodesCount || 12),
          releaseYear: Number(det?.releaseYear || 2025),
          genres: (det?.genres || []).join(', '),
          overviewAr: det?.overviewAr || '',
          overviewEn: det?.overviewEn || '',
          posterPath: det?.posterPath || '',
          backdropPath: det?.backdropPath || '',
          trailerKey: det?.trailerKey || '',
          status: 'Pending',
        });
        return;
      }

      if (entry.tmdbId && entry.tmdbId > 0) {
        const mediaType = entry.kind === 'series' ? 'tv' : 'movie';
        const detResp = await fetch(`/api/tmdb/details/${mediaType}/${entry.tmdbId}`);
        const det = detResp.ok ? await detResp.json() : null;
        const d = (entry.payload as DiscoveryMediaItem | undefined);
        const canonicalId = resolveCanonicalWorkId(entry.kind, { tmdbId: entry.tmdbId });

        if (entry.kind === 'movie') {
          const work: Movie = {
            id: canonicalId,
            tmdbId: entry.tmdbId,
            imdbId: det?.imdbId || d?.imdbId || '',
            traktId: d?.traktId || 0,
            titleAr: det?.titleAr || d?.titleAr || d?.titleEn || '',
            titleEn: det?.titleEn || d?.titleEn || d?.titleAr || '',
            overviewAr: det?.overviewAr || d?.overviewAr || '',
            overviewEn: det?.overviewEn || d?.overviewEn || '',
            posterPath: det?.posterPath || d?.posterPath || '',
            backdropPath: det?.backdropPath || d?.backdropPath || '',
            posterFallbackUrls: det?.posterFallbackUrls || [],
            backdropFallbackUrls: det?.backdropFallbackUrls || [],
            releaseDate: det?.releaseDate || d?.releaseDate || '',
            releaseYear: Number(det?.releaseYear || d?.releaseYear || 2025),
            runtime: Number(det?.runtime || d?.runtime || 105),
            voteAverage: Number(det?.voteAverage ?? d?.voteAverage ?? 0),
            popularity: Number(det?.popularity ?? d?.popularity ?? 10),
            originalLanguage: det?.originalLanguage || d?.originalLanguage || 'en',
            countries: det?.countries || d?.countries || [],
            productionCountries: (det?.countries || d?.countries || []).join(', '),
            originRegion: (det?.originRegion || d?.originRegion || 'foreign') as MovieRegion,
            genres: det?.genres || d?.genres || [],
            cast: det?.cast || [],
            castProfiles: det?.castProfiles || [],
            crewProfiles: det?.crewProfiles || [],
            director: det?.director || '',
            writer: det?.writer || '',
            productionCompany: det?.productionCompany || '',
            trailerKey: det?.trailerKey || '',
            trailers: Array.isArray(det?.trailers) ? det.trailers : [],
            status: 'Pending',
            viewsCount: 0,
            isFeatured: false,
          };
          setUnifiedEditorState({ open: true, kind: 'movie', work, isPersisted: false });
        } else {
          const work: Series = {
            id: canonicalId,
            tmdbId: entry.tmdbId,
            imdbId: det?.imdbId || d?.imdbId || '',
            traktId: d?.traktId || 0,
            titleAr: det?.titleAr || d?.titleAr || d?.titleEn || '',
            titleEn: det?.titleEn || d?.titleEn || d?.titleAr || '',
            overviewAr: det?.overviewAr || d?.overviewAr || '',
            overviewEn: det?.overviewEn || d?.overviewEn || '',
            posterPath: det?.posterPath || d?.posterPath || '',
            backdropPath: det?.backdropPath || d?.backdropPath || '',
            posterFallbackUrls: det?.posterFallbackUrls || [],
            backdropFallbackUrls: det?.backdropFallbackUrls || [],
            firstAirDate: det?.releaseDate || d?.releaseDate || '',
            releaseYear: Number(det?.releaseYear || d?.releaseYear || 2025),
            voteAverage: Number(det?.voteAverage ?? d?.voteAverage ?? 0),
            popularity: Number(det?.popularity ?? d?.popularity ?? 10),
            originalLanguage: det?.originalLanguage || d?.originalLanguage || 'en',
            countries: det?.countries || d?.countries || [],
            productionCountries: (det?.countries || d?.countries || []).join(', '),
            originRegion: (det?.originRegion || d?.originRegion || 'foreign') as SeriesRegion,
            genres: det?.genres || d?.genres || [],
            cast: det?.cast || [],
            castProfiles: det?.castProfiles || [],
            crewProfiles: det?.crewProfiles || [],
            creator: det?.creator || det?.director || '',
            writer: det?.writer || '',
            productionCompany: det?.productionCompany || '',
            seasonsCount: Number(det?.seasonsCount || 1),
            episodesCount: Number(det?.episodesCount || 0),
            trailerKey: det?.trailerKey || '',
            trailers: Array.isArray(det?.trailers) ? det.trailers : [],
            status: 'Pending',
            viewsCount: 0,
            isFeatured: false,
          };
          setUnifiedEditorState({ open: true, kind: 'series', work, isPersisted: false });
        }
      }
    } catch (err) {
      setStatusBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed hydrating external item',
      });
    } finally {
      setOpeningExternalKey(null);
    }
  };

  const openSearchLightItemInEditor = async (item: AdminSearchLightItem) => {
    setOpeningExternalKey(`${item.kind}_${item.id}`);
    setAdminSearchQuery('');
    try {
      if (item.kind === 'actor') {
        navigate({ page: 'actor', id: item.id });
        return;
      }
      if (item.kind === 'live') {
        const ch = liveChannels.find((c) => c.id === item.id);
        if (ch) setSelectedGlobalLiveChannel(ch);
        setTab('liveChannels');
        return;
      }
      if (item.section !== 'local') {
        await openExternalWorkInUnifiedEditor({
          kind: item.kind,
          id: item.id,
          tmdbId: item.tmdbId,
          anilistId: item.anilistId,
        });
        return;
      }
      const lookup = await getFirestoreDocByCanonicalId(
        item.kind,
        item.id,
        item.kind === 'anime' ? item.anilistId : item.tmdbId
      );
      if (lookup.exists && lookup.item) {
        if (item.kind === 'anime') {
          const a = lookup.item as AnimeItem;
          setAnimeDraft({
            id: a.id,
            anilistId: a.anilistId || 0,
            titleAr: a.titleAr || '',
            titleEn: a.titleEn || '',
            titleRomaji: a.titleRomaji || '',
            titleNative: a.titleNative || '',
            airingStatus: a.airingStatus || '',
            seasonsCount: a.seasonsCount || 1,
            episodesCount: a.episodesCount || 12,
            releaseYear: a.releaseYear || 2025,
            genres: (a.genres || []).join(', '),
            overviewAr: a.overviewAr || '',
            overviewEn: a.overviewEn || '',
            posterPath: a.posterPath || '',
            backdropPath: a.backdropPath || '',
            trailerKey: a.trailerKey || '',
            status: a.status,
          });
        } else {
          setUnifiedEditorState({
            open: true,
            kind: item.kind,
            work: lookup.item as Movie | Series,
            isPersisted: true,
          });
        }
      } else {
        await openExternalWorkInUnifiedEditor({
          kind: item.kind,
          id: item.id,
          tmdbId: item.tmdbId,
          anilistId: item.anilistId,
        });
      }
    } finally {
      setOpeningExternalKey(null);
    }
  };

  const adminSearchSections = useMemo(() => {
    const local = serverSearchItems.filter((x) => x.section === 'local');
    const uiExternal = serverSearchItems.filter((x) => x.section === 'ui_external');
    const remoteExternal = serverSearchItems.filter((x) => x.section === 'remote_external');
    return {
      local,
      uiExternal,
      remoteExternal,
      total: serverSearchTotal,
    };
  }, [serverSearchItems, serverSearchTotal]);

  const handleRunVisibilityDiagnostics = async () => {
    setVisDiagLoading(true);
    setStatusBanner(null);
    try {
      const report = await runContentVisibilityDiagnostics({
        discoverySections,
        anilistItems: anilistUiItems,
        visibleMovieIds: new Set(movies.map((m) => m.id)),
        visibleSeriesIds: new Set(series.map((s) => s.id)),
      });
      setVisDiagReport(report);
    } catch (err) {
      setStatusBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Diagnostics failed',
      });
    } finally {
      setVisDiagLoading(false);
    }
  };

  const handleApplySingleVisibilityFix = async (item: ContentVisibilityDiagnosticItem) => {
    setVisDiagBusyId(item.id);
    setStatusBanner(null);
    try {
      const msg = await applyContentVisibilityDiagnosticFix(item);
      setStatusBanner({ type: 'ok', text: msg });
      const refreshed = await runContentVisibilityDiagnostics({
        discoverySections,
        anilistItems: anilistUiItems,
        visibleMovieIds: new Set(movies.map((m) => m.id)),
        visibleSeriesIds: new Set(series.map((s) => s.id)),
      });
      setVisDiagReport(refreshed);
    } catch (err) {
      setStatusBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Fix failed',
      });
    } finally {
      setVisDiagBusyId(null);
    }
  };

  const handlePreviewClassificationRepair = () => {
    const items = previewContentClassificationsRepair(movies, series);
    setRepairPreview(items);
    if (items.length === 0) {
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? 'جميع التصنيفات والدول سليمة بالفعل (0 أعمال بحاجة لتصحيح).'
            : 'All content classifications and ISO countries are already clean (0 repairs needed).',
      });
    }
  };

  const handleApplyClassificationRepair = async () => {
    if (!repairPreview || repairPreview.length === 0) return;
    setRepairBusy(true);
    setStatusBanner(null);
    try {
      const updated = await applyContentClassificationsRepair(repairPreview);
      setRepairPreview(null);
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم تصحيح تصنيفات والدول ISO لـ ${updated} عمل بنجاح دون المساس بالسيرفرات أو الحقول المقفلة.`
            : `Repaired classifications & ISO countries for ${updated} works cleanly.`,
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Repair failed' });
    } finally {
      setRepairBusy(false);
    }
  };

  const handleBatchBackfillCastAndTrailers = async (resetCheckpoint = false) => {
    if (!user) return;
    if (backfillBusy) {
      enrichAbortRef.current?.abort();
      return;
    }
    const ctrl = new AbortController();
    enrichAbortRef.current = ctrl;
    setBackfillBusy(true);
    setStatusBanner(null);
    try {
      const prog = await runBatchLibraryMetadataAndCastEnrichment({
        moviesList: movies,
        seriesList: series,
        getIdToken: () => user.getIdToken(),
        signal: ctrl.signal,
        resetCheckpoint,
        limitPerRun: 40,
        onProgress: (p) => setEnrichProgress(p),
      });
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `اكتمل إكمال صور الممثلين والمؤلفين والإعلانات: تم إثراء ${prog.enriched} عمل ومزامنة ${prog.actorsSynced} بروفايل (متبقي من أصل ${prog.totalTargets}).`
            : `Enriched ${prog.enriched} works and synced ${prog.actorsSynced} cast/crew portraits cleanly.`,
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Backfill failed' });
    } finally {
      setBackfillBusy(false);
      enrichAbortRef.current = null;
    }
  };

  const handlePinWorkInHero = async (workId: string, _kind: 'movie' | 'series', pin: boolean) => {
    const nextPinned = pin
      ? Array.from(new Set([workId, ...(heroCfgDraft.pinnedIds || [])]))
      : (heroCfgDraft.pinnedIds || []).filter((id) => id !== workId);
    const nextHeroCfg: HeroConfig = { ...heroCfgDraft, pinnedIds: nextPinned };
    setHeroCfgDraft(nextHeroCfg);
    const payload = buildSafeSettingsPayload({
      heroConfigJson: JSON.stringify(nextHeroCfg).slice(0, 15000),
    });
    setSettingsDraft(payload);
    await saveSystemSettings(payload);
    setStatusBanner({
      type: 'ok',
      text: lang === 'ar' ? 'تم تحديث تثبيت العمل في البانر الرئيسي (Hero Slider).' : 'Updated Hero Slider pin.',
    });
  };

  const handleSaveAnimeDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!animeDraft || (!animeDraft.titleAr.trim() && !animeDraft.titleEn.trim())) return;
    setAnimeSaving(true);
    setStatusBanner(null);
    try {
      const genresArr = animeDraft.genres.split(',').map((g) => g.trim()).filter(Boolean);
      await upsertAnimeRecord(
        {
          id: animeDraft.id,
          anilistId: Number(animeDraft.anilistId) || 0,
          titleAr: animeDraft.titleAr.trim() || animeDraft.titleEn.trim(),
          titleEn: animeDraft.titleEn.trim() || animeDraft.titleAr.trim(),
          titleRomaji: animeDraft.titleRomaji.trim(),
          titleNative: animeDraft.titleNative.trim(),
          airingStatus: animeDraft.airingStatus.trim(),
          seasonsCount: Math.max(1, Number(animeDraft.seasonsCount) || 1),
          episodesCount: Math.max(0, Number(animeDraft.episodesCount) || 0),
          releaseYear: Number(animeDraft.releaseYear) || 2025,
          genres: genresArr.length ? genresArr : ['Anime'],
          studios: [],
          overviewAr: animeDraft.overviewAr.trim(),
          overviewEn: animeDraft.overviewEn.trim(),
          posterPath: animeDraft.posterPath.trim(),
          backdropPath: animeDraft.backdropPath.trim(),
          trailerKey: animeDraft.trailerKey.trim(),
          voteAverage: 0,
          popularity: 0,
          status: animeDraft.status,
          viewsCount: 0,
          isFeatured: false,
          manualOverride: true,
        },
        { isManualEdit: true }
      );
      setStatusBanner({
        type: 'ok',
        text: lang === 'ar' ? 'تم حفظ بيانات الأنيمي وحمايتها من الاستبدال التلقائي.' : 'Anime metadata saved and protected.',
      });
      setAnimeDraft(null);
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Anime save failed' });
    } finally {
      setAnimeSaving(false);
    }
  };

  const handleRefreshAnilistForDraft = async () => {
    if (!animeDraft || !animeDraft.anilistId) return;
    setAnimeSaving(true);
    try {
      const resp = await fetch(`/api/anilist/details/${animeDraft.anilistId}`);
      if (!resp.ok) throw new Error('AniList lookup failed');
      const data = (await resp.json()) as { anime?: AnimeItem };
      if (!data.anime) throw new Error('Anime not found on AniList');
      const a = data.anime;
      setAnimeDraft((prev) =>
        prev
          ? {
              ...prev,
              titleAr: prev.titleAr || a.titleAr,
              titleEn: a.titleEn || prev.titleEn,
              titleRomaji: a.titleRomaji || prev.titleRomaji,
              titleNative: a.titleNative || prev.titleNative,
              airingStatus: a.airingStatus || prev.airingStatus,
              episodesCount: a.episodesCount || prev.episodesCount,
              overviewEn: a.overviewEn || prev.overviewEn,
              posterPath: a.posterPath || prev.posterPath,
              backdropPath: a.backdropPath || prev.backdropPath,
              trailerKey: a.trailerKey || prev.trailerKey,
              genres: a.genres?.length ? a.genres.join(', ') : prev.genres,
            }
          : null
      );
      setStatusBanner({
        type: 'ok',
        text: lang === 'ar' ? 'تم تحديث بيانات AniList في النموذج. اضغط حفظ للتثبيت.' : 'AniList metadata refreshed into form.',
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'AniList refresh failed' });
    } finally {
      setAnimeSaving(false);
    }
  };

  const handleCreateSeasonOne = async () => {
    if (!epMgrSeriesId) return;
    setBusy(true);
    try {
      await upsertSeasonRecord({
        seriesId: epMgrSeriesId,
        seasonNumber: 1,
        nameAr: 'الموسم 1',
        nameEn: 'Season 1',
      });
      await loadEpManagerData(epMgrSeriesId);
      setStatusBanner({
        type: 'ok',
        text: lang === 'ar' ? 'تم إنشاء الموسم 1 بنجاح.' : 'Season 1 created.',
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Season 1 creation failed' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportRun = async (opts: {
    mode: 'all' | 'new' | 'country' | 'year' | 'genre' | 'series' | 'anime';
    country?: string;
    year?: number;
    genreId?: number;
  }) => {
    if (!user) return;
    setImportBusy(true);
    setStatusBanner(null);
    try {
      const token = await user.getIdToken();
      const resp = await fetch('/api/import/run', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          mode: opts.mode,
          batchSize: importBatchDraft,
          country: opts.country,
          year: opts.year,
          genreId: opts.genreId,
        }),
      });
      const crawlRes = (await resp.json()) as {
        ok?: boolean;
        bucket?: string;
        stagedNow?: number;
        skippedNow?: number;
        error?: string;
      };
      if (!resp.ok || crawlRes.error) {
        throw new Error(crawlRes.error || 'Import crawl failed');
      }

      const flushed = await flushImportQueueBatch(importBatchDraft);
      await loadImportCenterData();
      setStatusBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `اكتملت الدفعة (${crawlRes.bucket}): استيراد ${flushed.imported} عمل، تخطي ${flushed.skipped} مكرر، المتبقي بالطابور ${flushed.remaining}.`
            : `Batch (${crawlRes.bucket}) finished: imported ${flushed.imported}, skipped ${flushed.skipped} duplicates, queue remaining ${flushed.remaining}.`,
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Import run failed' });
    } finally {
      setImportBusy(false);
    }
  };

  const handleToggleImportPause = async (pause: boolean) => {
    if (!user) return;
    setImportBusy(true);
    try {
      const token = await user.getIdToken();
      await fetch(pause ? '/api/import/pause' : '/api/import/resume', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (importStatus) {
        await saveImportJobState({
          autoImportEnabled: pause ? importStatus.autoImportEnabled : true,
          paused: pause,
          intervalMinutes: importIntervalDraft,
          batchSize: importBatchDraft,
          totalImported: importStatus.totalAcknowledged,
          totalSkipped: importStatus.totalSkipped,
          totalFailed: importStatus.totalFailed,
          lastRunAt: importStatus.lastRunAt || '',
          status: pause ? 'paused' : 'active',
        });
      }
      await loadImportCenterData();
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed updating scheduler state' });
    } finally {
      setImportBusy(false);
    }
  };

  const handleSaveImportSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setImportBusy(true);
    try {
      const token = await user.getIdToken();
      await fetch('/api/import/settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          autoImportEnabled: importStatus?.autoImportEnabled ?? true,
          intervalMinutes: importIntervalDraft,
          batchSize: importBatchDraft,
        }),
      });
      await saveImportJobState({
        autoImportEnabled: importStatus?.autoImportEnabled ?? true,
        paused: importStatus?.paused ?? false,
        intervalMinutes: importIntervalDraft,
        batchSize: importBatchDraft,
        totalImported: importStatus?.totalAcknowledged ?? 0,
        totalSkipped: importStatus?.totalSkipped ?? 0,
        totalFailed: importStatus?.totalFailed ?? 0,
        lastRunAt: importStatus?.lastRunAt || '',
        status: importStatus?.paused ? 'paused' : 'active',
      });
      await loadImportCenterData();
      setStatusBanner({
        type: 'ok',
        text: lang === 'ar' ? 'تم حفظ إعدادات المجدول وحجم الدفعة.' : 'Import scheduler settings saved.',
      });
    } catch (err) {
      setStatusBanner({ type: 'err', text: err instanceof Error ? err.message : 'Failed saving import settings' });
    } finally {
      setImportBusy(false);
    }
  };

  const openReportTargetInSources = (rep: ServerReport) => {
    const isEp = rep.contentType === 'episode';
    let targetKind: 'movie' | 'series' | 'anime' =
      rep.contentType === 'anime' ? 'anime' : rep.contentType === 'series' ? 'series' : 'movie';
    let workId = rep.contentId;
    let episodeId = rep.episodeId || '';

    if (isEp) {
      episodeId = rep.episodeId || rep.contentId;
      const matchedEp = allEpisodesIndex.get(episodeId);
      if (matchedEp) {
        workId = matchedEp.seriesId;
        const isAnimeParent = animeList.some((a) => a.id === workId);
        targetKind = isAnimeParent ? 'anime' : 'series';
      } else {
        targetKind = 'series';
      }
    }
    openManageSourcesFor(targetKind, workId, episodeId || undefined);
  };

  const openReportsCount = serverReports.filter((r) => r.status === 'open').length;

  const navTabs: Array<{ id: AdminTab; label: string; icon: React.ReactNode }> = [
    { id: 'overview', label: t(lang, 'adminOverview'), icon: <Activity className="w-4 h-4" /> },
    { id: 'content', label: t(lang, 'adminContent'), icon: <Film className="w-4 h-4" /> },
    { id: 'animeLibrary', label: t(lang, 'animeLibrary'), icon: <Sparkles className="w-4 h-4" /> },
    { id: 'importCenter', label: t(lang, 'importCenter'), icon: <Download className="w-4 h-4" /> },
    { id: 'episodes', label: t(lang, 'seasonsEpisodesManager'), icon: <ListVideo className="w-4 h-4" /> },
    { id: 'sources', label: t(lang, 'videoSourcesManager'), icon: <Link2 className="w-4 h-4" /> },
    { id: 'liveChannels', label: t(lang, 'adminLiveChannels'), icon: <Radio className="w-4 h-4" /> },
    { id: 'providers', label: t(lang, 'adminProviders'), icon: <Video className="w-4 h-4" /> },
    { id: 'users', label: t(lang, 'adminUsers'), icon: <Users className="w-4 h-4" /> },
    { id: 'settings', label: t(lang, 'adminSettings'), icon: <Settings className="w-4 h-4" /> },
  ];

  const validSourcesCount = allSources.filter((s) => s.verificationStatus === 'valid').length;
  const brokenOrExternalCount = allSources.filter((s) => s.verificationStatus !== 'valid').length;

  // Prepare searchable options while ALWAYS preserving currently selected work in option list
  const targetPool = srcContentType === 'movie' ? movies : srcContentType === 'series' ? series : animeList;
  const filteredTargets = targetPool.filter((item) => {
    if (item.id === srcWorkId) return true;
    const q = srcWorkSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      (item.titleAr || '').toLowerCase().includes(q) ||
      (item.titleEn || '').toLowerCase().includes(q) ||
      item.id.toLowerCase().includes(q) ||
      String(item.tmdbId || '').includes(q)
    );
  });

  return (
    <div className="min-h-screen bg-[#080808] text-white flex flex-col lg:flex-row overflow-x-hidden">
      {/* Sidebar */}
      <aside className="w-full lg:w-64 bg-[#121212] border-b lg:border-b-0 lg:border-e border-white/10 p-4 flex flex-col justify-between shrink-0">
        <div className="space-y-6">
          <div className="flex items-center justify-between px-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#E50914] flex items-center justify-center font-extrabold text-sm">
                ▶
              </div>
              <span className="font-extrabold text-lg tracking-tight">{settings.platformName}</span>
            </div>
            <button
              type="button"
              onClick={() => void setLanguage(lang === 'ar' ? 'en' : 'ar')}
              className="px-2 py-1 text-[11px] bg-white/5 border border-white/10 rounded"
            >
              {lang === 'ar' ? 'EN' : 'AR'}
            </button>
          </div>

          <nav className="flex lg:flex-col gap-1.5 overflow-x-auto no-scrollbar">
            {navTabs.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-colors ${
                  tab === item.id
                    ? 'bg-[#E50914] text-white'
                    : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                }`}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            ))}
          </nav>
        </div>

        <button
          type="button"
          onClick={() => navigate({ page: 'home' })}
          className="mt-4 lg:mt-0 flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-neutral-200"
        >
          {lang === 'ar' ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
          <span>{lang === 'ar' ? 'العودة إلى المنصة' : 'Back to Storefront'}</span>
        </button>
      </aside>

      {/* Main Content */}
      <main className="flex-1 min-w-0 p-3 sm:p-8 max-w-6xl space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/10 pb-4">
          <h1 className="text-2xl font-extrabold text-white">{t(lang, 'adminTitle')}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setUnifiedEditorState({ open: true, kind: 'movie', work: null })}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'إضافة فيلم / مسلسل' : 'Add Movie / Series'}</span>
            </button>
            <span className="text-xs text-neutral-400">{user.email}</span>
          </div>
        </div>

        {/* Global 3-Section Admin Search Engine (Firestore + UI Feeds + Live External Search) */}
        <div className="relative">
          <Search className="w-4 h-4 text-neutral-400 absolute start-3.5 top-3.5 pointer-events-none" />
          <input
            type="text"
            value={adminSearchQuery}
            onChange={(e) => setAdminSearchQuery(e.target.value)}
            placeholder={
              lang === 'ar'
                ? 'محرك البحث الإداري الشامل: عنوان عربي/إنجليزي، TMDB/IMDb/Trakt ID، سنة، تصنيف، دولة، ممثل، مخرج أو قناة...'
                : 'Global Admin Search: AR/EN title, TMDB/IMDb/Trakt ID, year, genre, country, cast, director or live channel...'
            }
            className="w-full bg-[#121212] border border-white/15 focus:border-[#E50914] rounded-xl ps-10 pe-9 py-2.5 text-xs sm:text-sm text-white outline-none"
          />
          {adminSearchQuery && (
            <button
              type="button"
              onClick={() => setAdminSearchQuery('')}
              className="absolute end-3 top-3 text-neutral-400 hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          )}

          {adminSearchQuery.trim().length >= 2 && (
            <div className="absolute z-40 mt-2 inset-x-0 bg-[#141414] border border-white/15 rounded-2xl shadow-2xl max-h-[75vh] overflow-y-auto p-3 space-y-3">
              {/* Filter bar + loading states */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
                <div className="flex flex-wrap items-center gap-1.5">
                  {([
                    { id: 'all', label: lang === 'ar' ? 'الكل' : 'All' },
                    { id: 'movie', label: lang === 'ar' ? 'أفلام' : 'Movies' },
                    { id: 'series', label: lang === 'ar' ? 'مسلسلات' : 'Series' },
                    { id: 'anime', label: lang === 'ar' ? 'أنيمي' : 'Anime' },
                    { id: 'live', label: lang === 'ar' ? 'قنوات' : 'Live TV' },
                    { id: 'external', label: lang === 'ar' ? 'خارجي فقط' : 'External Only' },
                  ] as const).map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      onClick={() => setGlobalSearchFilter(f.id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                        globalSearchFilter === f.id
                          ? 'bg-[#E50914] text-white'
                          : 'bg-white/5 text-neutral-300 hover:bg-white/10'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-neutral-400 tabular-nums">
                  {serverSearchLoading && (
                    <span className="text-amber-300 me-2">
                      {lang === 'ar' ? 'جاري البحث على الخادم...' : 'Searching server...'}
                    </span>
                  )}
                  {lang === 'ar' ? `${adminSearchSections.total} نتيجة` : `${adminSearchSections.total} matches`}
                </span>
              </div>

              {serverSearchError && (
                <div className="p-2.5 rounded-xl bg-red-500/10 border border-red-500/25 text-[11px] text-red-300">
                  {serverSearchError}
                </div>
              )}

              {adminSearchSections.total === 0 && !serverSearchLoading ? (
                <div className="p-4 text-xs text-neutral-400 text-center">
                  {lang === 'ar' ? 'لا توجد نتائج مطابقة في المكتبة المحلية أو المصادر الخارجية.' : 'No matching local or external results.'}
                </div>
              ) : (
                (() => {
                  const renderRow = (res: AdminSearchLightItem) => {
                    const isExt = res.section !== 'local';
                    const isOpening = openingExternalKey === `${res.kind}_${res.id}`;
                    const displayTitle =
                      (lang === 'ar' ? res.titleAr || res.titleEn : res.titleEn || res.titleAr) || res.id;
                    const badgeLabel =
                      res.section === 'local'
                        ? res.kind === 'movie'
                          ? 'Firestore Movie'
                          : res.kind === 'series'
                            ? 'Firestore Series'
                            : res.kind === 'anime'
                              ? 'Firestore Anime'
                              : res.kind === 'live'
                                ? 'Live Channel'
                                : 'Actor'
                        : res.sourceLabel || 'External';

                    return (
                      <div
                        key={`${res.section}_${res.kind}_${res.id}`}
                        className="px-2 sm:px-3 py-2 rounded-xl flex flex-wrap sm:flex-nowrap items-center gap-2 sm:gap-3 hover:bg-white/[0.06] transition-colors"
                      >
                        <button
                          type="button"
                          onClick={() => void openSearchLightItemInEditor(res)}
                          className="flex-1 min-w-0 flex items-center gap-2.5 text-start"
                        >
                          <div className="w-9 h-11 rounded-lg overflow-hidden bg-neutral-900 shrink-0">
                            <SmartImage src={res.posterPath || res.backdropPath} alt={displayTitle} className="w-full h-full object-cover" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-xs font-bold text-white truncate">{displayTitle}</p>
                            <p className="text-[11px] text-neutral-400 truncate">{res.subtitle}</p>
                          </div>
                        </button>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-mono ${
                              isExt ? 'bg-sky-500/20 text-sky-300' : 'bg-emerald-500/20 text-emerald-300'
                            }`}
                          >
                            {badgeLabel}
                          </span>
                          <button
                            type="button"
                            disabled={isOpening}
                            onClick={() => void openSearchLightItemInEditor(res)}
                            className="px-2.5 py-1 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-[11px] font-bold disabled:opacity-50"
                          >
                            {isOpening
                              ? '...'
                              : isExt
                                ? lang === 'ar'
                                  ? res.kind === 'movie'
                                    ? 'إدارة هذا الفيلم'
                                    : 'إدارة العمل'
                                  : 'Manage Work'
                                : lang === 'ar'
                                  ? 'تحرير'
                                  : 'Edit'}
                          </button>
                        </div>
                      </div>
                    );
                  };

                  return (
                    <div className="space-y-3">
                      {adminSearchSections.local.length > 0 && (
                        <div className="space-y-1">
                          <p className="px-2 text-[11px] font-extrabold text-emerald-400">
                            {lang === 'ar'
                              ? `1. مكتبة CINEMAX المحلية (${serverSearchCounts.local})`
                              : `1. CINEMAX Local Library (${serverSearchCounts.local})`}
                          </p>
                          <div className="divide-y divide-white/5">{adminSearchSections.local.map(renderRow)}</div>
                        </div>
                      )}

                      {adminSearchSections.uiExternal.length > 0 && (
                        <div className="space-y-1">
                          <p className="px-2 text-[11px] font-extrabold text-sky-400">
                            {lang === 'ar'
                              ? `2. المحتوى الخارجي الظاهر في الواجهة (${serverSearchCounts.ui_external})`
                              : `2. Visible UI External Works (${serverSearchCounts.ui_external})`}
                          </p>
                          <div className="divide-y divide-white/5">{adminSearchSections.uiExternal.map(renderRow)}</div>
                        </div>
                      )}

                      {adminSearchSections.remoteExternal.length > 0 && (
                        <div className="space-y-1">
                          <p className="px-2 text-[11px] font-extrabold text-amber-400">
                            {lang === 'ar'
                              ? `3. نتائج الاستيراد الخارجي (${serverSearchCounts.remote_external})`
                              : `3. External Import Results (${serverSearchCounts.remote_external})`}
                          </p>
                          <div className="divide-y divide-white/5">{adminSearchSections.remoteExternal.map(renderRow)}</div>
                        </div>
                      )}

                      {serverSearchHasMore && (
                        <div className="pt-2 border-t border-white/10 flex items-center justify-between text-xs text-neutral-300">
                          <span className="tabular-nums">
                            {lang === 'ar'
                              ? `عرض ${serverSearchItems.length} من ${serverSearchTotal}`
                              : `Showing ${serverSearchItems.length} of ${serverSearchTotal}`}
                          </span>
                          <button
                            type="button"
                            disabled={serverSearchLoadingMore}
                            onClick={() => void handleLoadMoreGlobalSearch()}
                            className="px-3.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-semibold disabled:opacity-40"
                          >
                            {serverSearchLoadingMore
                              ? '...'
                              : lang === 'ar'
                                ? 'عرض المزيد من النتائج'
                                : 'Load More Results'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()
              )}
            </div>
          )}
        </div>

        {statusBanner && (
          <div
            className={`p-4 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
              statusBanner.type === 'ok'
                ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                : 'bg-red-500/10 border-red-500/30 text-red-300'
            }`}
          >
            <span>{statusBanner.text}</span>
            <button type="button" onClick={() => setStatusBanner(null)} className="text-neutral-400 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* TAB 1: OVERVIEW */}
        {tab === 'overview' && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                { label: t(lang, 'totalUsers'), val: analytics.totalUsers, icon: <Users className="w-4 h-4 text-sky-400" /> },
                { label: t(lang, 'totalMovies'), val: analytics.totalMovies, icon: <Film className="w-4 h-4 text-[#D4AF37]" /> },
                { label: t(lang, 'totalSeries'), val: analytics.totalSeries, icon: <Tv className="w-4 h-4 text-purple-400" /> },
                { label: t(lang, 'navAnime'), val: analytics.totalAnime, icon: <Sparkles className="w-4 h-4 text-pink-400" /> },
                { label: t(lang, 'adminLiveChannels'), val: liveChannels.length, icon: <Radio className="w-4 h-4 text-emerald-400" /> },
                { label: t(lang, 'playableWorks'), val: analytics.playableCount, icon: <CheckCircle2 className="w-4 h-4 text-emerald-400" /> },
              ].map((stat) => (
                <div key={stat.label} className="bg-[#121212] border border-white/10 rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    {stat.icon}
                    <span className="text-xl font-extrabold text-white tabular-nums">{stat.val}</span>
                  </div>
                  <p className="text-[11px] text-neutral-400">{stat.label}</p>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2 bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-white">
                    {lang === 'ar' ? 'تغطية المصادر والمشاهدات' : 'Source Coverage & Catalog Health'}
                  </h2>
                  <span className="text-xs font-mono text-[#D4AF37] tabular-nums">{analytics.coveragePct}% Playable</span>
                </div>
                <div className="h-44 flex items-end gap-3 pt-4">
                  {[
                    { label: lang === 'ar' ? 'أفلام متاحة' : 'Playable Movies', val: movies.filter((m) => m.status === 'Available').length, color: 'bg-[#E50914]' },
                    { label: lang === 'ar' ? 'مسلسلات متاحة' : 'Playable Series', val: series.filter((s) => s.status === 'Available').length, color: 'bg-[#D4AF37]' },
                    { label: lang === 'ar' ? 'مصادر صالحة' : 'Valid Sources', val: validSourcesCount, color: 'bg-emerald-500' },
                    { label: lang === 'ar' ? 'مصادر خارجية/معطلة' : 'External/Broken', val: brokenOrExternalCount, color: 'bg-amber-500' },
                    { label: lang === 'ar' ? 'بانتظار مصدر' : 'Missing Source', val: analytics.unavailableCount, color: 'bg-neutral-600' },
                  ].map((bar) => {
                    const maxVal = Math.max(10, analytics.totalMovies + analytics.totalSeries);
                    const pct = Math.min(100, Math.max(8, Math.round((bar.val / maxVal) * 100)));
                    return (
                      <div key={bar.label} className="flex-1 flex flex-col items-center gap-2 h-full justify-end">
                        <span className="text-xs font-mono text-neutral-300 tabular-nums">{bar.val}</span>
                        <div className="w-full bg-white/5 rounded-t-lg h-full flex items-end overflow-hidden">
                          <div className={`w-full ${bar.color} rounded-t-lg transition-all`} style={{ height: `${pct}%` }} />
                        </div>
                        <span className="text-[10px] text-neutral-400 text-center line-clamp-1">{bar.label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <h2 className="text-base font-bold text-white">{t(lang, 'mostWatched')}</h2>
                {analytics.topWatchedMovie ? (
                  <div className="space-y-3">
                    <div className="aspect-video rounded-xl overflow-hidden bg-neutral-900">
                      <SmartImage
                        src={analytics.topWatchedMovie.backdropPath || analytics.topWatchedMovie.posterPath}
                        alt={analytics.topWatchedMovie.titleEn}
                        className="w-full h-full"
                      />
                    </div>
                    <p className="text-sm font-bold text-white">
                      {lang === 'ar' ? analytics.topWatchedMovie.titleAr : analytics.topWatchedMovie.titleEn}
                    </p>
                    <p className="text-xs text-neutral-400 tabular-nums">
                      {analytics.topWatchedMovie.viewsCount} {lang === 'ar' ? 'مشاهدة' : 'views'} · ★{' '}
                      {(analytics.topWatchedMovie.voteAverage || 0).toFixed(1)}
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-neutral-400">
                    {lang === 'ar' ? 'لا توجد مشاهدات مسجلة بعد.' : 'No watch data recorded yet.'}
                  </p>
                )}
              </div>
            </div>

            {/* Overview Operational Row: Crawler Health & Broken Server Reports */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Download className="w-4 h-4 text-[#D4AF37]" />
                    <span>{t(lang, 'importCenter')}</span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => setTab('importCenter')}
                    className="text-xs font-bold text-[#E50914] hover:underline"
                  >
                    {lang === 'ar' ? 'فتح المركز' : 'Open Center'}
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-3">
                  <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
                    <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'الحالة' : 'Scheduler'}</p>
                    <p className={`text-xs font-bold mt-1 ${importStatus?.paused ? 'text-amber-400' : 'text-emerald-400'}`}>
                      {importStatus?.paused ? (lang === 'ar' ? 'متوقف مؤقتاً' : 'Paused') : lang === 'ar' ? 'نشط' : 'Running'}
                    </p>
                  </div>
                  <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
                    <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'في الطابور' : 'Queued'}</p>
                    <p className="text-sm font-extrabold text-white tabular-nums mt-1">{importStatus?.queueLength ?? 0}</p>
                  </div>
                  <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
                    <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'تم استيراده' : 'Imported'}</p>
                    <p className="text-sm font-extrabold text-emerald-400 tabular-nums mt-1">{importStatus?.totalAcknowledged ?? 0}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span className={`px-2 py-0.5 rounded ${tmdbHealth?.ok ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
                    TMDB: {tmdbHealth?.ok ? 'Connected' : 'Ready'}
                  </span>
                  <span className={`px-2 py-0.5 rounded ${traktHealth?.ok ? 'bg-emerald-500/15 text-emerald-300' : 'bg-amber-500/15 text-amber-300'}`}>
                    Trakt: {traktHealth?.ok ? 'Connected' : 'Check Key'}
                  </span>
                  <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                    AniList GraphQL: Active
                  </span>
                  <span className="px-2 py-0.5 rounded bg-white/5 text-neutral-300">
                    {t(lang, 'seasonsCountLabel')}: {animeList.reduce((sum, a) => sum + (a.seasonsCount || 1), 0)} · {t(lang, 'episodesCountLabel')}: {animeList.reduce((sum, a) => sum + (a.episodesCount || 0), 0)}
                  </span>
                </div>
              </div>

              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Flag className="w-4 h-4 text-[#E50914]" />
                    <span>
                      {t(lang, 'serverReportsTab')} ({openReportsCount})
                    </span>
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setSourcesView('reports');
                      setTab('sources');
                    }}
                    className="text-xs font-bold text-[#E50914] hover:underline"
                  >
                    {lang === 'ar' ? 'إدارة البلاغات' : 'Manage Reports'}
                  </button>
                </div>
                {serverReports.filter((r) => r.status === 'open').length === 0 ? (
                  <p className="text-xs text-neutral-400 py-4">
                    {lang === 'ar' ? 'لا توجد بلاغات سيرفرات مفتوحة حالياً.' : 'No open broken-server reports.'}
                  </p>
                ) : (
                  <div className="space-y-2 max-h-48 overflow-y-auto pe-1">
                    {serverReports
                      .filter((r) => r.status === 'open')
                      .slice(0, 5)
                      .map((rep) => (
                        <div key={rep.id} className="bg-[#080808] border border-white/10 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <p className="font-bold text-white truncate">
                              {rep.contentTitle || rep.contentId} — {rep.providerName}
                            </p>
                            <p className="text-[11px] text-neutral-400 truncate">{rep.reason}</p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openReportTargetInSources(rep)}
                              className="px-2 py-1 rounded bg-[#E50914]/20 text-[#ff6b72] text-[11px] font-semibold"
                            >
                              {t(lang, 'openInSources')}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await updateServerReportStatus(rep.id, 'resolved');
                                await loadReportsData();
                              }}
                              className="px-2 py-1 rounded bg-emerald-500/20 text-emerald-300 text-[11px] font-semibold"
                            >
                              ✓
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: CONTENT & AUTO-IMPORT */}
        {tab === 'content' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Internet Archive Zero-Key Real Importer */}
              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Download className="w-4 h-4 text-emerald-400" />
                    <span>{lang === 'ar' ? 'استيراد من Internet Archive' : 'Internet Archive Importer'}</span>
                  </h2>
                  <span className="text-[11px] text-emerald-400 font-semibold">Active</span>
                </div>
                <div className="flex flex-wrap gap-3">
                  <select
                    value={archiveCollection}
                    onChange={(e) => setArchiveCollection(e.target.value as 'feature_films' | 'animationandcartoons')}
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="feature_films">{lang === 'ar' ? 'أفلام روائية كلاسيكية' : 'Feature Films'}</option>
                    <option value="animationandcartoons">{lang === 'ar' ? 'أنيميشن وكرتون' : 'Animation & Cartoons'}</option>
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={archivePage}
                    onChange={(e) => setArchivePage(Number(e.target.value) || 1)}
                    className="w-20 bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleImportArchive()}
                    className="px-4 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50"
                  >
                    {busy ? '...' : lang === 'ar' ? 'استيراد صفحة' : 'Import Page'}
                  </button>
                </div>
              </div>

              {/* TMDB Bilingual Multi-Page Auto-Importer */}
              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[#D4AF37]" />
                    <span>{lang === 'ar' ? 'استيراد تلقائي من TMDB' : 'TMDB Bilingual Importer'}</span>
                  </h2>
                  <span
                    className={`text-[11px] font-semibold ${
                      tmdbHealth?.ok
                        ? 'text-emerald-400'
                        : serverConfig.tmdbConfigured
                          ? 'text-amber-400'
                          : 'text-red-400'
                    }`}
                  >
                    {tmdbHealth?.ok ? 'TMDB Connected' : serverConfig.tmdbConfigured ? 'Ready' : 'Key Missing'}
                  </span>
                </div>
                <div className="flex flex-wrap gap-3">
                  <select
                    value={tmdbType}
                    onChange={(e) => setTmdbType(e.target.value as 'movie' | 'tv')}
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="movie">{t(lang, 'navMovies')}</option>
                    <option value="tv">{t(lang, 'navSeries')}</option>
                  </select>
                  <select
                    value={tmdbRegion}
                    onChange={(e) => setTmdbRegion(e.target.value)}
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="all">{t(lang, 'filtersAll')}</option>
                    <option value="arab">{lang === 'ar' ? 'عربي' : 'Arabic'}</option>
                    <option value="turkish">{lang === 'ar' ? 'تركي' : 'Turkish'}</option>
                    <option value="korean">{lang === 'ar' ? 'كوري' : 'Korean'}</option>
                    <option value="indian">{lang === 'ar' ? 'هندي' : 'Indian'}</option>
                    <option value="animation">{lang === 'ar' ? 'أنيميشن' : 'Animation'}</option>
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={tmdbPage}
                    onChange={(e) => setTmdbPage(Number(e.target.value) || 1)}
                    className="w-20 bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                  />
                  <label className="flex items-center gap-1.5 text-xs text-neutral-300">
                    <input
                      type="checkbox"
                      checked={runDiscoveryOnImport}
                      onChange={(e) => setRunDiscoveryOnImport(e.target.checked)}
                      className="accent-[#E50914]"
                    />
                    <span>{lang === 'ar' ? 'اكتشاف المصادر' : 'Auto-Discover'}</span>
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleImportTMDB()}
                    className="px-4 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50 transition-colors"
                  >
                    {busy ? '...' : lang === 'ar' ? 'استيراد من TMDB' : 'Import TMDB'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRefreshTmdbMetadata()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{lang === 'ar' ? 'تحديث TMDB' : 'Refresh'}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Trakt API v2 & AniList Anime Importers */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[#E50914]" />
                    <span>{lang === 'ar' ? 'استيراد Trakt والإصدارات الحديثة' : 'Trakt & Modern Releases'}</span>
                  </h2>
                  <span className={`text-[11px] font-semibold ${traktHealth?.ok ? 'text-emerald-400' : 'text-amber-400'}`}>
                    {traktHealth?.ok ? 'Trakt Connected' : 'Check Key'}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <select
                    value={modernSection}
                    onChange={(e) => setModernSection(e.target.value as DiscoverySectionId)}
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="trakt_trending_movies">{t(lang, 'traktTrendingMovies')}</option>
                    <option value="trakt_popular_movies">{t(lang, 'traktPopularMovies')}</option>
                    <option value="trakt_anticipated_movies">{t(lang, 'traktAnticipatedMovies')}</option>
                    <option value="trakt_trending_shows">{t(lang, 'traktTrendingShows')}</option>
                    <option value="trakt_popular_shows">{t(lang, 'traktPopularShows')}</option>
                    <option value="latest_2026_movies">{t(lang, 'latest2026Movies')}</option>
                    <option value="latest_2026_series">{t(lang, 'latest2026Series')}</option>
                    <option value="movies_2026">{t(lang, 'movies2026')}</option>
                    <option value="movies_2025">{t(lang, 'movies2025')}</option>
                  </select>
                  <input
                    type="number"
                    min={1}
                    max={50}
                    value={modernPage}
                    onChange={(e) => setModernPage(Number(e.target.value) || 1)}
                    className="w-16 bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleImportModernSection()}
                    className="px-4 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50"
                  >
                    {lang === 'ar' ? 'استيراد' : 'Import'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleDailyDiscoverySync()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{t(lang, 'syncDailyNow')}</span>
                  </button>
                </div>
              </div>

              {/* AniList Anime Importer + Manual Anime Trigger */}
              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-pink-400" />
                    <span>{lang === 'ar' ? 'استيراد الأنيمي من AniList (أنيمي فقط)' : 'AniList Anime Importer'}</span>
                  </h2>
                  <button
                    type="button"
                    onClick={() =>
                      setAnimeDraft({
                        anilistId: 0,
                        titleAr: '',
                        titleEn: '',
                        titleRomaji: '',
                        titleNative: '',
                        airingStatus: 'RELEASING',
                        seasonsCount: 1,
                        episodesCount: 12,
                        releaseYear: 2026,
                        genres: 'Action, Fantasy',
                        overviewAr: '',
                        overviewEn: '',
                        posterPath: '',
                        backdropPath: '',
                        trailerKey: '',
                        status: 'Pending',
                      })
                    }
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-pink-500/15 hover:bg-pink-500/25 text-pink-300 text-[11px] font-bold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t(lang, 'addAnimeManually')}</span>
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <input
                    type="text"
                    value={aniQuery}
                    onChange={(e) => setAniQuery(e.target.value)}
                    placeholder={lang === 'ar' ? 'اسم الأنيمي (مثال: Solo Leveling)...' : 'Search AniList anime...'}
                    className="flex-1 bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <button
                    type="button"
                    disabled={busy || !aniQuery.trim()}
                    onClick={() => void handleSearchOrImportAnime('search')}
                    className="px-3.5 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold disabled:opacity-40"
                  >
                    {lang === 'ar' ? 'استيراد البحث' : 'Import Search'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleSearchOrImportAnime('trending')}
                    className="px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold"
                  >
                    {lang === 'ar' ? 'استيراد الرائج' : 'Import Trending'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTab('animeLibrary')}
                    className="px-3.5 py-2 rounded-lg bg-[#D4AF37]/15 hover:bg-[#D4AF37]/25 text-[#D4AF37] text-xs font-bold"
                  >
                    {t(lang, 'animeLibrary')}
                  </button>
                </div>
                {aniPreview.length > 0 && (
                  <p className="text-[11px] text-neutral-400">
                    {lang === 'ar' ? `تمت معالجة ${aniPreview.length} عناوين أنيمي.` : `Processed ${aniPreview.length} anime titles.`}
                  </p>
                )}
              </div>
            </div>

            {/* Unified Content Tools + Categories */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-bold text-white flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-[#E50914]" />
                      <span>{lang === 'ar' ? 'المحرر الموحد وأدوات البيانات' : 'Unified Editor & Metadata Tools'}</span>
                    </h3>
                    <p className="text-[11px] text-neutral-400 mt-0.5">
                      {lang === 'ar'
                        ? 'إضافة وتعديل الأفلام والمسلسلات، تصحيح تصنيفات الدول ISO، وإكمال الطاقم والإعلانات.'
                        : 'Add/Edit works in 8-tab editor, repair ISO country classifications, and backfill cast/trailers.'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setUnifiedEditorState({ open: true, kind: 'movie', work: null })}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{lang === 'ar' ? 'إضافة فيلم جديد' : 'Add New Movie'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setUnifiedEditorState({ open: true, kind: 'series', work: null })}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{lang === 'ar' ? 'إضافة مسلسل جديد' : 'Add New Series'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleBatchBackfillCastAndTrailers(false)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#D4AF37]/20 hover:bg-[#D4AF37]/30 border border-[#D4AF37]/40 text-[#D4AF37] text-xs font-bold"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${backfillBusy ? 'animate-spin' : ''}`} />
                    <span>
                      {backfillBusy
                        ? lang === 'ar'
                          ? `إيقاف مؤقت (${enrichProgress?.processed || 0}/${enrichProgress?.totalTargets || 0})`
                          : `Pause (${enrichProgress?.processed || 0}/${enrichProgress?.totalTargets || 0})`
                        : lang === 'ar'
                          ? 'إكمال صور الممثلين والمؤلفين للكتالوج'
                          : 'Enrich Cast & Crew Photos'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={backfillBusy}
                    onClick={() => {
                      clearBatchEnrichCheckpoint();
                      void handleBatchBackfillCastAndTrailers(true);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-neutral-300 text-xs font-semibold disabled:opacity-40"
                    title={lang === 'ar' ? 'إعادة الفحص من البداية' : 'Reset Checkpoint & Run'}
                  >
                    <span>{lang === 'ar' ? 'إعادة المسح' : 'Reset Run'}</span>
                  </button>
                </div>

                {enrichProgress && (
                  <div className="bg-[#080808] border border-white/10 rounded-xl p-3 text-[11px] flex flex-wrap items-center justify-between gap-2 text-neutral-300">
                    <span>
                      {enrichProgress.running ? '⏳ ' : '✅ '}
                      {enrichProgress.currentTitle || (lang === 'ar' ? 'جاهز' : 'Done')}
                    </span>
                    <span className="font-mono text-emerald-300">
                      enriched: {enrichProgress.enriched} · portraits synced: {enrichProgress.actorsSynced} · total targets: {enrichProgress.totalTargets}
                    </span>
                  </div>
                )}

                {/* Image Performance & Cache Diagnostics */}
                <div className="bg-[#080808] border border-white/10 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-3 text-neutral-300 tabular-nums">
                    <span className="font-bold text-white">{lang === 'ar' ? 'أداء الصور:' : 'Image Cache:'}</span>
                    <span>Req: {imagePerfSnap.totalRequests}</span>
                    <span className="text-emerald-400">Loaded: {imagePerfSnap.loadedCount}</span>
                    <span className="text-sky-400">Hits: {imagePerfSnap.cacheHitEstimate}</span>
                    <span className="text-red-400">Failed: {imagePerfSnap.failedCount}</span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setImagePerfSnap(getImageMetricsSnapshot())}
                      className="px-2.5 py-1 rounded bg-white/10 hover:bg-white/15 text-white font-semibold"
                    >
                      {lang === 'ar' ? 'تحديث' : 'Refresh'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        clearImageFailedCache();
                        setImagePerfSnap(getImageMetricsSnapshot());
                      }}
                      className="px-2.5 py-1 rounded bg-amber-500/20 text-amber-300 font-semibold"
                    >
                      {lang === 'ar' ? 'مسح كاش الفشل' : 'Clear Failed Cache'}
                    </button>
                  </div>
                </div>

                {/* Repair Content Classifications Tool */}
                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-white flex items-center gap-1.5">
                        <Globe className="w-3.5 h-3.5 text-emerald-400" />
                        <span>{lang === 'ar' ? 'تصحيح تصنيفات والدول ISO' : 'Repair Content Classifications'}</span>
                      </p>
                      <p className="text-[11px] text-neutral-400">
                        {lang === 'ar'
                          ? 'فحص وتوحيد رموز الدول ISO (EG, SA, TR, KR...) وتصحيح الأقسام العربية والأجنبية بأمان.'
                          : 'Audit & normalize ISO country codes and originRegion categories safely.'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={repairBusy}
                        onClick={handlePreviewClassificationRepair}
                        className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white"
                      >
                        {lang === 'ar' ? 'معاينة التصحيح' : 'Preview Repair'}
                      </button>
                      {repairPreview && repairPreview.length > 0 && (
                        <button
                          type="button"
                          disabled={repairBusy}
                          onClick={() => void handleApplyClassificationRepair()}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-xs font-bold text-white disabled:opacity-50"
                        >
                          {repairBusy
                            ? '...'
                            : lang === 'ar'
                              ? `تطبيق على (${repairPreview.length})`
                              : `Apply (${repairPreview.length})`}
                        </button>
                      )}
                    </div>
                  </div>
                  {repairPreview && repairPreview.length > 0 && (
                    <div className="max-h-36 overflow-y-auto space-y-1.5 pt-2 border-t border-white/10 text-[11px]">
                      {repairPreview.slice(0, 20).map((item) => (
                        <div key={`${item.kind}_${item.id}`} className="flex items-center justify-between gap-2 text-neutral-300">
                          <span className="truncate font-semibold">{item.title}</span>
                          <span className="font-mono text-[10px] text-emerald-300 shrink-0" dir="ltr">
                            [{item.beforeRegion} → {item.afterRegion}] · {item.afterCountries.join(',')}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#D4AF37]" />
                  <span>{lang === 'ar' ? 'إدارة التصنيفات' : 'Manage Categories'}</span>
                </h3>
                <form onSubmit={handleAddCategory} className="grid grid-cols-3 gap-2">
                  <input
                    type="text"
                    value={catSlug}
                    onChange={(e) => setCatSlug(e.target.value)}
                    placeholder="slug"
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={catNameAr}
                    onChange={(e) => setCatNameAr(e.target.value)}
                    placeholder="الاسم بالعربية"
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={catNameEn}
                      onChange={(e) => setCatNameEn(e.target.value)}
                      placeholder="English"
                      className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                    />
                    <button type="submit" className="px-3 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold shrink-0">
                      +
                    </button>
                  </div>
                </form>
                <div className="max-h-48 overflow-y-auto space-y-1.5">
                  {categories.map((c) => (
                    <div key={c.id} className="flex items-center justify-between px-3 py-2 bg-[#080808] rounded-lg text-xs">
                      <span>
                        {c.nameAr} / {c.nameEn}
                      </span>
                      <button
                        type="button"
                        onClick={() => void deleteCategory(c.id)}
                        className="text-red-400 hover:text-red-300"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Phase 06: Content Visibility & Synchronization Diagnostics */}
            <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    <Wrench className="w-4 h-4 text-[#D4AF37]" />
                    <span>{lang === 'ar' ? 'فحص تطابق مكتبة المحتوى والواجهة' : 'Content Visibility & Sync Diagnostics'}</span>
                  </h3>
                  <p className="text-xs text-neutral-400 mt-0.5">
                    {lang === 'ar'
                      ? 'يفحص جميع أفلام ومسلسلات Firestore مقارنةً بما يظهر في الواجهة والمصادر والسيرفرات مع معاينة الإصلاح قبل التطبيق.'
                      : 'Audits full Firestore records vs public UI feeds, canonical IDs, country classification, and orphaned sources with preview-before-apply.'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={visDiagLoading}
                  onClick={() => void handleRunVisibilityDiagnostics()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#D4AF37]/20 hover:bg-[#D4AF37]/30 border border-[#D4AF37]/40 text-[#D4AF37] text-xs font-bold disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${visDiagLoading ? 'animate-spin' : ''}`} />
                  <span>{visDiagLoading ? '...' : lang === 'ar' ? 'فحص تطابق مكتبة المحتوى' : 'Run Content Visibility Check'}</span>
                </button>
              </div>

              {visDiagReport && (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-center">
                    {[
                      { label: lang === 'ar' ? 'أفلام Firestore' : 'FS Movies', val: visDiagReport.counts.firestoreMovies },
                      { label: lang === 'ar' ? 'مسلسلات Firestore' : 'FS Series', val: visDiagReport.counts.firestoreSeries },
                      { label: lang === 'ar' ? 'أنيمي Firestore' : 'FS Anime', val: visDiagReport.counts.firestoreAnime },
                      { label: lang === 'ar' ? 'واجهة TMDB/Trakt' : 'UI External', val: visDiagReport.counts.uiDiscoveryWorks },
                      { label: lang === 'ar' ? 'واجهة AniList' : 'UI AniList', val: visDiagReport.counts.uiAniListWorks },
                      { label: lang === 'ar' ? 'إجمالي السيرفرات' : 'Video Sources', val: visDiagReport.counts.videoSources },
                    ].map((card) => (
                      <div key={card.label} className="bg-[#080808] border border-white/10 rounded-xl p-2.5">
                        <p className="text-lg font-extrabold text-white tabular-nums">{card.val}</p>
                        <p className="text-[10px] text-neutral-400">{card.label}</p>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {([
                      { id: 'all', label: `${lang === 'ar' ? 'الكل' : 'All'} (${visDiagReport.issues.length})` },
                      { id: 'ui_only_external', label: lang === 'ar' ? 'ظاهر بالواجهة فقط' : 'UI External Only' },
                      { id: 'duplicate_tmdb_or_imdb', label: lang === 'ar' ? 'تكرار معرفات' : 'Duplicates' },
                      { id: 'id_format_mismatch', label: lang === 'ar' ? 'اختلاف معرف' : 'ID Mismatch' },
                      { id: 'orphaned_video_source', label: lang === 'ar' ? 'سيرفرات معزولة' : 'Orphan Sources' },
                      { id: 'missing_country_or_hidden', label: lang === 'ar' ? 'تصنيف / حد العرض' : 'Countries / Cap' },
                    ] as const).map((flt) => (
                      <button
                        key={flt.id}
                        type="button"
                        onClick={() => setVisDiagFilter(flt.id)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                          visDiagFilter === flt.id ? 'bg-[#E50914] text-white' : 'bg-[#080808] text-neutral-400 hover:text-white'
                        }`}
                      >
                        {flt.label}
                      </button>
                    ))}
                  </div>

                  {visDiagReport.issues.filter((it) => visDiagFilter === 'all' || it.type === visDiagFilter).length === 0 ? (
                    <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-xs text-emerald-300">
                      {lang === 'ar' ? 'لا توجد ملاحظات أو تعارضات ضمن هذا التصنيف.' : 'Zero issues detected in this category.'}
                    </div>
                  ) : (
                    <div className="max-h-72 overflow-y-auto divide-y divide-white/5 bg-[#080808] border border-white/10 rounded-xl">
                      {visDiagReport.issues
                        .filter((it) => visDiagFilter === 'all' || it.type === visDiagFilter)
                        .slice(0, 60)
                        .map((item) => (
                          <div key={item.id} className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
                            <div className="space-y-1 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-bold text-white">{item.title}</span>
                                <span className="px-1.5 py-0.5 rounded bg-white/10 font-mono text-[10px] text-neutral-300">
                                  {item.docId}
                                </span>
                              </div>
                              <p className="text-[11px] text-amber-300">{lang === 'ar' ? item.reasonAr : item.reasonEn}</p>
                              <p className="text-[11px] text-neutral-400">{lang === 'ar' ? item.fixSummaryAr : item.fixSummaryEn}</p>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              {item.canAutoFix && (
                                <button
                                  type="button"
                                  disabled={visDiagBusyId === item.id}
                                  onClick={() => void handleApplySingleVisibilityFix(item)}
                                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-bold disabled:opacity-50"
                                >
                                  {visDiagBusyId === item.id ? '...' : lang === 'ar' ? 'تطبيق الإصلاح' : 'Apply Fix'}
                                </button>
                              )}
                              {(item.kind === 'movie' || item.kind === 'series' || item.kind === 'anime') &&
                                item.type === 'ui_only_external' && (() => {
                                  const externalKind: 'movie' | 'series' | 'anime' = item.kind;
                                  return (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void openExternalWorkInUnifiedEditor({
                                          kind: externalKind,
                                          id: item.docId,
                                          tmdbId: item.payload?.tmdbId,
                                          anilistId: item.payload?.anilistId,
                                        })
                                      }
                                      className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] font-bold"
                                    >
                                      {lang === 'ar' ? 'فتح في المحرر' : 'Open Editor'}
                                    </button>
                                  );
                                })()}
                              {item.type === 'orphaned_video_source' && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setSourcesView('diagnostics');
                                    setTab('sources');
                                  }}
                                  className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-[11px] font-bold"
                                >
                                  {lang === 'ar' ? 'تشخيص المصادر' : 'Source Diag'}
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Unified Catalog Library Table (Server-Side Cursor Pagination + Indexed Search) */}
            <div className="bg-[#121212] border border-white/10 rounded-2xl p-4 sm:p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-base font-bold text-white">
                    {lang === 'ar' ? 'الكتالوج الموحد (بحث خادمي)' : 'Unified Catalog (Server-Paged)'} ({catalogServerTotal || movies.length + series.length + animeList.length})
                  </h3>
                  {(['all', 'movie', 'series', 'anime'] as const).map((k) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => {
                        setCatalogFilterKind(k);
                        setCatalogCursor(0);
                        setCatalogCursorStack([]);
                      }}
                      className={`px-2.5 py-1 rounded text-[11px] font-semibold ${
                        catalogFilterKind === k ? 'bg-[#E50914] text-white' : 'bg-[#080808] text-neutral-400'
                      }`}
                    >
                      {k === 'all' ? t(lang, 'filtersAll') : k === 'movie' ? t(lang, 'navMovies') : k === 'series' ? t(lang, 'navSeries') : t(lang, 'navAnime')}
                    </button>
                  ))}
                  <button
                    type="button"
                    disabled={catalogServerLoading}
                    onClick={() => {
                      setCatalogCursor(0);
                      setCatalogCursorStack([]);
                      setCatalogForceRefreshNext(true);
                      setCatalogReloadSeq((s) => s + 1);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white/5 hover:bg-white/10 text-[11px] text-neutral-300"
                  >
                    <RefreshCw className={`w-3 h-3 ${catalogServerLoading ? 'animate-spin' : ''}`} />
                    <span>{lang === 'ar' ? 'تحديث الفهرس' : 'Refresh Index'}</span>
                  </button>
                </div>
                <div className="relative w-full sm:w-72">
                  <Search className="w-3.5 h-3.5 text-neutral-400 absolute start-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={catalogSearch}
                    onChange={(e) => setCatalogSearch(e.target.value)}
                    placeholder={lang === 'ar' ? 'ابحث في كامل الكتالوج عبر الخادم...' : 'Server-search full catalog...'}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg ps-8 pe-3 py-1.5 text-xs text-white focus:border-[#E50914] focus:outline-none"
                  />
                </div>
              </div>
              {(() => {
                const pageRows: AdminSearchLightItem[] =
                  catalogServerItems.length > 0 || catalogServerLoading || debouncedCatalogSearch.length > 0
                    ? catalogServerItems
                    : [
                        ...(catalogFilterKind === 'all' || catalogFilterKind === 'movie'
                          ? movies.slice(0, 20).map((m): AdminSearchLightItem => ({
                              section: 'local',
                              kind: 'movie',
                              id: m.id,
                              tmdbId: m.tmdbId,
                              titleAr: m.titleAr,
                              titleEn: m.titleEn,
                              releaseYear: m.releaseYear,
                              status: m.status,
                              isFeatured: m.isFeatured,
                              manualOverride: m.manualOverride,
                            }))
                          : []),
                        ...(catalogFilterKind === 'all' || catalogFilterKind === 'series'
                          ? series.slice(0, 10).map((s): AdminSearchLightItem => ({
                              section: 'local',
                              kind: 'series',
                              id: s.id,
                              tmdbId: s.tmdbId,
                              titleAr: s.titleAr,
                              titleEn: s.titleEn,
                              releaseYear: s.releaseYear,
                              status: s.status,
                              isFeatured: s.isFeatured,
                              manualOverride: s.manualOverride,
                            }))
                          : []),
                        ...(catalogFilterKind === 'all' || catalogFilterKind === 'anime'
                          ? animeList.slice(0, 10).map((a): AdminSearchLightItem => ({
                              section: 'local',
                              kind: 'anime',
                              id: a.id,
                              anilistId: a.anilistId,
                              titleAr: a.titleAr,
                              titleEn: a.titleEn,
                              releaseYear: a.releaseYear,
                              status: a.status,
                              isFeatured: a.isFeatured,
                              manualOverride: a.manualOverride,
                            }))
                          : []),
                      ];

                return (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-start">
                        <thead className="text-neutral-400 border-b border-white/10">
                          <tr>
                            <th className="py-2.5 px-3 text-start">{lang === 'ar' ? 'العنوان' : 'Title'}</th>
                            <th className="py-2.5 px-3 text-start">{lang === 'ar' ? 'النوع' : 'Type'}</th>
                            <th className="py-2.5 px-3 text-start">{lang === 'ar' ? 'السنة' : 'Year'}</th>
                            <th className="py-2.5 px-3 text-start">{lang === 'ar' ? 'حالة التشغيل' : 'Status'}</th>
                            <th className="py-2.5 px-3 text-start">Hero</th>
                            <th className="py-2.5 px-3 text-end">{lang === 'ar' ? 'إجراءات' : 'Actions'}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/5">
                          {pageRows.map((row) => {
                            const workKind = row.kind === 'series' ? 'series' : row.kind === 'anime' ? 'anime' : 'movie';
                            return (
                              <tr key={`${row.kind}-${row.id}`} className="hover:bg-white/[0.02]">
                                <td className="py-2.5 px-3 font-semibold text-white">
                                  <div className="flex items-center gap-2">
                                    <span>{lang === 'ar' ? row.titleAr || row.titleEn : row.titleEn || row.titleAr}</span>
                                    {row.manualOverride && (
                                      <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/15 text-[#D4AF37] text-[10px] font-bold">
                                        Manual
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-neutral-400">
                                  {workKind === 'movie'
                                    ? t(lang, 'navMovies')
                                    : workKind === 'series'
                                      ? t(lang, 'navSeries')
                                      : t(lang, 'navAnime')}
                                </td>
                                <td className="py-2.5 px-3 tabular-nums text-neutral-300">{row.releaseYear || '—'}</td>
                                <td className="py-2.5 px-3">
                                  <span
                                    className={
                                      row.status === 'Available'
                                        ? 'text-emerald-400'
                                        : row.status === 'External'
                                          ? 'text-[#D4AF37]'
                                          : 'text-neutral-400'
                                    }
                                  >
                                    {row.status || 'Pending'}
                                  </span>
                                </td>
                                <td className="py-2.5 px-3">
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void toggleFeaturedContent(row.id, workKind, !row.isFeatured).then(() =>
                                        setCatalogReloadSeq((s) => s + 1)
                                      )
                                    }
                                    className={`p-1.5 rounded ${row.isFeatured ? 'text-[#D4AF37]' : 'text-neutral-600 hover:text-neutral-300'}`}
                                    title="Toggle Featured Hero"
                                  >
                                    <Star className="w-4 h-4 fill-current" />
                                  </button>
                                </td>
                                <td className="py-2.5 px-3 text-end">
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => openManageSourcesFor(workKind, row.id)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#E50914]/15 hover:bg-[#E50914]/30 text-[#ff6b72] text-[11px] font-semibold"
                                    >
                                      <Link2 className="w-3.5 h-3.5" />
                                      <span>{lang === 'ar' ? 'المصادر' : 'Sources'}</span>
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void openSearchLightItemInEditor(row)}
                                      className="p-1.5 text-neutral-300 hover:text-white rounded hover:bg-white/10"
                                    >
                                      <Edit3 className="w-4 h-4" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        const delPromise =
                                          workKind === 'anime'
                                            ? deleteAnimeRecord(row.id)
                                            : deleteCatalogItem(workKind, row.id);
                                        void delPromise.then(() => {
                                          globalSearchClientCacheRef.current.clear();
                                          setCatalogReloadSeq((s) => s + 1);
                                        });
                                      }}
                                      className="p-1.5 text-red-400 hover:text-red-300"
                                    >
                                      <Trash2 className="w-4 h-4" />
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    {(catalogCursorStack.length > 0 || catalogNextCursor !== null) && (
                      <div className="flex items-center justify-between pt-3 border-t border-white/10 text-xs text-neutral-300">
                        <span className="tabular-nums">
                          {lang === 'ar'
                            ? `عرض ${pageRows.length} من ${catalogServerTotal} (من موضع ${catalogCursor + 1})`
                            : `Showing ${pageRows.length} of ${catalogServerTotal} (from #${catalogCursor + 1})`}
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={catalogCursorStack.length === 0 || catalogServerLoading}
                            onClick={() => {
                              const prevCursor = catalogCursorStack[catalogCursorStack.length - 1] ?? 0;
                              setCatalogCursorStack((st) => st.slice(0, -1));
                              setCatalogCursor(prevCursor);
                            }}
                            className="px-3 py-1 rounded bg-white/10 hover:bg-white/15 disabled:opacity-40"
                          >
                            {lang === 'ar' ? 'السابق' : 'Prev'}
                          </button>
                          <button
                            type="button"
                            disabled={catalogNextCursor === null || catalogServerLoading}
                            onClick={() => {
                              if (catalogNextCursor === null) return;
                              setCatalogCursorStack((st) => [...st, catalogCursor]);
                              setCatalogCursor(catalogNextCursor);
                            }}
                            className="px-3 py-1 rounded bg-white/10 hover:bg-white/15 disabled:opacity-40"
                          >
                            {lang === 'ar' ? 'التالي' : 'Next'}
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}
            </div>
          </div>
        )}

        {/* TAB 2.1: DEDICATED ANIME LIBRARY (PAGINATED ANILIST + FIREBASE MANAGEMENT) */}
        {tab === 'animeLibrary' && (
          <div className="space-y-6">
            {/* Top Toolbar: Header + Add Manually + Bulk Import */}
            <div className="bg-[#121212] border border-white/10 rounded-2xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <h2 className="text-lg font-extrabold text-white flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-[#E50914]" />
                    <span>{t(lang, 'animeLibrary')}</span>
                  </h2>
                  <p className="text-xs text-neutral-400 tabular-nums">
                    {lang === 'ar'
                      ? `مكتبة AniList الكاملة (${aniLibPageInfo.total.toLocaleString()} أنيمي) · مستورد في المنصة: ${animeList.length}`
                      : `Full AniList Catalog (${aniLibPageInfo.total.toLocaleString()} titles) · Imported in Firestore: ${animeList.length}`}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setAnimeDraft({
                        anilistId: 0,
                        titleAr: '',
                        titleEn: '',
                        titleRomaji: '',
                        titleNative: '',
                        airingStatus: 'RELEASING',
                        seasonsCount: 1,
                        episodesCount: 12,
                        releaseYear: 2026,
                        genres: 'Action, Fantasy',
                        overviewAr: '',
                        overviewEn: '',
                        posterPath: '',
                        backdropPath: '',
                        trailerKey: '',
                        status: 'Pending',
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{t(lang, 'addAnimeManually')}</span>
                  </button>

                  {aniLibSelectedIds.size > 0 && (
                    <button
                      type="button"
                      disabled={aniLibBulkBusy}
                      onClick={() => void handleBulkImportSelectedAnime()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50 whitespace-nowrap tabular-nums"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {aniLibBulkBusy
                          ? '...'
                          : `${t(lang, 'importSelectedAnime')} (${aniLibSelectedIds.size})`}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* Search, Sort, Genre, Status & Year Filter Bar */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (aniLibPage !== 1) {
                    setAniLibPage(1);
                  } else {
                    void loadAnimeLibrary(1);
                  }
                }}
                className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5"
              >
                <div className="sm:col-span-2 flex gap-2">
                  <div className="relative flex-1">
                    <Search className="w-3.5 h-3.5 text-neutral-500 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                    <input
                      type="text"
                      value={aniLibQuery}
                      onChange={(e) => setAniLibQuery(e.target.value)}
                      placeholder={
                        lang === 'ar'
                          ? 'ابحث بالعربية أو الإنجليزية أو Romaji أو اليابانية...'
                          : 'Search English, Romaji, Japanese, or Arabic...'
                      }
                      className="w-full bg-[#080808] border border-white/15 rounded-xl ps-9 pe-3 py-2 text-xs text-white placeholder-neutral-500 focus:outline-none focus:border-white/35"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={aniLibLoading}
                    className="px-4 py-2 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold shrink-0"
                  >
                    {t(lang, 'navSearch')}
                  </button>
                </div>

                <select
                  value={aniLibSort}
                  onChange={(e) => {
                    setAniLibSort(e.target.value as typeof aniLibSort);
                    setAniLibPage(1);
                  }}
                  aria-label="Sort AniList"
                  className="bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none"
                >
                  <option value="POPULARITY_DESC">{t(lang, 'sortPopularity')}</option>
                  <option value="SCORE_DESC">{t(lang, 'sortRating')}</option>
                  <option value="START_DATE_DESC">{t(lang, 'sortReleaseDate')}</option>
                  <option value="TRENDING_DESC">{t(lang, 'sortTrending')}</option>
                </select>

                <select
                  value={aniLibGenre}
                  onChange={(e) => {
                    setAniLibGenre(e.target.value);
                    setAniLibPage(1);
                  }}
                  aria-label="Filter Genre"
                  className="bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none"
                >
                  <option value="">{t(lang, 'allGenres')}</option>
                  {aniLibGenres.map((g) => (
                    <option key={g} value={g}>
                      {g}
                    </option>
                  ))}
                </select>

                <select
                  value={aniLibStatus}
                  onChange={(e) => {
                    setAniLibStatus(e.target.value);
                    setAniLibPage(1);
                  }}
                  aria-label="Filter Airing Status"
                  className="bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white focus:outline-none"
                >
                  <option value="">{t(lang, 'allStatuses')}</option>
                  <option value="RELEASING">{t(lang, 'statusReleasing')}</option>
                  <option value="FINISHED">{t(lang, 'statusFinished')}</option>
                  <option value="NOT_YET_RELEASED">{t(lang, 'statusUpcoming')}</option>
                  <option value="HIATUS">{t(lang, 'statusHiatus')}</option>
                  <option value="CANCELLED">{t(lang, 'statusCancelled')}</option>
                </select>

                <select
                  value={aniLibYear}
                  onChange={(e) => {
                    setAniLibYear(e.target.value);
                    setAniLibPage(1);
                  }}
                  aria-label="Filter Year"
                  className="bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white tabular-nums focus:outline-none"
                >
                  <option value="">{t(lang, 'allYears')}</option>
                  {Array.from({ length: 28 }, (_, idx) => 2026 - idx).map((yr) => (
                    <option key={yr} value={String(yr)}>
                      {yr}
                    </option>
                  ))}
                </select>
              </form>

              {/* Multi-Select Convenience Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-white/10 text-xs">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      const next = new Set<number>(aniLibSelectedIds);
                      aniLibItems.forEach((it) => next.add(it.anilistId));
                      setAniLibSelectedIds(next);
                    }}
                    className="text-neutral-300 hover:text-white font-semibold"
                  >
                    {t(lang, 'selectAllOnPage')} ({aniLibItems.length})
                  </button>
                  {aniLibSelectedIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setAniLibSelectedIds(new Set())}
                      className="text-neutral-400 hover:text-white"
                    >
                      {t(lang, 'clearSelection')}
                    </button>
                  )}
                </div>

                {(aniLibQuery || aniLibGenre || aniLibYear || aniLibStatus) && (
                  <button
                    type="button"
                    onClick={() => {
                      setAniLibQuery('');
                      setAniLibGenre('');
                      setAniLibYear('');
                      setAniLibStatus('');
                      setAniLibPage(1);
                      void loadAnimeLibrary(1, '');
                    }}
                    className="text-[#D4AF37] hover:underline font-semibold"
                  >
                    {t(lang, 'filtersAll')}
                  </button>
                )}
              </div>
            </div>

            {/* Paginated Anime Grid */}
            {aniLibLoading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {Array.from({ length: 8 }).map((_, idx) => (
                  <div key={idx} className="bg-[#121212] border border-white/10 rounded-xl h-80 animate-pulse" />
                ))}
              </div>
            ) : aniLibItems.length === 0 ? (
              <div className="bg-[#121212] border border-white/10 rounded-2xl p-10 text-center space-y-3">
                <Sparkles className="w-8 h-8 text-neutral-500 mx-auto" />
                <p className="text-sm font-bold text-white">
                  {lang === 'ar' ? 'لم يتم العثور على أنيمي مطابق لبحثك' : 'No matching anime titles found'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setAniLibQuery('');
                    setAniLibGenre('');
                    setAniLibYear('');
                    setAniLibStatus('');
                    setAniLibPage(1);
                    void loadAnimeLibrary(1, '');
                  }}
                  className="px-4 py-2 rounded-xl bg-[#E50914] text-white text-xs font-bold"
                >
                  {t(lang, 'retry')}
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
                {aniLibItems.map((item) => {
                  const savedDoc = animeList.find(
                    (a) => a.anilistId === item.anilistId || a.id === `anilist_${item.anilistId}`
                  );
                  const isImported = Boolean(savedDoc);
                  const localEpCount = aniLibEpisodeCounts[savedDoc?.id || `anilist_${item.anilistId}`] || 0;
                  const isSelected = aniLibSelectedIds.has(item.anilistId);
                  const isCardBusy = aniLibImportingIds.has(item.anilistId);

                  return (
                    <article
                      key={item.anilistId}
                      className={`bg-[#121212] border rounded-xl overflow-hidden flex flex-col justify-between transition-colors ${
                        isSelected ? 'border-[#E50914]' : 'border-white/10'
                      }`}
                    >
                      <div>
                        {/* Cover Poster + Multi-Select Toggle */}
                        <div className="relative aspect-[16/10] bg-neutral-900 overflow-hidden">
                          <SmartImage
                            src={item.backdropPath || item.posterPath}
                            fallbackSrc={item.posterPath}
                            alt={item.titleEn || item.titleAr}
                            fallbackTitle={item.titleEn || item.titleAr}
                            className="w-full h-full object-cover"
                          />
                          <div className="absolute inset-0 bg-gradient-to-t from-[#121212] via-black/25 to-transparent" />

                          <label className="absolute top-2.5 start-2.5 inline-flex items-center gap-1.5 bg-black/75 rounded-lg px-2 py-1 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={(e) => {
                                const next = new Set(aniLibSelectedIds);
                                if (e.target.checked) next.add(item.anilistId);
                                else next.delete(item.anilistId);
                                setAniLibSelectedIds(next);
                              }}
                              className="accent-[#E50914] w-3.5 h-3.5"
                            />
                            <span className="text-[10px] font-mono text-neutral-200 tabular-nums">
                              #{item.anilistId}
                            </span>
                          </label>

                          <div className="absolute top-2.5 end-2.5 bg-black/75 rounded-lg px-2 py-1 text-[10px] font-bold flex items-center gap-1.5">
                            <span
                              className={`w-1.5 h-1.5 rounded-full ${
                                isImported ? 'bg-emerald-400' : 'bg-neutral-400'
                              }`}
                            />
                            <span className={isImported ? 'text-emerald-300' : 'text-neutral-300'}>
                              {isImported ? t(lang, 'importedLabel') : t(lang, 'notImportedLabel')}
                            </span>
                          </div>
                        </div>

                        {/* Metadata (Zero-pill clean text with tabular numerals) */}
                        <div className="p-3.5 space-y-1.5">
                          <h3 className="text-sm font-bold text-white line-clamp-1">
                            {savedDoc ? (lang === 'ar' ? savedDoc.titleAr : savedDoc.titleEn) : item.titleEn}
                          </h3>
                          {item.titleNative && (
                            <p className="text-[11px] text-neutral-400 line-clamp-1">{item.titleNative}</p>
                          )}

                          <p className="text-[11px] text-neutral-300 tabular-nums">
                            {item.releaseYear} · ★ {(item.voteAverage || 0).toFixed(1)} · {item.episodesCount || 12}{' '}
                            {t(lang, 'episodesCountLabel')} · {item.airingStatus || 'TV'}
                          </p>

                          <p className="text-[11px] text-neutral-400 tabular-nums">
                            {t(lang, 'localEpisodesAdded')}:{' '}
                            <strong className={localEpCount > 0 ? 'text-emerald-400' : 'text-neutral-300'}>
                              {localEpCount}
                            </strong>
                            {savedDoc ? ` · ${savedDoc.status}` : ''}
                          </p>

                          {(item.genres || []).length > 0 && (
                            <p className="text-[11px] text-neutral-500 line-clamp-1">
                              {(item.genres || []).slice(0, 3).join(' · ')}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* 3 Action Buttons: IMPORT ANIME / MANAGE ANIME / ADD EPISODE */}
                      <div className="px-3.5 pb-3.5 pt-2 border-t border-white/10 grid grid-cols-3 gap-1.5">
                        <button
                          type="button"
                          disabled={isCardBusy || isImported}
                          onClick={() => void handleImportSingleAnimeCard(item)}
                          className={`px-2 py-2 rounded-lg text-[10px] font-bold transition-colors truncate ${
                            isImported
                              ? 'bg-emerald-500/15 text-emerald-300 cursor-default'
                              : 'bg-[#E50914] hover:bg-[#c80812] text-white disabled:opacity-50'
                          }`}
                          title={t(lang, 'importAnimeBtn')}
                        >
                          {isImported ? t(lang, 'importedLabel') : t(lang, 'importAnimeBtn')}
                        </button>

                        <button
                          type="button"
                          disabled={isCardBusy}
                          onClick={() => void handleManageAnimeFromLibrary(item)}
                          className="px-2 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[10px] font-bold transition-colors truncate disabled:opacity-50"
                          title={t(lang, 'manageAnimeBtn')}
                        >
                          {t(lang, 'manageAnimeBtn')}
                        </button>

                        <button
                          type="button"
                          disabled={isCardBusy}
                          onClick={() => void handleAddEpisodeFromAnimeLibrary(item)}
                          className="px-2 py-2 rounded-lg bg-[#D4AF37]/20 hover:bg-[#D4AF37]/30 text-[#D4AF37] text-[10px] font-bold transition-colors truncate disabled:opacity-50"
                          title={t(lang, 'addEpisodeBtn')}
                        >
                          {t(lang, 'addEpisodeBtn')}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}

            {/* Pagination Footer */}
            <div className="bg-[#121212] border border-white/10 rounded-xl px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <span className="text-neutral-400 tabular-nums">
                {t(lang, 'pageOf')} <strong className="text-white">{aniLibPageInfo.currentPage}</strong> /{' '}
                {Math.max(1, aniLibPageInfo.lastPage)} ({aniLibPageInfo.total.toLocaleString()})
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={aniLibLoading || aniLibPage <= 1}
                  onClick={() => setAniLibPage(1)}
                  className="px-3 py-1.5 rounded-lg bg-[#080808] border border-white/10 text-neutral-300 hover:text-white disabled:opacity-40"
                >
                  1
                </button>
                <button
                  type="button"
                  disabled={aniLibLoading || aniLibPage <= 1}
                  onClick={() => setAniLibPage((p) => Math.max(1, p - 1))}
                  className="px-3.5 py-1.5 rounded-lg bg-[#080808] border border-white/10 text-white font-semibold disabled:opacity-40"
                >
                  {t(lang, 'prevPage')}
                </button>
                <button
                  type="button"
                  disabled={aniLibLoading || !aniLibPageInfo.hasNextPage}
                  onClick={() => setAniLibPage((p) => p + 1)}
                  className="px-3.5 py-1.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white font-bold disabled:opacity-40"
                >
                  {t(lang, 'nextPage')}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2.2: PERSISTENT AUTO-IMPORT CENTER */}
        {tab === 'importCenter' && (
          <div className="space-y-6">
            {/* Scheduler & Summary Header */}
            <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Download className="w-4 h-4 text-[#E50914]" />
                    <span>{t(lang, 'importCenter')}</span>
                  </h2>
                  <p className="text-xs text-neutral-400 mt-0.5">
                    {lang === 'ar'
                      ? 'زاحف خلفي مجدول بصفحات متقدمة لجميع الفئات واللغات والأنيمي دون تكرار وبحماية التعديلات اليدوية.'
                      : 'Scheduled cursor-based multi-bucket crawler for TMDB movies, series & AniList anime with deduplication.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={importBusy}
                    onClick={() => void handleToggleImportPause(!(importStatus?.paused ?? false))}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold ${
                      importStatus?.paused
                        ? 'bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30'
                        : 'bg-amber-500/20 text-amber-300 hover:bg-amber-500/30'
                    }`}
                  >
                    {importStatus?.paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                    <span>{importStatus?.paused ? t(lang, 'resumeImport') : t(lang, 'pauseImport')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={importBusy || importLoading}
                    onClick={() => void loadImportCenterData()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${importLoading ? 'animate-spin' : ''}`} />
                    <span>{lang === 'ar' ? 'تحديث' : 'Refresh'}</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
                  <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'المجدول' : 'Scheduler'}</p>
                  <p className={`text-xs font-bold mt-1 ${importStatus?.paused ? 'text-amber-400' : 'text-emerald-400'}`}>
                    {importStatus?.paused ? t(lang, 'pauseImport') : t(lang, 'autoImportScheduler')}
                  </p>
                </div>
                <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
                  <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'في الانتظار' : 'Queue'}</p>
                  <p className="text-base font-extrabold text-white tabular-nums mt-0.5">{importStatus?.queueLength ?? 0}</p>
                </div>
                <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
                  <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'تم الحفظ' : 'Imported'}</p>
                  <p className="text-base font-extrabold text-emerald-400 tabular-nums mt-0.5">{importStatus?.totalAcknowledged ?? 0}</p>
                </div>
                <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
                  <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'تخطي مكرر' : 'Skipped'}</p>
                  <p className="text-base font-extrabold text-[#D4AF37] tabular-nums mt-0.5">{importStatus?.totalSkipped ?? 0}</p>
                </div>
                <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
                  <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'أخطاء' : 'Failed'}</p>
                  <p className="text-base font-extrabold text-red-400 tabular-nums mt-0.5">{importStatus?.totalFailed ?? 0}</p>
                </div>
                <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
                  <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'آخر تشغيل' : 'Last Run'}</p>
                  <p className="text-[11px] text-neutral-200 font-mono truncate mt-1">
                    {importStatus?.lastRunAt ? new Date(importStatus.lastRunAt).toLocaleTimeString() : '—'}
                  </p>
                </div>
              </div>

              {/* Scheduler Settings & Quick Triggers */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-white/10">
                <form onSubmit={handleSaveImportSettings} className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="flex-1 min-w-[120px]">
                      <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'intervalMinutesLabel')}</label>
                      <input
                        type="number"
                        min={5}
                        max={1440}
                        value={importIntervalDraft}
                        onChange={(e) => setImportIntervalDraft(Number(e.target.value) || 60)}
                        className="w-full bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                      />
                    </div>
                    <div className="flex-1 min-w-[120px]">
                      <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'batchSizeLabel')}</label>
                      <input
                        type="number"
                        min={5}
                        max={60}
                        value={importBatchDraft}
                        onChange={(e) => setImportBatchDraft(Number(e.target.value) || 20)}
                        className="w-full bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={importBusy}
                      className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-bold disabled:opacity-50"
                    >
                      {t(lang, 'saveChanges')}
                    </button>
                  </div>
                </form>

                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={importBusy}
                    onClick={() => void handleImportRun({ mode: 'all' })}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>{lang === 'ar' ? 'استيراد ومزامنة الكل (ALL)' : 'Import & Sync All Content (ALL)'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={importBusy}
                    onClick={() => void handleImportRun({ mode: 'new' })}
                    className="px-3.5 py-2 rounded-lg bg-white/10 hover:bg-white/20 border border-[#E50914]/50 text-white text-xs font-bold disabled:opacity-50 transition-colors"
                  >
                    {t(lang, 'importNewOnly')}
                  </button>
                  <button
                    type="button"
                    disabled={importBusy}
                    onClick={() => void handleImportRun({ mode: 'series' })}
                    className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    {t(lang, 'navSeries')}
                  </button>
                  <button
                    type="button"
                    disabled={importBusy}
                    onClick={() => void handleImportRun({ mode: 'anime' })}
                    className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-50"
                  >
                    {t(lang, 'navAnime')}
                  </button>
                  {(importStatus?.queueLength || 0) > 0 && (
                    <button
                      type="button"
                      disabled={importBusy}
                      onClick={async () => {
                        setImportBusy(true);
                        const res = await flushImportQueueBatch(importBatchDraft);
                        await loadImportCenterData();
                        setImportBusy(false);
                        setStatusBanner({
                          type: 'ok',
                          text: `Flushed ${res.imported} queued items (${res.skipped} skipped, ${res.remaining} left).`,
                        });
                      }}
                      className="px-3 py-2 rounded-lg bg-emerald-500/20 text-emerald-300 text-xs font-bold"
                    >
                      {lang === 'ar' ? `تفريغ الطابور (${importStatus?.queueLength})` : `Flush Queue (${importStatus?.queueLength})`}
                    </button>
                  )}
                </div>
              </div>

              {/* Targeted Country / Genre / Year Import */}
              <div className="bg-[#080808] border border-white/10 rounded-xl p-4 flex flex-wrap items-end gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1 flex items-center gap-1">
                    <Globe className="w-3 h-3" />
                    <span>{t(lang, 'filterCountryLabel')}</span>
                  </label>
                  <div className="flex gap-1.5">
                    <select
                      value={importCountryFilter}
                      onChange={(e) => setImportCountryFilter(e.target.value)}
                      className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                    >
                      <option value="all">{lang === 'ar' ? 'الكل (ALL Regions)' : 'All Regions (ALL)'}</option>
                      <option value="ar">العربية (ar)</option>
                      <option value="en">English (en)</option>
                      <option value="ja">Japanese (ja)</option>
                      <option value="ko">Korean (ko)</option>
                      <option value="tr">Turkish (tr)</option>
                      <option value="hi">Hindi (hi)</option>
                      <option value="fr">French (fr)</option>
                      <option value="es">Spanish (es)</option>
                      <option value="zh">Chinese (zh)</option>
                      <option value="de">German (de)</option>
                    </select>
                    <button
                      type="button"
                      disabled={importBusy}
                      onClick={() =>
                        void handleImportRun(
                          importCountryFilter === 'all'
                            ? { mode: 'all' }
                            : { mode: 'country', country: importCountryFilter }
                        )
                      }
                      className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-bold text-white"
                    >
                      {lang === 'ar' ? 'استيراد الدولة' : 'Import Region'}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'filtersGenre')}</label>
                  <div className="flex gap-1.5">
                    <select
                      value={importGenreFilter}
                      onChange={(e) => setImportGenreFilter(Number(e.target.value))}
                      className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                    >
                      <option value={28}>Action</option>
                      <option value={12}>Adventure</option>
                      <option value={16}>Animation</option>
                      <option value={35}>Comedy</option>
                      <option value={80}>Crime</option>
                      <option value={99}>Documentary</option>
                      <option value={18}>Drama</option>
                      <option value={10751}>Family</option>
                      <option value={14}>Fantasy</option>
                      <option value={27}>Horror</option>
                      <option value={9648}>Mystery</option>
                      <option value={10749}>Romance</option>
                      <option value={878}>Sci-Fi</option>
                      <option value={53}>Thriller</option>
                      <option value={10752}>War</option>
                    </select>
                    <button
                      type="button"
                      disabled={importBusy}
                      onClick={() => void handleImportRun({ mode: 'genre', genreId: importGenreFilter })}
                      className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-bold text-white"
                    >
                      {lang === 'ar' ? 'استيراد التصنيف' : 'Import Genre'}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'filtersYear')}</label>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={1950}
                      max={2027}
                      value={importYearFilter}
                      onChange={(e) => setImportYearFilter(Number(e.target.value) || 2026)}
                      className="w-24 bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                    />
                    <button
                      type="button"
                      disabled={importBusy}
                      onClick={() => void handleImportRun({ mode: 'year', year: importYearFilter })}
                      className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-bold text-white"
                    >
                      {lang === 'ar' ? 'استيراد السنة' : 'Import Year'}
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* Per-Bucket Cursor Status Table */}
            <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Database className="w-4 h-4 text-[#D4AF37]" />
                <span>{lang === 'ar' ? 'تقدم فئات الاستيراد (Buckets)' : 'Crawler Buckets & Page Cursors'}</span>
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-start">
                  <thead className="text-neutral-400 border-b border-white/10">
                    <tr>
                      <th className="py-2 px-3 text-start">Bucket</th>
                      <th className="py-2 px-3 text-start">{lang === 'ar' ? 'الصفحة الحالية' : 'Last Page'}</th>
                      <th className="py-2 px-3 text-start">{lang === 'ar' ? 'صفحات' : 'Pages'}</th>
                      <th className="py-2 px-3 text-start">{lang === 'ar' ? 'المستورد' : 'Imported'}</th>
                      <th className="py-2 px-3 text-start">{lang === 'ar' ? 'مكرر' : 'Skipped'}</th>
                      <th className="py-2 px-3 text-start">{lang === 'ar' ? 'الحالة' : 'Status'}</th>
                      <th className="py-2 px-3 text-end">{lang === 'ar' ? 'آخر تشغيل' : 'Last Run'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {Object.entries(importStatus?.buckets || {}).map(([key, b]) => (
                      <tr key={key}>
                        <td className="py-2.5 px-3 font-mono text-white font-semibold">
                          {(lang === 'ar' ? b.labelAr : b.labelEn) || key}
                        </td>
                        <td className="py-2.5 px-3 tabular-nums text-neutral-300">{b.lastPage}</td>
                        <td className="py-2.5 px-3 tabular-nums text-neutral-300">{b.totalPagesProcessed}</td>
                        <td className="py-2.5 px-3 tabular-nums text-emerald-400 font-bold">{b.importedCount}</td>
                        <td className="py-2.5 px-3 tabular-nums text-[#D4AF37]">{b.skippedDuplicates}</td>
                        <td className="py-2.5 px-3">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            b.status === 'running' ? 'bg-sky-500/15 text-sky-300' :
                            b.status === 'rate_limited' ? 'bg-amber-500/15 text-amber-300' :
                            b.status === 'error' ? 'bg-red-500/15 text-red-300' :
                            'bg-emerald-500/15 text-emerald-300'
                          }`}>
                            {b.status}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-end text-neutral-400 font-mono">
                          {b.lastRunAt ? new Date(b.lastRunAt).toLocaleString() : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Firestore Import Logs */}
            <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Clock className="w-4 h-4 text-sky-400" />
                <span>{lang === 'ar' ? 'سجل دفعات الاستيراد' : 'Import History Logs'} ({importLogs.length})</span>
              </h3>
              {importLogs.length === 0 ? (
                <p className="text-xs text-neutral-400">{lang === 'ar' ? 'لم تُسجّل دفعات بعد.' : 'No import batches logged yet.'}</p>
              ) : (
                <div className="space-y-2 max-h-72 overflow-y-auto pe-1">
                  {importLogs.map((log) => (
                    <div key={log.id} className="bg-[#080808] border border-white/10 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="font-mono text-neutral-200">
                        [{log.bucket}] {log.message}
                      </span>
                      <span className="text-[11px] tabular-nums text-neutral-400">
                        +<strong className="text-emerald-400">{log.imported}</strong> · skip {log.skipped} · err {log.failed}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2.4: SEASONS & EPISODES MANAGER */}
        {tab === 'episodes' && (
          <div className="space-y-6">
            <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <ListVideo className="w-4 h-4 text-[#E50914]" />
                    <span>{t(lang, 'seasonsEpisodesManager')}</span>
                  </h2>
                  <p className="text-xs text-neutral-400 mt-0.5">
                    {lang === 'ar'
                      ? 'أضف وعدّل المواسم والحلقات لأي مسلسل أو أنيمي مع الحفاظ على createdAt ومصادر المشاهدة المرتبطة.'
                      : 'Create and manage seasons & episodes while preserving createdAt and existing video sources.'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEpMgrKind('series');
                      setEpMgrSeriesId('');
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                      epMgrKind === 'series' ? 'bg-[#E50914] text-white' : 'bg-[#080808] text-neutral-300'
                    }`}
                  >
                    {t(lang, 'navSeries')} ({series.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEpMgrKind('anime');
                      setEpMgrSeriesId('');
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                      epMgrKind === 'anime' ? 'bg-[#E50914] text-white' : 'bg-[#080808] text-neutral-300'
                    }`}
                  >
                    {t(lang, 'navAnime')} ({animeList.length})
                  </button>
                </div>
              </div>

              <select
                value={epMgrSeriesId}
                onChange={(e) => setEpMgrSeriesId(e.target.value)}
                className="w-full md:w-1/2 bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value="">
                  {lang === 'ar' ? '-- اختر المسلسل أو الأنيمي --' : '-- Select Series or Anime --'}
                </option>
                {(epMgrKind === 'series' ? series : animeList).map((item) => (
                  <option key={item.id} value={item.id}>
                    {(lang === 'ar' ? item.titleAr : item.titleEn) || item.titleEn} ({item.releaseYear}) — [{item.id}]
                  </option>
                ))}
              </select>
            </div>

            {epMgrSeriesId && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                {/* Create Season + Episode Form */}
                <div className="lg:col-span-5 space-y-6">
                  <form onSubmit={handleSaveSeason} className="bg-[#121212] border border-white/10 rounded-2xl p-5 space-y-3">
                    <h3 className="text-sm font-bold text-white">
                      {lang === 'ar' ? 'إضافة أو تحديث موسم' : 'Add / Update Season'}
                    </h3>
                    <div className="grid grid-cols-3 gap-2">
                      <input
                        type="number"
                        min={0}
                        value={seasonNumInput}
                        onChange={(e) => setSeasonNumInput(Number(e.target.value) || 1)}
                        placeholder="#"
                        className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                      <input
                        type="text"
                        value={seasonNameArInput}
                        onChange={(e) => setSeasonNameArInput(e.target.value)}
                        placeholder="الموسم (عربي)"
                        className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                      <input
                        type="text"
                        value={seasonNameEnInput}
                        onChange={(e) => setSeasonNameEnInput(e.target.value)}
                        placeholder="Season (EN)"
                        className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-bold"
                    >
                      {lang === 'ar' ? 'حفظ الموسم' : 'Save Season'}
                    </button>
                  </form>

                  <form onSubmit={handleSaveEpisode} className="bg-[#121212] border border-white/10 rounded-2xl p-5 space-y-3">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-bold text-white">
                        {editingEpisodeId
                          ? lang === 'ar'
                            ? 'تعديل الحلقة'
                            : 'Edit Episode'
                          : lang === 'ar'
                            ? 'إضافة حلقة جديدة'
                            : 'Add Episode'}
                      </h3>
                      {editingEpisodeId && (
                        <button
                          type="button"
                          onClick={() => setEditingEpisodeId(null)}
                          className="text-xs text-neutral-400 hover:text-white"
                        >
                          {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <select
                        required
                        value={epSeasonIdInput}
                        onChange={(e) => setEpSeasonIdInput(e.target.value)}
                        className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      >
                        <option value="">{t(lang, 'selectSeason')}</option>
                        {epMgrSeasons.map((s) => (
                          <option key={s.id} value={s.id}>
                            {lang === 'ar' ? s.nameAr : s.nameEn}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min={1}
                        required
                        value={epNumberInput}
                        onChange={(e) => setEpNumberInput(Number(e.target.value) || 1)}
                        placeholder="Ep #"
                        className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="text"
                        required
                        value={epNameArInput}
                        onChange={(e) => setEpNameArInput(e.target.value)}
                        placeholder="عنوان الحلقة (عربي)"
                        className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                      <input
                        type="text"
                        required
                        value={epNameEnInput}
                        onChange={(e) => setEpNameEnInput(e.target.value)}
                        placeholder="Episode Title (EN)"
                        className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="url"
                        dir="ltr"
                        value={epStillInput}
                        onChange={(e) => setEpStillInput(e.target.value)}
                        placeholder="Still Image URL"
                        className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                      <input
                        type="number"
                        min={1}
                        value={epRuntimeInput}
                        onChange={(e) => setEpRuntimeInput(Number(e.target.value) || 45)}
                        placeholder="Runtime (min)"
                        className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                    </div>
                    <textarea
                      rows={2}
                      value={epOverviewArInput}
                      onChange={(e) => setEpOverviewArInput(e.target.value)}
                      placeholder="وصف الحلقة..."
                      className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                    />
                    <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={epIsActiveInput}
                        onChange={(e) => setEpIsActiveInput(e.target.checked)}
                        className="accent-[#E50914]"
                      />
                      <span>{t(lang, 'isActiveLabel')}</span>
                    </label>
                    <button
                      type="submit"
                      disabled={busy || !epSeasonIdInput}
                      className="w-full py-2.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-40"
                    >
                      {editingEpisodeId ? t(lang, 'saveChanges') : lang === 'ar' ? 'حفظ الحلقة' : 'Save Episode'}
                    </button>
                  </form>
                </div>

                {/* Seasons & Episodes List */}
                <div className="lg:col-span-7 bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base font-bold text-white">
                      {t(lang, 'seasons')} ({epMgrSeasons.length}) · {t(lang, 'episodes')} ({epMgrEpisodes.length})
                    </h3>
                    {!epMgrSeasons.some((s) => s.seasonNumber === 1) && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleCreateSeasonOne()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>{t(lang, 'createSeason1')}</span>
                      </button>
                    )}
                  </div>

                  {epMgrLoading ? (
                    <div className="h-32 rounded-xl bg-white/5 animate-pulse" />
                  ) : (
                    <div className="space-y-4 max-h-[600px] overflow-y-auto pe-1">
                      {epMgrSeasons.map((s) => {
                        const eps = epMgrEpisodes.filter((ep) => ep.seasonNumber === s.seasonNumber);
                        return (
                          <div key={s.id} className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-bold text-[#D4AF37]">
                                S{s.seasonNumber} · {lang === 'ar' ? s.nameAr : s.nameEn} ({eps.length})
                              </span>
                              <button
                                type="button"
                                onClick={async () => {
                                  await deleteSeasonRecord(s.id);
                                  await loadEpManagerData(epMgrSeriesId);
                                }}
                                className="text-xs text-red-400 hover:text-red-300"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className="space-y-2">
                              {eps.map((ep, idx) => (
                                <div
                                  key={ep.id}
                                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#121212] text-xs"
                                >
                                  <div className="min-w-0">
                                    <span className="font-bold text-white">
                                      E{ep.episodeNumber} · {lang === 'ar' ? ep.nameAr : ep.nameEn}
                                    </span>
                                    <span className="ms-2 text-[10px] text-neutral-400">
                                      [{ep.status}] {ep.isActive === false ? '· Disabled' : ''}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={idx === 0}
                                      onClick={async () => {
                                        await swapEpisodeOrder(eps, idx, -1);
                                        await loadEpManagerData(epMgrSeriesId);
                                      }}
                                      title={t(lang, 'moveUp')}
                                      className="p-1 rounded bg-white/5 hover:bg-white/10 text-neutral-300 disabled:opacity-30"
                                    >
                                      <ArrowUp className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      disabled={idx === eps.length - 1}
                                      onClick={async () => {
                                        await swapEpisodeOrder(eps, idx, 1);
                                        await loadEpManagerData(epMgrSeriesId);
                                      }}
                                      title={t(lang, 'moveDown')}
                                      className="p-1 rounded bg-white/5 hover:bg-white/10 text-neutral-300 disabled:opacity-30"
                                    >
                                      <ArrowDown className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openManageSourcesFor(epMgrKind, epMgrSeriesId, ep.id)}
                                      className="px-2 py-1 rounded bg-[#E50914]/20 text-[#ff6b72] text-[11px] font-semibold"
                                    >
                                      {lang === 'ar' ? 'السيرفرات' : 'Servers'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setEditingEpisodeId(ep.id);
                                        setEpSeasonIdInput(ep.seasonId);
                                        setEpNumberInput(ep.episodeNumber);
                                        setEpNameArInput(ep.nameAr);
                                        setEpNameEnInput(ep.nameEn);
                                        setEpStillInput(ep.stillPath || '');
                                        setEpRuntimeInput(ep.runtime || 45);
                                        setEpOverviewArInput(ep.overviewAr || '');
                                        setEpIsActiveInput(ep.isActive !== false);
                                      }}
                                      className="p-1 text-neutral-300 hover:text-white"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        await deleteEpisodeRecord(ep.id);
                                        await loadEpManagerData(epMgrSeriesId);
                                      }}
                                      className="p-1 text-red-400 hover:text-red-300"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2.5: VIDEO SOURCES MANAGER + P0 DIAGNOSTICS */}
        {tab === 'sources' && (
          <div className="space-y-6">
            {/* Sub-navigation: Manage vs Mapping Diagnostics vs Server Reports */}
            <div className="flex flex-wrap items-center justify-between gap-3 bg-[#121212] border border-white/10 rounded-2xl p-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSourcesView('manage')}
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
                    sourcesView === 'manage'
                      ? 'bg-[#E50914] text-white'
                      : 'bg-[#080808] text-neutral-300 hover:text-white'
                  }`}
                >
                  <Link2 className="w-4 h-4" />
                  <span>{t(lang, 'videoSourcesManager')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSourcesView('diagnostics')}
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
                    sourcesView === 'diagnostics'
                      ? 'bg-[#E50914] text-white'
                      : 'bg-[#080808] text-neutral-300 hover:text-white'
                  }`}
                >
                  <Wrench className="w-4 h-4" />
                  <span>{t(lang, 'sourceDiagnostics')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSourcesView('reports')}
                  className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-colors ${
                    sourcesView === 'reports'
                      ? 'bg-[#E50914] text-white'
                      : 'bg-[#080808] text-neutral-300 hover:text-white'
                  }`}
                >
                  <Flag className="w-4 h-4" />
                  <span>
                    {t(lang, 'serverReportsTab')} ({openReportsCount})
                  </span>
                </button>
              </div>
            </div>

            {sourcesView === 'manage' ? (
              <>
                {/* Target Movie / Series / Episode / Anime Selector */}
                <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-white flex items-center gap-2">
                        <Link2 className="w-4 h-4 text-[#E50914]" />
                        <span>{t(lang, 'videoSourcesManager')}</span>
                      </h2>
                      <p className="text-xs text-neutral-400 mt-0.5">
                        {lang === 'ar'
                          ? 'اختر العمل المستهدف وتحقق من بطاقة التأكيد البصرية قبل إضافة أو تعديل أي سيرفر.'
                          : 'Explicitly select the target work and verify its card below before adding or editing any server.'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {(['movie', 'series', 'anime'] as const).map((kind) => (
                        <button
                          key={kind}
                          type="button"
                          onClick={() => {
                            setSrcContentType(kind);
                            setSrcWorkId('');
                            setSrcEpisodeId('');
                            setSrcWorkSearch('');
                            setSrcAttached([]);
                            resetSourceForm(0);
                          }}
                          className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                            srcContentType === kind
                              ? 'bg-[#E50914] text-white'
                              : 'bg-[#080808] border border-white/15 text-neutral-300'
                          }`}
                        >
                          {kind === 'movie'
                            ? `${t(lang, 'navMovies')} (${movies.length})`
                            : kind === 'series'
                              ? `${t(lang, 'navSeries')} (${series.length})`
                              : `${t(lang, 'navAnime')} (${animeList.length})`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-neutral-400 absolute start-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={srcWorkSearch}
                        onChange={(e) => setSrcWorkSearch(e.target.value)}
                        placeholder={t(lang, 'selectWorkForSources')}
                        className="w-full bg-[#080808] border border-white/15 rounded-lg ps-8 pe-3 py-2 text-xs text-white focus:border-[#E50914] focus:outline-none"
                      />
                    </div>

                    <select
                      value={srcWorkId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setSrcWorkId(nextId);
                        setSrcEpisodeId('');
                        setEditingSourceId(null);
                        setSrcTestResult(null);
                      }}
                      className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                    >
                      <option value="">
                        {lang === 'ar' ? '-- اختر العمل بدقة --' : '-- Explicitly Select Target --'}
                      </option>
                      {filteredTargets.map((item) => (
                        <option key={item.id} value={item.id}>
                          {(lang === 'ar' ? item.titleAr : item.titleEn) || item.titleEn} ({item.releaseYear}) — [{item.id}]
                        </option>
                      ))}
                    </select>

                    {srcContentType !== 'movie' ? (
                      <select
                        value={srcEpisodeId}
                        disabled={srcEpisodesLoading || srcEpisodes.length === 0}
                        onChange={(e) => {
                          setSrcEpisodeId(e.target.value);
                          setEditingSourceId(null);
                          setSrcTestResult(null);
                        }}
                        className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white disabled:opacity-50"
                      >
                        {srcEpisodesLoading ? (
                          <option value="">{lang === 'ar' ? 'جاري تحميل الحلقات...' : 'Loading episodes...'}</option>
                        ) : srcEpisodes.length === 0 ? (
                          <option value="">
                            {srcContentType === 'anime'
                              ? lang === 'ar'
                                ? 'ربط مباشر على صفحة الأنيمي'
                                : 'Direct Anime Level Sources'
                              : lang === 'ar'
                                ? 'لا توجد حلقات مسجلة لهذا المسلسل'
                                : 'No episodes found'}
                          </option>
                        ) : (
                          srcEpisodes.map((ep) => (
                            <option key={ep.id} value={ep.id}>
                              S{ep.seasonNumber}E{ep.episodeNumber} · {lang === 'ar' ? ep.nameAr : ep.nameEn} [{ep.status}]
                            </option>
                          ))
                        )}
                      </select>
                    ) : (
                      <div className="flex items-center justify-end">
                        {selectedWork && (
                          <button
                            type="button"
                            onClick={() => navigate({ page: 'details', contentType: 'movie', id: selectedWork.id })}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-neutral-200"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>{lang === 'ar' ? 'معاينة الفيلم' : 'View Movie'}</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Visual Target Verification Card BEFORE Saving */}
                  {selectedWork && activeSourceTargetId ? (
                    <div className="bg-[#080808] border border-[#D4AF37]/40 rounded-xl p-4 flex flex-wrap items-center gap-4">
                      <div className="w-14 aspect-[2/3] rounded-lg overflow-hidden bg-neutral-900 shrink-0">
                        <SmartImage
                          src={selectedWork.posterPath || selectedWork.backdropPath}
                          alt={selectedWork.titleEn}
                          className="w-full h-full"
                        />
                      </div>
                      <div className="flex-1 min-w-0 space-y-1">
                        <p className="text-xs text-[#D4AF37] font-bold">
                          {lang === 'ar' ? 'تأكيد العمل المستهدف للربط:' : 'Verified Target for Binding:'}
                        </p>
                        <h3 className="text-sm font-bold text-white truncate">
                          {lang === 'ar' ? selectedWork.titleAr : selectedWork.titleEn} ({selectedWork.releaseYear})
                        </h3>
                        <p className="text-[11px] font-mono text-neutral-400 truncate" dir="ltr">
                          contentId: {activeSourceTargetId} · type: {activeSourceTargetType} · TMDB: {selectedWork.tmdbId || 0}
                        </p>
                      </div>
                      <div className="text-end shrink-0">
                        <span className="text-xs font-bold text-white tabular-nums">
                          {srcAttached.length} {lang === 'ar' ? 'سيرفرات حالية' : 'Attached Servers'}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3.5 flex items-center gap-2.5 text-xs text-amber-300">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>
                        {lang === 'ar'
                          ? 'لم يتم اختيار هدف محدد بعد. اختر الفيلم أو المسلسل/الحلقة أو الأنيمي من القائمة أعلاه للربط الدقيق.'
                          : 'No target selected yet. Explicitly select a Movie, Episode, or Anime above before saving sources.'}
                      </span>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                  {/* Add / Edit Form */}
                  <form
                    onSubmit={handleSaveVideoSource}
                    className="lg:col-span-5 bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4 h-fit"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-base font-bold text-white">
                        {editingSourceId ? t(lang, 'editVideoSource') : t(lang, 'addVideoSource')}
                      </h3>
                      {editingSourceId && (
                        <button
                          type="button"
                          onClick={() => resetSourceForm(srcAttached.length)}
                          className="text-xs text-neutral-400 hover:text-white inline-flex items-center gap-1"
                        >
                          <X className="w-3.5 h-3.5" />
                          <span>{lang === 'ar' ? 'إلغاء التعديل' : 'Cancel Edit'}</span>
                        </button>
                      )}
                    </div>

                    <div>
                      <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'providerNameLabel')}</label>
                      <input
                        type="text"
                        required
                        value={srcProviderName}
                        onChange={(e) => setSrcProviderName(e.target.value)}
                        placeholder="Server 1"
                        className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <div>
                        <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'sourceTypeLabel')}</label>
                        <select
                          value={srcType}
                          onChange={(e) => {
                            setSrcType(e.target.value as AdminSourceType);
                            setSrcTestResult(null);
                          }}
                          className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                        >
                          <option value="direct">{t(lang, 'sourceTypeDirect')}</option>
                          <option value="embed">{t(lang, 'sourceTypeEmbed')}</option>
                          <option value="external">{t(lang, 'sourceTypeExternal')}</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'quality')}</label>
                        <select
                          value={srcQuality}
                          onChange={(e) => setSrcQuality(e.target.value)}
                          className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                        >
                          <option value="4K">4K UHD</option>
                          <option value="1080p">1080p FHD</option>
                          <option value="720p">720p HD</option>
                          <option value="HD">HD</option>
                          <option value="SD">SD</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'sourceUrlLabel')}</label>
                      <textarea
                        required
                        rows={2}
                        dir="ltr"
                        value={srcUrl}
                        onChange={(e) => {
                          const nextRaw = e.target.value;
                          setSrcUrl(nextRaw);
                          setSrcTestResult(null);
                          setSrcPreviewDiag(null);
                          const autoKind = detectSourceKindFromInput(nextRaw)?.suggestedAdminType;
                          if (autoKind && autoKind !== srcType) {
                            setSrcType(autoKind);
                          }
                        }}
                        placeholder={
                          srcType === 'direct'
                            ? 'https://cdn.example.com/stream.m3u8 or .mp4'
                            : srcType === 'embed'
                              ? 'https://... or <iframe src="https://..."></iframe>'
                              : 'https://official-platform.com/watch/...'
                        }
                        className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                      />
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'languageLabel')}</label>
                        <select
                          value={srcLanguage}
                          onChange={(e) => setSrcLanguage(e.target.value)}
                          className="w-full bg-[#080808] border border-white/15 rounded-lg px-2.5 py-2 text-xs text-white"
                        >
                          <option value="ar">العربية (ar)</option>
                          <option value="en">English (en)</option>
                          <option value="ja">日本語 (ja)</option>
                          <option value="tr">Türkçe (tr)</option>
                          <option value="ko">한국어 (ko)</option>
                          <option value="multi">Multi</option>
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'sortOrderLabel')}</label>
                        <input
                          type="number"
                          min={0}
                          max={1000}
                          value={srcSortOrder}
                          onChange={(e) => setSrcSortOrder(Number(e.target.value) || 0)}
                          className="w-full bg-[#080808] border border-white/15 rounded-lg px-2.5 py-2 text-xs text-white tabular-nums"
                        />
                      </div>
                      <div className="flex flex-col justify-end gap-1.5 pb-1">
                        <label className="flex items-center gap-1.5 text-[11px] text-neutral-200 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={srcIsActive}
                            onChange={(e) => setSrcIsActive(e.target.checked)}
                            className="accent-[#E50914]"
                          />
                          <span>{t(lang, 'isActiveLabel')}</span>
                        </label>
                        <label className="flex items-center gap-1.5 text-[11px] text-[#D4AF37] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={srcIsDefault}
                            onChange={(e) => setSrcIsDefault(e.target.checked)}
                            className="accent-[#D4AF37]"
                          />
                          <span>{t(lang, 'defaultSource')}</span>
                        </label>
                      </div>
                    </div>

                    <div>
                      <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'subtitleLabel')}</label>
                      <input
                        type="text"
                        dir="ltr"
                        value={srcSubtitle}
                        onChange={(e) => setSrcSubtitle(e.target.value)}
                        placeholder="https://cdn.example.com/subtitles/ar.vtt"
                        className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                      />
                    </div>

                    {(srcType === 'embed' ||
                      srcType === 'external' ||
                      srcIframeMode !== 'auto' ||
                      srcUrl.trim().length > 0) && (
                      <PlayerCompatibilityPanel
                        lang={lang}
                        sourceUrl={srcUrl}
                        detectedType={srcTestResult?.detectedStreamType || srcType}
                        iframeMode={srcIframeMode}
                        onIframeModeChange={(mode) => {
                          setSrcIframeMode(mode);
                          setSrcPreviewDiag(null);
                        }}
                        sandboxNote={srcSandboxNote}
                        onSandboxNoteChange={setSrcSandboxNote}
                        customProfilesJson={settingsDraft.iframeProfilesJson}
                        serverProbeResult={srcTestResult}
                        playerDiagnostics={srcPreviewDiag}
                        onApproveHost={(host, mode) => void handleApproveIframeHost(host, mode)}
                      />
                    )}

                    <div>
                      <label className="block text-[11px] text-neutral-400 mb-1">{t(lang, 'adminNotesLabel')}</label>
                      <input
                        type="text"
                        value={srcNotes}
                        onChange={(e) => setSrcNotes(e.target.value)}
                        placeholder={lang === 'ar' ? 'ملاحظات المشرف...' : 'Optional note...'}
                        className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                    </div>

                    {srcTestResult && (
                      <div
                        className={`p-3 rounded-xl border text-xs space-y-2 ${
                          srcTestResult.ok
                            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                            : srcTestResult.serverCheckStatus === 'http_403_waf'
                              ? 'bg-sky-500/10 border-sky-500/30 text-sky-200'
                              : 'bg-red-500/10 border-red-500/30 text-red-300'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 font-bold">
                          <span>
                            {srcTestResult.ok
                              ? 'Valid Source'
                              : srcTestResult.serverCheckStatus === 'http_403_waf'
                                ? lang === 'ar'
                                  ? 'حماية خادم 403 (قابل للحفظ والمعاينة بالمتصفح)'
                                  : 'HTTP 403 WAF (Savable — Browser Check)'
                                : 'Check Failed'}
                          </span>
                          <div className="flex items-center gap-2 font-mono text-[11px]">
                            {typeof srcTestResult.responseTimeMs === 'number' && (
                              <span>{srcTestResult.responseTimeMs}ms</span>
                            )}
                            <span className="uppercase">{srcTestResult.detectedStreamType}</span>
                          </div>
                        </div>
                        <p className="text-[11px] opacity-90">{srcTestResult.message}</p>
                        {(srcTestResult.xFrameOptions || srcTestResult.cspFrameAncestors || srcTestResult.sandboxWarning) && (
                          <div className="text-[11px] text-amber-200 bg-black/30 rounded-lg p-2 space-y-0.5 font-mono" dir="ltr">
                            {srcTestResult.xFrameOptions && <p>X-Frame-Options: {srcTestResult.xFrameOptions}</p>}
                            {srcTestResult.cspFrameAncestors && <p>CSP frame-ancestors: {srcTestResult.cspFrameAncestors}</p>}
                            {srcTestResult.sandboxWarning && <p>{srcTestResult.sandboxWarning}</p>}
                          </div>
                        )}
                        {srcTestResult.blocksFrame && (
                          <p className="text-[11px] text-amber-300">
                            {lang === 'ar'
                              ? 'تنبيه: السيرفر يرسل X-Frame-Options أو يمنع التضمين داخل iframe.'
                              : 'Warning: Provider restricts iframe embedding (X-Frame-Options / CSP).'}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-2">
                          {srcTestResult.recommendedSourceType &&
                            srcTestResult.recommendedSourceType !== srcType && (
                              <button
                                type="button"
                                onClick={() => {
                                  setSrcType(srcTestResult.recommendedSourceType!);
                                  setSrcPreviewOpen(true);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-[11px] font-bold"
                              >
                                <Sparkles className="w-3 h-3" />
                                <span>
                                  {lang === 'ar'
                                    ? `التبديل المقترح إلى (${srcTestResult.recommendedSourceType})`
                                    : `Switch to Recommended (${srcTestResult.recommendedSourceType})`}
                                </span>
                              </button>
                            )}
                          {srcTestResult.recommendedIframeMode &&
                            srcTestResult.recommendedIframeMode !== srcIframeMode && (
                              <button
                                type="button"
                                onClick={() => setSrcIframeMode(srcTestResult.recommendedIframeMode!)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#D4AF37] hover:bg-[#c49d2b] text-black text-[11px] font-bold"
                              >
                                <Shield className="w-3 h-3" />
                                <span>
                                  {lang === 'ar'
                                    ? `تطبيق وضع Iframe: ${srcTestResult.recommendedIframeMode}`
                                    : `Apply Iframe Mode: ${srcTestResult.recommendedIframeMode}`}
                                </span>
                              </button>
                            )}
                        </div>
                      </div>
                    )}

                    {/* Unified 16:9 Source Preview & Pipeline Comparison Box */}
                    {srcPreviewOpen && srcUrl.trim() && (() => {
                      let previewInfo: ReturnType<typeof sanitizeAdminSourceInput> | null = null;
                      let previewErr = '';
                      const extractedDetails = extractSourceDetails(srcUrl.trim());
                      try {
                        previewInfo = sanitizeAdminSourceInput(srcUrl.trim(), srcType);
                      } catch (err) {
                        previewErr = err instanceof Error ? err.message : 'Invalid source URL';
                      }
                      const editingSourceDoc = editingSourceId
                        ? srcAttached.find((x) => x.id === editingSourceId)
                        : undefined;
                      const previewSourceObj: VideoSource | null = previewInfo
                        ? {
                            id: editingSourceId || 'admin_preview_tmp',
                            contentId: activeSourceTargetId || 'preview',
                            contentType: activeSourceTargetType,
                            providerId: 'manual_admin',
                            providerName: srcProviderName || 'Preview Server',
                            sourceType: srcType,
                            sourceUrl: previewInfo.sourceUrl,
                            streamType: previewInfo.streamType,
                            playbackUrl: previewInfo.playbackUrl,
                            embedUrl: previewInfo.embedUrl,
                            externalUrl: previewInfo.externalUrl,
                            allowEmbed: previewInfo.allowEmbed,
                            isActive: true,
                            isVerified: true,
                            verificationStatus: 'valid',
                            iframeMode: srcIframeMode,
                            sandboxNote: srcSandboxNote,
                          }
                        : null;
                      const resolvedProfile = previewInfo
                        ? resolveIframeCompatibilityProfile(
                            previewInfo.embedUrl || previewInfo.sourceUrl,
                            settingsDraft.iframeProfilesJson,
                            srcIframeMode,
                            { hasExplicitSandboxNote: Boolean(srcSandboxNote.trim()) }
                          )
                        : null;
                      const savedUrlForCompare = editingSourceDoc
                        ? editingSourceDoc.embedUrl ||
                          editingSourceDoc.playbackUrl ||
                          editingSourceDoc.sourceUrl ||
                          ''
                        : previewInfo
                          ? previewInfo.embedUrl || previewInfo.playbackUrl || previewInfo.sourceUrl
                          : '';
                      const hasPipelineMismatch = Boolean(
                        srcPreviewDiag?.actualDomSrc &&
                          savedUrlForCompare &&
                          srcPreviewDiag.actualDomSrc !== savedUrlForCompare &&
                          !srcPreviewDiag.actualDomSrc.startsWith(savedUrlForCompare.split('?')[0])
                      );

                      return (
                        <div className="bg-[#050505] border border-white/15 rounded-xl p-3 space-y-3">
                          <div className="flex items-center justify-between text-[11px] text-neutral-300 px-1">
                            <span className="font-semibold flex items-center gap-1.5">
                              <Play className="w-3.5 h-3.5 text-[#E50914]" />
                              {lang === 'ar'
                                ? 'اختبار المشغل الموحد (UniversalPlayer 16:9)'
                                : 'Unified Player Test (16:9)'}
                            </span>
                            <button
                              type="button"
                              onClick={() => setSrcPreviewOpen(false)}
                              className="text-neutral-400 hover:text-white"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {previewErr ? (
                            <p className="text-xs text-red-400 p-3">{previewErr}</p>
                          ) : previewSourceObj ? (
                            <UniversalPlayer
                              contentId={activeSourceTargetId || 'admin_preview'}
                              contentType="movie"
                              title={srcProviderName || 'Admin Preview'}
                              lang={lang}
                              source={previewSourceObj}
                              customProfilesJson={settingsDraft.iframeProfilesJson}
                              isAdminTestMode
                              onPlaybackStateChange={(diag) => setSrcPreviewDiag(diag)}
                              onSaveDomainCompatible={(host, mode) =>
                                void handleApproveIframeHost(host, mode)
                              }
                            />
                          ) : null}

                          {/* Pipeline Comparison Diagnostics Box (Secrets Redacted) */}
                          <div
                            className="bg-[#0b0b0b] border border-white/10 rounded-lg p-2.5 text-[10px] font-mono text-neutral-300 space-y-1"
                            dir="ltr"
                          >
                            <div className="flex items-center justify-between text-neutral-400 font-sans text-[11px] pb-1 border-b border-white/5">
                              <span className="font-bold text-white">Source Pipeline Diagnostics</span>
                              {resolvedProfile && (
                                <span className="text-[#D4AF37]">
                                  Mode: {resolvedProfile.mode}
                                </span>
                              )}
                            </div>
                            <p className="truncate">
                              <span className="text-neutral-500">1. Raw Input:</span>{' '}
                              {redactUrlSecretsForDiagnostics(srcUrl)}
                            </p>
                            <p className="truncate">
                              <span className="text-neutral-500">2. Extracted src:</span>{' '}
                              {redactUrlSecretsForDiagnostics(extractedDetails.extractedUrl)}
                            </p>
                            <p className="truncate">
                              <span className="text-neutral-500">3. Saved/Norm URL:</span>{' '}
                              {redactUrlSecretsForDiagnostics(savedUrlForCompare)}
                            </p>
                            <p className="truncate">
                              <span className="text-neutral-500">4. Player Input:</span>{' '}
                              {redactUrlSecretsForDiagnostics(srcPreviewDiag?.playerInputUrl || savedUrlForCompare)}
                            </p>
                            <p className="truncate">
                              <span className="text-neutral-500">5. DOM src:</span>{' '}
                              {redactUrlSecretsForDiagnostics(srcPreviewDiag?.actualDomSrc || 'pending')}
                            </p>
                            <div className="flex flex-wrap gap-3 pt-1 text-[10px]">
                              <span>
                                <span className="text-neutral-500">DOM sandbox:</span>{' '}
                                <span className={srcPreviewDiag?.sandboxActive ? 'text-amber-300' : 'text-emerald-300'}>
                                  {srcPreviewDiag
                                    ? srcPreviewDiag.sandboxActive
                                      ? `ACTIVE (${srcPreviewDiag.sandboxAttributesApplied || 'applied'})`
                                      : 'OMITTED'
                                    : 'pending'}
                                </span>
                              </span>
                              <span>
                                <span className="text-neutral-500">Playback:</span>{' '}
                                <span className="text-sky-300">
                                  {srcPreviewDiag?.videoPlaybackStatus || 'pending'}
                                </span>
                              </span>
                              {srcPreviewDiag?.providerHost && (
                                <span>
                                  <span className="text-neutral-500">Host:</span>{' '}
                                  <span className="text-neutral-200">{srcPreviewDiag.providerHost}</span>
                                </span>
                              )}
                            </div>
                            {hasPipelineMismatch && (
                              <p className="text-red-400 font-sans font-semibold pt-1">
                                Mismatch detected between saved source URL and mounted DOM player src!
                              </p>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        disabled={srcTesting || !srcUrl.trim()}
                        onClick={() => void handleTestSourceUrl()}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-40"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${srcTesting ? 'animate-spin' : ''}`} />
                        <span>{srcTesting ? t(lang, 'testingSource') : t(lang, 'testSource')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!srcUrl.trim()}
                        onClick={() => setSrcPreviewOpen((v) => !v)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-40"
                      >
                        <Video className="w-3.5 h-3.5 text-[#E50914]" />
                        <span>{lang === 'ar' ? 'معاينة' : 'Preview'}</span>
                      </button>
                      <button
                        type="submit"
                        disabled={srcSaving || !activeSourceTargetId || !selectedWork || !srcUrl.trim()}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-40"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>
                          {srcSaving
                            ? '...'
                            : editingSourceId
                              ? t(lang, 'saveChanges')
                              : t(lang, 'addVideoSource')}
                        </span>
                      </button>
                    </div>
                  </form>

                  {/* Attached Sources List with Reorder Controls */}
                  <div className="lg:col-span-7 bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                    <div className="flex items-center justify-between">
                      <h3 className="text-base font-bold text-white">
                        {t(lang, 'availableSources')} ({srcAttached.length})
                      </h3>
                      <button
                        type="button"
                        onClick={() => void loadAttachedSources(activeSourceTargetId)}
                        className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-neutral-300"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${srcLoading ? 'animate-spin' : ''}`} />
                      </button>
                    </div>

                    {!activeSourceTargetId ? (
                      <p className="text-xs text-neutral-400 py-8 text-center">
                        {lang === 'ar'
                          ? 'اختر فيلماً أو حلقة أو أنيمي لعرض وإدارة السيرفرات المرتبطة به.'
                          : 'Select a target above to view and manage its attached servers.'}
                      </p>
                    ) : srcLoading ? (
                      <div className="space-y-2.5">
                        <div className="h-20 rounded-xl bg-white/5 animate-pulse" />
                        <div className="h-20 rounded-xl bg-white/5 animate-pulse" />
                      </div>
                    ) : srcAttached.length === 0 ? (
                      <div className="py-10 text-center space-y-2 border border-dashed border-white/10 rounded-xl">
                        <p className="text-xs text-neutral-400">{t(lang, 'noSourcesAttached')}</p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {srcAttached.map((s, idx) => {
                          const displayUrl = s.sourceUrl || s.playbackUrl || s.embedUrl || s.externalUrl || '';
                          const isDisabled = s.isActive === false;
                          return (
                            <div
                              key={s.id}
                              className={`rounded-xl border p-4 space-y-3 transition-colors ${
                                isDisabled
                                  ? 'bg-[#080808]/60 border-white/5 opacity-65'
                                  : s.isDefault
                                    ? 'bg-[#0c0c0c] border-[#D4AF37]/40'
                                    : 'bg-[#080808] border-white/10'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="text-xs font-bold text-white">{s.providerName}</span>
                                  {s.isDefault && (
                                    <span className="px-2 py-0.5 rounded bg-[#D4AF37]/20 text-[#D4AF37] text-[10px] font-bold">
                                      {t(lang, 'defaultSource')}
                                    </span>
                                  )}
                                  <span
                                    className={`px-2 py-0.5 rounded text-[10px] font-semibold ${
                                      isDisabled ? 'bg-neutral-800 text-neutral-400' : 'bg-emerald-500/15 text-emerald-300'
                                    }`}
                                  >
                                    {isDisabled ? t(lang, 'disabledLabel') : t(lang, 'isActiveLabel')}
                                  </span>
                                  <span className="px-2 py-0.5 rounded bg-white/10 text-neutral-200 text-[10px] font-mono uppercase">
                                    {s.sourceType || s.streamType}
                                  </span>
                                  {s.quality && (
                                    <span className="px-2 py-0.5 rounded bg-white/5 text-neutral-300 text-[10px]">
                                      {s.quality}
                                    </span>
                                  )}
                                </div>

                                <span
                                  className={`text-[11px] font-semibold ${
                                    s.verificationStatus === 'valid'
                                      ? 'text-emerald-400'
                                      : s.verificationStatus === 'external_only'
                                        ? 'text-[#D4AF37]'
                                        : s.verificationStatus === 'unverified'
                                          ? 'text-neutral-400'
                                          : 'text-red-400'
                                  }`}
                                >
                                  {s.verificationStatus}
                                </span>
                              </div>

                              <p className="text-[11px] font-mono text-neutral-400 truncate" dir="ltr">
                                {displayUrl}
                              </p>

                              <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-white/5">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => void handleReorderAttachedSource(idx, -1)}
                                  className="p-1.5 rounded bg-white/5 hover:bg-white/10 text-neutral-300 disabled:opacity-30"
                                  title="Move Up"
                                >
                                  <ArrowUp className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === srcAttached.length - 1}
                                  onClick={() => void handleReorderAttachedSource(idx, 1)}
                                  className="p-1.5 rounded bg-white/5 hover:bg-white/10 text-neutral-300 disabled:opacity-30"
                                  title="Move Down"
                                >
                                  <ArrowDown className="w-3.5 h-3.5" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleTestSourceUrl(
                                      displayUrl,
                                      s.sourceType || (s.allowEmbed ? 'embed' : 'external')
                                    )
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-neutral-200 text-[11px] font-semibold inline-flex items-center gap-1"
                                >
                                  <RefreshCw className="w-3 h-3" />
                                  <span>{t(lang, 'testSource')}</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setTestModalDiag(null);
                                    setTestModalSource(s);
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-[#E50914]/15 hover:bg-[#E50914]/25 text-[#ff6b72] text-[11px] font-bold inline-flex items-center gap-1"
                                >
                                  <Play className="w-3 h-3 fill-current" />
                                  <span>{lang === 'ar' ? 'اختبار السيرفر' : 'Test Server'}</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() => startEditingSource(s)}
                                  className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-neutral-200 text-[11px] font-semibold inline-flex items-center gap-1"
                                >
                                  <Edit3 className="w-3 h-3" />
                                  <span>{t(lang, 'editVideoSource')}</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={async () => {
                                    await toggleVideoSourceActive(
                                      s,
                                      isDisabled,
                                      srcContentType !== 'movie' ? srcWorkId : undefined
                                    );
                                    await Promise.all([loadAttachedSources(activeSourceTargetId), loadAdminData()]);
                                  }}
                                  className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-neutral-200 text-[11px] font-semibold inline-flex items-center gap-1"
                                >
                                  <Power className="w-3 h-3" />
                                  <span>{isDisabled ? (lang === 'ar' ? 'تفعيل' : 'Enable') : lang === 'ar' ? 'تعطيل' : 'Disable'}</span>
                                </button>

                                {!s.isDefault && (
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      await setDefaultVideoSource(
                                        s,
                                        srcContentType !== 'movie' ? srcWorkId : undefined
                                      );
                                      await Promise.all([loadAttachedSources(activeSourceTargetId), loadAdminData()]);
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-[#D4AF37]/15 hover:bg-[#D4AF37]/25 text-[#D4AF37] text-[11px] font-semibold inline-flex items-center gap-1"
                                  >
                                    <Star className="w-3 h-3" />
                                    <span>{t(lang, 'setDefaultSource')}</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={async () => {
                                    await deleteVideoSourceRecord(
                                      s,
                                      srcContentType !== 'movie' ? srcWorkId : undefined
                                    );
                                    if (editingSourceId === s.id) resetSourceForm(srcAttached.length - 1);
                                    await Promise.all([loadAttachedSources(activeSourceTargetId), loadAdminData()]);
                                  }}
                                  className="ms-auto px-2.5 py-1 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-300 text-[11px] font-semibold inline-flex items-center gap-1"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* V4.0 Iframe Compatibility Profiles Manager */}
                <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-base font-bold text-white flex items-center gap-2">
                        <Shield className="w-4 h-4 text-[#D4AF37]" />
                        <span>{t(lang, 'iframeManagerTitle')} ({iframeProfilesDraft.length})</span>
                      </h3>
                      <p className="text-[11px] text-neutral-400 mt-0.5">
                        {lang === 'ar'
                          ? 'إدارة ملفات توافق الـ iframe لكل نطاق مزود (strict_sandbox / relaxed_sandbox / verified_unsandboxed / official_external / external_only) واختبار قيود X-Frame-Options.'
                          : 'Manage per-host iframe compatibility profiles and inspect provider X-Frame-Options / CSP restrictions.'}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setIframeProfilesDraft(DEFAULT_IFRAME_PROFILES)}
                        className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-neutral-200 font-semibold"
                      >
                        {lang === 'ar' ? 'استعادة الافتراضي' : 'Reset Defaults'}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            const payload = buildSafeSettingsPayload();
                            setSettingsDraft(payload);
                            await saveSystemSettings(payload);
                            setStatusBanner({
                              type: 'ok',
                              text: lang === 'ar' ? 'تم حفظ ملفات توافق Iframe بنجاح.' : 'Iframe compatibility profiles saved.',
                            });
                          } finally {
                            setBusy(false);
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{t(lang, 'saveChanges')}</span>
                      </button>
                    </div>
                  </div>

                  {/* Probe URL */}
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-2 bg-[#080808] border border-white/10 rounded-xl p-3">
                    <input
                      type="url"
                      dir="ltr"
                      value={iframeTestUrlInput}
                      onChange={(e) => setIframeTestUrlInput(e.target.value)}
                      placeholder="https://provider.example.com/embed/123"
                      className="md:col-span-3 bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                    />
                    <button
                      type="button"
                      disabled={iframeTestBusy || !iframeTestUrlInput.trim()}
                      onClick={async () => {
                        setIframeTestBusy(true);
                        setIframeTestResult(null);
                        try {
                          const res = await testVideoSourceOnServer(iframeTestUrlInput.trim(), 'embed');
                          setIframeTestResult(res);
                          try {
                            const host = new URL(iframeTestUrlInput.trim()).hostname.replace(/^www\./, '');
                            setIframeHostInput(host);
                            if (res.recommendedIframeMode) setIframeModeInput(res.recommendedIframeMode);
                          } catch {
                            // ignore parse error
                          }
                        } catch (err) {
                          setIframeTestResult({
                            ok: false,
                            isVerified: false,
                            allowEmbed: false,
                            verificationStatus: 'broken',
                            detectedStreamType: 'external',
                            normalizedUrl: iframeTestUrlInput.trim(),
                            message: err instanceof Error ? err.message : 'Test failed',
                          });
                        } finally {
                          setIframeTestBusy(false);
                        }
                      }}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-40"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${iframeTestBusy ? 'animate-spin' : ''}`} />
                      <span>{lang === 'ar' ? 'فحص توافق النطاق' : 'Probe Embed Headers'}</span>
                    </button>
                  </div>

                  {iframeTestResult && (
                    <div className="bg-[#080808] border border-white/15 rounded-xl p-3 text-xs space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-bold text-white">{iframeTestResult.message}</span>
                        {iframeTestResult.recommendedIframeMode && (
                          <span className="px-2 py-0.5 rounded bg-[#D4AF37]/20 text-[#D4AF37] font-mono text-[11px]">
                            Recommended: {iframeTestResult.recommendedIframeMode}
                          </span>
                        )}
                      </div>
                      {(iframeTestResult.xFrameOptions || iframeTestResult.cspFrameAncestors || iframeTestResult.sandboxWarning) && (
                        <p className="text-[11px] text-amber-300 font-mono" dir="ltr">
                          {iframeTestResult.xFrameOptions ? `X-Frame: ${iframeTestResult.xFrameOptions} · ` : ''}
                          {iframeTestResult.cspFrameAncestors ? `CSP: ${iframeTestResult.cspFrameAncestors} · ` : ''}
                          {iframeTestResult.sandboxWarning || ''}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Add / Override Profile */}
                  <div className="grid grid-cols-1 md:grid-cols-12 gap-2">
                    <input
                      type="text"
                      dir="ltr"
                      value={iframeHostInput}
                      onChange={(e) => setIframeHostInput(e.target.value)}
                      placeholder="vidsrc.to or ok.ru"
                      className="md:col-span-4 bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                    />
                    <select
                      value={iframeModeInput}
                      onChange={(e) => setIframeModeInput(e.target.value as IframeCompatibilityMode)}
                      className="md:col-span-3 bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                    >
                      <option value="strict_sandbox">strict_sandbox</option>
                      <option value="relaxed_sandbox">relaxed_sandbox</option>
                      <option value="verified_unsandboxed">verified_unsandboxed</option>
                      <option value="official_external">official_external</option>
                      <option value="external_only">external_only</option>
                    </select>
                    <input
                      type="text"
                      value={iframeNoteInput}
                      onChange={(e) => setIframeNoteInput(e.target.value)}
                      placeholder={lang === 'ar' ? 'ملاحظة...' : 'Note...'}
                      className="md:col-span-3 bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={!iframeHostInput.trim()}
                      onClick={() => {
                        const cleanHost = iframeHostInput.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
                        if (!cleanHost) return;
                        setIframeProfilesDraft((prev) => {
                          const filtered = prev.filter((p) => p.hostPattern !== cleanHost);
                          const resolvedMode: Exclude<IframeCompatibilityMode, 'auto'> =
                            iframeModeInput === 'auto' ? 'verified_unsandboxed' : iframeModeInput;
                          return [
                            {
                              hostPattern: cleanHost,
                              mode: resolvedMode,
                              note: iframeNoteInput.trim() || undefined,
                              updatedAt: new Date().toISOString(),
                            },
                            ...filtered,
                          ];
                        });
                        setIframeHostInput('');
                        setIframeNoteInput('');
                      }}
                      className="md:col-span-2 inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-bold disabled:opacity-40"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>{lang === 'ar' ? 'إضافة / تحديث' : 'Add / Update'}</span>
                    </button>
                  </div>

                  {/* Profiles List */}
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2 max-h-64 overflow-y-auto pe-1">
                    {iframeProfilesDraft.map((prof) => (
                      <div
                        key={prof.hostPattern}
                        className="bg-[#080808] border border-white/10 rounded-xl p-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-mono font-bold text-white truncate" dir="ltr">
                            {prof.hostPattern}
                          </p>
                          {prof.note && <p className="text-[10px] text-neutral-400 truncate">{prof.note}</p>}
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <select
                            value={prof.mode}
                            onChange={(e) => {
                              const rawVal = e.target.value as IframeCompatibilityMode;
                              const nextMode: Exclude<IframeCompatibilityMode, 'auto'> =
                                rawVal === 'auto' ? 'verified_unsandboxed' : rawVal;
                              setIframeProfilesDraft((prev) =>
                                prev.map((p) => (p.hostPattern === prof.hostPattern ? { ...p, mode: nextMode } : p))
                              );
                            }}
                            className="bg-[#121212] border border-white/15 rounded px-1.5 py-1 text-[10px] text-white font-mono"
                          >
                            <option value="strict_sandbox">strict</option>
                            <option value="relaxed_sandbox">relaxed</option>
                            <option value="verified_unsandboxed">unsandboxed</option>
                            <option value="official_external">official</option>
                            <option value="external_only">external</option>
                          </select>
                          <button
                            type="button"
                            onClick={() =>
                              setIframeProfilesDraft((prev) => prev.filter((p) => p.hostPattern !== prof.hostPattern))
                            }
                            className="p-1 rounded bg-red-500/15 hover:bg-red-500/25 text-red-300"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : sourcesView === 'diagnostics' ? (
              /* VIDEO SOURCE MAPPING DIAGNOSTICS */
              <div className="space-y-6">
                <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="text-base font-bold text-white flex items-center gap-2">
                        <Wrench className="w-4 h-4 text-[#D4AF37]" />
                        <span>{t(lang, 'sourceDiagnostics')} ({allSources.length})</span>
                      </h2>
                      <p className="text-xs text-neutral-400 mt-0.5">
                        {lang === 'ar'
                          ? 'فحص جميع وثائق videoSources في Firestore واكتشاف الروابط الخاطئة أو اليتيمة وإعادة ربطها يدوياً بأمان مع تسجيل سجل تدقيق.'
                          : 'Inspect all Firestore videoSources documents, detect orphan or mismatched contentIds, and manually re-link with audit logging.'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadDiagnosticsData()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{t(lang, 'retry')}</span>
                    </button>
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-start">
                      <thead className="text-neutral-400 border-b border-white/10">
                        <tr>
                          <th className="py-2 px-3 text-start">Server</th>
                          <th className="py-2 px-3 text-start">contentId</th>
                          <th className="py-2 px-3 text-start">{lang === 'ar' ? 'العمل المرتبط' : 'Linked Title'}</th>
                          <th className="py-2 px-3 text-start">{lang === 'ar' ? 'الصلاحية' : 'Link Validity'}</th>
                          <th className="py-2 px-3 text-start">URL</th>
                          <th className="py-2 px-3 text-end">{lang === 'ar' ? 'إجراء' : 'Action'}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5">
                        {allSources.map((src) => {
                          const mapping = resolveSourceMapping(src);
                          const urlStr = src.sourceUrl || src.playbackUrl || src.embedUrl || src.externalUrl || '';
                          return (
                            <tr key={src.id} className="hover:bg-white/[0.02]">
                              <td className="py-2.5 px-3 font-semibold text-white">
                                {src.providerName}
                                <span className="block text-[10px] font-mono text-neutral-500">{src.id}</span>
                              </td>
                              <td className="py-2.5 px-3 font-mono text-neutral-300">
                                {src.contentId}
                                <span className="block text-[10px] text-neutral-500">{src.contentType}</span>
                              </td>
                              <td className="py-2.5 px-3 text-neutral-200">{mapping.resolvedLabel}</td>
                              <td className="py-2.5 px-3">
                                <span
                                  className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                    mapping.valid
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : 'bg-red-500/15 text-red-300'
                                  }`}
                                >
                                  {mapping.valid
                                    ? lang === 'ar'
                                      ? 'مرتبط بنجاح'
                                      : 'Valid Link'
                                    : lang === 'ar'
                                      ? 'غير مرتبط / خطأ'
                                      : 'Orphan / Mismatch'}
                                </span>
                              </td>
                              <td className="py-2.5 px-3 font-mono text-neutral-400 max-w-[200px] truncate" dir="ltr">
                                {urlStr}
                              </td>
                              <td className="py-2.5 px-3 text-end">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setRelinkTarget(src);
                                    setRelinkKind(
                                      src.contentType === 'anime'
                                        ? 'anime'
                                        : src.contentType === 'episode'
                                          ? 'series'
                                          : 'movie'
                                    );
                                    setRelinkWorkId('');
                                    setRelinkEpisodeId('');
                                    setRelinkReason('');
                                  }}
                                  className="px-3 py-1 rounded bg-[#D4AF37]/20 hover:bg-[#D4AF37]/30 text-[#D4AF37] text-[11px] font-bold"
                                >
                                  {lang === 'ar' ? 'إعادة ربط يدوي' : 'Re-link'}
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Source Audit Logs */}
                {auditLogs.length > 0 && (
                  <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-3">
                    <h3 className="text-sm font-bold text-white">
                      {lang === 'ar' ? 'سجل تدقيق إعادة الربط (sourceAuditLogs)' : 'Source Re-link Audit Logs'} ({auditLogs.length})
                    </h3>
                    <div className="space-y-2 max-h-60 overflow-y-auto">
                      {auditLogs.map((log) => (
                        <div key={log.id} className="bg-[#080808] rounded-lg p-3 text-xs flex flex-wrap justify-between gap-2">
                          <span className="font-mono text-neutral-300">
                            {log.sourceId}: {log.previousContentId || '—'} → <strong className="text-emerald-400">{log.nextContentId}</strong>
                          </span>
                          <span className="text-neutral-400">{log.reason}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* BROKEN SERVER REPORTS QUEUE */
              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-bold text-white flex items-center gap-2">
                      <Flag className="w-4 h-4 text-[#E50914]" />
                      <span>{t(lang, 'serverReportsTab')} ({serverReports.length})</span>
                    </h2>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {(['all', 'open', 'resolved', 'dismissed'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setReportFilter(f)}
                        className={`px-3 py-1 rounded-lg text-xs font-semibold ${
                          reportFilter === f ? 'bg-[#E50914] text-white' : 'bg-[#080808] text-neutral-300'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => void loadReportsData()}
                      className="p-2 rounded-lg bg-white/10 text-white"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${reportsLoading ? 'animate-spin' : ''}`} />
                    </button>
                  </div>
                </div>

                {serverReports.filter((r) => (reportFilter === 'all' ? true : r.status === reportFilter)).length === 0 ? (
                  <p className="text-xs text-neutral-400 py-8 text-center">
                    {lang === 'ar' ? 'لا توجد بلاغات في هذه الفئة.' : 'No reports matching this filter.'}
                  </p>
                ) : (
                  <div className="space-y-3">
                    {serverReports
                      .filter((r) => (reportFilter === 'all' ? true : r.status === reportFilter))
                      .map((rep) => (
                        <div
                          key={rep.id}
                          className="bg-[#080808] border border-white/10 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3"
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-bold text-white">
                                {rep.contentTitle || rep.contentId}
                              </span>
                              <span className="px-2 py-0.5 rounded bg-white/10 text-neutral-200 text-[10px] font-semibold">
                                {rep.providerName}
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                  rep.status === 'open'
                                    ? 'bg-red-500/20 text-red-300'
                                    : rep.status === 'resolved'
                                      ? 'bg-emerald-500/20 text-emerald-300'
                                      : 'bg-neutral-700 text-neutral-300'
                                }`}
                              >
                                {rep.status}
                              </span>
                            </div>
                            <p className="text-xs text-amber-300">{rep.reason}</p>
                            {rep.note && <p className="text-[11px] text-neutral-400">{rep.note}</p>}
                            <p className="text-[10px] font-mono text-neutral-500">
                              {rep.contentType} · {rep.episodeLabel ? `${rep.episodeLabel} · ` : ''}
                              {rep.reporterName || rep.reporterUid}
                            </p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => openReportTargetInSources(rep)}
                              className="px-3 py-1.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-[11px] font-bold"
                            >
                              {t(lang, 'openInSources')}
                            </button>
                            {rep.status !== 'resolved' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await updateServerReportStatus(rep.id, 'resolved');
                                  await loadReportsData();
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 text-[11px] font-semibold"
                              >
                                {lang === 'ar' ? 'تم الإصلاح' : 'Resolve'}
                              </button>
                            )}
                            {rep.status !== 'dismissed' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await updateServerReportStatus(rep.id, 'dismissed');
                                  await loadReportsData();
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-white/10 text-neutral-300 text-[11px] font-semibold"
                              >
                                {lang === 'ar' ? 'تجاهل' : 'Dismiss'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={async () => {
                                await deleteServerReport(rep.id);
                                await loadReportsData();
                              }}
                              className="p-1.5 rounded-lg bg-red-500/15 text-red-300 hover:bg-red-500/25"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 2.8: LIVE TV CHANNELS & V7.7 SMART IMPORTER / SEARCH / MULTI-SERVER HUB */}
        {tab === 'liveChannels' && (
          <AdminLiveChannelsPanel
            lang={lang}
            getIdToken={() => user.getIdToken()}
            firestoreLiveChannels={liveChannels}
            excludedLiveChannelIds={excludedLiveChannelIds}
            refreshLiveChannels={refreshLiveChannels}
            liveEngineStatus={liveEngineStatus}
            liveCountries={liveCountries}
            liveEngineLoading={liveEngineLoading}
            liveEngineBusy={liveEngineBusy}
            callLiveEngineAction={callLiveEngineAction}
            onBanner={setStatusBanner}
            customProfilesJson={settingsDraft.iframeProfilesJson}
            selectedChannelFromGlobalSearch={selectedGlobalLiveChannel}
            onClearSelectedChannelFromGlobalSearch={() => setSelectedGlobalLiveChannel(null)}
          />
        )}

        {/* TAB 3: PROVIDERS & AUTOMATIC DISCOVERY */}
        {tab === 'providers' && (
          <div className="space-y-6">
            <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-3">
              <h2 className="text-base font-bold text-white">
                {lang === 'ar' ? 'حالة مفاتيح API على الخادم (Secrets)' : 'Server-Side API Secrets Status'}
              </h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 flex items-center justify-between">
                  <span className="text-xs font-semibold">Internet Archive API</span>
                  <span className="text-xs text-emerald-400 font-bold">Ready</span>
                </div>
                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 flex items-center justify-between">
                  <span className="text-xs font-semibold">TMDB_API_KEY</span>
                  <span className={`text-xs font-bold ${serverConfig.tmdbConfigured ? 'text-emerald-400' : 'text-amber-400'}`}>
                    {serverConfig.tmdbConfigured ? 'Configured' : 'Not Set'}
                  </span>
                </div>
                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 flex items-center justify-between">
                  <span className="text-xs font-semibold">TRAKT_CLIENT_ID</span>
                  <span className={`text-xs font-bold ${serverConfig.traktConfigured ? 'text-emerald-400' : 'text-amber-400'}`}>
                    {serverConfig.traktConfigured ? 'Configured' : 'Not Set'}
                  </span>
                </div>
                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 flex items-center justify-between">
                  <span className="text-xs font-semibold">YOUTUBE_API_KEY</span>
                  <span className={`text-xs font-bold ${serverConfig.youtubeConfigured ? 'text-emerald-400' : 'text-amber-400'}`}>
                    {serverConfig.youtubeConfigured ? 'Configured' : 'Not Set'}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleBatchDiscovery()}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50"
              >
                <Sparkles className="w-4 h-4" />
                <span>{lang === 'ar' ? 'تشغيل اكتشاف مصادر الفيديو التلقائي' : 'Run Automatic Discovery'}</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReverifyAll()}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-50"
              >
                <RefreshCw className="w-4 h-4" />
                <span>{lang === 'ar' ? 'إعادة فحص الروابط' : 'Re-verify Source Links'}</span>
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <form onSubmit={handleAddProvider} className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-3">
                <h3 className="text-base font-bold text-white">
                  {lang === 'ar' ? 'إضافة مزود بث مرخص' : 'Add Video Provider'}
                </h3>
                <input
                  type="text"
                  required
                  value={provName}
                  onChange={(e) => setProvName(e.target.value)}
                  placeholder="Provider Name"
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
                <div className="grid grid-cols-2 gap-3">
                  <input
                    type="text"
                    required
                    value={provKey}
                    onChange={(e) => setProvKey(e.target.value)}
                    placeholder="provider_key"
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <select
                    value={provType}
                    onChange={(e) => setProvType(e.target.value as ProviderType)}
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="hls_feed">HLS JSON Feed</option>
                    <option value="dash_feed">DASH JSON Feed</option>
                    <option value="embed_api">Official Embed API</option>
                    <option value="internet_archive">Internet Archive</option>
                    <option value="youtube">YouTube Data API</option>
                  </select>
                </div>
                <input
                  type="url"
                  value={provUrl}
                  onChange={(e) => setProvUrl(e.target.value)}
                  placeholder="https://api.example.com/catalog/match"
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
                <input
                  type="text"
                  value={provDesc}
                  onChange={(e) => setProvDesc(e.target.value)}
                  placeholder="Description"
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
                <button type="submit" className="px-4 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold">
                  {lang === 'ar' ? 'حفظ المزود' : 'Save Provider'}
                </button>
              </form>

              <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-3">
                <h3 className="text-base font-bold text-white">
                  {lang === 'ar' ? 'المزودون المسجلون' : 'Registered Providers'} ({providers.length})
                </h3>
                <div className="space-y-2.5">
                  {providers.map((p) => (
                    <div key={p.id} className="bg-[#080808] border border-white/10 rounded-xl p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-xs font-bold text-white">{p.name}</p>
                        <p className="text-[11px] text-neutral-400 truncate">{p.type}</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            await upsertVideoProvider({ ...p, isEnabled: !p.isEnabled });
                            await loadAdminData();
                          }}
                          className={`px-3 py-1 rounded-lg text-[11px] font-bold ${
                            p.isEnabled ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-neutral-400'
                          }`}
                        >
                          {p.isEnabled ? (lang === 'ar' ? 'مفعّل' : 'Enabled') : lang === 'ar' ? 'معطّل' : 'Disabled'}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await deleteVideoProvider(p.id);
                            await loadAdminData();
                          }}
                          className="p-1.5 text-red-400 hover:text-red-300"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: USERS & PERMISSIONS */}
        {tab === 'users' && (
          <div className="space-y-4">
            {/* V8.5 / V8.8 Direct UID Admin Authorization & Lookup */}
            <div className="bg-[#121212] border border-white/10 rounded-2xl p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Shield className="w-4 h-4 text-[#D4AF37]" />
                    <span>
                      {lang === 'ar'
                        ? 'فحص ومنح صلاحية المسؤول الثاني عبر المعرّف (UID)'
                        : 'Dual-Admin Authorization by UID'}
                    </span>
                  </h3>
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    {lang === 'ar'
                      ? `المعرف الحالي لحسابك: ${user.uid} — يتحقق مباشرة من /users/{uid} و /admins/{uid}`
                      : `Your current UID: ${user.uid} — inspects and syncs both /users/{uid} and /admins/{uid}`}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  dir="ltr"
                  value={uidLookupInput}
                  onChange={(e) => setUidLookupInput(e.target.value)}
                  placeholder={lang === 'ar' ? 'الصق Firebase UID هنا (مثلاً من Firebase Auth)...' : 'Paste Firebase UID here...'}
                  className="flex-1 min-w-[240px] bg-[#080808] border border-white/15 rounded-xl px-3.5 py-2 text-xs font-mono text-white"
                />
                <button
                  type="button"
                  disabled={uidInspectBusy || !uidLookupInput.trim()}
                  onClick={async () => {
                    setUidInspectBusy(true);
                    setStatusBanner(null);
                    try {
                      const res = await inspectUserAdminStatusByUid(uidLookupInput.trim());
                      setUidInspectResult(res);
                    } catch (err) {
                      setStatusBanner({
                        type: 'err',
                        text: err instanceof Error ? err.message : 'UID inspection failed',
                      });
                    } finally {
                      setUidInspectBusy(false);
                    }
                  }}
                  className="px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-white disabled:opacity-50"
                >
                  {uidInspectBusy
                    ? lang === 'ar' ? 'جاري الفحص...' : 'Inspecting...'
                    : lang === 'ar' ? 'فحص الحالة' : 'Inspect UID'}
                </button>
              </div>

              {uidInspectResult && (
                <div className="bg-[#080808] border border-white/10 rounded-xl p-3.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                  <div className="space-y-1">
                    <div className="font-mono text-white font-semibold" dir="ltr">
                      UID: {uidInspectResult.uid} {uidInspectResult.displayName ? `(${uidInspectResult.displayName})` : ''}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      <span className={uidInspectResult.hasUserDoc ? 'text-emerald-300' : 'text-neutral-400'}>
                        /users/{'{uid}'}: {uidInspectResult.hasUserDoc ? `role=${uidInspectResult.userRole}` : 'missing'}
                      </span>
                      <span className={uidInspectResult.hasAdminDoc ? 'text-[#D4AF37] font-bold' : 'text-amber-300'}>
                        /admins/{'{uid}'}: {uidInspectResult.hasAdminDoc ? 'GRANTED' : 'MISSING'}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={uidActionBusy}
                      onClick={async () => {
                        setUidActionBusy(true);
                        try {
                          const makeAdmin = !uidInspectResult.hasAdminDoc || uidInspectResult.userRole !== 'admin';
                          await grantOrRevokeAdminByUid(uidInspectResult.uid, makeAdmin, user.uid);
                          const refreshed = await inspectUserAdminStatusByUid(uidInspectResult.uid);
                          setUidInspectResult(refreshed);
                          await loadAdminData();
                          setStatusBanner({
                            type: 'ok',
                            text: makeAdmin
                              ? lang === 'ar' ? 'تم تفعيل صلاحية الإدارة المزدوجة بنجاح.' : 'Admin authorization granted.'
                              : lang === 'ar' ? 'تم إلغاء صلاحية الإدارة لهذا المعرّف.' : 'Admin authorization revoked.',
                          });
                        } catch (err) {
                          setStatusBanner({
                            type: 'err',
                            text: err instanceof Error ? err.message : 'Admin role update failed',
                          });
                        } finally {
                          setUidActionBusy(false);
                        }
                      }}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold disabled:opacity-50 ${
                        uidInspectResult.hasAdminDoc && uidInspectResult.userRole === 'admin'
                          ? 'bg-red-500/20 hover:bg-red-500/30 text-red-300'
                          : 'bg-[#D4AF37] text-black hover:bg-[#c5a028]'
                      }`}
                    >
                      {uidInspectResult.hasAdminDoc && uidInspectResult.userRole === 'admin'
                        ? lang === 'ar' ? 'إلغاء صلاحية الإدارة' : 'Revoke Admin'
                        : lang === 'ar' ? 'منح صلاحية الإدارة (/admins)' : 'Grant Dual Admin'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-base font-bold text-white">
                  {t(lang, 'adminUsers')} ({usersList.length})
                </h2>
                {usersList.length === 0 && (
                  <span className="text-[11px] text-amber-300">
                    {lang === 'ar'
                      ? 'قائمة جميع المستخدمين متاحة للحساب الرئيسي فقط — يمكنك إدارة أي حساب عبر أداة الفحص بالـ UID أعلاه.'
                      : 'Full user directory listing requires primary admin; use UID Lookup above for direct admin management.'}
                  </span>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-neutral-400 border-b border-white/10">
                    <tr>
                      <th className="py-2.5 px-3 text-start">{lang === 'ar' ? 'المستخدم' : 'User'}</th>
                      <th className="py-2.5 px-3 text-start">{lang === 'ar' ? 'الصلاحية' : 'Role'}</th>
                      <th className="py-2.5 px-3 text-start">{lang === 'ar' ? 'الحالة' : 'State'}</th>
                      <th className="py-2.5 px-3 text-end">{lang === 'ar' ? 'إجراءات' : 'Actions'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {usersList.map((u) => (
                      <tr key={u.uid}>
                        <td className="py-2.5 px-3 font-semibold text-white">
                          {u.displayName} <span className="text-[11px] font-mono text-neutral-500">({u.uid.slice(0, 8)})</span>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={u.role === 'admin' ? 'text-[#D4AF37] font-bold' : 'text-neutral-300'}>
                            {u.role}
                          </span>
                        </td>
                        <td className="py-2.5 px-3">
                          <span className={u.isBanned ? 'text-red-400' : 'text-emerald-400'}>
                            {u.isBanned ? (lang === 'ar' ? 'محظور' : 'Banned') : lang === 'ar' ? 'نشط' : 'Active'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-end space-x-2 rtl:space-x-reverse">
                          <button
                            type="button"
                            onClick={async () => {
                              await toggleUserAdminRole(u.uid, u.role !== 'admin', user.uid);
                              await loadAdminData();
                            }}
                            className="px-3 py-1 rounded bg-white/10 hover:bg-white/15 text-neutral-200"
                          >
                            {u.role === 'admin' ? (lang === 'ar' ? 'إزالة الإدارة' : 'Revoke Admin') : lang === 'ar' ? 'ترقية لإدارة' : 'Make Admin'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await toggleUserBan(u.uid, !u.isBanned);
                              await loadAdminData();
                            }}
                            className="px-3 py-1 rounded bg-red-500/20 hover:bg-red-500/30 text-red-300"
                          >
                            {u.isBanned ? (lang === 'ar' ? 'فك الحظر' : 'Unban') : lang === 'ar' ? 'حظر' : 'Ban'}
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: SETTINGS, HERO ENGINE, HOME SECTIONS, SERVICES DIAGNOSTICS & MONETIZATION */}
        {tab === 'settings' && (
          <form onSubmit={handleSaveSettings} className="max-w-5xl bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-6">
            <h2 className="text-base font-bold text-white">{t(lang, 'adminSettings')}</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs text-neutral-400 mb-1.5">
                  {lang === 'ar' ? 'اسم المنصة' : 'Platform Brand Name'}
                </label>
                <input
                  type="text"
                  required
                  value={settingsDraft.platformName}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, platformName: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-xl px-4 py-2.5 text-sm text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-neutral-400 mb-1.5">
                  {lang === 'ar' ? 'رابط الشعار المخصص (Logo URL)' : 'Custom Brand Logo URL'}
                </label>
                <input
                  type="url"
                  dir="ltr"
                  value={settingsDraft.brandLogoUrl || ''}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, brandLogoUrl: e.target.value })}
                  placeholder="https://... or /assets/..."
                  className="w-full bg-[#080808] border border-white/15 rounded-xl px-4 py-2.5 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-neutral-400 mb-1.5">
                  {lang === 'ar' ? 'أيقونة التبويب (Favicon URL)' : 'Favicon Icon URL'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={settingsDraft.faviconUrl || ''}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, faviconUrl: e.target.value })}
                  placeholder="/icons/pwa-192x192.png"
                  className="w-full bg-[#080808] border border-white/15 rounded-xl px-4 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-neutral-400 mb-1.5">
                  {lang === 'ar' ? 'أيقونة تطبيق PWA (App Icon URL)' : 'PWA App Icon URL'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={settingsDraft.appIconUrl || ''}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, appIconUrl: e.target.value })}
                  placeholder="/icons/pwa-512x512.png"
                  className="w-full bg-[#080808] border border-white/15 rounded-xl px-4 py-2 text-xs text-white"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-neutral-400 mb-1.5">Tagline (AR)</label>
                <input
                  type="text"
                  value={settingsDraft.platformTaglineAr || ''}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, platformTaglineAr: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-xs text-neutral-400 mb-1.5">Tagline (EN)</label>
                <input
                  type="text"
                  value={settingsDraft.platformTaglineEn || ''}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, platformTaglineEn: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            {/* Cinematic Intro & Hero Behavior */}
            <div className="border-t border-white/10 pt-4 space-y-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Film className="w-4 h-4 text-[#E50914]" />
                <span>{lang === 'ar' ? 'الدخولية السينمائية والسلايدر الرئيسي' : 'Cinematic Intro & Hero Slider'}</span>
              </h3>
              <div className="flex flex-wrap items-center gap-5">
                <label className="flex items-center gap-2 text-xs text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsDraft.introEnabled !== false}
                    onChange={(e) => setSettingsDraft({ ...settingsDraft, introEnabled: e.target.checked })}
                    className="accent-[#E50914]"
                  />
                  <span>{lang === 'ar' ? 'تفعيل الدخولية السينمائية' : 'Enable Cinematic Intro'}</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsDraft.introMutedDefault !== false}
                    onChange={(e) => setSettingsDraft({ ...settingsDraft, introMutedDefault: e.target.checked })}
                    className="accent-[#E50914]"
                  />
                  <span>{lang === 'ar' ? 'كتم الصوت افتراضياً' : 'Muted by Default'}</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-neutral-200 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={settingsDraft.introSkipEnabled !== false}
                    onChange={(e) => setSettingsDraft({ ...settingsDraft, introSkipEnabled: e.target.checked })}
                    className="accent-[#E50914]"
                  />
                  <span>{lang === 'ar' ? 'السماح بزر تخطي الدخولية' : 'Allow Skip Button'}</span>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'فيديو الدخولية للكمبيوتر والتلفاز (أفقي)' : 'Landscape Intro MP4 URL'}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={settingsDraft.introLandscapeUrl || ''}
                    onChange={(e) => setSettingsDraft({ ...settingsDraft, introLandscapeUrl: e.target.value })}
                    placeholder="/assets/aistudio/20261128_180035_UTC_0_65ff2f4d.mp4"
                    className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'فيديو الدخولية للجوال (عمودي)' : 'Portrait Intro MP4 URL'}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={settingsDraft.introPortraitUrl || ''}
                    onChange={(e) => setSettingsDraft({ ...settingsDraft, introPortraitUrl: e.target.value })}
                    placeholder="/assets/aistudio/20261128_173817_UTC_0_6ba34988.mp4"
                    className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'تركيز قص الفيديو (Object Position)' : 'Intro Framing / Crop Position'}
                  </label>
                  <select
                    value={settingsDraft.introCropPosition || 'center center'}
                    onChange={(e) => setSettingsDraft({ ...settingsDraft, introCropPosition: e.target.value })}
                    className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                  >
                    <option value="center center">Center (center center)</option>
                    <option value="center top">Top (center top)</option>
                    <option value="center bottom">Bottom (center bottom)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'أقصى مدة للدخولية (مللي ثانية)' : 'Intro Max Timeout (ms)'}
                  </label>
                  <input
                    type="number"
                    min={2000}
                    max={15000}
                    step={500}
                    value={settingsDraft.introMaxWaitMs ?? 7000}
                    onChange={(e) => setSettingsDraft({ ...settingsDraft, introMaxWaitMs: Number(e.target.value) || 7000 })}
                    className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'مدة تبديل البانر الرئيسي (مللي ثانية)' : 'Hero Auto-Advance Interval (ms)'}
                  </label>
                  <input
                    type="number"
                    min={3000}
                    max={25000}
                    step={500}
                    value={heroCfgDraft.durationMs}
                    onChange={(e) => {
                      const val = Number(e.target.value) || 7000;
                      setHeroCfgDraft((p) => ({ ...p, durationMs: val }));
                      setSettingsDraft({ ...settingsDraft, heroAutoAdvanceMs: val });
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white tabular-nums"
                  />
                </div>
              </div>
            </div>

            {/* V7.2 Hero Slider Engine Control */}
            <div className="border-t border-white/10 pt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Sliders className="w-4 h-4 text-[#D4AF37]" />
                    <span>{t(lang, 'heroConfigTitle')}</span>
                  </h3>
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    {lang === 'ar'
                      ? 'في وضع «أحدث الأفلام المنشورة»، يحتفظ البانر بآخر الأفلام المنشورة تلقائياً (نافذة منزلقة) ويُزاح الأقدم عند نشر فيلم جديد.'
                      : 'In Latest Published Movies mode, the hero maintains a sliding window of newly published movies ordered by firstPublishedAt.'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    const updatedHero: HeroConfig = {
                      ...heroCfgDraft,
                      refreshNonce: (heroCfgDraft.refreshNonce || 0) + 1,
                    };
                    setHeroCfgDraft(updatedHero);
                    const payload = buildSafeSettingsPayload({
                      heroConfigJson: JSON.stringify(updatedHero).slice(0, 15000),
                    });
                    setSettingsDraft(payload);
                    await saveSystemSettings(payload);
                    setStatusBanner({
                      type: 'ok',
                      text: lang === 'ar' ? 'تم تحديث وتدوير شرائح البانر الرئيسي.' : 'Hero slides refreshed.',
                    });
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{lang === 'ar' ? 'تحديث الشرائح الآن' : 'Refresh Hero Slides Now'}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'وضع الاختيار' : 'Selection Mode'}
                  </label>
                  <select
                    value={heroCfgDraft.mode}
                    onChange={(e) =>
                      setHeroCfgDraft((p) => ({ ...p, mode: e.target.value as HeroConfig['mode'] }))
                    }
                    className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                  >
                    <option value="latest_movies">{lang === 'ar' ? 'أحدث الأفلام المنشورة (افتراضي)' : 'Latest Published Movies (Default)'}</option>
                    <option value="latest_all">{lang === 'ar' ? 'أحدث المنشور (أفلام + مسلسلات + أنيمي)' : 'Latest Published (All Types)'}</option>
                    <option value="trending">{lang === 'ar' ? 'الأكثر رواجاً وتفاعلاً' : 'Trending & Popular'}</option>
                    <option value="hybrid">{lang === 'ar' ? 'هجين (مثبت + تلقائي)' : 'Hybrid (Pinned + Auto)'}</option>
                    <option value="auto">{lang === 'ar' ? 'تلقائي (2026 + الأعلى تقييماً)' : 'Auto (2026 + Top Rated)'}</option>
                    <option value="manual">{lang === 'ar' ? 'يدوي فقط (Pinned IDs)' : 'Manual Only (Pinned IDs)'}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'عدد الشرائح (3 - 15)' : 'Slide Count (3 - 15)'}
                  </label>
                  <input
                    type="number"
                    min={3}
                    max={15}
                    value={heroCfgDraft.slideCount}
                    onChange={(e) =>
                      setHeroCfgDraft((p) => ({
                        ...p,
                        slideCount: Math.max(3, Math.min(15, Number(e.target.value) || 6)),
                      }))
                    }
                    className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'فلتر التصنيفات (مفصول بفاصلة)' : 'Category Filter (comma-separated)'}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={heroCfgDraft.categories.join(', ')}
                    onChange={(e) =>
                      setHeroCfgDraft((p) => ({
                        ...p,
                        categories: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                      }))
                    }
                    placeholder="movie, series, anime, action"
                    className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'معرّفات الأعمال المثبتة (Pinned IDs)' : 'Pinned Work IDs (comma-separated)'}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={heroCfgDraft.pinnedIds.join(', ')}
                    onChange={(e) =>
                      setHeroCfgDraft((p) => ({
                        ...p,
                        pinnedIds: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                      }))
                    }
                    placeholder="tmdb-movie-12345, local-id..."
                    className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'معرّفات الأعمال المستبعدة (Excluded IDs)' : 'Excluded Work IDs (comma-separated)'}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={heroCfgDraft.excludedIds.join(', ')}
                    onChange={(e) =>
                      setHeroCfgDraft((p) => ({
                        ...p,
                        excludedIds: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                      }))
                    }
                    placeholder="tmdb-movie-999..."
                    className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
              </div>

              {/* Live Computed Hero Preview List */}
              {(() => {
                const liveHeroPreview = computeHeroSlides({
                  movies,
                  series,
                  animeList,
                  featured,
                  discoverySections,
                  heroConfig: heroCfgDraft,
                  lang,
                });
                return (
                  <div className="bg-[#080808] border border-white/10 rounded-xl p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11px] text-neutral-400">
                      <span className="font-semibold text-neutral-200">
                        {lang === 'ar'
                          ? `معاينة الشرائح النشطة حالياً (${liveHeroPreview.length} / ${heroCfgDraft.slideCount})`
                          : `Live Active Hero Slides Preview (${liveHeroPreview.length} / ${heroCfgDraft.slideCount})`}
                      </span>
                      <span>{lang === 'ar' ? 'اضغط تثبيت أو استبعاد' : 'Pin or Exclude slide'}</span>
                    </div>
                    {liveHeroPreview.length === 0 ? (
                      <p className="text-xs text-neutral-500 py-2">
                        {lang === 'ar' ? 'لا توجد شرائح مطابقة للفلتر الحالي.' : 'No slides match the current configuration.'}
                      </p>
                    ) : (
                      <div className="space-y-1.5 max-h-56 overflow-y-auto pe-1">
                        {liveHeroPreview.map((s, idx) => (
                          <div
                            key={`${s.contentType}_${s.id}`}
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-white/[0.03] border border-white/10 text-xs"
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="w-5 h-5 rounded-md bg-white/10 text-[11px] font-bold text-white flex items-center justify-center shrink-0 tabular-nums">
                                {idx + 1}
                              </span>
                              <span className="text-[10px] uppercase px-1.5 py-0.5 rounded bg-white/10 text-neutral-300 shrink-0">
                                {s.contentType}
                              </span>
                              <span className="font-semibold text-white truncate">
                                {lang === 'ar' ? s.titleAr || s.titleEn : s.titleEn || s.titleAr}
                              </span>
                              {s.publishedAtMs > 0 && (
                                <span className="text-[10px] text-neutral-400 tabular-nums hidden sm:inline shrink-0">
                                  {new Date(s.publishedAtMs).toLocaleDateString()}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  setHeroCfgDraft((p) => {
                                    const exists = p.pinnedIds.includes(s.id);
                                    return {
                                      ...p,
                                      pinnedIds: exists
                                        ? p.pinnedIds.filter((x) => x !== s.id)
                                        : [s.id, ...p.pinnedIds],
                                      excludedIds: p.excludedIds.filter((x) => x !== s.id),
                                    };
                                  })
                                }
                                className={`px-2 py-0.5 rounded text-[10px] font-semibold border ${
                                  s.isPinned
                                    ? 'bg-[#D4AF37]/20 border-[#D4AF37]/50 text-[#D4AF37]'
                                    : 'bg-white/5 border-white/10 text-neutral-300 hover:bg-white/10'
                                }`}
                              >
                                {s.isPinned ? (lang === 'ar' ? 'مثبت' : 'Pinned') : (lang === 'ar' ? 'تثبيت' : 'Pin')}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setHeroCfgDraft((p) => ({
                                    ...p,
                                    pinnedIds: p.pinnedIds.filter((x) => x !== s.id),
                                    excludedIds: p.excludedIds.includes(s.id)
                                      ? p.excludedIds
                                      : [...p.excludedIds, s.id],
                                  }))
                                }
                                className="px-2 py-0.5 rounded text-[10px] font-semibold bg-red-500/10 border border-red-500/25 text-red-300 hover:bg-red-500/20"
                              >
                                {lang === 'ar' ? 'استبعاد' : 'Exclude'}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
            </div>

            {/* V4.0 Home Page 22-Section Order & Visibility Manager */}
            <div className="border-t border-white/10 pt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#E50914]" />
                  <span>{t(lang, 'homeSectionsTitle')} ({homeSectionsDraft.filter((s) => s.enabled).length}/{homeSectionsDraft.length})</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setHomeSectionsDraft(DEFAULT_HOME_SECTIONS)}
                  className="px-3 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-neutral-200 font-semibold"
                >
                  {lang === 'ar' ? 'استعادة الترتيب الافتراضي' : 'Reset Default Order'}
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-72 overflow-y-auto pe-1">
                {homeSectionsDraft.map((sec, idx) => (
                  <div
                    key={sec.id}
                    className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs ${
                      sec.enabled ? 'bg-[#080808] border-white/15 text-white' : 'bg-[#080808]/40 border-white/5 text-neutral-500'
                    }`}
                  >
                    <label className="flex items-center gap-2 cursor-pointer min-w-0">
                      <input
                        type="checkbox"
                        checked={sec.enabled}
                        onChange={(e) =>
                          setHomeSectionsDraft((prev) =>
                            prev.map((item) => (item.id === sec.id ? { ...item, enabled: e.target.checked } : item))
                          )
                        }
                        className="accent-[#E50914]"
                      />
                      <span className="truncate font-semibold">
                        {idx + 1}. {lang === 'ar' ? sec.titleAr || sec.id : sec.titleEn || sec.id}
                      </span>
                    </label>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() =>
                          setHomeSectionsDraft((prev) => {
                            const copy = [...prev];
                            const [moved] = copy.splice(idx, 1);
                            copy.splice(idx - 1, 0, moved);
                            return copy.map((item, i) => ({ ...item, order: i + 1 }));
                          })
                        }
                        className="p-1 rounded bg-white/5 hover:bg-white/15 disabled:opacity-30"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === homeSectionsDraft.length - 1}
                        onClick={() =>
                          setHomeSectionsDraft((prev) => {
                            const copy = [...prev];
                            const [moved] = copy.splice(idx, 1);
                            copy.splice(idx + 1, 0, moved);
                            return copy.map((item, i) => ({ ...item, order: i + 1 }));
                          })
                        }
                        className="p-1 rounded bg-white/5 hover:bg-white/15 disabled:opacity-30"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* V4.0 Live Services & API Diagnostics */}
            <div className="border-t border-white/10 pt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Activity className="w-4 h-4 text-emerald-400" />
                  <span>{t(lang, 'servicesDiagnosticsTitle')}</span>
                </h3>
                <button
                  type="button"
                  disabled={servicesDiagLoading}
                  onClick={() => void loadServicesDiagnostics()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${servicesDiagLoading ? 'animate-spin' : ''}`} />
                  <span>{lang === 'ar' ? 'فحص الخدمات الآن' : 'Run Live Diagnostics Now'}</span>
                </button>
              </div>
              {servicesDiag?.services?.length ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {servicesDiag.services.map((svc) => (
                    <div key={svc.key} className="bg-[#080808] border border-white/10 rounded-xl p-3 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white">{svc.name}</span>
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                            svc.status === 'connected'
                              ? 'bg-emerald-500/20 text-emerald-300'
                              : svc.status === 'partial'
                                ? 'bg-amber-500/20 text-amber-300'
                                : svc.status === 'not_deployed'
                                  ? 'bg-neutral-700/60 text-neutral-300'
                                  : 'bg-red-500/20 text-red-300'
                          }`}
                        >
                          {svc.status}
                        </span>
                      </div>
                      <p className="text-[11px] text-neutral-400">{svc.message}</p>
                      {typeof svc.latencyMs === 'number' && (
                        <p className="text-[10px] font-mono text-neutral-500">{svc.latencyMs}ms</p>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-neutral-400">
                  {servicesDiagLoading
                    ? lang === 'ar' ? 'جاري فحص الخدمات المتصلة...' : 'Running live service diagnostics...'
                    : lang === 'ar' ? 'اضغط فحص الخدمات لعرض الحالة الفعلية لكل API وخدمة.' : 'Click Run Live Diagnostics to inspect live service connectivity.'}
                </p>
              )}
            </div>

            {/* V8.5 / V8.8 Save & Publish Permission Diagnostics */}
            <div className="border-t border-white/10 pt-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-white flex items-center gap-2">
                    <Shield className="w-4 h-4 text-[#D4AF37]" />
                    <span>
                      {lang === 'ar'
                        ? 'تشخيص صلاحيات الحفظ والنشر (Firestore & Express)'
                        : 'Save & Publish Permission Diagnostics'}
                    </span>
                  </h3>
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    {lang === 'ar'
                      ? 'يتحقق من جلسة المصادقة، توثيق البريد، صلاحية الإدارة المزدوجة (/admins)، وقراءة وكتابة وحذف مستند فحص فعلي في Firestore دون المساس بالمكتبة.'
                      : 'Verifies auth token claims, dual-admin recognition, Express authorization, and a clean round-trip probe in diagnosticsProbes.'}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={writeDiagBusy}
                  onClick={async () => {
                    setWriteDiagBusy(true);
                    try {
                      const rep = await runAdminWriteDiagnostics();
                      setWriteDiagReport(rep);
                    } catch (err) {
                      setStatusBanner({
                        type: 'err',
                        text: err instanceof Error ? err.message : 'Write diagnostics failed',
                      });
                    } finally {
                      setWriteDiagBusy(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#D4AF37] hover:bg-[#c5a028] text-black text-xs font-bold disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${writeDiagBusy ? 'animate-spin' : ''}`} />
                  <span>
                    {writeDiagBusy
                      ? lang === 'ar' ? 'جاري الفحص الفعلي...' : 'Running Probe...'
                      : lang === 'ar' ? 'تشخيص صلاحيات الحفظ والنشر' : 'Run Save & Publish Probe'}
                  </span>
                </button>
              </div>

              {writeDiagReport && (
                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
                    <div className="font-mono text-[11px] text-neutral-300" dir="ltr">
                      {writeDiagReport.email || writeDiagReport.uid} · uid={writeDiagReport.uid} · role={writeDiagReport.adminRole} · req={writeDiagReport.requestId}
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                        writeDiagReport.overallOk
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-red-500/20 text-red-300'
                      }`}
                    >
                      {writeDiagReport.overallOk ? 'ALL CHECKS PASSED' : 'ACTION REQUIRED'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 font-mono text-[11px] text-neutral-300 bg-white/[0.02] p-2.5 rounded-lg border border-white/5" dir="ltr">
                    <div>projectId: {writeDiagReport.projectId}</div>
                    <div>databaseId: {writeDiagReport.databaseId}</div>
                    <div>serverAdminVerified: {String(writeDiagReport.serverVerifiedAdmin)}</div>
                    <div>
                      target({writeDiagReport.targetTestDocPath}):{' '}
                      {writeDiagReport.targetTestDocExists === null
                        ? 'unknown'
                        : `${writeDiagReport.targetTestDocExists ? 'EXISTS' : 'NOT_FOUND'} (${writeDiagReport.targetTestMode})`}
                    </div>
                    {writeDiagReport.failedStage && (
                      <div className="text-red-300">
                        failedStage: {writeDiagReport.failedStage} ({writeDiagReport.errorCode || '-'})
                      </div>
                    )}
                    {writeDiagReport.failedDocumentPath && (
                      <div className="text-red-300">failedPath: {writeDiagReport.failedDocumentPath}</div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    {writeDiagReport.steps.map((st) => (
                      <div key={st.key} className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-2 rounded bg-white/[0.03]">
                        <div className="flex items-center gap-2">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[9px] font-mono uppercase ${
                              st.scope === 'live'
                                ? 'bg-sky-500/20 text-sky-300'
                                : st.scope === 'preflight'
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-white/10 text-neutral-300'
                            }`}
                          >
                            {st.scope}
                          </span>
                          <span className="font-semibold text-white">{lang === 'ar' ? st.labelAr : st.labelEn}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[11px] text-neutral-400" dir="ltr">
                            {st.detail}
                            {st.errorCode ? ` [${st.errorCode}]` : ''}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              st.ok ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300'
                            }`}
                          >
                            {st.ok ? 'PASS' : 'FAIL'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="border-t border-white/10 pt-4 space-y-3">
              <label className="flex items-center gap-2.5 text-sm font-semibold text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={settingsDraft.adsEnabled}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, adsEnabled: e.target.checked })}
                  className="accent-[#E50914]"
                />
                <span>{lang === 'ar' ? 'تفعيل إعلانات Google AdSense' : 'Enable Google AdSense'}</span>
              </label>

              <input
                type="text"
                value={settingsDraft.adsenseClientId || ''}
                onChange={(e) => setSettingsDraft({ ...settingsDraft, adsenseClientId: e.target.value })}
                placeholder="AdSense Publisher ID (ca-pub-xxxxxxxxxxxxxxxx)"
                className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
              />

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={settingsDraft.adsenseSlotHome || ''}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, adsenseSlotHome: e.target.value })}
                  placeholder="Home Slot ID"
                  className="bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                />
                <input
                  type="text"
                  value={settingsDraft.adsenseSlotCategory || ''}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, adsenseSlotCategory: e.target.value })}
                  placeholder="Category Slot ID"
                  className="bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                />
                <input
                  type="text"
                  value={settingsDraft.adsenseSlotDetails || ''}
                  onChange={(e) => setSettingsDraft({ ...settingsDraft, adsenseSlotDetails: e.target.value })}
                  placeholder="Details Slot ID"
                  className="bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button type="submit" disabled={busy} className="px-6 py-2.5 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold">
                {t(lang, 'saveChanges')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const nextVer = String((Math.max(1, Number(settingsDraft.cacheVersion || 1)) % 99999) + 1);
                    const nextDraft = buildSafeSettingsPayload({ cacheVersion: nextVer });
                    setSettingsDraft(nextDraft);
                    await saveSystemSettings(nextDraft);
                    if ('caches' in window) {
                      const keys = await caches.keys();
                      await Promise.all(
                        keys.filter((k) => k !== 'cinemax-intro-v1').map((k) => caches.delete(k))
                      );
                    }
                    if ('serviceWorker' in navigator) {
                      const regs = await navigator.serviceWorker.getRegistrations();
                      await Promise.all(regs.map((r) => r.update().catch(() => undefined)));
                    }
                    if (user) {
                      const idToken = await user.getIdToken();
                      await fetch('/api/cache/clear', {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${idToken}` },
                      }).catch(() => undefined);
                    }
                    await refreshDiscoverySections();
                    setStatusBanner({
                      type: 'ok',
                      text:
                        lang === 'ar'
                          ? `تم مسح كاش الخادم والمتصفح (نسخة ${nextVer}) مع الحفاظ على فيديوهات الدخولية.`
                          : `Server and PWA caches cleared (version ${nextVer}), intro videos preserved.`,
                    });
                  } catch (err) {
                    setStatusBanner({
                      type: 'err',
                      text: err instanceof Error ? err.message : 'Cache clear failed',
                    });
                  } finally {
                    setBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-semibold"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{lang === 'ar' ? 'مسح الكاش وتحديث التطبيق' : 'Clear PWA & Server Cache'}</span>
              </button>
            </div>
          </form>
        )}

        {/* Manual Re-link Diagnostics Modal */}
        {relinkTarget && (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
            <form
              onSubmit={handleConfirmRelink}
              className="w-full max-w-lg bg-[#121212] border border-white/15 rounded-2xl p-6 space-y-4"
            >
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div>
                  <h3 className="text-base font-bold text-white">
                    {lang === 'ar' ? 'إعادة ربط المصدر يدوياً' : 'Manual Source Re-link'}
                  </h3>
                  <p className="text-[11px] text-neutral-400 font-mono">
                    {relinkTarget.providerName} ({relinkTarget.contentId})
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setRelinkTarget(null)}
                  className="p-1.5 rounded-lg bg-white/5 text-neutral-300"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="flex gap-2">
                {(['movie', 'series', 'anime'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setRelinkKind(k);
                      setRelinkWorkId('');
                      setRelinkEpisodeId('');
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold ${
                      relinkKind === k ? 'bg-[#E50914] text-white' : 'bg-[#080808] text-neutral-300'
                    }`}
                  >
                    {k === 'movie' ? t(lang, 'navMovies') : k === 'series' ? t(lang, 'navSeries') : t(lang, 'navAnime')}
                  </button>
                ))}
              </div>

              <select
                required
                value={relinkWorkId}
                onChange={(e) => setRelinkWorkId(e.target.value)}
                className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value="">
                  {lang === 'ar' ? '-- اختر العمل الجديد --' : '-- Select New Target --'}
                </option>
                {(relinkKind === 'movie' ? movies : relinkKind === 'series' ? series : animeList).map((w) => (
                  <option key={w.id} value={w.id}>
                    {(lang === 'ar' ? w.titleAr : w.titleEn) || w.titleEn} ({w.releaseYear}) — [{w.id}]
                  </option>
                ))}
              </select>

              {relinkKind !== 'movie' && relinkEpisodes.length > 0 && (
                <select
                  value={relinkEpisodeId}
                  onChange={(e) => setRelinkEpisodeId(e.target.value)}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                >
                  {relinkEpisodes.map((ep) => (
                    <option key={ep.id} value={ep.id}>
                      S{ep.seasonNumber}E{ep.episodeNumber} · {lang === 'ar' ? ep.nameAr : ep.nameEn}
                    </option>
                  ))}
                </select>
              )}

              <input
                type="text"
                value={relinkReason}
                onChange={(e) => setRelinkReason(e.target.value)}
                placeholder={lang === 'ar' ? 'سبب إعادة الربط (يُسجل في sourceAuditLogs)...' : 'Audit reason...'}
                className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
              />

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setRelinkTarget(null)}
                  className="px-4 py-2 rounded-lg bg-white/5 text-neutral-300 text-xs"
                >
                  {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                </button>
                <button
                  type="submit"
                  disabled={relinkBusy || !relinkWorkId}
                  className="px-5 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold disabled:opacity-40"
                >
                  {relinkBusy ? '...' : lang === 'ar' ? 'تأكيد إعادة الربط' : 'Confirm Re-link'}
                </button>
              </div>
            </form>
          </div>
        )}

        {/* Unified 8-Tab Content Add/Edit Modal */}
        <UnifiedContentEditorModal
          open={unifiedEditorState.open}
          lang={lang}
          adminUid={user.uid}
          getIdToken={() => user.getIdToken()}
          initialWork={unifiedEditorState.work}
          initialKind={unifiedEditorState.kind}
          isPersistedInFirestore={unifiedEditorState.isPersisted}
          categories={categories}
          customProfilesJson={settingsDraft.iframeProfilesJson}
          onApproveIframeHost={(host, mode) => void handleApproveIframeHost(host, mode)}
          onClose={() => setUnifiedEditorState((prev) => ({ ...prev, open: false }))}
          onToggleHeroPin={handlePinWorkInHero}
          onSaved={(savedId, savedKind, action) => {
            invalidateFullAdminCatalogCache();
            void invalidateServerAdminCatalogCache();
            globalSearchClientCacheRef.current.clear();
            setCatalogReloadSeq((s) => s + 1);
            setUnifiedEditorState((prev) => ({ ...prev, open: false }));
            setStatusBanner({
              type: 'ok',
              text:
                action === 'publish'
                  ? lang === 'ar'
                    ? `تم حفظ ونشر العمل (${savedId}) بنجاح.`
                    : `Saved & published (${savedId}) cleanly.`
                  : lang === 'ar'
                    ? `تم حفظ بيانات العمل (${savedId}) مع حماية التعديلات اليدوية.`
                    : `Saved content (${savedId}) with manual override protection.`,
            });
            if (action === 'preview') {
              navigate({ page: 'details', contentType: savedKind, id: savedId });
            }
          }}
        />

        {/* Manual Add / Edit Anime Modal */}
        {animeDraft && (
          <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
            <form
              onSubmit={handleSaveAnimeDraft}
              className="w-full max-w-2xl bg-[#121212] border border-white/15 rounded-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div>
                  <h3 className="text-base font-bold text-white">
                    {animeDraft.id ? t(lang, 'editAnimeTitle') : t(lang, 'addAnimeManually')}
                  </h3>
                  <p className="text-[11px] text-[#D4AF37]">{t(lang, 'manualEditLabel')}</p>
                </div>
                <div className="flex items-center gap-2">
                  {animeDraft.anilistId > 0 && (
                    <button
                      type="button"
                      disabled={animeSaving}
                      onClick={() => void handleRefreshAnilistForDraft()}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>{t(lang, 'refreshAnilistMetadata')}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setAnimeDraft(null)}
                    className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-neutral-300"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="text"
                  required
                  value={animeDraft.titleAr}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, titleAr: e.target.value })}
                  placeholder={lang === 'ar' ? 'الاسم بالعربية' : 'Arabic Title'}
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
                <input
                  type="text"
                  required
                  value={animeDraft.titleEn}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, titleEn: e.target.value })}
                  placeholder="English Title"
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
                <input
                  type="text"
                  value={animeDraft.titleRomaji}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, titleRomaji: e.target.value })}
                  placeholder="Romaji Title"
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
                <input
                  type="text"
                  value={animeDraft.titleNative}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, titleNative: e.target.value })}
                  placeholder={t(lang, 'japaneseTitle')}
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <input
                  type="number"
                  value={animeDraft.anilistId}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, anilistId: Number(e.target.value) || 0 })}
                  placeholder="AniList ID"
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                />
                <input
                  type="number"
                  value={animeDraft.releaseYear}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, releaseYear: Number(e.target.value) || 2026 })}
                  placeholder="Year"
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                />
                <input
                  type="number"
                  min={1}
                  value={animeDraft.seasonsCount}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, seasonsCount: Number(e.target.value) || 1 })}
                  placeholder={t(lang, 'seasonsCountLabel')}
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                />
                <input
                  type="number"
                  min={0}
                  value={animeDraft.episodesCount}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, episodesCount: Number(e.target.value) || 0 })}
                  placeholder={t(lang, 'episodesCountLabel')}
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                />
                <select
                  value={animeDraft.airingStatus}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, airingStatus: e.target.value })}
                  className="bg-[#080808] border border-white/15 rounded-lg px-2 py-2 text-xs text-white"
                >
                  <option value="RELEASING">{t(lang, 'statusReleasing')}</option>
                  <option value="FINISHED">{t(lang, 'statusFinished')}</option>
                  <option value="NOT_YET_RELEASED">{t(lang, 'statusUpcoming')}</option>
                  <option value="HIATUS">{t(lang, 'statusHiatus')}</option>
                  <option value="CANCELLED">{t(lang, 'statusCancelled')}</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="text"
                  value={animeDraft.genres}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, genres: e.target.value })}
                  placeholder="Genres (Action, Fantasy)"
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
                <input
                  type="text"
                  dir="ltr"
                  value={animeDraft.trailerKey}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, trailerKey: e.target.value })}
                  placeholder="YouTube Trailer Key"
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                />
                <select
                  value={animeDraft.status}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, status: e.target.value as ContentStatus })}
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                >
                  <option value="Available">Available</option>
                  <option value="External">External</option>
                  <option value="Pending">Pending</option>
                  <option value="Unavailable">Unavailable</option>
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input
                  type="url"
                  dir="ltr"
                  value={animeDraft.posterPath}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, posterPath: e.target.value })}
                  placeholder="Poster URL"
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                />
                <input
                  type="url"
                  dir="ltr"
                  value={animeDraft.backdropPath}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, backdropPath: e.target.value })}
                  placeholder="Backdrop URL"
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <textarea
                  rows={3}
                  value={animeDraft.overviewAr}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, overviewAr: e.target.value })}
                  placeholder={lang === 'ar' ? 'القصة بالعربية...' : 'Arabic Overview'}
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
                <textarea
                  rows={3}
                  value={animeDraft.overviewEn}
                  onChange={(e) => setAnimeDraft({ ...animeDraft, overviewEn: e.target.value })}
                  placeholder="English Overview"
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="flex flex-wrap items-center gap-2">
                  {animeDraft.id && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const targetId = animeDraft.id!;
                          setAnimeDraft(null);
                          navigate({ page: 'details', contentType: 'anime', id: targetId });
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>{t(lang, 'moreInfo')}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const targetId = animeDraft.id!;
                          setAnimeDraft(null);
                          openManageSourcesFor('anime', targetId);
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#D4AF37]/20 hover:bg-[#D4AF37]/30 text-[#D4AF37] text-xs font-bold"
                      >
                        <Link2 className="w-3.5 h-3.5" />
                        <span>{t(lang, 'openInSources')}</span>
                      </button>
                    </>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setAnimeDraft(null)}
                    className="px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-neutral-300 text-xs font-semibold"
                  >
                    {lang === 'ar' ? 'إلغاء' : 'Cancel'}
                  </button>
                  <button
                    type="submit"
                    disabled={animeSaving}
                    className="px-5 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50"
                  >
                    {animeSaving ? '...' : t(lang, 'saveChanges')}
                  </button>
                </div>
              </div>
            </form>
          </div>
        )}

        {/* Unified Test Server Modal (Phase 02–03) */}
        {testModalSource && (
          <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
            <div className="w-full max-w-4xl bg-[#121212] border border-white/15 rounded-2xl p-5 space-y-4 max-h-[92vh] overflow-y-auto">
              <div className="flex items-center justify-between border-b border-white/10 pb-3">
                <div>
                  <h3 className="text-base font-bold text-white flex items-center gap-2">
                    <Play className="w-4 h-4 text-[#E50914]" />
                    <span>
                      {lang === 'ar' ? 'اختبار السيرفر بالمشغل الموحد' : 'Server Test Player'} —{' '}
                      {testModalSource.providerName}
                    </span>
                  </h3>
                  <p className="text-[11px] text-neutral-400 font-mono mt-0.5" dir="ltr">
                    ID: {testModalSource.id} · Target: {testModalSource.contentId}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setTestModalSource(null);
                    setTestModalDiag(null);
                  }}
                  className="p-2 rounded-lg bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <UniversalPlayer
                contentId={testModalSource.contentId}
                contentType={testModalSource.contentType === 'anime' ? 'anime' : 'movie'}
                title={testModalSource.providerName}
                lang={lang}
                source={testModalSource}
                customProfilesJson={settingsDraft.iframeProfilesJson}
                isAdminTestMode
                onPlaybackStateChange={(diag) => setTestModalDiag(diag)}
                onSaveDomainCompatible={(host, mode) => void handleApproveIframeHost(host, mode)}
              />

              <PlayerCompatibilityPanel
                lang={lang}
                sourceUrl={testModalSource.embedUrl || testModalSource.playbackUrl || testModalSource.sourceUrl || ''}
                detectedType={testModalSource.streamType || testModalSource.sourceType}
                iframeMode={testModalSource.iframeMode || 'auto'}
                onIframeModeChange={async (nextMode) => {
                  const updated: VideoSource = { ...testModalSource, iframeMode: nextMode };
                  setTestModalSource(updated);
                  setTestModalDiag(null);
                  try {
                    const resolvedType: AdminSourceType =
                      updated.sourceType ||
                      (updated.streamType === 'external'
                        ? 'external'
                        : updated.streamType === 'embed' || updated.streamType === 'youtube'
                          ? 'embed'
                          : 'direct');
                    await saveVideoSourceRecord(
                      {
                        id: updated.id,
                        contentId: updated.contentId,
                        contentType: updated.contentType,
                        parentSeriesId:
                          updated.contentType === 'episode' && srcContentType !== 'movie' ? srcWorkId : undefined,
                        providerName: updated.providerName,
                        sourceType: resolvedType,
                        sourceUrl: updated.sourceUrl || updated.embedUrl || updated.playbackUrl || updated.externalUrl || '',
                        quality: updated.quality,
                        language: updated.language,
                        subtitle: updated.subtitle,
                        isActive: updated.isActive,
                        isDefault: updated.isDefault,
                        sortOrder: updated.sortOrder,
                        adminNotes: updated.adminNotes,
                        iframeMode: nextMode,
                        sandboxNote: updated.sandboxNote,
                        verificationStatus: updated.verificationStatus,
                        isVerified: updated.isVerified,
                      },
                      user.uid
                    );
                    await Promise.all([
                      activeSourceTargetId ? loadAttachedSources(activeSourceTargetId) : Promise.resolve(),
                      loadAdminData(),
                    ]);
                  } catch (err) {
                    setStatusBanner({
                      type: 'err',
                      text: err instanceof Error ? err.message : 'Failed updating iframe compatibility mode',
                    });
                  }
                }}
                sandboxNote={testModalSource.sandboxNote || ''}
                customProfilesJson={settingsDraft.iframeProfilesJson}
                playerDiagnostics={testModalDiag}
                onApproveHost={(host, mode) => void handleApproveIframeHost(host, mode)}
                compact
              />

              <div className="bg-[#080808] border border-white/10 rounded-xl p-3 text-xs space-y-1.5" dir="ltr">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-white">Runtime Diagnostics</span>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                    <span
                      className={`px-2 py-0.5 rounded font-bold ${
                        testModalDiag?.status === 'ready'
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : testModalDiag?.status === 'error'
                            ? 'bg-red-500/20 text-red-300'
                            : testModalDiag?.status === 'external_unknown'
                              ? 'bg-amber-500/20 text-amber-300'
                              : 'bg-white/10 text-neutral-300'
                      }`}
                    >
                      {testModalDiag?.status || 'initializing'}
                    </span>
                    {testModalDiag?.errorCode && (
                      <span className="px-2 py-0.5 rounded bg-red-500/15 text-red-300">
                        {testModalDiag.errorCode}
                      </span>
                    )}
                    {testModalDiag && (
                      <span className="px-2 py-0.5 rounded bg-white/10 text-neutral-200">
                        {testModalDiag.activeKind} · {testModalDiag.iframeMode}
                      </span>
                    )}
                    {testModalDiag && (
                      <span
                        className={`px-2 py-0.5 rounded ${
                          testModalDiag.sandboxActive
                            ? 'bg-amber-500/20 text-amber-300'
                            : 'bg-emerald-500/20 text-emerald-300'
                        }`}
                      >
                        DOM sandbox: {testModalDiag.sandboxActive ? 'ACTIVE' : 'OMITTED'}
                      </span>
                    )}
                  </div>
                </div>
                <p className="text-[11px] text-neutral-300">{testModalDiag?.message || '...'}</p>
                {testModalDiag && (
                  <p className="text-[10px] font-mono text-neutral-400">
                    Host: {testModalDiag.providerHost || '—'} · Playback: {testModalDiag.videoPlaybackStatus || 'pending'}
                    {testModalDiag.sandboxReviewRequired ? ' · Admin sandbox review required' : ''}
                  </p>
                )}
                <p className="text-[10px] font-mono text-neutral-400 truncate">
                  Saved URL: {redactUrlSecretsForDiagnostics(testModalSource.embedUrl || testModalSource.playbackUrl || testModalSource.sourceUrl || '')}
                </p>
                <p className="text-[10px] font-mono text-neutral-400 truncate">
                  DOM src: {redactUrlSecretsForDiagnostics(testModalDiag?.actualDomSrc || 'pending')}
                </p>
              </div>
            </div>
          </div>
        )}
      </main>
    </div>
  );
};
