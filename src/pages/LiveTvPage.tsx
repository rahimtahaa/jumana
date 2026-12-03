import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Briefcase,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Compass,
  Edit3,
  Expand,
  ExternalLink,
  Film,
  Globe,
  Layers,
  LayoutGrid,
  List,
  Loader2,
  Lock,
  MapPin,
  Maximize,
  Moon,
  Music,
  Newspaper,
  Pause,
  PictureInPicture2,
  Play,
  Radio,
  RefreshCw,
  Search,
  Share2,
  Smile,
  Sparkles,
  Star,
  Trophy,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import Hls from 'hls.js';
import * as dashjs from 'dashjs';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';
import { isImageKnownFailed, markImageFailed, markImageLoaded } from '../lib/imageMetrics';
import { isLikelyWebEmbedUrl, resolveIframeCompatibilityProfile } from '../lib/sourceSanitizer';
import type {
  EpgProgram,
  LiveChannel,
  LiveChannelCategory,
  LiveChannelServer,
  LiveCountrySummary,
  LiveStreamType,
} from '../types/streaming';

interface CategoryNavDef {
  id: 'all' | 'favorites' | LiveChannelCategory;
  key:
    | 'liveCatAll'
    | 'liveCatFavorites'
    | 'liveCatGeneral'
    | 'liveCatQatar'
    | 'liveCatGulf'
    | 'liveCatArabic'
    | 'liveCatSports'
    | 'liveCatNews'
    | 'liveCatMovies'
    | 'liveCatSeries'
    | 'liveCatKids'
    | 'liveCatAnime'
    | 'liveCatDocumentary'
    | 'liveCatReligious'
    | 'liveCatMusic'
    | 'liveCatEntertainment'
    | 'liveCatEducational'
    | 'liveCatBusiness'
    | 'liveCatInternational';
  Icon: React.FC<{ className?: string }>;
}

const LIVE_CATEGORY_NAV: CategoryNavDef[] = [
  { id: 'all', key: 'liveCatAll', Icon: Radio },
  { id: 'favorites', key: 'liveCatFavorites', Icon: Star },
  { id: 'qatar', key: 'liveCatQatar', Icon: MapPin },
  { id: 'gulf', key: 'liveCatGulf', Icon: Compass },
  { id: 'arabic', key: 'liveCatArabic', Icon: Globe },
  { id: 'general', key: 'liveCatGeneral', Icon: Tv },
  { id: 'sports', key: 'liveCatSports', Icon: Trophy },
  { id: 'news', key: 'liveCatNews', Icon: Newspaper },
  { id: 'movies', key: 'liveCatMovies', Icon: Clapperboard },
  { id: 'series', key: 'liveCatSeries', Icon: Tv },
  { id: 'kids', key: 'liveCatKids', Icon: Smile },
  { id: 'anime', key: 'liveCatAnime', Icon: Sparkles },
  { id: 'documentary', key: 'liveCatDocumentary', Icon: Film },
  { id: 'religious', key: 'liveCatReligious', Icon: Moon },
  { id: 'music', key: 'liveCatMusic', Icon: Music },
  { id: 'entertainment', key: 'liveCatEntertainment', Icon: Layers },
  { id: 'educational', key: 'liveCatEducational', Icon: BookOpen },
  { id: 'business', key: 'liveCatBusiness', Icon: Briefcase },
  { id: 'international', key: 'liveCatInternational', Icon: Globe },
];

const PAGE_LIMIT = 30;
const LIST_ROW_HEIGHT = 62;
const LIST_OVERSCAN = 6;

function extractFirstM3uStreamUrl(text: string): string | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  for (const line of lines) {
    if (!line || line.startsWith('#')) continue;
    if (/^https?:\/\//i.test(line)) return line;
  }
  return null;
}

function formatTimeHHMM(iso: string, locale: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '--:--';
  try {
    return new Date(ms).toLocaleTimeString(locale === 'ar' ? 'ar-QA' : 'en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
  } catch {
    return new Date(ms).toISOString().slice(11, 16);
  }
}

function getProgramProgressPercent(program: EpgProgram | null | undefined, nowMs: number): number {
  if (!program) return 0;
  const start = Date.parse(program.startTime);
  const end = Date.parse(program.endTime);
  if (Number.isNaN(start) || Number.isNaN(end) || end <= start) return 0;
  if (nowMs <= start) return 0;
  if (nowMs >= end) return 100;
  return Math.round(((nowMs - start) / (end - start)) * 100);
}

function getChannelServers(channel: LiveChannel | null): LiveChannelServer[] {
  if (!channel) return [];
  if (channel.servers && channel.servers.length > 0) {
    const enabled = channel.servers.filter((s) => s.enabled !== false && Boolean(s.url));
    const list = enabled.length > 0 ? enabled : channel.servers.filter((s) => Boolean(s.url));
    return [...list].sort((a, b) => {
      if (Boolean(a.isDefault) !== Boolean(b.isDefault)) return a.isDefault ? -1 : 1;
      return (a.priority ?? 999) - (b.priority ?? 999);
    });
  }
  const fallbackUrl = channel.embedUrl || channel.streamUrl || '';
  if (!fallbackUrl) return [];
  return [
    {
      serverId: 'srv-primary',
      name: 'Main Server',
      url: fallbackUrl,
      streamType: channel.streamType,
      quality: 'HD',
      status: channel.status || 'live',
      responseTimeMs: channel.lastResponseMs,
      iframeMode: channel.iframeMode,
    },
  ];
}

const ChannelLogoThumb: React.FC<{ url?: string; alt: string; className?: string; fallbackIcon?: React.ReactNode }> = ({
  url,
  alt,
  className = 'w-full h-full object-contain',
  fallbackIcon,
}) => {
  const cleanUrl = String(url || '').trim();
  const [broken, setBroken] = useState(() => !cleanUrl || isImageKnownFailed(cleanUrl));

  useEffect(() => {
    setBroken(!cleanUrl || isImageKnownFailed(cleanUrl));
  }, [cleanUrl]);

  if (broken || !cleanUrl) {
    return <>{fallbackIcon || <Tv className="w-4 h-4 text-neutral-500" />}</>;
  }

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
      className={className}
    />
  );
};

export const LiveTvPage: React.FC<{ initialCategory?: string; initialChannelId?: string }> = ({
  initialCategory,
  initialChannelId,
}) => {
  const { lang, isAdmin, openAdminEditor, liveChannels: firestoreBoostChannels, favorites, excludedLiveChannelIds, settings, isFavorited, toggleFavorite } = useApp();

  const [selectedCat, setSelectedCat] = useState<string>(initialCategory || 'all');
  const [selectedCountry, setSelectedCountry] = useState<string>('all');
  const [accessFilter, setAccessFilter] = useState<'all' | 'free' | 'subscription_required'>('all');
  const [playableOnly, setPlayableOnly] = useState<boolean>(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'grid'>('list');

  // Paginated server-backed list state
  const [channels, setChannels] = useState<LiveChannel[]>([]);
  const [totalMatching, setTotalMatching] = useState<number>(0);
  const [activePoolTotal, setActivePoolTotal] = useState<number>(0);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [listLoading, setListLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [serverCategoryCounts, setServerCategoryCounts] = useState<Record<string, number>>({});
  const [countryOptions, setCountryOptions] = useState<LiveCountrySummary[]>([]);

  // Active full channel detail
  const [selectedChannelId, setSelectedChannelId] = useState<string>(initialChannelId || '');
  const [hydratedChannel, setHydratedChannel] = useState<LiveChannel | null>(null);
  const [selectedServerIndex, setSelectedServerIndex] = useState<number>(0);
  const [theaterExpanded, setTheaterExpanded] = useState(false);

  // Virtualized scroll windowing for channel list
  const listContainerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(560);

  // Player controls state
  const playerBoxRef = useRef<HTMLDivElement>(null);
  const serversBoxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const dashRef = useRef<dashjs.MediaPlayerClass | null>(null);
  const suppressVideoErrRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);
  const [isPlaying, setIsPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [retrySeed, setRetrySeed] = useState(0);
  const [embedFrameState, setEmbedFrameState] = useState<'loading' | 'loaded_unverified' | 'sandbox_rejected'>('loading');
  const [shareCopied, setShareCopied] = useState(false);
  const [channelReported, setChannelReported] = useState(false);

  // EPG state
  const [epgDayOffset, setEpgDayOffset] = useState<number>(0);
  const [epgLoading, setEpgLoading] = useState(false);
  const [epgPrograms, setEpgPrograms] = useState<EpgProgram[]>([]);
  const [epgCurrentProgram, setEpgCurrentProgram] = useState<EpgProgram | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Debounce search input (280ms)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(searchTerm.trim());
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchTerm]);

  // Sync incoming route channel / category props
  useEffect(() => {
    if (initialCategory) setSelectedCat(initialCategory);
  }, [initialCategory]);

  useEffect(() => {
    if (initialChannelId) {
      setSelectedChannelId(initialChannelId);
      setSelectedServerIndex(0);
    }
  }, [initialChannelId]);

  // Measure list viewport container for virtual windowing
  useEffect(() => {
    const el = listContainerRef.current;
    if (!el) return;
    const measure = () => setContainerHeight(el.clientHeight || 560);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, [channels.length, viewMode]);

  // Fetch country summaries once for dropdown (lightweight payload)
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/livetv/countries', { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { countries?: LiveCountrySummary[] } | null) => {
        if (data?.countries) {
          setCountryOptions(data.countries);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const favoriteIdsSet = useMemo(
    () => new Set(favorites.filter((f) => f.contentType === 'live').map((f) => f.contentId)),
    [favorites]
  );

  // Merge Firestore manual overrides quickly by ID
  const firestoreOverrideMap = useMemo(() => {
    const map = new Map<string, LiveChannel>();
    for (const ch of firestoreBoostChannels) {
      map.set(ch.id, ch);
      if (ch.canonicalId) map.set(ch.canonicalId, ch);
    }
    return map;
  }, [firestoreBoostChannels]);

  // Paginated server fetch helper
  const fetchChannelPage = useCallback(
    async (cursorVal: number, append: boolean, signal: AbortSignal) => {
      if (selectedCat === 'favorites') {
        setListLoading(false);
        setLoadingMore(false);
        return;
      }
      if (append) setLoadingMore(true);
      else setListLoading(true);

      try {
        const params = new URLSearchParams({
          limit: String(PAGE_LIMIT),
          cursor: String(cursorVal),
          compact: '1',
        });
        if (selectedCat !== 'all') params.set('category', selectedCat);
        if (selectedCountry !== 'all') params.set('country', selectedCountry);
        if (accessFilter !== 'all') params.set('accessType', accessFilter);
        if (playableOnly) params.set('playableOnly', 'true');
        if (debouncedSearch) params.set('search', debouncedSearch);

        const res = await fetch(`/api/livetv/channels?${params.toString()}`, { signal });
        if (!res.ok) throw new Error('Failed loading channels');
        const data = (await res.json()) as {
          channels?: LiveChannel[];
          total?: number;
          activeTotal?: number;
          nextCursor?: number | null;
          hasMore?: boolean;
          categoryCounts?: Record<string, number>;
        };

        const excludedSet = new Set(excludedLiveChannelIds);
        const incoming = (data.channels || [])
          .filter((ch) => !excludedSet.has(ch.id) && !(ch.canonicalId && excludedSet.has(ch.canonicalId)))
          .map((ch) => {
            const ov = firestoreOverrideMap.get(ch.canonicalId || ch.id) || firestoreOverrideMap.get(ch.id);
            return ov && ov.manualLock ? { ...ch, ...ov } : ov ? { ...ch, status: ov.status || ch.status, isActive: ov.isActive } : ch;
          });

        // Unified Channel Publication Repair: inject standalone published Firestore channels matching active filters
        let mergedIncoming = incoming;
        let injectedCount = 0;
        if (!append) {
          const incomingIds = new Set(incoming.flatMap((c) => [c.id, c.canonicalId].filter(Boolean) as string[]));
          const qLower = debouncedSearch.toLowerCase();
          const matchingManual = firestoreBoostChannels.filter((ch) => {
            if (excludedSet.has(ch.id) || (ch.canonicalId && excludedSet.has(ch.canonicalId))) return false;
            if (incomingIds.has(ch.id) || (ch.canonicalId && incomingIds.has(ch.canonicalId))) return false;
            if (ch.isActive === false || ch.publishStatus === 'draft' || ch.publishStatus === 'hidden') return false;
            if (selectedCat !== 'all') {
              const cats = new Set([ch.category, ...(ch.categories || [])]);
              if (!cats.has(selectedCat as LiveChannelCategory)) return false;
            }
            if (selectedCountry !== 'all' && (ch.country || '').toUpperCase() !== selectedCountry.toUpperCase()) {
              return false;
            }
            if (accessFilter !== 'all') {
              const isSub = ch.accessType === 'subscription_required' || Boolean(ch.officialSourceOnly);
              if (accessFilter === 'subscription_required' && !isSub) return false;
              if (accessFilter === 'free' && isSub) return false;
            }
            if (playableOnly && !ch.streamUrl && !ch.embedUrl && !(ch.servers || []).some((s) => Boolean(s.url))) {
              return false;
            }
            if (qLower) {
              const hay = `${ch.nameAr} ${ch.nameEn} ${(ch.altNames || []).join(' ')} ${ch.country || ''} ${ch.countryNameAr || ''} ${ch.countryNameEn || ''} ${ch.network || ''}`.toLowerCase();
              if (!hay.includes(qLower)) return false;
            }
            return true;
          });
          if (matchingManual.length > 0) {
            injectedCount = matchingManual.length;
            mergedIncoming = [...matchingManual, ...incoming];
          }
        }

        setChannels((prev) => {
          if (!append) return mergedIncoming;
          const seen = new Set(prev.map((x) => x.id));
          return [...prev, ...mergedIncoming.filter((x) => !seen.has(x.id))];
        });
        setTotalMatching(Number(data.total ?? incoming.length) + injectedCount);
        setActivePoolTotal(Number(data.activeTotal ?? data.total ?? incoming.length) + injectedCount);
        setNextCursor(typeof data.nextCursor === 'number' ? data.nextCursor : null);
        setHasMore(Boolean(data.hasMore));
        if (data.categoryCounts) {
          setServerCategoryCounts(data.categoryCounts);
        }
      } catch (err) {
        if ((err as { name?: string })?.name !== 'AbortError' && !append) {
          setChannels([]);
        }
      } finally {
        setListLoading(false);
        setLoadingMore(false);
      }
    },
    [selectedCat, selectedCountry, accessFilter, playableOnly, debouncedSearch, excludedLiveChannelIds, firestoreOverrideMap, firestoreBoostChannels]
  );

  // Trigger initial/filter fetch with AbortController
  useEffect(() => {
    const controller = new AbortController();
    setScrollTop(0);
    if (listContainerRef.current) {
      listContainerRef.current.scrollTop = 0;
    }

    if (selectedCat === 'favorites') {
      const favIds = Array.from(favoriteIdsSet);
      if (favIds.length === 0) {
        setChannels([]);
        setTotalMatching(0);
        setHasMore(false);
        setNextCursor(null);
        setListLoading(false);
        return () => controller.abort();
      }
      setListLoading(true);
      Promise.all(
        favIds.slice(0, 40).map(async (fid) => {
          const ov = firestoreOverrideMap.get(fid);
          if (ov) return ov;
          try {
            const r = await fetch(`/api/livetv/channels/${encodeURIComponent(fid)}`, { signal: controller.signal });
            if (r.ok) {
              const j = (await r.json()) as { channel?: LiveChannel };
              return j.channel || null;
            }
          } catch {
            // ignore cancelled
          }
          return null;
        })
      )
        .then((list) => {
          if (controller.signal.aborted) return;
          const valid = list.filter((x): x is LiveChannel => Boolean(x));
          setChannels(valid);
          setTotalMatching(valid.length);
          setHasMore(false);
          setNextCursor(null);
        })
        .finally(() => {
          if (!controller.signal.aborted) setListLoading(false);
        });
      return () => controller.abort();
    }

    void fetchChannelPage(0, false, controller.signal);
    return () => controller.abort();
  }, [fetchChannelPage, selectedCat, favoriteIdsSet, firestoreOverrideMap]);

  const loadMoreControllerRef = useRef<AbortController | null>(null);
  const handleLoadMore = useCallback(() => {
    if (loadingMore || !hasMore || nextCursor === null) return;
    loadMoreControllerRef.current?.abort();
    const ctrl = new AbortController();
    loadMoreControllerRef.current = ctrl;
    void fetchChannelPage(nextCursor, true, ctrl.signal);
  }, [loadingMore, hasMore, nextCursor, fetchChannelPage]);

  useEffect(() => {
    return () => loadMoreControllerRef.current?.abort();
  }, []);

  // Ensure a default channel is selected when list loads (unless WatchLive gave initialChannelId)
  useEffect(() => {
    if (selectedChannelId) return;
    const first = channels[0];
    if (first) {
      setSelectedChannelId(first.id);
      setSelectedServerIndex(0);
    }
  }, [selectedChannelId, channels]);

  // Hydrate full channel details (including all servers & officialWebsite) on channel selection
  useEffect(() => {
    if (!selectedChannelId) {
      setHydratedChannel(null);
      return;
    }
    const controller = new AbortController();
    const listMatch = channels.find((c) => c.id === selectedChannelId) || null;
    if (listMatch) {
      setHydratedChannel(listMatch);
    }

    fetch(`/api/livetv/channels/${encodeURIComponent(selectedChannelId)}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { channel?: LiveChannel } | null) => {
        if (controller.signal.aborted || !data?.channel) return;
        const ov =
          firestoreOverrideMap.get(data.channel.canonicalId || data.channel.id) ||
          firestoreOverrideMap.get(data.channel.id);
        const ovAuthoritative = Boolean(
          ov && (ov.manualLock || ov.isManual || Array.isArray(ov.servers))
        );
        if (ov && !ovAuthoritative) {
          const combinedServers = [...(ov.servers || []), ...(data.channel.servers || [])].filter(
            (srv, idx, arr) => arr.findIndex((x) => x.url === srv.url) === idx
          );
          setHydratedChannel({
            ...data.channel,
            ...ov,
            logoUrl: ov.logoUrl || data.channel.logoUrl,
            epgId: ov.epgId || data.channel.epgId,
            currentProgram: data.channel.currentProgram,
            nextProgram: data.channel.nextProgram,
            servers: combinedServers,
          });
        } else if (ov) {
          setHydratedChannel({
            ...data.channel,
            ...ov,
            logoUrl: ov.logoUrl || data.channel.logoUrl,
            epgId: ov.epgId || data.channel.epgId,
            currentProgram: data.channel.currentProgram,
            nextProgram: data.channel.nextProgram,
            servers: Array.isArray(ov.servers) ? ov.servers : data.channel.servers,
          });
        } else {
          setHydratedChannel(data.channel);
        }
      })
      .catch(() => undefined);

    return () => controller.abort();
  }, [selectedChannelId, firestoreOverrideMap]);

  const selectedChannel = hydratedChannel || channels.find((c) => c.id === selectedChannelId) || channels[0] || null;
  const servers = useMemo(() => getChannelServers(selectedChannel), [selectedChannel]);
  const activeServer = servers[selectedServerIndex] || servers[0] || null;

  const handleSelectChannel = useCallback((ch: LiveChannel) => {
    setSelectedChannelId(ch.id);
    setHydratedChannel(ch);
    setSelectedServerIndex(0);
    setErrorMsg('');
    setEpgDayOffset(0);
    setChannelReported(false);
  }, []);

  // Fetch EPG for active channel & selected day offset
  useEffect(() => {
    if (!selectedChannel) {
      setEpgPrograms([]);
      setEpgCurrentProgram(null);
      return;
    }
    const controller = new AbortController();
    setEpgLoading(true);
    const epgKey = encodeURIComponent(selectedChannel.epgId || selectedChannel.tvgId || selectedChannel.id);
    fetch(`/api/livetv/epg/${epgKey}?dayOffset=${epgDayOffset}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { programs?: EpgProgram[]; currentProgram?: EpgProgram | null } | null) => {
        if (controller.signal.aborted) return;
        setEpgPrograms(data?.programs || []);
        setEpgCurrentProgram(data?.currentProgram || selectedChannel.currentProgram || null);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setEpgPrograms([]);
          setEpgCurrentProgram(selectedChannel.currentProgram || null);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setEpgLoading(false);
      });
    return () => controller.abort();
  }, [selectedChannel?.id, selectedChannel?.epgId, selectedChannel?.tvgId, epgDayOffset]);

  const teardownMedia = () => {
    suppressVideoErrRef.current = true;
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
      suppressTimerRef.current = null;
    }
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (dashRef.current) {
      const d = dashRef.current as unknown as { destroy?: () => void; reset: () => void };
      if (typeof d.destroy === 'function') d.destroy();
      else d.reset();
      dashRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
    }
    suppressTimerRef.current = window.setTimeout(() => {
      suppressVideoErrRef.current = false;
      suppressTimerRef.current = null;
    }, 0);
  };

  useEffect(() => {
    return () => {
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
      teardownMedia();
    };
  }, []);

  const tryFailoverOrError = useCallback(
    (message: string) => {
      if (selectedServerIndex + 1 < servers.length) {
        setSelectedServerIndex((prev) => prev + 1);
      } else {
        setLoading(false);
        setErrorMsg(message);
      }
    },
    [selectedServerIndex, servers.length]
  );

  // Attach playback for activeServer with strict cleanup + AbortController
  useEffect(() => {
    if (!selectedChannel || !activeServer) {
      setLoading(false);
      return teardownMedia;
    }

    setErrorMsg('');
    setLoading(true);
    teardownMedia();

    const streamType: LiveStreamType = activeServer.streamType || selectedChannel.streamType;
    const rawUrl = activeServer.url || selectedChannel.embedUrl || selectedChannel.streamUrl || '';

    if (streamType === 'embed' || streamType === 'youtube' || isLikelyWebEmbedUrl(rawUrl)) {
      setLoading(false);
      setEmbedFrameState('loading');
      return teardownMedia;
    }

    const videoEl = videoRef.current;
    if (!videoEl || !rawUrl) {
      setLoading(false);
      setErrorMsg(
        lang === 'ar'
          ? 'رابط البث غير متوفر لهذا السيرفر.'
          : 'Stream URL is unavailable for this server.'
      );
      return teardownMedia;
    }

    const controller = new AbortController();
    let cancelled = false;
    const attach = async () => {
      let playableUrl = rawUrl;
      if (streamType === 'playlist' || rawUrl.toLowerCase().split('?')[0].endsWith('.m3u')) {
        try {
          const resp = await fetch(rawUrl, { signal: controller.signal });
          if (resp.ok) {
            const text = await resp.text();
            const extracted = extractFirstM3uStreamUrl(text);
            if (extracted) playableUrl = extracted;
          }
        } catch {
          // keep original URL on CORS/abort
        }
      }

      if (cancelled || controller.signal.aborted || !videoRef.current) return;

      const isHls = streamType === 'hls' || playableUrl.toLowerCase().includes('.m3u8');
      const isDash = streamType === 'dash' || playableUrl.toLowerCase().includes('.mpd');

      if (isHls) {
        if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
          videoEl.src = playableUrl;
          setLoading(false);
          void videoEl.play().catch(() => undefined);
        } else if (Hls.isSupported()) {
          const hls = new Hls({ enableWorker: true, lowLatencyMode: true, maxBufferLength: 24 });
          hlsRef.current = hls;
          hls.loadSource(playableUrl);
          hls.attachMedia(videoEl);
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (!cancelled) {
              setLoading(false);
              setIsPlaying(true);
              void videoEl.play().catch(() => undefined);
            }
          });
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (data.fatal && !cancelled) {
              tryFailoverOrError(
                lang === 'ar'
                  ? 'تعذر تحميل بث هذه القناة من جميع السيرفرات المتاحة حالياً.'
                  : 'Unable to play this live stream across available servers.'
              );
            }
          });
        } else {
          tryFailoverOrError(
            lang === 'ar' ? 'المتصفح لا يدعم تشغيل بث HLS.' : 'HLS is not supported in this browser.'
          );
        }
      } else if (isDash) {
        const player = dashjs.MediaPlayer().create();
        dashRef.current = player;
        player.initialize(videoEl, playableUrl, true);
        setLoading(false);
      } else {
        videoEl.src = playableUrl;
        setLoading(false);
        void videoEl.play().catch(() => undefined);
      }
    };

    void attach();
    return () => {
      cancelled = true;
      controller.abort();
      teardownMedia();
    };
  }, [selectedChannel?.id, activeServer?.url, activeServer?.streamType, retrySeed, lang, tryFailoverOrError]);

  const togglePlayPause = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => undefined);
      setIsPlaying(true);
    } else {
      v.pause();
      setIsPlaying(false);
    }
  };

  const handleTogglePiP = () => {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => undefined);
    } else {
      void v.requestPictureInPicture().catch(() => undefined);
    }
  };

  const handleFullscreen = () => {
    const el = playerBoxRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else {
      void el.requestFullscreen?.().catch(() => undefined);
    }
  };

  const handleShareChannel = async () => {
    if (!selectedChannel) return;
    const url = `${window.location.origin}/#/watch-live/${encodeURIComponent(selectedChannel.id)}`;
    try {
      await navigator.clipboard.writeText(url);
      setShareCopied(true);
      window.setTimeout(() => setShareCopied(false), 2200);
    } catch {
      setShareCopied(false);
    }
  };

  const dayTabs = useMemo(() => {
    const tabs: Array<{ offset: number; label: string }> = [];
    const base = new Date();
    for (let i = 0; i < 7; i++) {
      if (i === 0) {
        tabs.push({ offset: 0, label: t(lang, 'epgToday') });
      } else if (i === 1) {
        tabs.push({ offset: 1, label: t(lang, 'epgTomorrow') });
      } else {
        const d = new Date(base.getTime() + i * 86400_000);
        tabs.push({
          offset: i,
          label: d.toLocaleDateString(lang === 'ar' ? 'ar-QA' : 'en-US', {
            weekday: 'short',
            day: 'numeric',
          }),
        });
      }
    }
    return tabs;
  }, [lang]);

  const categoryCounts = useMemo<Record<string, number>>(
    () => ({
      ...serverCategoryCounts,
      favorites: favoriteIdsSet.size,
    }),
    [serverCategoryCounts, favoriteIdsSet.size]
  );

  const displayedCategoryTabs = useMemo(() => {
    return LIVE_CATEGORY_NAV.filter(
      (c) => c.id === 'all' || c.id === 'favorites' || (categoryCounts[c.id] || 0) > 0
    );
  }, [categoryCounts]);

  // Virtualized window math for List View
  const totalListHeight = channels.length * LIST_ROW_HEIGHT;
  const visibleStartIdx = Math.max(0, Math.floor(scrollTop / LIST_ROW_HEIGHT) - LIST_OVERSCAN);
  const visibleEndIdx = Math.min(
    channels.length,
    Math.ceil((scrollTop + containerHeight) / LIST_ROW_HEIGHT) + LIST_OVERSCAN
  );
  const windowedChannels = useMemo(
    () => channels.slice(visibleStartIdx, visibleEndIdx),
    [channels, visibleStartIdx, visibleEndIdx]
  );

  const selectedChannelName = selectedChannel
    ? lang === 'ar'
      ? selectedChannel.nameAr || selectedChannel.nameEn
      : selectedChannel.nameEn || selectedChannel.nameAr
    : '';

  const currentProgram = epgCurrentProgram || selectedChannel?.currentProgram || null;
  const programProgress = getProgramProgressPercent(currentProgram, nowMs);
  const activeStreamUrl = activeServer?.url || selectedChannel?.embedUrl || selectedChannel?.streamUrl || '';
  const isIframeMode =
    activeServer?.streamType === 'embed' ||
    activeServer?.streamType === 'youtube' ||
    isLikelyWebEmbedUrl(activeStreamUrl);
  const isSelectedFavorite = selectedChannel ? isFavorited(selectedChannel.id, 'live') : false;

  useEffect(() => {
    if (!isIframeMode) return;
    setEmbedFrameState('loading');
    const timer = window.setTimeout(() => {
      setEmbedFrameState((prev) => (prev === 'sandbox_rejected' ? prev : 'loaded_unverified'));
    }, 2600);
    const onMsg = (event: MessageEvent) => {
      try {
        const text = typeof event.data === 'string' ? event.data : JSON.stringify(event.data || '');
        if (/disable sandbox|sandbox attribute is not allowed/i.test(text)) {
          setEmbedFrameState('sandbox_rejected');
        }
      } catch {
        // ignore cross-origin payload
      }
    };
    window.addEventListener('message', onMsg);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('message', onMsg);
    };
  }, [isIframeMode, selectedChannel?.id, activeServer?.serverId, activeStreamUrl, retrySeed]);

  return (
    <main className="min-h-screen bg-[#050505] pt-20 pb-24 px-3 sm:px-6 lg:px-8">
      <div className="max-w-[1600px] mx-auto space-y-5">
        {/* Header Strip */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center justify-center w-8 h-8 rounded-xl bg-[#E50914]/15 border border-[#E50914]/40 text-[#E50914]">
              <Radio className="w-4 h-4" />
            </span>
            <div>
              <h1 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
                {t(lang, 'liveTvTitle')}
              </h1>
              <p className="text-[11px] sm:text-xs text-neutral-400">{t(lang, 'liveTvSubtitle')}</p>
            </div>
          </div>
          <div className="flex items-center gap-2 text-xs text-neutral-400 tabular-nums">
            <span className="px-2.5 py-1 rounded-lg bg-[#0D0D0D] border border-white/10">
              {totalMatching || channels.length} / {activePoolTotal || totalMatching || channels.length}{' '}
              {lang === 'ar' ? 'قناة' : 'channels'}
            </span>
          </div>
        </div>

        {/* 3-Column Cinema Live Theater Layout (Desktop) + Clean Stack (Mobile) */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Column 1 (Sidebar): Vertical Categories on lg, Horizontal Scroll Pills on mobile */}
          <aside className="lg:col-start-1 lg:col-span-2 lg:row-start-1 lg:row-span-2 bg-[#0D0D0D] border border-white/10 rounded-2xl p-2.5 lg:sticky lg:top-20 order-2 lg:order-1">
            <div className="flex lg:flex-col gap-1.5 overflow-x-auto lg:overflow-x-visible no-scrollbar">
              {displayedCategoryTabs.map((cat) => {
                const Icon = cat.Icon;
                const active = selectedCat === cat.id;
                const count = categoryCounts[cat.id] || 0;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    data-tv-focus="true"
                    onClick={() => setSelectedCat(cat.id)}
                    className={`flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-xl text-xs font-semibold whitespace-nowrap shrink-0 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] ${
                      active
                        ? 'bg-gradient-to-r from-[#E50914] to-[#B20710] text-white shadow-[0_0_20px_rgba(229,9,20,0.4)]'
                        : 'text-neutral-300 hover:text-white hover:bg-white/[0.06]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{t(lang, cat.key)}</span>
                    </span>
                    <span
                      className={`text-[10px] tabular-nums px-1.5 py-0.5 rounded-md ${
                        active ? 'bg-black/30 text-white' : 'bg-white/5 text-neutral-400'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Column 2: Search, Country, Access Filters, List/Grid Toggle & Virtualized Channel Guide */}
          <section
            className={`${
              theaterExpanded
                ? 'lg:hidden'
                : 'lg:col-start-3 lg:col-span-3 lg:row-start-1 lg:row-span-2'
            } bg-[#0D0D0D] border border-white/10 rounded-2xl p-3 space-y-2.5 order-3 lg:order-2`}
          >
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-neutral-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                <input
                  type="search"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={t(lang, 'liveSearchChannels')}
                  className="w-full bg-[#151515] border border-white/10 focus:border-[#E50914] rounded-xl py-2.5 ps-9 pe-3 text-xs text-white placeholder:text-neutral-500 focus:outline-none"
                />
              </div>
              <div className="flex items-center bg-[#151515] border border-white/10 rounded-xl p-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  aria-label={lang === 'ar' ? 'عرض قائمة' : 'List View'}
                  className={`p-2 rounded-lg transition-colors ${
                    viewMode === 'list' ? 'bg-[#E50914] text-white' : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('grid')}
                  aria-label={lang === 'ar' ? 'عرض شبكة' : 'Grid View'}
                  className={`p-2 rounded-lg transition-colors ${
                    viewMode === 'grid' ? 'bg-[#E50914] text-white' : 'text-neutral-400 hover:text-white'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Country & Access Filters */}
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={selectedCountry}
                onChange={(e) => setSelectedCountry(e.target.value)}
                aria-label={t(lang, 'filterByCountry')}
                className="bg-[#151515] border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white focus:outline-none focus:border-[#E50914]"
              >
                <option value="all">
                  {t(lang, 'allCountries')} ({activePoolTotal || totalMatching})
                </option>
                {countryOptions.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.flag} {lang === 'ar' ? c.nameAr : c.nameEn} ({c.totalCount})
                  </option>
                ))}
              </select>

              <select
                value={accessFilter}
                onChange={(e) => setAccessFilter(e.target.value as 'all' | 'free' | 'subscription_required')}
                aria-label={t(lang, 'allAccessTypes')}
                className="bg-[#151515] border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white focus:outline-none focus:border-[#E50914]"
              >
                <option value="all">{t(lang, 'allAccessTypes')}</option>
                <option value="free">{t(lang, 'sportsFree')}</option>
                <option value="subscription_required">{t(lang, 'sportsSubscription')}</option>
              </select>
            </div>

            <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#151515] border border-white/10 text-[11px] text-neutral-300 cursor-pointer">
              <span>{t(lang, 'playableOnly')}</span>
              <input
                type="checkbox"
                checked={playableOnly}
                onChange={(e) => setPlayableOnly(e.target.checked)}
                className="accent-[#E50914]"
              />
            </label>

            {listLoading ? (
              <div className="space-y-2 py-2">
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <div key={n} className="h-14 rounded-xl bg-white/5 animate-pulse" />
                ))}
              </div>
            ) : channels.length === 0 ? (
              <div className="py-12 px-4 text-center space-y-2">
                <Radio className="w-8 h-8 text-neutral-600 mx-auto" />
                <p className="text-xs font-bold text-neutral-200">{t(lang, 'noLiveChannelsTitle')}</p>
                <p className="text-[11px] text-neutral-500">{t(lang, 'noLiveChannelsSubtitle')}</p>
              </div>
            ) : viewMode === 'list' ? (
              <div
                ref={listContainerRef}
                onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
                className="max-h-[520px] lg:max-h-[680px] overflow-y-auto pe-1"
              >
                <div style={{ height: `${totalListHeight}px`, position: 'relative' }}>
                  <div
                    style={{
                      transform: `translateY(${visibleStartIdx * LIST_ROW_HEIGHT}px)`,
                      position: 'absolute',
                      insetInline: 0,
                      top: 0,
                    }}
                    className="space-y-1.5"
                  >
                    {windowedChannels.map((ch, localIdx) => {
                      const absIdx = visibleStartIdx + localIdx;
                      const name = lang === 'ar' ? ch.nameAr || ch.nameEn : ch.nameEn || ch.nameAr;
                      const active = selectedChannel?.id === ch.id;
                      const fav = isFavorited(ch.id, 'live');
                      const numLabel = String(ch.channelNumber || absIdx + 1).padStart(3, '0');
                      return (
                        <div
                          key={ch.id}
                          style={{ height: `${LIST_ROW_HEIGHT - 6}px` }}
                          className={`group flex items-center gap-2.5 px-2 rounded-xl border transition-colors ${
                            active
                              ? 'bg-[#181818] border-[#E50914] shadow-[0_0_16px_rgba(229,9,20,0.22)]'
                              : 'bg-[#121212]/70 border-white/[0.06] hover:bg-[#181818] hover:border-white/15'
                          }`}
                        >
                          <button
                            type="button"
                            data-tv-focus="true"
                            onClick={() => handleSelectChannel(ch)}
                            className="flex-1 min-w-0 flex items-center gap-2 text-start focus-visible:outline-none"
                          >
                            <span className="text-[11px] font-mono tabular-nums text-neutral-500 w-7 shrink-0">
                              {numLabel}
                            </span>
                            <div className="w-9 h-9 rounded-lg bg-[#050505] border border-white/10 flex items-center justify-center shrink-0 overflow-hidden p-1">
                              <ChannelLogoThumb url={ch.logoUrl} alt={name} />
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                {ch.countryFlag && (
                                  <span className="text-[11px] shrink-0" aria-hidden="true">
                                    {ch.countryFlag}
                                  </span>
                                )}
                                <p className="text-xs font-bold text-white truncate">{name}</p>
                                {ch.status === 'live' && !ch.officialSourceOnly && (
                                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
                                )}
                                {(ch.officialSourceOnly || ch.accessType === 'subscription_required') && (
                                  <Lock className="w-3 h-3 text-[#D4AF37] shrink-0" />
                                )}
                              </div>
                              <p className="text-[10px] text-neutral-400 truncate">
                                {ch.currentProgram?.title ||
                                  (ch.officialSourceOnly
                                    ? t(lang, 'statusSubscriptionRequired')
                                    : ch.healthCategory === 'geo_blocked'
                                      ? t(lang, 'statusGeoBlocked')
                                      : ch.status === 'offline' || ch.healthCategory === 'temporarily_offline'
                                        ? t(lang, 'statusTemporarilyOffline')
                                        : ch.countryNameAr && lang === 'ar'
                                          ? `${ch.countryNameAr} · ${ch.category}`
                                          : ch.country
                                            ? `${ch.country} · ${ch.category}`
                                            : ch.category)}
                              </p>
                            </div>
                          </button>

                          {active && (
                            <span className="px-1.5 py-0.5 rounded bg-[#E50914] text-white text-[9px] font-extrabold shrink-0">
                              LIVE
                            </span>
                          )}

                          {isAdmin && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openAdminEditor({ kind: 'live', id: ch.id, work: ch });
                              }}
                              aria-label={lang === 'ar' ? `تعديل ${name}` : `Edit ${name}`}
                              className="p-1.5 rounded-lg text-[#D4AF37] hover:bg-[#D4AF37]/20 transition-colors shrink-0"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              void toggleFavorite({
                                contentId: ch.id,
                                contentType: 'live',
                                titleAr: ch.nameAr || ch.nameEn,
                                titleEn: ch.nameEn || ch.nameAr,
                                posterPath: ch.logoUrl,
                                backdropPath: ch.backdropUrl || ch.logoUrl,
                              })
                            }
                            aria-label={t(lang, 'liveFavoriteAction')}
                            className="p-1.5 rounded-lg text-neutral-400 hover:text-[#E50914] transition-colors shrink-0"
                          >
                            <Star
                              className={`w-3.5 h-3.5 ${
                                fav ? 'text-[#E50914] fill-[#E50914]' : 'text-neutral-500'
                              }`}
                            />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            ) : (
              <div className="max-h-[520px] lg:max-h-[680px] overflow-y-auto grid grid-cols-2 gap-2 pe-1">
                {channels.map((ch) => {
                  const name = lang === 'ar' ? ch.nameAr || ch.nameEn : ch.nameEn || ch.nameAr;
                  const active = selectedChannel?.id === ch.id;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      onClick={() => handleSelectChannel(ch)}
                      className={`flex flex-col items-center gap-2 p-2.5 rounded-xl border text-center transition-colors ${
                        active
                          ? 'bg-[#181818] border-[#E50914] shadow-[0_0_16px_rgba(229,9,20,0.22)]'
                          : 'bg-[#121212] border-white/[0.06] hover:bg-[#181818]'
                      }`}
                    >
                      <div className="w-12 h-12 rounded-xl bg-[#050505] border border-white/10 flex items-center justify-center p-1.5 overflow-hidden">
                        <ChannelLogoThumb url={ch.logoUrl} alt={name} />
                      </div>
                      <p className="text-[11px] font-bold text-white line-clamp-1 w-full">
                        {ch.countryFlag ? `${ch.countryFlag} ` : ''}
                        {name}
                      </p>
                      <span className="text-[9px] text-neutral-400 uppercase">{ch.category}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {hasMore && selectedCat !== 'favorites' && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={handleLoadMore}
                className="w-full py-2.5 rounded-xl bg-[#151515] hover:bg-[#1f1f1f] border border-white/10 text-xs font-bold text-white flex items-center justify-center gap-2 disabled:opacity-50"
              >
                {loadingMore ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#E50914]" />
                    <span>{lang === 'ar' ? 'جاري التحميل...' : 'Loading...'}</span>
                  </>
                ) : (
                  <span>
                    {lang === 'ar'
                      ? `تحميل المزيد (${channels.length} / ${totalMatching})`
                      : `Load More (${channels.length} / ${totalMatching})`}
                  </span>
                )}
              </button>
            )}
          </section>

          {/* Column 3 (Top): Inline 16:9 Theater Player + Channel Strip + Servers */}
          <section
            className={`${
              theaterExpanded
                ? 'lg:col-start-3 lg:col-span-10'
                : 'lg:col-start-6 lg:col-span-7'
            } lg:row-start-1 space-y-3 sm:space-y-4 order-1 lg:order-3`}
          >
            {/* 16:9 Live Video Player */}
            <div className="sticky top-16 z-20 lg:static bg-[#050505] pb-1 lg:pb-0">
              <div
                ref={playerBoxRef}
                className="relative w-full aspect-video max-h-[42vh] lg:max-h-none mx-auto bg-black rounded-2xl overflow-hidden border border-white/10 shadow-[0_24px_60px_rgba(0,0,0,0.85)]"
              >
                {!selectedChannel ? (
                  <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-neutral-400">
                    <Radio className="w-10 h-10 text-neutral-600" />
                    <p className="text-xs">{t(lang, 'noLiveChannelsTitle')}</p>
                  </div>
                ) : selectedChannel.officialSourceOnly &&
                  !(activeServer?.url || selectedChannel.embedUrl || selectedChannel.streamUrl) ? (
                  <div className="w-full h-full bg-gradient-to-br from-[#141414] via-[#0c0c0c] to-[#050505] flex flex-col items-center justify-center p-6 text-center space-y-4">
                    <div className="w-20 h-20 rounded-xl bg-black/50 p-2 border border-white/10 flex items-center justify-center">
                      <ChannelLogoThumb
                        url={selectedChannel.logoUrl}
                        alt={selectedChannelName}
                        fallbackIcon={<Trophy className="w-10 h-10 text-[#D4AF37]" />}
                      />
                    </div>
                    <div className="space-y-1.5 max-w-md">
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[#D4AF37] text-[11px] font-bold">
                        <Lock className="w-3.5 h-3.5" />
                        <span>{t(lang, 'officialBroadcastOnly')}</span>
                      </span>
                      <h3 className="text-lg font-extrabold text-white">{selectedChannelName}</h3>
                      <p className="text-xs text-neutral-300 leading-relaxed">{t(lang, 'officialSourceNote')}</p>
                    </div>
                    {selectedChannel.officialWebsite && (
                      <a
                        href={selectedChannel.officialWebsite}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold shadow-lg"
                      >
                        <ExternalLink className="w-4 h-4" />
                        <span>{t(lang, 'visitOfficialNetwork')}</span>
                      </a>
                    )}
                  </div>
                ) : isIframeMode ? (
                  (() => {
                    const iframeSrc = activeServer?.url || selectedChannel.embedUrl || selectedChannel.streamUrl || '';
                    const explicitMode = activeServer?.iframeMode || selectedChannel.iframeMode;
                    const iframeProfile = resolveIframeCompatibilityProfile(
                      iframeSrc,
                      settings.iframeProfilesJson,
                      explicitMode,
                      { hasExplicitSandboxNote: Boolean(explicitMode && explicitMode !== 'auto') }
                    );
                    if (iframeProfile.mode === 'external_only' || iframeProfile.mode === 'official_external') {
                      const isOfficialExternal = iframeProfile.mode === 'official_external';
                      return (
                        <div className="w-full h-full bg-[#0a0a0a] flex flex-col items-center justify-center p-6 text-center space-y-4">
                          <AlertTriangle className={`w-10 h-10 ${isOfficialExternal ? 'text-[#D4AF37]' : 'text-[#E50914]'}`} />
                          <div className="space-y-1.5 max-w-md">
                            <h3 className="text-sm font-bold text-white">
                              {isOfficialExternal
                                ? t(lang, 'officialBroadcastOnly')
                                : t(lang, 'statusEmbedRestricted')}
                            </h3>
                            <p className="text-xs text-neutral-300 leading-relaxed">
                              {isOfficialExternal
                                ? lang === 'ar'
                                  ? 'هذه القناة مضبوطة على الفتح الرسمي الخارجي لضمان التشغيل الآمن والمتوافق.'
                                  : 'This channel is configured to open via the official external provider.'
                                : t(lang, 'embedRestrictedNote')}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center justify-center gap-2.5">
                            {servers.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setSelectedServerIndex((prev) => (prev + 1) % servers.length)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold"
                              >
                                <span>{t(lang, 'playerTryNextSource')}</span>
                              </button>
                            )}
                            {iframeSrc && (
                              <a
                                href={iframeSrc}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                                <span>{t(lang, 'visitOfficialNetwork')}</span>
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    }
                    const sandboxAttrs =
                      iframeProfile.mode === 'verified_unsandboxed' ? undefined : iframeProfile.sandboxAttributes;
                    return (
                      <div className="relative w-full h-full bg-black">
                        <iframe
                          key={`${selectedChannel.id}-${activeServer?.serverId || selectedServerIndex}-${iframeSrc}-${retrySeed}-${iframeProfile.mode}`}
                          src={iframeSrc}
                          title={selectedChannelName}
                          {...(sandboxAttrs ? { sandbox: sandboxAttrs } : {})}
                          allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
                          allowFullScreen
                          referrerPolicy="strict-origin-when-cross-origin"
                          onLoad={() =>
                            setEmbedFrameState((prev) =>
                              prev === 'sandbox_rejected' ? prev : 'loaded_unverified'
                            )
                          }
                          className="w-full h-full border-0"
                        />
                        {embedFrameState === 'sandbox_rejected' && (
                          <div className="absolute bottom-3 inset-x-3 z-20 rounded-xl bg-black/90 border border-amber-400/40 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-200 backdrop-blur-md">
                            <span>
                              {lang === 'ar'
                                ? 'رفض مزود القناة بيئة Sandbox — جرّب سيرفرًا آخر أو افتح المصدر الرسمي.'
                                : 'Channel provider rejected sandbox isolation — try another server or open official source.'}
                            </span>
                            <div className="flex items-center gap-2">
                              {servers.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedServerIndex((prev) => (prev + 1) % servers.length)}
                                  className="px-2.5 py-1 rounded-lg bg-[#E50914] text-white text-[11px] font-bold"
                                >
                                  {t(lang, 'playerTryNextSource')}
                                </button>
                              )}
                              {iframeSrc && (
                                <a
                                  href={iframeSrc}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                  <span>{t(lang, 'visitOfficialNetwork')}</span>
                                </a>
                              )}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()
                ) : (
                  <>
                    <video
                      ref={videoRef}
                      autoPlay
                      muted={muted}
                      playsInline
                      onCanPlay={() => setLoading(false)}
                      onPlay={() => setIsPlaying(true)}
                      onPause={() => setIsPlaying(false)}
                      onError={(e) => {
                        if (
                          suppressVideoErrRef.current ||
                          (!e.currentTarget.currentSrc && !e.currentTarget.getAttribute('src'))
                        ) {
                          return;
                        }
                        tryFailoverOrError(
                          lang === 'ar'
                            ? 'تعذر تشغيل البث المباشر حالياً. جرّب سيرفراً آخر أدناه أو اضغط إعادة المحاولة.'
                            : 'Unable to play stream right now. Try switching servers below or retry.'
                        );
                      }}
                      className="w-full h-full object-contain bg-black"
                    />

                    {/* Custom Cinema HUD Controls */}
                    <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/45 to-transparent px-4 py-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <button
                          type="button"
                          onClick={togglePlayPause}
                          className="p-2 rounded-lg bg-white/10 hover:bg-[#E50914] text-white transition-colors"
                          aria-label="Play or Pause"
                        >
                          {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const next = !muted;
                            setMuted(next);
                            if (videoRef.current) videoRef.current.muted = next;
                          }}
                          className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
                          aria-label="Toggle Mute"
                        >
                          {muted ? <VolumeX className="w-4 h-4 text-[#E50914]" /> : <Volume2 className="w-4 h-4" />}
                        </button>
                        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#E50914] text-white text-[10px] font-bold">
                          {t(lang, 'liveBadge')}
                        </span>
                      </div>

                      <div className="flex items-center gap-2">
                        {activeServer?.quality && (
                          <span className="px-2 py-1 rounded bg-black/70 border border-white/15 text-[10px] font-bold text-white">
                            {activeServer.quality}
                          </span>
                        )}
                        <button
                          type="button"
                          onClick={handleTogglePiP}
                          className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors hidden sm:inline-flex"
                          aria-label="Picture in Picture"
                        >
                          <PictureInPicture2 className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={handleFullscreen}
                          className="p-2 rounded-lg bg-white/10 hover:bg-white/20 text-white transition-colors"
                          aria-label="Fullscreen"
                        >
                          <Maximize className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </>
                )}

                {/* Live Channel Top Corner Badge */}
                {selectedChannel && (
                  <div className="pointer-events-none absolute top-3 end-3 flex items-center gap-2 px-2.5 py-1 rounded-lg bg-black/70 backdrop-blur-sm border border-white/10">
                    {selectedChannel.logoUrl && (
                      <div className="w-5 h-5 flex items-center justify-center overflow-hidden">
                        <ChannelLogoThumb url={selectedChannel.logoUrl} alt={selectedChannelName} className="w-5 h-5 object-contain" />
                      </div>
                    )}
                    <span className="text-[11px] font-bold text-white">{selectedChannelName}</span>
                  </div>
                )}

                {loading && !errorMsg && selectedChannel && (
                  <div className="absolute inset-0 bg-black/75 flex flex-col items-center justify-center gap-3">
                    <div className="w-9 h-9 border-2 border-[#E50914] border-t-transparent rounded-full animate-spin" />
                    <span className="text-xs text-neutral-300">{t(lang, 'playerLoadingStream')}</span>
                  </div>
                )}

                {errorMsg && (
                  <div className="absolute inset-0 bg-black/90 flex flex-col items-center justify-center p-6 text-center space-y-4">
                    <AlertTriangle className="w-10 h-10 text-[#E50914]" />
                    <p className="text-sm font-semibold text-white max-w-md">{errorMsg}</p>
                    <div className="flex flex-wrap items-center justify-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => setRetrySeed((v) => v + 1)}
                        className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        <span>{t(lang, 'retry')}</span>
                      </button>
                      {servers.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setSelectedServerIndex((prev) => (prev + 1) % servers.length)}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-semibold"
                        >
                          <span>{t(lang, 'playerTryNextSource')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Channel Control Strip */}
            {selectedChannel && (
              <div className="bg-[#0D0D0D] border border-white/10 rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-center gap-3.5 min-w-0 flex-1">
                  <div className="w-14 h-14 rounded-xl bg-[#050505] border border-white/10 flex items-center justify-center shrink-0 p-1.5 overflow-hidden">
                    <ChannelLogoThumb
                      url={selectedChannel.logoUrl}
                      alt={selectedChannelName}
                      fallbackIcon={<Tv className="w-6 h-6 text-neutral-400" />}
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base sm:text-lg font-extrabold text-white truncate">
                        {selectedChannel.countryFlag ? `${selectedChannel.countryFlag} ` : ''}
                        {selectedChannelName}
                      </h2>
                      {(selectedChannel.countryNameAr || selectedChannel.country) && (
                        <span className="px-2 py-0.5 rounded bg-white/5 border border-white/10 text-[10px] text-neutral-300">
                          {lang === 'ar'
                            ? selectedChannel.countryNameAr || selectedChannel.country
                            : selectedChannel.countryNameEn || selectedChannel.country}
                        </span>
                      )}
                      {selectedChannel.officialSourceOnly && (
                        <span className="px-2 py-0.5 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[10px] font-bold text-[#D4AF37]">
                          {t(lang, 'sportsSubscription')}
                        </span>
                      )}
                      {selectedChannel.healthCategory === 'geo_blocked' && (
                        <span className="px-2 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-[10px] font-bold text-amber-300">
                          {t(lang, 'statusGeoBlocked')}
                        </span>
                      )}
                    </div>
                    {currentProgram ? (
                      <div className="space-y-1.5">
                        <div className="flex items-center gap-2 text-xs text-neutral-200">
                          <span className="px-1.5 py-0.5 rounded bg-[#E50914] text-white text-[9px] font-bold">
                            {t(lang, 'liveNowBadge')}
                          </span>
                          <span className="font-semibold truncate">{currentProgram.title}</span>
                          <span className="text-[11px] text-neutral-400 tabular-nums shrink-0">
                            {formatTimeHHMM(currentProgram.startTime, lang)} -{' '}
                            {formatTimeHHMM(currentProgram.endTime, lang)}
                          </span>
                        </div>
                        <div className="h-1 w-full bg-white/10 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-[#E50914] transition-all"
                            style={{ width: `${Math.max(4, programProgress)}%` }}
                          />
                        </div>
                      </div>
                    ) : (
                      <p className="text-xs text-neutral-400 truncate">
                        {selectedChannel.description ||
                          `${selectedChannel.category.toUpperCase()} · ${selectedChannel.streamType.toUpperCase()}`}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      void toggleFavorite({
                        contentId: selectedChannel.id,
                        contentType: 'live',
                        titleAr: selectedChannel.nameAr || selectedChannel.nameEn,
                        titleEn: selectedChannel.nameEn || selectedChannel.nameAr,
                        posterPath: selectedChannel.logoUrl,
                        backdropPath: selectedChannel.backdropUrl || selectedChannel.logoUrl,
                      })
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                      isSelectedFavorite
                        ? 'bg-[#E50914]/15 border-[#E50914]/60 text-white'
                        : 'bg-[#151515] border-white/10 text-neutral-300 hover:text-white'
                    }`}
                  >
                    <Star
                      className={`w-3.5 h-3.5 ${
                        isSelectedFavorite ? 'text-[#E50914] fill-[#E50914]' : ''
                      }`}
                    />
                    <span>{t(lang, 'liveFavoriteAction')}</span>
                  </button>

                  {servers.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        if (servers.length > 1) {
                          setSelectedServerIndex((prev) => (prev + 1) % servers.length);
                          setErrorMsg('');
                        }
                        serversBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#151515] hover:bg-[#1e1e1e] border border-white/10 text-xs font-semibold text-neutral-200"
                    >
                      <Layers className="w-3.5 h-3.5 text-[#E50914]" />
                      <span>
                        {lang === 'ar' ? `السيرفرات (${servers.length})` : `Servers (${servers.length})`}
                      </span>
                    </button>
                  )}

                  {isAdmin && selectedChannel && (
                    <button
                      type="button"
                      onClick={() => openAdminEditor({ kind: 'live', id: selectedChannel.id, work: selectedChannel })}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#D4AF37]/20 hover:bg-[#D4AF37]/35 border border-[#D4AF37]/50 text-xs font-bold text-[#D4AF37]"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>{lang === 'ar' ? 'تعديل القناة' : 'Edit Channel'}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => setTheaterExpanded((v) => !v)}
                    className="hidden lg:inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#151515] hover:bg-[#1e1e1e] border border-white/10 text-xs font-semibold text-neutral-200"
                    title="Theater Mode"
                  >
                    <Expand className="w-3.5 h-3.5" />
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleShareChannel()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#151515] hover:bg-[#1e1e1e] border border-white/10 text-xs font-semibold text-neutral-200"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>{shareCopied ? t(lang, 'liveLinkCopied') : t(lang, 'liveShareAction')}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setChannelReported(true);
                      if (servers.length > 1) {
                        setSelectedServerIndex((prev) => (prev + 1) % servers.length);
                      } else {
                        setRetrySeed((v) => v + 1);
                      }
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                      channelReported
                        ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                        : 'bg-[#151515] hover:bg-[#1e1e1e] border-white/10 text-neutral-300'
                    }`}
                    title={lang === 'ar' ? 'الإبلاغ وتجربة سيرفر بديل' : 'Report & Switch Server'}
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">
                      {channelReported
                        ? lang === 'ar'
                          ? 'تم التحويل'
                          : 'Switched'
                        : lang === 'ar'
                          ? 'تبديل/إبلاغ'
                          : 'Switch/Report'}
                    </span>
                  </button>
                </div>
              </div>
            )}

            {/* Multi-Server Switcher Bar Below Player */}
            {servers.length > 0 && (
              <div ref={serversBoxRef} className="bg-[#0D0D0D] border border-white/10 rounded-2xl p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-bold text-white flex items-center gap-2">
                    <Radio className="w-3.5 h-3.5 text-[#E50914]" />
                    <span>
                      {t(lang, 'watchServersTitle')} ({servers.length})
                    </span>
                  </h3>
                  <button
                    type="button"
                    onClick={() => setRetrySeed((v) => v + 1)}
                    className="inline-flex items-center gap-1 text-[11px] text-neutral-400 hover:text-white"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{t(lang, 'retry')}</span>
                  </button>
                </div>

                <div className="flex items-center sm:flex-wrap gap-2 overflow-x-auto no-scrollbar pb-1 sm:pb-0">
                  {servers.map((srv, idx) => {
                    const active = idx === selectedServerIndex;
                    return (
                      <button
                        key={srv.serverId || idx}
                        type="button"
                        data-tv-focus="true"
                        onClick={() => {
                          setSelectedServerIndex(idx);
                          setErrorMsg('');
                        }}
                        className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-xs font-semibold whitespace-nowrap shrink-0 transition-all ${
                          active
                            ? 'bg-gradient-to-r from-[#E50914] to-[#B20710] border-[#E50914] text-white shadow-[0_0_16px_rgba(229,9,20,0.35)]'
                            : 'bg-[#151515] border-white/10 text-neutral-300 hover:bg-[#1e1e1e] hover:text-white'
                        }`}
                      >
                        <span
                          className={`w-2 h-2 rounded-full ${
                            srv.status === 'live'
                              ? 'bg-emerald-400'
                              : srv.status === 'offline' || srv.status === 'error'
                                ? 'bg-red-400'
                                : 'bg-neutral-400'
                          }`}
                        />
                        <span>{srv.name || `Server ${idx + 1}`}</span>
                        {srv.quality && (
                          <span className="text-[10px] opacity-80 font-mono">{srv.quality}</span>
                        )}
                        {srv.responseTimeMs ? (
                          <span className="text-[10px] opacity-70 tabular-nums">
                            {srv.responseTimeMs}ms
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </section>

          {/* Column 3 (Bottom on Desktop, After Channel List on Mobile): Day-Tabbed Real XMLTV EPG Program Guide */}
          <section
            className={`${
              theaterExpanded
                ? 'lg:col-start-3 lg:col-span-10'
                : 'lg:col-start-6 lg:col-span-7'
            } lg:row-start-2 order-4`}
          >
            <div className="bg-[#0D0D0D] border border-white/10 rounded-2xl p-4 space-y-3.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/10 pb-3">
                <div className="flex items-center gap-2 text-white">
                  <Calendar className="w-4 h-4 text-[#E50914]" />
                  <h3 className="text-sm font-bold">{t(lang, 'epgGuideTitle')}</h3>
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  <span className="text-neutral-500 hidden sm:inline-flex">
                    {lang === 'ar' ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
                  </span>
                  {dayTabs.map((tabItem) => {
                    const active = epgDayOffset === tabItem.offset;
                    return (
                      <button
                        key={tabItem.offset}
                        type="button"
                        onClick={() => setEpgDayOffset(tabItem.offset)}
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold whitespace-nowrap shrink-0 transition-colors ${
                          active
                            ? 'bg-[#E50914] text-white'
                            : 'bg-[#151515] text-neutral-300 hover:bg-[#1e1e1e]'
                        }`}
                      >
                        {tabItem.label}
                      </button>
                    );
                  })}
                  <span className="text-neutral-500 hidden sm:inline-flex">
                    {lang === 'ar' ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                  </span>
                </div>
              </div>

              {epgLoading ? (
                <div className="space-y-2">
                  <div className="h-11 rounded-xl bg-white/5 animate-pulse" />
                  <div className="h-11 rounded-xl bg-white/5 animate-pulse" />
                </div>
              ) : epgPrograms.length === 0 ? (
                <div className="py-8 px-4 text-center rounded-xl bg-[#121212] border border-white/5">
                  <p className="text-xs text-neutral-400">{t(lang, 'epgNotAvailable')}</p>
                </div>
              ) : (
                <div className="space-y-1.5 max-h-72 overflow-y-auto pe-1">
                  {epgPrograms.map((prog, index) => {
                    const sMs = Date.parse(prog.startTime);
                    const eMs = Date.parse(prog.endTime);
                    const isLive = !Number.isNaN(sMs) && !Number.isNaN(eMs) && nowMs >= sMs && nowMs < eMs;
                    const prevProg = index > 0 ? epgPrograms[index - 1] : null;
                    const prevIsLive =
                      prevProg &&
                      nowMs >= Date.parse(prevProg.startTime) &&
                      nowMs < Date.parse(prevProg.endTime);
                    const isUpNext = !isLive && (prevIsLive || (epgDayOffset === 0 && index === 1 && sMs > nowMs));

                    return (
                      <div
                        key={prog.id}
                        className={`flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border transition-colors ${
                          isLive
                            ? 'bg-[#181818] border-[#E50914]'
                            : 'bg-[#121212]/70 border-white/5'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          {isLive && (
                            <span className="px-2 py-0.5 rounded bg-[#E50914] text-white text-[10px] font-bold shrink-0">
                              {t(lang, 'liveNowBadge')}
                            </span>
                          )}
                          {isUpNext && (
                            <span className="px-2 py-0.5 rounded bg-white/10 text-neutral-200 text-[10px] font-semibold shrink-0">
                              {t(lang, 'liveUpNextBadge')}
                            </span>
                          )}
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-white truncate">
                              {lang === 'ar' ? prog.titleAr || prog.title : prog.title}
                            </p>
                            {prog.description && (
                              <p className="text-[11px] text-neutral-400 truncate">{prog.description}</p>
                            )}
                          </div>
                        </div>

                        <span className="text-[11px] font-mono tabular-nums text-neutral-300 shrink-0">
                          {formatTimeHHMM(prog.startTime, lang)} - {formatTimeHHMM(prog.endTime, lang)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </main>
  );
};
