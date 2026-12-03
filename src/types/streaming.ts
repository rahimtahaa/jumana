export type Language = 'ar' | 'en';
export type ContentStatus = 'Available' | 'External' | 'Pending' | 'Unavailable';
export type MovieRegion = 'arab' | 'foreign' | 'turkish' | 'korean' | 'indian' | 'animation' | 'family';
export type SeriesRegion = 'arab' | 'turkish' | 'korean' | 'foreign' | 'animation';
export type ProviderType = 'youtube' | 'internet_archive' | 'hls_feed' | 'dash_feed' | 'embed_api';
export type StreamType = 'html5' | 'hls' | 'dash' | 'youtube' | 'embed' | 'external';
export type AdminSourceType = 'direct' | 'embed' | 'external';
export type IframeCompatibilityMode =
  | 'auto'
  | 'strict_sandbox'
  | 'relaxed_sandbox'
  | 'verified_unsandboxed'
  | 'official_external'
  | 'external_only';

export interface IframeProviderProfile {
  hostPattern: string;
  mode: Exclude<IframeCompatibilityMode, 'auto'>;
  sandboxAttributes?: string;
  note?: string;
  updatedAt?: string;
}

export interface CastMember {
  id: number | string;
  tmdbPersonId?: number;
  name: string;
  nameAr?: string;
  character?: string;
  profilePath?: string;
  order?: number;
  department?: string;
  popularity?: number;
  pinned?: boolean;
}

export interface TrailerItem {
  id: string;
  title?: string;
  label?: string;
  sourceUrl: string;
  url?: string;
  type?: string;
  embedUrl?: string;
  playbackUrl?: string;
  site?: 'youtube' | 'vimeo' | 'embed' | 'mp4' | 'webm' | 'hls';
  key?: string;
  language?: string;
  official?: boolean;
  isPrimary?: boolean;
  pinned?: boolean;
  isActive?: boolean;
  createdAt?: string;
}

export interface ActorProfile {
  id: string;
  tmdbPersonId?: number;
  name: string;
  nameAr?: string;
  biography?: string;
  biographyAr?: string;
  profilePath?: string;
  birthday?: string;
  deathday?: string;
  placeOfBirth?: string;
  knownForDepartment?: string;
  popularity?: number;
  knownFor?: Array<{
    id?: string;
    tmdbId?: number;
    mediaType: 'movie' | 'tv';
    title?: string;
    titleAr?: string;
    titleEn?: string;
    character?: string;
    posterPath?: string;
    backdropPath?: string;
    releaseYear?: number;
    voteAverage?: number;
  }>;
  updatedAt?: unknown;
}

export interface UserProfile {
  uid: string;
  displayName: string;
  photoURL?: string;
  preferredLang: Language;
  role: 'user' | 'admin';
  isBanned: boolean;
  email?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Movie {
  id: string;
  tmdbId: number;
  imdbId?: string;
  traktId?: number;
  titleAr: string;
  titleEn: string;
  alternateNames?: string[];
  overviewAr?: string;
  overviewEn?: string;
  posterPath?: string;
  backdropPath?: string;
  heroImageUrl?: string;
  thumbnailUrl?: string;
  posterFallbackUrls?: string[];
  backdropFallbackUrls?: string[];
  releaseDate?: string;
  releaseYear: number;
  runtime?: number;
  voteAverage?: number;
  popularity?: number;
  originalLanguage?: string;
  productionCountries?: string;
  countries?: string[];
  originRegion?: MovieRegion;
  genres?: string[];
  cast?: string[];
  castProfiles?: CastMember[];
  crewProfiles?: CastMember[];
  director?: string;
  writer?: string;
  productionCompany?: string;
  trailerKey?: string;
  trailers?: TrailerItem[];
  lockedFields?: string[];
  isDraft?: boolean;
  firstPublishedAt?: unknown;
  status: ContentStatus;
  viewsCount: number;
  isFeatured: boolean;
  manualOverride?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Series {
  id: string;
  tmdbId: number;
  imdbId?: string;
  traktId?: number;
  titleAr: string;
  titleEn: string;
  alternateNames?: string[];
  overviewAr?: string;
  overviewEn?: string;
  posterPath?: string;
  backdropPath?: string;
  heroImageUrl?: string;
  thumbnailUrl?: string;
  posterFallbackUrls?: string[];
  backdropFallbackUrls?: string[];
  firstAirDate?: string;
  releaseYear: number;
  voteAverage?: number;
  popularity?: number;
  originalLanguage?: string;
  productionCountries?: string;
  countries?: string[];
  originRegion?: SeriesRegion;
  genres?: string[];
  cast?: string[];
  castProfiles?: CastMember[];
  crewProfiles?: CastMember[];
  creator?: string;
  writer?: string;
  productionCompany?: string;
  seasonsCount: number;
  episodesCount: number;
  trailerKey?: string;
  trailers?: TrailerItem[];
  lockedFields?: string[];
  isDraft?: boolean;
  firstPublishedAt?: unknown;
  status: ContentStatus;
  viewsCount: number;
  isFeatured: boolean;
  isRamadan?: boolean;
  manualOverride?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Season {
  id: string;
  seriesId: string;
  seasonNumber: number;
  nameAr: string;
  nameEn: string;
  overviewAr?: string;
  overviewEn?: string;
  posterPath?: string;
  airDate?: string;
  episodeCount: number;
}

export interface Episode {
  id: string;
  seriesId: string;
  seasonId: string;
  seasonNumber: number;
  episodeNumber: number;
  sortOrder?: number;
  nameAr: string;
  nameEn: string;
  overviewAr?: string;
  overviewEn?: string;
  stillPath?: string;
  runtime?: number;
  airDate?: string;
  trailerKey?: string;
  isActive?: boolean;
  status: ContentStatus;
}

export interface VideoProvider {
  id: string;
  name: string;
  providerKey: string;
  type: ProviderType;
  apiBaseUrl?: string;
  envSecretName?: string;
  requiresApiKey: boolean;
  supportsEmbed: boolean;
  isEnabled: boolean;
  priority: number;
  description?: string;
}

export interface VideoSource {
  id: string;
  contentId: string;
  contentType: 'movie' | 'episode' | 'anime';
  seasonId?: string;
  episodeId?: string;
  tmdbId?: number;
  imdbId?: string;
  providerId: string;
  providerName: string;
  sourceType?: AdminSourceType;
  sourceUrl?: string;
  streamType: StreamType;
  playbackUrl?: string;
  embedUrl?: string;
  externalUrl?: string;
  quality?: string;
  language?: string;
  subtitle?: string;
  allowEmbed: boolean;
  isActive?: boolean;
  isDefault?: boolean;
  isPinned?: boolean;
  sortOrder?: number;
  adminNotes?: string;
  createdBy?: string;
  isVerified: boolean;
  verificationStatus: 'valid' | 'broken' | 'external_only' | 'unverified';
  iframeMode?: IframeCompatibilityMode;
  sandboxNote?: string;
  matchedTitle?: string;
  matchedYear?: number;
  lastCheckedAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface PipelineDiagnostic {
  rawInput: string;
  extractedUrl: string;
  savedUrl: string;
  fetchedUrl: string;
  playerInputUrl: string;
  actualDomSrc: string;
  selectedSourceType: string;
  actualPlayerKind: string;
  iframeMode: string;
  hasMismatch: boolean;
  hadIframeTag: boolean;
  strippedMarkup: boolean;
}

export interface WatchHistoryItem {
  id: string;
  userId: string;
  contentId: string;
  contentType: 'movie' | 'series' | 'anime';
  episodeId?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  titleAr?: string;
  titleEn?: string;
  posterPath?: string;
  backdropPath?: string;
  progressSeconds: number;
  durationSeconds: number;
  completed: boolean;
  watchedAt?: unknown;
  updatedAt?: unknown;
}

export interface WatchProgressItem {
  id: string;
  userId: string;
  contentId: string;
  contentType: 'movie' | 'series' | 'anime';
  seasonId?: string;
  seasonNumber?: number;
  episodeId?: string;
  episodeNumber?: number;
  sourceId?: string;
  titleAr?: string;
  titleEn?: string;
  posterPath?: string;
  backdropPath?: string;
  progressSeconds: number;
  durationSeconds: number;
  progressPercent: number;
  completed: boolean;
  lastWatchedAt?: unknown;
  updatedAt?: unknown;
}

export interface FavoriteItem {
  id: string;
  userId: string;
  contentId: string;
  contentType: 'movie' | 'series' | 'anime' | 'live';
  titleAr?: string;
  titleEn?: string;
  posterPath?: string;
  backdropPath?: string;
  releaseYear?: number;
  voteAverage?: number;
  addedAt?: unknown;
}

export interface CategoryItem {
  id: string;
  slug: string;
  nameAr: string;
  nameEn: string;
  tmdbGenreId?: number;
  mediaType: 'movie' | 'series' | 'both';
  sortOrder: number;
  isActive: boolean;
}

export interface FeaturedItem {
  id: string;
  contentId: string;
  contentType: 'movie' | 'series' | 'anime';
  sortOrder: number;
  isActive: boolean;
  customTaglineAr?: string;
  customTaglineEn?: string;
}

export type LiveChannelCategory =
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

export type LiveStreamType = 'hls' | 'html5' | 'dash' | 'embed' | 'youtube' | 'playlist';

export type LiveAccessType =
  | 'free'
  | 'encrypted'
  | 'subscription_required'
  | 'official_only'
  | 'geo_blocked';

export type LiveHealthCategory =
  | 'available'
  | 'temporarily_offline'
  | 'incompatible'
  | 'subscription_required'
  | 'geo_blocked'
  | 'embed_restricted'
  | 'unverified';

export interface LiveChannelServer {
  serverId: string;
  name: string;
  url: string;
  streamType: LiveStreamType;
  quality?: string;
  language?: string;
  status: 'live' | 'offline' | 'checking' | 'error';
  lastCheckedAt?: string;
  responseTimeMs?: number;
  sourceOrigin?: string;
  priority?: number;
  pinned?: boolean;
  enabled?: boolean;
  isDefault?: boolean;
  previousUrl?: string;
  lastError?: string;
  iframeMode?: IframeCompatibilityMode;
}

export interface EpgProgram {
  id: string;
  channelId: string;
  title: string;
  titleAr?: string;
  description?: string;
  category?: string;
  startTime: string; // ISO 8601 UTC
  endTime: string; // ISO 8601 UTC
  source?: string;
}

export interface LiveChannel {
  id: string;
  canonicalId?: string;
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
  languages?: string[];
  category: LiveChannelCategory;
  categories?: LiveChannelCategory[];
  streamType: LiveStreamType;
  streamUrl?: string;
  embedUrl?: string;
  youtubeChannelId?: string;
  servers?: LiveChannelServer[];
  epgId?: string;
  epgSource?: string;
  currentProgram?: EpgProgram | null;
  nextProgram?: EpgProgram | null;
  status: 'live' | 'offline' | 'checking' | 'error';
  publishStatus?: 'published' | 'draft' | 'hidden';
  healthStatus?: 'healthy' | 'degraded' | 'offline' | 'broken' | 'unknown';
  healthCategory?: LiveHealthCategory;
  accessType?: LiveAccessType;
  officialSourceOnly?: boolean;
  isSportsNetwork?: boolean;
  iframeMode?: IframeCompatibilityMode;
  lastError?: string;
  lastResponseMs?: number;
  sortOrder: number;
  description?: string;
  officialWebsite?: string;
  isFeatured: boolean;
  isActive: boolean;
  isManual?: boolean;
  manualLock?: boolean;
  lastCheckedAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface LiveCountrySummary {
  code: string;
  nameEn: string;
  nameAr: string;
  flag: string;
  totalCount: number;
  playableCount: number;
}

export interface LiveDiscoverySource {
  id: string;
  name: string;
  kind: 'iptv_org' | 'm3u_url' | 'xmltv_epg';
  url: string;
  enabled: boolean;
  lastSyncedAt?: string;
  lastCount?: number;
  lastError?: string;
}

export interface LiveSyncLog {
  id: string;
  timestamp: string;
  action: string;
  imported: number;
  updated: number;
  broken: number;
  message: string;
}

export interface LiveTvEngineStatus {
  autoDiscoveryEnabled: boolean;
  paused: boolean;
  isDiscovering: boolean;
  isCheckingHealth: boolean;
  isSyncingEpg: boolean;
  discoveryIntervalMinutes: number;
  healthIntervalMinutes: number;
  epgIntervalMinutes: number;
  lastDiscoveryAt?: string;
  lastHealthCheckAt?: string;
  lastEpgSyncAt?: string;
  lastCountriesSyncAt?: string;
  lastSportsSyncAt?: string;
  totalChannels: number;
  healthyCount: number;
  brokenCount: number;
  playableCount?: number;
  subscriptionOnlyCount?: number;
  geoBlockedCount?: number;
  countriesCount?: number;
  epgChannelsCount: number;
  excludedCount: number;
  countryStats?: LiveCountrySummary[];
  sportsBreakdown?: {
    total: number;
    free: number;
    subscriptionRequired: number;
    officialOnly: number;
    geoBlocked: number;
  };
  customM3uSources: LiveDiscoverySource[];
  customEpgSources: LiveDiscoverySource[];
  syncLogs: LiveSyncLog[];
}

export interface AnimeItem {
  id: string;
  anilistId: number;
  malId?: number;
  tmdbId?: number;
  imdbId?: string;
  titleAr: string;
  titleEn: string;
  titleRomaji?: string;
  titleNative?: string;
  alternateNames?: string[];
  countries?: string[];
  overviewAr?: string;
  overviewEn?: string;
  posterPath?: string;
  backdropPath?: string;
  heroImageUrl?: string;
  releaseDate?: string;
  releaseYear: number;
  season?: string;
  format?: string;
  airingStatus?: string;
  episodesCount: number;
  seasonsCount?: number;
  runtime?: number;
  voteAverage?: number;
  popularity?: number;
  genres?: string[];
  studios?: string[];
  castProfiles?: CastMember[];
  crewProfiles?: CastMember[];
  trailerKey?: string;
  trailers?: TrailerItem[];
  lockedFields?: string[];
  isDraft?: boolean;
  firstPublishedAt?: unknown;
  status: ContentStatus;
  viewsCount: number;
  isFeatured: boolean;
  manualOverride?: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SourceAuditLog {
  id: string;
  sourceId: string;
  previousContentId?: string;
  nextContentId: string;
  previousContentType?: string;
  nextContentType: 'movie' | 'episode' | 'anime';
  adminUid: string;
  reason?: string;
  createdAt?: unknown;
}

export interface HeroConfig {
  mode: 'latest_movies' | 'latest_all' | 'trending' | 'manual' | 'hybrid' | 'auto';
  slideCount: number;
  durationMs: number;
  categories: string[];
  pinnedIds: string[];
  excludedIds: string[];
  refreshNonce?: number;
}

export interface HomeSectionConfigItem {
  id: string;
  enabled: boolean;
  order: number;
  titleAr?: string;
  titleEn?: string;
}

export interface SystemSettings {
  platformName: string;
  platformTaglineAr?: string;
  platformTaglineEn?: string;
  brandLogoUrl?: string;
  faviconUrl?: string;
  appIconUrl?: string;
  brandPrimaryRed?: string;
  introEnabled?: boolean;
  introLandscapeUrl?: string;
  introPortraitUrl?: string;
  introCropPosition?: string;
  introMutedDefault?: boolean;
  introSkipEnabled?: boolean;
  introOncePerSession?: boolean;
  introMaxWaitMs?: number;
  heroAutoAdvanceMs?: number;
  heroConfigJson?: string;
  homeSectionsJson?: string;
  iframeProfilesJson?: string;
  syncScheduleJson?: string;
  cacheVersion?: string;
  adsEnabled: boolean;
  adsenseClientId?: string;
  adsenseSlotHome?: string;
  adsenseSlotCategory?: string;
  adsenseSlotDetails?: string;
  autoDiscoveryEnabled: boolean;
  defaultLanguage: Language;
}

export interface ServerConfigStatus {
  tmdbConfigured: boolean;
  traktConfigured: boolean;
  youtubeConfigured: boolean;
  internetArchiveReady: boolean;
  serverDate?: string;
}

export interface TmdbVideo {
  id: string;
  key: string;
  name: string;
  site: string;
  type: 'Trailer' | 'Teaser' | 'Featurette' | string;
  official: boolean;
  language: string;
  size: number;
  embeddable: boolean;
  embedUrl: string;
  publishedAt?: string;
}

export type DiscoverySectionId =
  | 'latest_2026_movies'
  | 'latest_2026_series'
  | 'movies_2025'
  | 'movies_2026'
  | 'new_series'
  | 'coming_soon'
  | 'arabic_movies'
  | 'arabic_series'
  | 'ramadan_series'
  | 'turkish_movies'
  | 'turkish_series'
  | 'korean_movies'
  | 'korean_series'
  | 'indian_movies'
  | 'foreign_movies'
  | 'foreign_series'
  | 'latest_episodes'
  | 'top_10'
  | 'trakt_trending_movies'
  | 'trakt_popular_movies'
  | 'trakt_anticipated_movies'
  | 'trakt_trending_shows'
  | 'trakt_popular_shows'
  | 'trakt_anticipated_shows';

export type DiscoverySortBy = 'release_date' | 'popularity' | 'rating' | 'trakt_rank';

export interface DiscoveryMediaItem {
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
  countries?: string[];
  originRegion: MovieRegion | SeriesRegion;
  genres: string[];
  traktWatchers?: number;
  traktListCount?: number;
  traktRank?: number;
  sourceProvider: 'trakt+tmdb' | 'tmdb';
}

export interface DiscoveryFeedResponse {
  section: DiscoverySectionId;
  results: DiscoveryMediaItem[];
  page: number;
  limit: number;
  totalPages: number;
  totalItems: number;
  startDate: string;
  endDate: string;
  lastDailyRefreshAt: string;
  traktConfigured: boolean;
  traktError?: string;
}

export interface DiscoverySectionsOverviewResponse {
  serverDate: string;
  startDate: string;
  endDate: string;
  lastDailyRefreshAt: string;
  nextDailyRefreshAt: string;
  traktConfigured: boolean;
  traktError?: string;
  sections: {
    latest2026Movies: DiscoveryMediaItem[];
    latest2026Series: DiscoveryMediaItem[];
    movies2025: DiscoveryMediaItem[];
    movies2026: DiscoveryMediaItem[];
    newSeries: DiscoveryMediaItem[];
    comingSoon: DiscoveryMediaItem[];
    arabicMovies: DiscoveryMediaItem[];
    arabicSeries: DiscoveryMediaItem[];
    ramadanSeries: DiscoveryMediaItem[];
    turkishMovies: DiscoveryMediaItem[];
    turkishSeries: DiscoveryMediaItem[];
    koreanMovies: DiscoveryMediaItem[];
    koreanSeries: DiscoveryMediaItem[];
    indianMovies: DiscoveryMediaItem[];
    foreignMovies: DiscoveryMediaItem[];
    foreignSeries: DiscoveryMediaItem[];
    latestEpisodes: DiscoveryMediaItem[];
    top10: DiscoveryMediaItem[];
    traktTrendingMovies: DiscoveryMediaItem[];
    traktPopularMovies: DiscoveryMediaItem[];
    traktAnticipatedMovies: DiscoveryMediaItem[];
    traktTrendingShows: DiscoveryMediaItem[];
    traktPopularShows: DiscoveryMediaItem[];
    traktAnticipatedShows: DiscoveryMediaItem[];
  };
}

export interface SourceTestResult {
  ok: boolean;
  isVerified: boolean;
  allowEmbed: boolean;
  corsAllowed?: boolean;
  blocksFrame?: boolean;
  looksLikeHtmlPage?: boolean;
  hlsManifestValid?: boolean;
  responseTimeMs?: number;
  recommendedSourceType?: AdminSourceType;
  recommendedIframeMode?: IframeCompatibilityMode;
  xFrameOptions?: string;
  cspFrameAncestors?: string;
  sandboxWarning?: string;
  serverCheckStatus?: 'reachable' | 'http_403_waf' | 'blocked_xfo_csp' | 'unreachable';
  sandboxHintDetected?: boolean;
  requiresAdminApproval?: boolean;
  providerHost?: string;
  verificationStatus: 'valid' | 'broken' | 'external_only' | 'unverified';
  detectedStreamType: StreamType | 'playlist';
  normalizedUrl: string;
  statusCode?: number;
  contentType?: string;
  message: string;
}

export interface ServiceDiagnosticItem {
  key: string;
  name: string;
  status: 'connected' | 'partial' | 'disconnected' | 'not_deployed';
  latencyMs?: number;
  lastCheckedAt: string;
  message: string;
}

export interface ServicesDiagnosticsResponse {
  checkedAt: string;
  services: ServiceDiagnosticItem[];
}

export interface ServerReport {
  id: string;
  contentId: string;
  contentType: 'movie' | 'series' | 'episode' | 'anime';
  contentTitle?: string;
  episodeId?: string;
  episodeLabel?: string;
  sourceId: string;
  providerName: string;
  reason: string;
  note?: string;
  reporterUid: string;
  reporterName?: string;
  status: 'open' | 'resolved' | 'dismissed';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ImportBucketState {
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

export interface ImportQueueItem {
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
  cast?: string[];
  director?: string;
  creator?: string;
  studios?: string[];
  season?: string;
  format?: string;
  airingStatus?: string;
  seasonsCount?: number;
  episodesCount?: number;
  trailerKey?: string;
}

export interface ImportEngineStatus {
  autoImportEnabled: boolean;
  paused: boolean;
  isCrawling: boolean;
  intervalMinutes: number;
  batchSize: number;
  queueLength: number;
  totalStaged: number;
  totalAcknowledged: number;
  totalSkipped: number;
  totalFailed: number;
  lastRunAt?: string;
  nextScheduledAt?: string;
  activeBucket?: string;
  lastError?: string;
  buckets: Record<string, ImportBucketState>;
}

export interface ImportJobRecord {
  autoImportEnabled: boolean;
  paused: boolean;
  intervalMinutes: number;
  batchSize: number;
  totalImported?: number;
  totalSkipped?: number;
  totalFailed?: number;
  lastRunAt?: string;
  status?: string;
  updatedAt?: unknown;
}

export interface ImportLogRecord {
  id: string;
  bucket: string;
  mode?: string;
  imported: number;
  skipped: number;
  failed: number;
  message?: string;
  adminUid: string;
  createdAt?: unknown;
}
