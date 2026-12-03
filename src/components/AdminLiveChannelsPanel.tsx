import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileCode2,
  Globe,
  History,
  Loader2,
  Lock,
  Pause,
  Pin,
  Play,
  Plus,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Tv,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import { parseSourceFilesWithWorker } from '../lib/fileSourceParser';
import { t } from '../lib/i18n';
import {
  deleteLiveChannelRecord,
  saveLiveChannelRecord,
  testLiveChannelOnServer,
} from '../services/firestoreService';
import type {
  IframeCompatibilityMode,
  Language,
  LiveChannel,
  LiveChannelCategory,
  LiveChannelServer,
  LiveCountrySummary,
  LiveStreamType,
  LiveTvEngineStatus,
  SourceTestResult,
  VideoSource,
} from '../types/streaming';
import { PlayerCompatibilityPanel } from './PlayerCompatibilityPanel';
import { UniversalPlayer, type UniversalPlayerDiagnostics } from './UniversalPlayer';
import { UniversalSourceInputPanel, type ImportedSourceRow } from './UniversalSourceInputPanel';

interface AdminLiveChannelsPanelProps {
  lang: Language;
  getIdToken: () => Promise<string>;
  firestoreLiveChannels: LiveChannel[];
  excludedLiveChannelIds: string[];
  refreshLiveChannels: () => Promise<void>;
  liveEngineStatus: LiveTvEngineStatus | null;
  liveCountries: LiveCountrySummary[];
  liveEngineLoading: boolean;
  liveEngineBusy: boolean;
  callLiveEngineAction: (
    endpoint: string,
    body?: Record<string, unknown>
  ) => Promise<Record<string, unknown> | null>;
  onBanner: (banner: { type: 'ok' | 'err'; text: string } | null) => void;
  customProfilesJson?: string;
  selectedChannelFromGlobalSearch?: LiveChannel | null;
  onClearSelectedChannelFromGlobalSearch?: () => void;
}

const ALL_LIVE_CATEGORIES: Array<{ value: LiveChannelCategory; labelKey: string }> = [
  { value: 'qatar', labelKey: 'liveCatQatar' },
  { value: 'gulf', labelKey: 'liveCatGulf' },
  { value: 'arabic', labelKey: 'liveCatArabic' },
  { value: 'general', labelKey: 'liveCatGeneral' },
  { value: 'sports', labelKey: 'liveCatSports' },
  { value: 'news', labelKey: 'liveCatNews' },
  { value: 'movies', labelKey: 'liveCatMovies' },
  { value: 'series', labelKey: 'liveCatSeries' },
  { value: 'kids', labelKey: 'liveCatKids' },
  { value: 'anime', labelKey: 'liveCatAnime' },
  { value: 'documentary', labelKey: 'liveCatDocumentary' },
  { value: 'religious', labelKey: 'liveCatReligious' },
  { value: 'music', labelKey: 'liveCatMusic' },
  { value: 'entertainment', labelKey: 'liveCatEntertainment' },
  { value: 'educational', labelKey: 'liveCatEducational' },
  { value: 'business', labelKey: 'liveCatBusiness' },
  { value: 'international', labelKey: 'liveCatInternational' },
];

interface SmartAnalyzeResponse {
  ok: boolean;
  kind?: string;
  abrVariantCount?: number;
  probe?: {
    reachable?: boolean;
    statusCode?: number;
    contentType?: string;
    corsAllowed?: boolean;
    blocksFrame?: boolean;
    xFrameOptions?: string;
    cspFrameAncestors?: string;
    serverCheckStatus?: 'reachable' | 'http_403_waf' | 'blocked_xfo_csp' | 'unreachable';
    providerHost?: string;
    sandboxHintDetected?: boolean;
    requiresAdminApproval?: boolean;
    recommendedIframeMode?: IframeCompatibilityMode;
    error?: string;
  };
  recommendedChannel?: {
    nameAr: string;
    nameEn: string;
    altNames?: string[];
    network?: string;
    country?: string;
    countryFlag?: string;
    countryNameAr?: string;
    countryNameEn?: string;
    category: LiveChannelCategory;
    categories?: LiveChannelCategory[];
    streamType: LiveStreamType;
    streamUrl?: string;
    embedUrl?: string;
    iframeMode?: IframeCompatibilityMode;
    isSportsNetwork?: boolean;
    publishStatus?: 'published' | 'draft' | 'hidden';
    isActive?: boolean;
    status?: 'live' | 'offline' | 'checking' | 'error';
  };
  matchedExisting?: Array<{
    id: string;
    nameAr: string;
    nameEn: string;
    country?: string;
    category: LiveChannelCategory;
    serverCount: number;
  }>;
  parsedChannels?: Array<{
    index: number;
    name: string;
    tvgId?: string;
    logoUrl?: string;
    country?: string;
    countryFlag?: string;
    category: LiveChannelCategory;
    streamUrl: string;
    streamType: LiveStreamType;
    matchStatus: 'new' | 'exact_match';
    matchedChannelId?: string;
    matchedChannelName?: string;
  }>;
}

interface BulkPreviewItem {
  rowId: string;
  fileName: string;
  tvgId?: string;
  nameAr: string;
  nameEn: string;
  logoUrl?: string;
  country: string;
  countryFlag?: string;
  category: LiveChannelCategory;
  language?: string;
  streamUrl: string;
  streamType: LiveStreamType;
  quality?: string;
  matchStatus: 'new' | 'exact_match' | 'ambiguous_match' | 'duplicate';
  matchedChannelId?: string;
  matchedChannelName?: string;
  selected: boolean;
  testStatus?: 'idle' | 'testing' | 'ok' | 'error';
  testMsg?: string;
}

interface ImportHistoryEntry {
  id: string;
  importedAt: string;
  mode: string;
  fileNames: string[];
  addedCount: number;
  mergedCount: number;
  replacedCount: number;
  skippedCount: number;
  rolledBack: boolean;
}

interface HiddenDiagItem {
  id: string;
  name: string;
  reasons: string[];
  hasStream: boolean;
  publishStatus: string;
}

function channelToPreviewVideoSource(
  title: string,
  url: string,
  streamType: LiveStreamType,
  idPrefix = 'live_preview',
  iframeMode?: IframeCompatibilityMode
): VideoSource {
  const isEmbed = streamType === 'embed' || streamType === 'youtube';
  const mappedStreamType: VideoSource['streamType'] = streamType === 'playlist' ? 'hls' : streamType;
  return {
    id: `${idPrefix}_${Date.now()}`,
    contentId: idPrefix,
    contentType: 'movie',
    providerId: 'livetv_admin',
    providerName: title || 'Live Preview',
    sourceType: isEmbed ? 'embed' : 'direct',
    sourceUrl: url,
    streamType: mappedStreamType,
    playbackUrl: isEmbed ? '' : url,
    embedUrl: isEmbed ? url : '',
    iframeMode,
    allowEmbed: true,
    isVerified: true,
    verificationStatus: 'valid',
  };
}

export const AdminLiveChannelsPanel: React.FC<AdminLiveChannelsPanelProps> = ({
  lang,
  getIdToken,
  firestoreLiveChannels,
  excludedLiveChannelIds,
  refreshLiveChannels,
  liveEngineStatus,
  liveCountries,
  liveEngineLoading,
  liveEngineBusy,
  callLiveEngineAction,
  onBanner,
  customProfilesJson,
  selectedChannelFromGlobalSearch,
  onClearSelectedChannelFromGlobalSearch,
}) => {
  const [busy, setBusy] = useState(false);

  // Legacy M3U/EPG/Logs expandable bar
  const [liveEnginePanel, setLiveEnginePanel] = useState<'none' | 'm3u' | 'epg' | 'logs'>('none');
  const [liveM3uInput, setLiveM3uInput] = useState('');
  const [liveM3uCategory, setLiveM3uCategory] = useState<LiveChannelCategory>('arabic');
  const [liveEpgInput, setLiveEpgInput] = useState('');

  // Global Admin Channel Search + 16 Filters State (server-backed)
  const [adminChannels, setAdminChannels] = useState<LiveChannel[]>([]);
  const [adminTotalMatched, setAdminTotalMatched] = useState(0);
  const [adminNextCursor, setAdminNextCursor] = useState<number | null>(null);
  const [adminListLoading, setAdminListLoading] = useState(false);

  const [fltSearch, setFltSearch] = useState('');
  const [fltCategory, setFltCategory] = useState('all');
  const [fltCountry, setFltCountry] = useState('ALL');
  const [fltPublish, setFltPublish] = useState<'all' | 'published' | 'draft' | 'hidden'>('all');
  const [fltHealth, setFltHealth] = useState<'all' | 'healthy' | 'broken' | 'unverified'>('all');
  const [fltOrigin, setFltOrigin] = useState<'all' | 'manual' | 'uploaded' | 'auto'>('all');
  const [fltHasServers, setFltHasServers] = useState<'all' | 'yes' | 'no'>('all');
  const [fltAccess, setFltAccess] = useState<'all' | 'free' | 'subscription_required'>('all');
  const [fltStreamType, setFltStreamType] = useState<'all' | LiveStreamType>('all');
  const [fltMultiServer, setFltMultiServer] = useState(false);
  const [fltPlayableOnly, setFltPlayableOnly] = useState(false);
  const [fltSort, setFltSort] = useState<'sortOrder' | 'name' | 'number'>('sortOrder');

  // Single Channel Editor Form State
  const [liveEditId, setLiveEditId] = useState<string | null>(null);
  const [liveNameAr, setLiveNameAr] = useState('');
  const [liveNameEn, setLiveNameEn] = useState('');
  const [liveAltNamesInput, setLiveAltNamesInput] = useState('');
  const [liveNetwork, setLiveNetwork] = useState('');
  const [liveLogoUrl, setLiveLogoUrl] = useState('');
  const [liveBackdropUrl, setLiveBackdropUrl] = useState('');
  const [liveCountry, setLiveCountry] = useState('');
  const [liveCategory, setLiveCategory] = useState<LiveChannelCategory>('arabic');
  const [livePublishStatus, setLivePublishStatus] = useState<'published' | 'draft' | 'hidden'>('published');
  const [liveStreamType, setLiveStreamType] = useState<LiveStreamType>('hls');
  const [liveStreamUrl, setLiveStreamUrl] = useState('');
  const [liveYtChannelId, setLiveYtChannelId] = useState('');
  const [liveEpgId, setLiveEpgId] = useState('');
  const [liveOfficialWebsite, setLiveOfficialWebsite] = useState('');
  const [liveSortOrder, setLiveSortOrder] = useState(10);
  const [liveDesc, setLiveDesc] = useState('');
  const [liveIsFeatured, setLiveIsFeatured] = useState(false);
  const [liveIsActive, setLiveIsActive] = useState(true);
  const [liveIframeMode, setLiveIframeMode] = useState<IframeCompatibilityMode>('auto');
  const [liveSandboxNote, setLiveSandboxNote] = useState('');
  const [liveServersDraft, setLiveServersDraft] = useState<LiveChannelServer[]>([]);
  const [liveServersTouched, setLiveServersTouched] = useState(false);
  const [liveTesting, setLiveTesting] = useState(false);
  const [liveTestResult, setLiveTestResult] = useState<SourceTestResult | null>(null);
  const [editingServerIdx, setEditingServerIdx] = useState<number | null>(null);
  const [replaceServerUrlDraft, setReplaceServerUrlDraft] = useState('');
  const [serverTestMap, setServerTestMap] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const [inlinePreviewSrc, setInlinePreviewSrc] = useState<VideoSource | null>(null);
  const [inlinePreviewDiag, setInlinePreviewDiag] = useState<UniversalPlayerDiagnostics | null>(null);

  // Smart Add Channel Modal State
  const [smartModalOpen, setSmartModalOpen] = useState(false);
  const [smartInput, setSmartInput] = useState('');
  const [smartCategoryOverride, setSmartCategoryOverride] = useState<string>('');
  const [smartAnalyzing, setSmartAnalyzing] = useState(false);
  const [smartRes, setSmartRes] = useState<SmartAnalyzeResponse | null>(null);
  const [smartNameAr, setSmartNameAr] = useState('');
  const [smartNameEn, setSmartNameEn] = useState('');
  const [smartCountry, setSmartCountry] = useState('');
  const [smartCategory, setSmartCategory] = useState<LiveChannelCategory>('general');
  const [smartStreamType, setSmartStreamType] = useState<LiveStreamType>('hls');
  const [smartStreamUrl, setSmartStreamUrl] = useState('');
  const [smartIframeMode, setSmartIframeMode] = useState<IframeCompatibilityMode>('auto');
  const [smartLogoUrl, setSmartLogoUrl] = useState('');
  const [smartPreviewOpen, setSmartPreviewOpen] = useState(false);
  const [smartPreviewDiag, setSmartPreviewDiag] = useState<UniversalPlayerDiagnostics | null>(null);
  const [smartSaving, setSmartSaving] = useState(false);

  // Bulk Multi-File Importer Modal State
  const [bulkModalOpen, setBulkModalOpen] = useState(false);
  const [bulkDragOver, setBulkDragOver] = useState(false);
  const [bulkBaseUrl, setBulkBaseUrl] = useState('');
  const [bulkCategoryOverride, setBulkCategoryOverride] = useState<string>('');
  const [bulkMergeMode, setBulkMergeMode] = useState<
    'smart_merge' | 'add_new' | 'add_backup_servers' | 'replace_failed_servers'
  >('smart_merge');
  const [bulkPublishImmediately, setBulkPublishImmediately] = useState(true);
  const [bulkParsing, setBulkParsing] = useState(false);
  const [bulkParseNote, setBulkParseNote] = useState('');
  const [bulkFileNames, setBulkFileNames] = useState<string[]>([]);
  const [bulkItems, setBulkItems] = useState<BulkPreviewItem[]>([]);
  const [bulkFilterMatch, setBulkFilterMatch] = useState<'all' | 'new' | 'exact_match' | 'ambiguous_match' | 'duplicate'>('all');
  const [bulkTestingAll, setBulkTestingAll] = useState(false);
  const [bulkSaving, setBulkSaving] = useState(false);
  const bulkFileInputRef = useRef<HTMLInputElement>(null);

  // Import History & Rollback Modal State
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyItems, setHistoryItems] = useState<ImportHistoryEntry[]>([]);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);

  // Hidden Channel Diagnosis Modal State
  const [diagModalOpen, setDiagModalOpen] = useState(false);
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagTotal, setDiagTotal] = useState(0);
  const [diagHiddenItems, setDiagHiddenItems] = useState<HiddenDiagItem[]>([]);
  const [diagRepairing, setDiagRepairing] = useState(false);

  const loadChannelIntoEditor = useCallback((ch: LiveChannel) => {
    setLiveEditId(ch.id);
    setLiveNameAr(ch.nameAr || '');
    setLiveNameEn(ch.nameEn || '');
    setLiveAltNamesInput((ch.altNames || []).join(', '));
    setLiveNetwork(ch.network || '');
    setLiveLogoUrl(ch.logoUrl || '');
    setLiveBackdropUrl(ch.backdropUrl || '');
    setLiveCountry(ch.country || '');
    setLiveCategory(ch.category || 'arabic');
    setLivePublishStatus(
      ch.publishStatus || (ch.isActive === false ? 'hidden' : 'published')
    );
    setLiveStreamType(ch.streamType || 'hls');
    setLiveStreamUrl(ch.embedUrl || ch.streamUrl || '');
    setLiveYtChannelId(ch.youtubeChannelId || '');
    setLiveEpgId(ch.epgId || ch.tvgId || '');
    setLiveOfficialWebsite(ch.officialWebsite || '');
    setLiveSortOrder(ch.sortOrder ?? 10);
    setLiveDesc(ch.description || '');
    setLiveIsFeatured(Boolean(ch.isFeatured));
    setLiveIsActive(ch.isActive !== false);
    setLiveIframeMode(ch.iframeMode || 'auto');
    setLiveSandboxNote('');
    setInlinePreviewDiag(null);
    const primaryUrl = ch.embedUrl || ch.streamUrl || '';
    let mappedServers: LiveChannelServer[] =
      ch.servers && ch.servers.length > 0
        ? ch.servers.map((s, idx) => ({
            ...s,
            serverId: s.serverId || `srv_${idx + 1}`,
            enabled: s.enabled !== false,
            isDefault: Boolean(s.isDefault),
          }))
        : primaryUrl
          ? [
              {
                serverId: 'srv_1',
                name: 'Main Server',
                url: primaryUrl,
                streamType: ch.streamType || 'hls',
                quality: 'HD',
                status: ch.status || 'live',
                iframeMode: ch.iframeMode,
                enabled: true,
                isDefault: true,
              },
            ]
          : [];
    if (mappedServers.length > 0) {
      const explicitIdx = mappedServers.findIndex((s) => s.isDefault && s.enabled !== false);
      const urlIdx = primaryUrl ? mappedServers.findIndex((s) => s.url === primaryUrl && s.enabled !== false) : -1;
      const enabledIdx = mappedServers.findIndex((s) => s.enabled !== false);
      const defIdx = explicitIdx >= 0 ? explicitIdx : urlIdx >= 0 ? urlIdx : enabledIdx >= 0 ? enabledIdx : 0;
      mappedServers = mappedServers.map((s, i) => ({ ...s, isDefault: i === defIdx }));
    }
    setLiveServersDraft(mappedServers);
    setLiveServersTouched(false);
    setEditingServerIdx(null);
    setReplaceServerUrlDraft('');
    setLiveTestResult(null);
  }, []);

  const updateServersAndSyncPrimary = useCallback(
    (updater: (prev: LiveChannelServer[]) => LiveChannelServer[]) => {
      setLiveServersTouched(true);
      setLiveServersDraft((prev) => {
        const nextRaw = updater(prev);
        if (nextRaw.length === 0) {
          setLiveStreamUrl('');
          return [];
        }
        const defIdxRaw = nextRaw.findIndex((s) => s.isDefault && s.enabled !== false);
        const enabledIdx = nextRaw.findIndex((s) => s.enabled !== false);
        const defIdx = defIdxRaw >= 0 ? defIdxRaw : enabledIdx >= 0 ? enabledIdx : 0;
        const normalized = nextRaw.map((s, i) => ({ ...s, isDefault: i === defIdx }));
        const defSrv = normalized[defIdx];
        if (defSrv) {
          setLiveStreamUrl(defSrv.url || '');
          setLiveStreamType(defSrv.streamType || 'hls');
          if (defSrv.iframeMode) setLiveIframeMode(defSrv.iframeMode);
        }
        return normalized;
      });
    },
    []
  );

  useEffect(() => {
    if (selectedChannelFromGlobalSearch) {
      loadChannelIntoEditor(selectedChannelFromGlobalSearch);
      onClearSelectedChannelFromGlobalSearch?.();
    }
  }, [selectedChannelFromGlobalSearch, loadChannelIntoEditor, onClearSelectedChannelFromGlobalSearch]);

  const fetchAdminChannels = useCallback(
    async (cursor = 0, append = false) => {
      setAdminListLoading(true);
      try {
        const token = await getIdToken();
        const params = new URLSearchParams({
          includeHidden: '1',
          limit: '50',
          cursor: String(cursor),
          sort: fltSort,
        });
        if (fltSearch.trim()) params.set('search', fltSearch.trim());
        if (fltCategory !== 'all') params.set('category', fltCategory);
        if (fltCountry !== 'ALL') params.set('country', fltCountry);
        if (fltPublish !== 'all') params.set('publishStatus', fltPublish);
        if (fltHealth !== 'all') params.set('healthFilter', fltHealth);
        if (fltOrigin !== 'all') params.set('sourceOrigin', fltOrigin);
        if (fltHasServers !== 'all') params.set('hasServers', fltHasServers);
        if (fltAccess !== 'all') params.set('accessType', fltAccess);
        if (fltMultiServer) params.set('multiServer', 'true');
        if (fltPlayableOnly) params.set('playableOnly', 'true');

        const resp = await fetch(`/api/livetv/channels?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = (await resp.json()) as {
          channels?: LiveChannel[];
          totalMatched?: number;
          nextCursor?: number | null;
        };

        const serverRows = Array.isArray(data.channels) ? data.channels : [];
        let mergedRows = serverRows;

        if (!append && cursor === 0) {
          // Also include Firestore manual channels that aren't in the server slice yet when matching active filters
          const seenIds = new Set(serverRows.map((c) => c.id));
          const qNorm = fltSearch.trim().toLowerCase();
          const matchingManual = firestoreLiveChannels.filter((fc) => {
            if (seenIds.has(fc.id)) return false;
            if (fltCategory !== 'all' && fc.category !== fltCategory && !(fc.categories || []).includes(fltCategory as LiveChannelCategory)) return false;
            if (fltCountry !== 'ALL' && (fc.country || '').toUpperCase() !== fltCountry) return false;
            const pub = fc.publishStatus || (fc.isActive === false ? 'hidden' : 'published');
            if (fltPublish !== 'all' && pub !== fltPublish) return false;
            if (fltOrigin === 'auto') return false;
            if (qNorm) {
              const hay = `${fc.id} ${fc.nameAr} ${fc.nameEn} ${(fc.altNames || []).join(' ')} ${fc.country || ''} ${fc.category}`.toLowerCase();
              if (!hay.includes(qNorm)) return false;
            }
            return true;
          });
          if (matchingManual.length > 0) {
            mergedRows = [...matchingManual, ...serverRows];
          }
        }

        if (fltStreamType !== 'all') {
          mergedRows = mergedRows.filter((c) => c.streamType === fltStreamType);
        }

        setAdminChannels((prev) => (append ? [...prev, ...mergedRows] : mergedRows));
        setAdminTotalMatched(Number(data.totalMatched ?? mergedRows.length));
        setAdminNextCursor(data.nextCursor ?? null);
      } catch (err) {
        onBanner({
          type: 'err',
          text: err instanceof Error ? err.message : 'Failed loading admin channels list',
        });
      } finally {
        setAdminListLoading(false);
      }
    },
    [
      getIdToken,
      fltSearch,
      fltCategory,
      fltCountry,
      fltPublish,
      fltHealth,
      fltOrigin,
      fltHasServers,
      fltAccess,
      fltMultiServer,
      fltPlayableOnly,
      fltSort,
      fltStreamType,
      firestoreLiveChannels,
      onBanner,
    ]
  );

  useEffect(() => {
    const tmr = setTimeout(() => {
      void fetchAdminChannels(0, false);
    }, 220);
    return () => clearTimeout(tmr);
  }, [fetchAdminChannels]);

  const resetLiveForm = () => {
    setLiveEditId(null);
    setLiveNameAr('');
    setLiveNameEn('');
    setLiveAltNamesInput('');
    setLiveNetwork('');
    setLiveLogoUrl('');
    setLiveBackdropUrl('');
    setLiveCountry('');
    setLiveCategory('arabic');
    setLivePublishStatus('published');
    setLiveStreamType('hls');
    setLiveStreamUrl('');
    setLiveYtChannelId('');
    setLiveEpgId('');
    setLiveOfficialWebsite('');
    setLiveServersDraft([]);
    setLiveServersTouched(false);
    setLiveSortOrder(10);
    setLiveDesc('');
    setLiveIsFeatured(false);
    setLiveIsActive(true);
    setLiveIframeMode('auto');
    setLiveSandboxNote('');
    setLiveTestResult(null);
    setEditingServerIdx(null);
    setReplaceServerUrlDraft('');
    setInlinePreviewSrc(null);
    setInlinePreviewDiag(null);
  };

  const handleTestLiveChannel = async () => {
    if (!liveStreamUrl.trim() && !liveYtChannelId.trim()) return;
    setLiveTesting(true);
    setLiveTestResult(null);
    try {
      const res = await testLiveChannelOnServer(
        liveStreamUrl.trim(),
        liveStreamType,
        liveYtChannelId.trim()
      );
      setLiveTestResult(res);
    } catch (err) {
      setLiveTestResult({
        ok: false,
        isVerified: false,
        allowEmbed: false,
        verificationStatus: 'broken',
        detectedStreamType: 'external',
        normalizedUrl: liveStreamUrl.trim(),
        message: err instanceof Error ? err.message : 'Stream test failed',
      });
    } finally {
      setLiveTesting(false);
    }
  };

  const handleUploadSingleM3u8 = async (file: File) => {
    setBusy(true);
    try {
      const content = await file.text();
      const idToken = await getIdToken();
      const resp = await fetch('/api/livetv/upload-m3u8', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          fileName: file.name,
          content,
          categoryOverride: liveCategory,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        streamUrl?: string;
        streamType?: LiveStreamType;
        entries?: Array<{ name: string; streamUrl: string }>;
      };
      if (!resp.ok) throw new Error(data.error || 'Playlist upload failed');
      if (data.streamUrl) {
        setLiveStreamUrl(data.streamUrl);
        if (data.streamType) setLiveStreamType(data.streamType);
        if (!liveNameEn && data.entries?.[0]?.name) setLiveNameEn(data.entries[0].name);
        if (!liveNameAr && data.entries?.[0]?.name) setLiveNameAr(data.entries[0].name);
      }
      onBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم رفع وتحليل ${file.name} بنجاح.`
            : `Uploaded and parsed ${file.name} successfully.`,
      });
    } catch (err) {
      onBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Upload failed',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleSaveLiveChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveNameAr.trim() && !liveNameEn.trim()) return;
    setBusy(true);
    onBanner(null);
    try {
      const token = await getIdToken();
      const primaryInputUrl = liveStreamUrl.trim();
      const normalizedServers: LiveChannelServer[] = [];
      const seenUrls = new Set<string>();

      for (let i = 0; i < liveServersDraft.length; i++) {
        const s = liveServersDraft[i];
        const u = s.url.trim();
        if (!u || seenUrls.has(u)) continue;
        seenUrls.add(u);
        normalizedServers.push({
          ...s,
          serverId: s.serverId || `srv_${i + 1}`,
          name: s.name.trim() || `Server ${i + 1}`,
          url: u,
          streamType: s.streamType || 'hls',
          quality: s.quality || 'HD',
          status: s.status || 'live',
          priority: i + 1,
          enabled: s.enabled !== false,
          pinned: Boolean(s.pinned),
          isDefault: Boolean(s.isDefault),
        });
      }

      if (!liveServersTouched && primaryInputUrl && !seenUrls.has(primaryInputUrl)) {
        normalizedServers.unshift({
          serverId: 'srv_primary',
          name: 'Main Server',
          url: primaryInputUrl,
          streamType: liveStreamType,
          quality: 'HD',
          status:
            liveTestResult && !liveTestResult.ok && liveTestResult.serverCheckStatus !== 'http_403_waf'
              ? 'error'
              : 'live',
          iframeMode: liveIframeMode !== 'auto' ? liveIframeMode : undefined,
          priority: 1,
          enabled: true,
          isDefault: normalizedServers.length === 0,
        });
      }

      // Ensure exactly one default enabled server if any exist
      const defaultSrv =
        normalizedServers.find((s) => s.isDefault && s.enabled !== false) ||
        normalizedServers.find((s) => s.enabled !== false) ||
        normalizedServers[0];
      if (defaultSrv) {
        normalizedServers.forEach((s) => {
          s.isDefault = s === defaultSrv;
        });
      }

      const effectivePrimaryUrl = defaultSrv?.url || (liveServersTouched ? '' : primaryInputUrl);
      const effectiveStreamType = defaultSrv?.streamType || liveStreamType;
      const effectiveIframeMode: IframeCompatibilityMode | undefined =
        defaultSrv?.iframeMode || (liveIframeMode !== 'auto' ? liveIframeMode : undefined);
      const altNames = liveAltNamesInput
        .split(/[,،\n]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .slice(0, 15);

      await saveLiveChannelRecord(
        {
          id: liveEditId || undefined,
          nameAr: liveNameAr.trim() || liveNameEn.trim(),
          nameEn: liveNameEn.trim() || liveNameAr.trim(),
          altNames,
          network: liveNetwork.trim() || undefined,
          logoUrl: liveLogoUrl.trim(),
          backdropUrl: liveBackdropUrl.trim(),
          country: liveCountry.trim().toUpperCase(),
          category: liveCategory,
          streamType: effectiveStreamType,
          streamUrl:
            effectiveStreamType === 'embed' || effectiveStreamType === 'youtube'
              ? undefined
              : effectivePrimaryUrl,
          embedUrl:
            effectiveStreamType === 'embed' || effectiveStreamType === 'youtube'
              ? effectivePrimaryUrl
              : undefined,
          youtubeChannelId: liveYtChannelId.trim(),
          epgId: liveEpgId.trim(),
          officialWebsite: liveOfficialWebsite.trim(),
          iframeMode: effectiveIframeMode,
          servers: normalizedServers,
          status:
            liveTestResult && !liveTestResult.ok && liveTestResult.serverCheckStatus !== 'http_403_waf'
              ? 'error'
              : 'live',
          publishStatus: livePublishStatus,
          sortOrder: liveSortOrder,
          description: liveDesc.trim(),
          isFeatured: liveIsFeatured,
          isActive: livePublishStatus === 'published' && liveIsActive,
          isManual: true,
          manualLock: true,
        },
        { adminToken: token }
      );

      await Promise.all([refreshLiveChannels(), fetchAdminChannels(0, false)]);
      onBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? 'تم حفظ القناة وسيرفراتها ومزامنتها فوراً عبر قاعدة البيانات والخادم.'
            : 'Live channel and its servers saved and synced across DB and server.',
      });
      resetLiveForm();
    } catch (err) {
      onBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Save live channel failed',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePublish = async (ch: LiveChannel, nextPub: 'published' | 'hidden') => {
    try {
      const token = await getIdToken();
      await saveLiveChannelRecord(
        {
          ...ch,
          publishStatus: nextPub,
          isActive: nextPub === 'published',
        },
        { adminToken: token }
      );
      await Promise.all([refreshLiveChannels(), fetchAdminChannels(0, false)]);
      onBanner({
        type: 'ok',
        text:
          nextPub === 'published'
            ? lang === 'ar'
              ? `تم نشر القناة "${ch.nameAr || ch.nameEn}".`
              : `Published "${ch.nameEn}".`
            : lang === 'ar'
              ? `تم إخفاء القناة "${ch.nameAr || ch.nameEn}".`
              : `Hidden "${ch.nameEn}".`,
      });
    } catch (err) {
      onBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Status toggle failed',
      });
    }
  };

  const handleDeleteOrExcludeChannel = async (ch: LiveChannel) => {
    try {
      const token = await getIdToken();
      if (ch.isManual) {
        await deleteLiveChannelRecord(ch.id, { adminToken: token });
      } else {
        await callLiveEngineAction('/api/livetv/exclude', {
          id: ch.id,
          canonicalId: ch.canonicalId,
        });
      }
      await Promise.all([refreshLiveChannels(), fetchAdminChannels(0, false)]);
      onBanner({
        type: 'ok',
        text: lang === 'ar' ? 'تم حذف / استبعاد القناة وتحديث القائمة.' : 'Channel removed.',
      });
    } catch (err) {
      onBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Delete failed',
      });
    }
  };

  // Multi-server manipulation handlers
  const handleAddServersFromPanel = async (rows: ImportedSourceRow[]) => {
    updateServersAndSyncPrimary((prev) => {
      const existingUrls = new Set(prev.map((s) => s.url.trim()));
      const next = [...prev];
      for (const r of rows) {
        const u = (r.normalizedUrl || r.url).trim();
        if (!u || existingUrls.has(u)) continue;
        existingUrls.add(u);
        next.push({
          serverId: `srv_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: r.label || `Backup ${next.length + 1}`,
          url: u,
          streamType: r.streamType || 'hls',
          quality: r.quality || 'HD',
          language: r.language || 'ar',
          iframeMode: r.iframeMode,
          status: r.testStatus === 'error' ? 'error' : 'live',
          sourceOrigin: 'imported_panel',
          priority: next.length + 1,
          enabled: true,
          isDefault: next.length === 0,
        });
      }
      return next;
    });
  };

  const handleTestSingleServerRow = async (srv: LiveChannelServer, idx: number) => {
    const key = srv.serverId || String(idx);
    try {
      const res = await testLiveChannelOnServer(srv.url.trim(), srv.streamType);
      setServerTestMap((prev) => ({
        ...prev,
        [key]: { ok: res.ok, msg: res.message || (res.ok ? 'OK' : 'Failed') },
      }));
      setLiveServersDraft((prev) =>
        prev.map((x, i) =>
          i === idx ? { ...x, status: res.ok ? 'live' : 'error', lastError: res.ok ? undefined : res.message } : x
        )
      );
    } catch (err) {
      setServerTestMap((prev) => ({
        ...prev,
        [key]: { ok: false, msg: err instanceof Error ? err.message : 'Error' },
      }));
    }
  };

  // Smart Add Modal Handlers
  const handleSmartAnalyze = async () => {
    if (!smartInput.trim()) return;
    setSmartAnalyzing(true);
    setSmartRes(null);
    setSmartPreviewOpen(false);
    setSmartPreviewDiag(null);
    try {
      const token = await getIdToken();
      const resp = await fetch('/api/livetv/smart-analyze', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          input: smartInput.trim(),
          categoryOverride: smartCategoryOverride || undefined,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as SmartAnalyzeResponse & { error?: string };
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      setSmartRes(data);
      if (data.recommendedChannel) {
        const rec = data.recommendedChannel;
        setSmartNameAr(rec.nameAr || rec.nameEn || '');
        setSmartNameEn(rec.nameEn || rec.nameAr || '');
        setSmartCountry(rec.country && rec.country !== 'INT' ? rec.country : '');
        setSmartCategory(rec.category || 'general');
        setSmartStreamType(rec.streamType || 'hls');
        setSmartStreamUrl(rec.embedUrl || rec.streamUrl || smartInput.trim());
        setSmartIframeMode(rec.iframeMode || data.probe?.recommendedIframeMode || 'auto');
      }
    } catch (err) {
      onBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Smart analyze failed',
      });
    } finally {
      setSmartAnalyzing(false);
    }
  };

  const handleSaveSmartChannel = async (attachToChannelId?: string) => {
    const cleanUrl = smartStreamUrl.trim();
    if (!cleanUrl) return;
    setSmartSaving(true);
    try {
      const token = await getIdToken();
      if (attachToChannelId) {
        const existing = adminChannels.find((c) => c.id === attachToChannelId) || firestoreLiveChannels.find((c) => c.id === attachToChannelId);
        const existingSrvs = existing?.servers || [];
        await saveLiveChannelRecord(
          {
            ...(existing || {}),
            id: attachToChannelId,
            nameAr: existing?.nameAr || smartNameAr || smartNameEn,
            nameEn: existing?.nameEn || smartNameEn || smartNameAr,
            category: existing?.category || smartCategory,
            streamType: existing?.streamType || smartStreamType,
            streamUrl: existing?.streamUrl || cleanUrl,
            publishStatus: 'published',
            isActive: true,
            servers: [
              ...existingSrvs,
              {
                serverId: `srv_${Date.now()}`,
                name: `Backup (${smartStreamType.toUpperCase()})`,
                url: cleanUrl,
                streamType: smartStreamType,
                iframeMode: smartIframeMode !== 'auto' ? smartIframeMode : undefined,
                quality: 'HD',
                status: 'live',
                enabled: true,
              },
            ],
          },
          { adminToken: token }
        );
      } else {
        await saveLiveChannelRecord(
          {
            nameAr: smartNameAr.trim() || smartNameEn.trim() || 'قناة جديدة',
            nameEn: smartNameEn.trim() || smartNameAr.trim() || 'New Channel',
            altNames: smartRes?.recommendedChannel?.altNames,
            network: smartRes?.recommendedChannel?.network,
            logoUrl: smartLogoUrl.trim(),
            country: smartCountry.trim().toUpperCase(),
            countryFlag: smartRes?.recommendedChannel?.countryFlag,
            countryNameAr: smartRes?.recommendedChannel?.countryNameAr,
            countryNameEn: smartRes?.recommendedChannel?.countryNameEn,
            category: smartCategory,
            streamType: smartStreamType,
            streamUrl: smartStreamType === 'embed' || smartStreamType === 'youtube' ? undefined : cleanUrl,
            embedUrl: smartStreamType === 'embed' || smartStreamType === 'youtube' ? cleanUrl : undefined,
            iframeMode: smartIframeMode !== 'auto' ? smartIframeMode : undefined,
            servers: [
              {
                serverId: 'srv_main',
                name: 'Main Server',
                url: cleanUrl,
                streamType: smartStreamType,
                iframeMode: smartIframeMode !== 'auto' ? smartIframeMode : undefined,
                quality: 'Auto',
                status: 'live',
                enabled: true,
                isDefault: true,
              },
            ],
            status: 'live',
            publishStatus: 'published',
            isFeatured: false,
            isActive: true,
            isManual: true,
            manualLock: true,
            sortOrder: 5,
          },
          { adminToken: token }
        );
      }
      await Promise.all([refreshLiveChannels(), fetchAdminChannels(0, false)]);
      setSmartModalOpen(false);
      setSmartInput('');
      setSmartRes(null);
      onBanner({
        type: 'ok',
        text: attachToChannelId
          ? lang === 'ar'
            ? 'تمت إضافة الرابط كسيرفر احتياطي للقناة ونشرها.'
            : 'Added stream as backup server.'
          : lang === 'ar'
            ? 'تمت إضافة القناة ونشرها مباشرة.'
            : 'Smart channel saved and published.',
      });
    } catch (err) {
      onBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Save smart channel failed',
      });
    } finally {
      setSmartSaving(false);
    }
  };

  // Bulk Multi-File Importer Modal Handlers
  const handleBulkFilesSelected = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).slice(0, 20);
    if (files.length === 0) return;
    setBulkParsing(true);
    setBulkParseNote(
      lang === 'ar' ? `جاري تحليل ${files.length} ملف...` : `Parsing ${files.length} file(s)...`
    );
    try {
      const payloads = await Promise.all(
        files.map(async (f) => ({ name: f.name, content: await f.text() }))
      );
      setBulkFileNames(files.map((f) => f.name));

      // Step 1: Parse cleanly in Web Worker for immediate responsiveness
      const workerSummaries = await parseSourceFilesWithWorker(payloads, {
        baseUrl: bulkBaseUrl.trim() || undefined,
      });

      // Step 2: Cross-match against live channels index on server
      const token = await getIdToken();
      const resp = await fetch('/api/livetv/parse-files', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          files: payloads.map((p) => ({
            fileName: p.name,
            content: p.content,
            baseUrl: bulkBaseUrl.trim() || undefined,
          })),
          categoryOverride: bulkCategoryOverride || undefined,
        }),
      });
      const srvData = (await resp.json().catch(() => ({}))) as {
        items?: BulkPreviewItem[];
      };

      const rows: BulkPreviewItem[] =
        Array.isArray(srvData.items) && srvData.items.length > 0
          ? srvData.items.map((it) => ({
              ...it,
              selected: it.matchStatus !== 'duplicate',
              testStatus: 'idle',
            }))
          : workerSummaries.flatMap((s) =>
              s.channels.map((c, idx) => ({
                rowId: `wrk_${idx}_${Math.random().toString(36).slice(2, 6)}`,
                fileName: s.fileName,
                tvgId: c.tvgId,
                nameAr: c.nameAr,
                nameEn: c.nameEn,
                logoUrl: c.logoUrl,
                country: c.country || '',
                countryFlag: c.countryFlag,
                category: (bulkCategoryOverride || c.category || 'general') as LiveChannelCategory,
                language: c.language,
                streamUrl: c.streamUrl,
                streamType: c.streamType,
                quality: c.quality || 'Auto',
                matchStatus: 'new' as const,
                selected: true,
                testStatus: 'idle' as const,
              }))
            );

      setBulkItems(rows);
      const warnCount = workerSummaries.reduce((acc, s) => acc + s.warnings.length, 0);
      setBulkParseNote(
        lang === 'ar'
          ? `تم تحليل ${files.length} ملف → استخراج ${rows.length} قناة${warnCount ? ` (${warnCount} تنبيه)` : ''}.`
          : `Parsed ${files.length} file(s) → ${rows.length} channels.`
      );
    } catch (err) {
      onBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Bulk file parse failed',
      });
    } finally {
      setBulkParsing(false);
    }
  };

  const handleBulkSequentialHealthTest = async () => {
    const selected = bulkItems.filter((i) => i.selected).slice(0, 30);
    if (selected.length === 0) return;
    setBulkTestingAll(true);
    for (const row of selected) {
      setBulkItems((prev) =>
        prev.map((x) => (x.rowId === row.rowId ? { ...x, testStatus: 'testing' } : x))
      );
      try {
        const res = await testLiveChannelOnServer(row.streamUrl, row.streamType);
        setBulkItems((prev) =>
          prev.map((x) =>
            x.rowId === row.rowId
              ? { ...x, testStatus: res.ok ? 'ok' : 'error', testMsg: res.message }
              : x
          )
        );
      } catch {
        setBulkItems((prev) =>
          prev.map((x) =>
            x.rowId === row.rowId ? { ...x, testStatus: 'error', testMsg: 'Timeout' } : x
          )
        );
      }
    }
    setBulkTestingAll(false);
  };

  const handleCommitBulkImport = async () => {
    const selected = bulkItems.filter((i) => i.selected);
    if (selected.length === 0) return;
    setBulkSaving(true);
    try {
      const token = await getIdToken();
      const resp = await fetch('/api/livetv/bulk-import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          mode: bulkMergeMode,
          fileNames: bulkFileNames,
          publishImmediately: bulkPublishImmediately,
          items: selected.map((it) => ({
            tvgId: it.tvgId,
            nameAr: it.nameAr,
            nameEn: it.nameEn,
            logoUrl: it.logoUrl,
            country: it.country,
            category: it.category,
            language: it.language,
            streamUrl: it.streamUrl,
            streamType: it.streamType,
            quality: it.quality,
            matchedChannelId: it.matchedChannelId,
            sourceRegistry: it.fileName,
          })),
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        addedCount?: number;
        mergedCount?: number;
        replacedCount?: number;
        skippedCount?: number;
      };
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      await Promise.all([refreshLiveChannels(), fetchAdminChannels(0, false)]);
      setBulkModalOpen(false);
      setBulkItems([]);
      onBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `اكتمل الاستيراد الجماعي: +${data.addedCount || 0} جديدة · ${data.mergedCount || 0} دمج احتياطي · ${data.replacedCount || 0} استبدال · ${data.skippedCount || 0} متخطى.`
            : `Bulk import done: +${data.addedCount || 0} added, ${data.mergedCount || 0} merged, ${data.replacedCount || 0} replaced, ${data.skippedCount || 0} skipped.`,
      });
    } catch (err) {
      onBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Bulk import failed',
      });
    } finally {
      setBulkSaving(false);
    }
  };

  // History & Rollback Modal Handlers
  const openImportHistoryModal = async () => {
    setHistoryModalOpen(true);
    setHistoryLoading(true);
    try {
      const token = await getIdToken();
      const resp = await fetch('/api/livetv/imports', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.ok) {
        const data = (await resp.json()) as { imports?: ImportHistoryEntry[] };
        setHistoryItems(data.imports || []);
      }
    } finally {
      setHistoryLoading(false);
    }
  };

  const handleRollbackImport = async (importId: string) => {
    setRollingBackId(importId);
    try {
      const token = await getIdToken();
      const resp = await fetch(`/api/livetv/imports/${encodeURIComponent(importId)}/rollback`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      await Promise.all([refreshLiveChannels(), fetchAdminChannels(0, false), openImportHistoryModal()]);
      onBanner({
        type: 'ok',
        text: lang === 'ar' ? 'تم التراجع عن الدفعة واستعادة الحالة السابقة.' : 'Import batch rolled back cleanly.',
      });
    } catch (err) {
      onBanner({
        type: 'err',
        text: err instanceof Error ? err.message : 'Rollback failed',
      });
    } finally {
      setRollingBackId(null);
    }
  };

  // Hidden Channel Diagnosis & Repair
  const openHiddenDiagnosisModal = async () => {
    setDiagModalOpen(true);
    setDiagLoading(true);
    try {
      const token = await getIdToken();
      const resp = await fetch('/api/livetv/diagnose-hidden', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          totalChannels?: number;
          items?: HiddenDiagItem[];
        };
        setDiagTotal(data.totalChannels || 0);
        setDiagHiddenItems(data.items || []);
      }
    } finally {
      setDiagLoading(false);
    }
  };

  const handleRepairHiddenChannels = async () => {
    setDiagRepairing(true);
    try {
      const token = await getIdToken();
      const resp = await fetch('/api/livetv/repair-hidden', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = (await resp.json().catch(() => ({}))) as { repaired?: number };
      await Promise.all([refreshLiveChannels(), fetchAdminChannels(0, false), openHiddenDiagnosisModal()]);
      onBanner({
        type: 'ok',
        text:
          lang === 'ar'
            ? `تم إصلاح وإعادة نشر ${data.repaired || 0} قناة صالحة.`
            : `Repaired and published ${data.repaired || 0} playable hidden channels.`,
      });
    } finally {
      setDiagRepairing(false);
    }
  };

  const filteredBulkItems = useMemo(() => {
    if (bulkFilterMatch === 'all') return bulkItems;
    return bulkItems.filter((it) => it.matchStatus === bulkFilterMatch);
  }, [bulkItems, bulkFilterMatch]);

  return (
    <div className="space-y-6">
      {/* Discovery, Health & V7.7 Control Header */}
      <div className="bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#E50914]" />
              <span>
                {lang === 'ar'
                  ? 'إدارة القنوات المباشرة الذكية، الاستيراد الشامل، ودليل XMLTV'
                  : 'Smart Live TV Hub, Multi-File Importer & XMLTV EPG'}
              </span>
            </h2>
            <p className="text-[11px] text-neutral-400 mt-0.5">
              {lang === 'ar'
                ? 'بحث خادمي شامل في كل القنوات، إضافة ذكية بالتحليل الفوري، استيراد متعدد الصيغ، وإدارة متكاملة للسيرفرات.'
                : 'Global server-side channel search, smart URL analyzer, multi-file importer (.m3u/.m3u8/.json/.csv/.xml/.html) & multi-server editor.'}
            </p>
          </div>

          {/* Primary V7.7 Action Bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSmartModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'إضافة قناة ذكية' : 'Smart Add Channel'}</span>
            </button>

            <button
              type="button"
              onClick={() => setBulkModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#D4AF37]/20 hover:bg-[#D4AF37]/30 border border-[#D4AF37]/40 text-[#D4AF37] text-xs font-bold"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'رفع ملفات القنوات' : 'Upload Channel Files'}</span>
            </button>

            <button
              type="button"
              onClick={() => void openImportHistoryModal()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold"
            >
              <History className="w-3.5 h-3.5 text-sky-400" />
              <span>{lang === 'ar' ? 'سجل الاستيراد والتراجع' : 'Import History'}</span>
            </button>

            <button
              type="button"
              onClick={() => void openHiddenDiagnosisModal()}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold"
            >
              <Wrench className="w-3.5 h-3.5 text-amber-400" />
              <span>{lang === 'ar' ? 'تشخيص القنوات المخفية' : 'Diagnose Hidden'}</span>
            </button>
          </div>
        </div>

        {/* Engine Action Buttons Row */}
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/10">
          <button
            type="button"
            disabled={liveEngineBusy || liveEngineLoading}
            onClick={async () => {
              const res = await callLiveEngineAction('/api/livetv/discover');
              if (res) {
                await fetchAdminChannels(0, false);
                onBanner({
                  type: 'ok',
                  text:
                    lang === 'ar'
                      ? `اكتمل الاكتشاف: ${Number(res.imported || 0)} جديد / ${Number(res.updated || 0)} محدّث.`
                      : `Discovery complete: ${Number(res.imported || 0)} new / ${Number(res.updated || 0)} updated.`,
                });
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-50"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#E50914]" />
            <span>{lang === 'ar' ? 'اكتشاف القنوات' : 'Discover'}</span>
          </button>

          <button
            type="button"
            disabled={liveEngineBusy}
            onClick={async () => {
              const res = await callLiveEngineAction('/api/livetv/check-health');
              if (res) {
                await fetchAdminChannels(0, false);
                onBanner({
                  type: 'ok',
                  text:
                    lang === 'ar'
                      ? `تم فحص ${Number(res.checked || 0)} قناة (${Number(res.healthy || 0)} تعمل).`
                      : `Checked ${Number(res.checked || 0)} streams (${Number(res.healthy || 0)} healthy).`,
                });
              }
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-50"
          >
            <Activity className="w-3.5 h-3.5 text-emerald-400" />
            <span>{lang === 'ar' ? 'فحص الصحة' : 'Check Health'}</span>
          </button>

          <button
            type="button"
            disabled={liveEngineBusy}
            onClick={async () => {
              const res = await callLiveEngineAction('/api/livetv/discover-countries');
              if (res) await fetchAdminChannels(0, false);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-50"
          >
            <Globe className="w-3.5 h-3.5 text-sky-400" />
            <span>{lang === 'ar' ? 'كل الدول' : 'Countries'}</span>
          </button>

          <button
            type="button"
            disabled={liveEngineBusy}
            onClick={async () => {
              const res = await callLiveEngineAction('/api/livetv/discover-sports');
              if (res) await fetchAdminChannels(0, false);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-50"
          >
            <Tv className="w-3.5 h-3.5 text-[#D4AF37]" />
            <span>{lang === 'ar' ? 'الرياضة' : 'Sports'}</span>
          </button>

          <button
            type="button"
            disabled={liveEngineBusy}
            onClick={async () => {
              const res = await callLiveEngineAction('/api/livetv/retry-failed');
              if (res) await fetchAdminChannels(0, false);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 text-amber-400 ${liveEngineBusy ? 'animate-spin' : ''}`} />
            <span>{lang === 'ar' ? 'إعادة فحص المتوقفة' : 'Retry Failed'}</span>
          </button>

          <button
            type="button"
            disabled={liveEngineBusy}
            onClick={async () => {
              const res = await callLiveEngineAction('/api/livetv/full-sync');
              if (res) await fetchAdminChannels(0, false);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600/80 hover:bg-emerald-600 text-white text-xs font-bold disabled:opacity-50"
          >
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>{lang === 'ar' ? 'مزامنة شاملة' : 'Full Sync'}</span>
          </button>

          <button
            type="button"
            disabled={liveEngineBusy}
            onClick={() =>
              void callLiveEngineAction(liveEngineStatus?.paused ? '/api/livetv/resume' : '/api/livetv/pause')
            }
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-neutral-200 text-xs font-semibold"
          >
            {liveEngineStatus?.paused ? <Play className="w-3.5 h-3.5 text-emerald-400" /> : <Pause className="w-3.5 h-3.5 text-amber-400" />}
            <span>{liveEngineStatus?.paused ? t(lang, 'resumeImport') : t(lang, 'pauseImport')}</span>
          </button>
        </div>

        {/* Summary Counters */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
            <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'إجمالي قنوات الخادم' : 'Server Channels'}</p>
            <p className="text-lg font-extrabold text-white tabular-nums">
              {liveEngineStatus?.totalChannels ?? adminTotalMatched}
            </p>
          </div>
          <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
            <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'قنوات شغالة' : 'Healthy Streams'}</p>
            <p className="text-lg font-extrabold text-emerald-400 tabular-nums">
              {liveEngineStatus?.healthyCount ?? 0}
            </p>
          </div>
          <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
            <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'نتائج البحث الحالية' : 'Matched Filter'}</p>
            <p className="text-lg font-extrabold text-sky-400 tabular-nums">{adminTotalMatched}</p>
          </div>
          <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
            <p className="text-[11px] text-neutral-400">{lang === 'ar' ? 'الدول / المستبعدة' : 'Countries / Excluded'}</p>
            <p className="text-lg font-extrabold text-neutral-300 tabular-nums">
              {liveCountries.length || liveEngineStatus?.countriesCount || 0} / {liveEngineStatus?.excludedCount ?? excludedLiveChannelIds.length}
            </p>
          </div>
        </div>

        {/* Quick Legacy M3U / EPG / Logs & Export Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            onClick={() => setLiveEnginePanel((p) => (p === 'm3u' ? 'none' : 'm3u'))}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
              liveEnginePanel === 'm3u'
                ? 'bg-[#E50914] border-[#E50914] text-white'
                : 'bg-[#080808] border-white/10 text-neutral-200 hover:bg-white/10'
            }`}
          >
            {lang === 'ar' ? 'رابط M3U سريع' : 'Quick M3U URL'}
          </button>
          <button
            type="button"
            onClick={() => setLiveEnginePanel((p) => (p === 'epg' ? 'none' : 'epg'))}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
              liveEnginePanel === 'epg'
                ? 'bg-[#E50914] border-[#E50914] text-white'
                : 'bg-[#080808] border-white/10 text-neutral-200 hover:bg-white/10'
            }`}
          >
            {lang === 'ar' ? 'استيراد دليل XMLTV EPG' : 'Import XMLTV EPG'}
          </button>
          <button
            type="button"
            onClick={() => setLiveEnginePanel((p) => (p === 'logs' ? 'none' : 'logs'))}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
              liveEnginePanel === 'logs'
                ? 'bg-[#E50914] border-[#E50914] text-white'
                : 'bg-[#080808] border-white/10 text-neutral-200 hover:bg-white/10'
            }`}
          >
            {lang === 'ar' ? 'سجل المزامنة' : 'Sync Logs'}
          </button>
          <a
            href="/api/livetv/export.m3u"
            download="cinemax-livetv.m3u"
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#080808] border border-white/10 text-xs text-neutral-200 hover:bg-white/10"
          >
            <Download className="w-3.5 h-3.5" />
            <span>M3U</span>
          </a>
          <a
            href="/api/livetv/export.json"
            download="cinemax-livetv.json"
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#080808] border border-white/10 text-xs text-neutral-200 hover:bg-white/10"
          >
            <Download className="w-3.5 h-3.5" />
            <span>JSON</span>
          </a>
        </div>

        {liveEnginePanel === 'm3u' && (
          <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={liveM3uCategory}
                onChange={(e) => setLiveM3uCategory(e.target.value as LiveChannelCategory)}
                className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
              >
                {ALL_LIVE_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {t(lang, c.labelKey as Parameters<typeof t>[1])}
                  </option>
                ))}
              </select>
              <input
                type="text"
                dir="ltr"
                value={liveM3uInput}
                onChange={(e) => setLiveM3uInput(e.target.value)}
                placeholder="https://example.com/playlist.m3u"
                className="flex-1 min-w-[220px] bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
              />
              <button
                type="button"
                disabled={liveEngineBusy || !liveM3uInput.trim()}
                onClick={async () => {
                  const trimmed = liveM3uInput.trim();
                  const payload = /^https?:\/\//i.test(trimmed)
                    ? { url: trimmed, categoryOverride: liveM3uCategory }
                    : { m3uText: trimmed, categoryOverride: liveM3uCategory };
                  const res = await callLiveEngineAction('/api/livetv/import-m3u', payload);
                  if (res) {
                    setLiveM3uInput('');
                    await fetchAdminChannels(0, false);
                  }
                }}
                className="px-4 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold disabled:opacity-40"
              >
                {lang === 'ar' ? 'استيراد سريع' : 'Quick Import'}
              </button>
            </div>
          </div>
        )}

        {liveEnginePanel === 'epg' && (
          <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
            <textarea
              rows={3}
              dir="ltr"
              value={liveEpgInput}
              onChange={(e) => setLiveEpgInput(e.target.value)}
              placeholder="https://example.com/guide.xml (.xml or .xml.gz) OR paste <tv>...</tv> XMLTV content"
              className="w-full bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
            />
            <button
              type="button"
              disabled={liveEngineBusy || !liveEpgInput.trim()}
              onClick={async () => {
                const trimmed = liveEpgInput.trim();
                const payload = /^https?:\/\//i.test(trimmed) ? { url: trimmed } : { xmlText: trimmed };
                const res = await callLiveEngineAction('/api/livetv/import-epg', payload);
                if (res) {
                  setLiveEpgInput('');
                  onBanner({
                    type: 'ok',
                    text:
                      lang === 'ar'
                        ? `تم استيراد ${Number(res.programsStored || res.programs || 0)} برنامج EPG.`
                        : `Imported ${Number(res.programsStored || res.programs || 0)} EPG programs.`,
                  });
                }
              }}
              className="px-4 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold disabled:opacity-40"
            >
              {lang === 'ar' ? 'تحليل واستيراد EPG' : 'Import XMLTV EPG'}
            </button>
          </div>
        )}

        {liveEnginePanel === 'logs' && (
          <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-2 max-h-48 overflow-y-auto">
            {(liveEngineStatus?.syncLogs || []).length === 0 ? (
              <p className="text-xs text-neutral-500">No sync logs yet.</p>
            ) : (
              liveEngineStatus?.syncLogs.map((log) => (
                <div key={log.id} className="text-[11px] flex items-center justify-between gap-2 border-b border-white/5 pb-1.5">
                  <span className="text-neutral-200">{log.message}</span>
                  <span className="text-neutral-500 font-mono shrink-0">
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* Editor + Global Channel Browser Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
        {/* LEFT COLUMN: Single Channel Editor & Multi-Server Manager */}
        <form
          onSubmit={handleSaveLiveChannel}
          className="xl:col-span-5 bg-[#121212] border border-white/10 rounded-2xl p-5 space-y-4 h-fit"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#E50914]" />
              <span>
                {liveEditId
                  ? lang === 'ar'
                    ? 'تعديل القناة وسيرفراتها'
                    : 'Edit Channel & Servers'
                  : lang === 'ar'
                    ? 'إضافة / تعديل قناة مباشرة'
                    : 'Add / Edit Live Channel'}
              </span>
            </h2>
            {liveEditId && (
              <button
                type="button"
                onClick={resetLiveForm}
                className="text-xs text-neutral-400 hover:text-white"
              >
                {lang === 'ar' ? 'إلغاء التعديل' : 'New Channel'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <input
              type="text"
              required
              value={liveNameAr}
              onChange={(e) => setLiveNameAr(e.target.value)}
              placeholder="اسم القناة (عربي)"
              className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
            />
            <input
              type="text"
              required
              value={liveNameEn}
              onChange={(e) => setLiveNameEn(e.target.value)}
              placeholder="Channel Name (EN)"
              className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <input
              type="text"
              value={liveAltNamesInput}
              onChange={(e) => setLiveAltNamesInput(e.target.value)}
              placeholder={lang === 'ar' ? 'أسماء بديلة (مفصولة بفاصلة)' : 'Alt Names (comma separated)'}
              className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
            />
            <input
              type="text"
              value={liveNetwork}
              onChange={(e) => setLiveNetwork(e.target.value)}
              placeholder={lang === 'ar' ? 'الشبكة / الباقة (beIN, MBC...)' : 'Network (beIN, MBC...)'}
              className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
            />
          </div>

          <div className="grid grid-cols-3 gap-2">
            <select
              value={liveCategory}
              onChange={(e) => setLiveCategory(e.target.value as LiveChannelCategory)}
              className="bg-[#080808] border border-white/15 rounded-lg px-2.5 py-2 text-xs text-white"
            >
              {ALL_LIVE_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {t(lang, c.labelKey as Parameters<typeof t>[1])}
                </option>
              ))}
            </select>
            <select
              value={liveStreamType}
              onChange={(e) => {
                setLiveStreamType(e.target.value as LiveStreamType);
                setLiveTestResult(null);
              }}
              className="bg-[#080808] border border-white/15 rounded-lg px-2.5 py-2 text-xs text-white"
            >
              <option value="hls">HLS (.m3u8)</option>
              <option value="html5">MP4 Direct</option>
              <option value="dash">DASH (.mpd)</option>
              <option value="youtube">YouTube Live</option>
              <option value="embed">Embed (iframe)</option>
              <option value="playlist">M3U Playlist</option>
            </select>
            <select
              value={livePublishStatus}
              onChange={(e) => {
                const v = e.target.value as 'published' | 'draft' | 'hidden';
                setLivePublishStatus(v);
                setLiveIsActive(v === 'published');
              }}
              className="bg-[#080808] border border-white/15 rounded-lg px-2.5 py-2 text-xs text-white"
            >
              <option value="published">{lang === 'ar' ? 'منشورة' : 'Published'}</option>
              <option value="draft">{lang === 'ar' ? 'مسودة' : 'Draft'}</option>
              <option value="hidden">{lang === 'ar' ? 'مخفية' : 'Hidden'}</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-neutral-400">
                {lang === 'ar' ? 'الرابط الرئيسي أو رفع .m3u8' : 'Primary Stream URL or Upload .m3u8'}
              </span>
              <label className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white cursor-pointer">
                <Upload className="w-3 h-3 text-[#E50914]" />
                <span>{lang === 'ar' ? 'رفع .m3u8' : 'Upload .m3u8'}</span>
                <input
                  type="file"
                  accept=".m3u,.m3u8,text/plain"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleUploadSingleM3u8(f);
                    e.currentTarget.value = '';
                  }}
                />
              </label>
            </div>
            <textarea
              rows={2}
              dir="ltr"
              value={liveStreamUrl}
              onChange={(e) => {
                setLiveStreamUrl(e.target.value);
                setLiveTestResult(null);
              }}
              placeholder="https://.../master.m3u8"
              className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
            />
          </div>

          {liveStreamType === 'youtube' && (
            <input
              type="text"
              dir="ltr"
              value={liveYtChannelId}
              onChange={(e) => setLiveYtChannelId(e.target.value)}
              placeholder="YouTube Channel ID (UC...) or Video ID"
              className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
            />
          )}

          {(liveStreamType === 'embed' || liveStreamType === 'youtube' || liveIframeMode !== 'auto') && (
            <PlayerCompatibilityPanel
              lang={lang}
              sourceUrl={liveStreamUrl}
              detectedType={liveStreamType}
              iframeMode={liveIframeMode}
              onIframeModeChange={setLiveIframeMode}
              sandboxNote={liveSandboxNote}
              onSandboxNoteChange={setLiveSandboxNote}
              customProfilesJson={customProfilesJson}
              serverProbeResult={liveTestResult}
              playerDiagnostics={inlinePreviewDiag}
            />
          )}

          <div className="grid grid-cols-2 gap-2.5">
            <input
              type="url"
              dir="ltr"
              value={liveLogoUrl}
              onChange={(e) => setLiveLogoUrl(e.target.value)}
              placeholder="Logo URL (https://...)"
              className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
            />
            <input
              type="url"
              dir="ltr"
              value={liveBackdropUrl}
              onChange={(e) => setLiveBackdropUrl(e.target.value)}
              placeholder="Backdrop URL (optional)"
              className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
            />
          </div>

          <div className="grid grid-cols-4 gap-2">
            <input
              type="text"
              value={liveCountry}
              onChange={(e) => setLiveCountry(e.target.value)}
              placeholder="ISO (QA, DE)"
              className="bg-[#080808] border border-white/15 rounded-lg px-2.5 py-2 text-xs text-white"
            />
            <input
              type="number"
              min={0}
              value={liveSortOrder}
              onChange={(e) => setLiveSortOrder(Number(e.target.value) || 0)}
              placeholder="Order"
              className="bg-[#080808] border border-white/15 rounded-lg px-2.5 py-2 text-xs text-white tabular-nums"
            />
            <input
              type="text"
              dir="ltr"
              value={liveEpgId}
              onChange={(e) => setLiveEpgId(e.target.value)}
              placeholder="EPG ID"
              className="bg-[#080808] border border-white/15 rounded-lg px-2.5 py-2 text-xs font-mono text-white"
            />
            <input
              type="url"
              dir="ltr"
              value={liveOfficialWebsite}
              onChange={(e) => setLiveOfficialWebsite(e.target.value)}
              placeholder="Official URL"
              className="bg-[#080808] border border-white/15 rounded-lg px-2.5 py-2 text-xs text-white"
            />
          </div>

          {/* FULL V7.7 MULTI-SERVER EDITOR: "سيرفرات البث المباشر" */}
          <div className="bg-[#080808] border border-white/10 rounded-xl p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-white flex items-center gap-1.5">
                <Tv className="w-3.5 h-3.5 text-[#D4AF37]" />
                <span>
                  {lang === 'ar'
                    ? `سيرفرات البث المباشر (${liveServersDraft.length})`
                    : `Live Stream Servers (${liveServersDraft.length})`}
                </span>
              </span>
              <button
                type="button"
                onClick={() =>
                  updateServersAndSyncPrimary((prev) => [
                    ...prev,
                    {
                      serverId: `srv_${Date.now()}`,
                      name: `Server ${prev.length + 1}`,
                      url: '',
                      streamType: 'hls',
                      quality: 'HD',
                      status: 'live',
                      enabled: true,
                      isDefault: prev.length === 0,
                    },
                  ])
                }
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/10 hover:bg-white/15 text-[11px] font-semibold text-white"
              >
                <Plus className="w-3 h-3" />
                <span>{lang === 'ar' ? 'إضافة سيرفر' : 'Add Server'}</span>
              </button>
            </div>

            {liveServersDraft.length === 0 ? (
              <p className="text-[11px] text-neutral-500">
                {lang === 'ar'
                  ? 'أضف سيرفرات احتياطية يدوياً أو عبر اللوحة الذكية أدناه.'
                  : 'Add backup servers manually or via the Universal Importer below.'}
              </p>
            ) : (
              <div className="space-y-2 max-h-80 overflow-y-auto pe-1">
                {liveServersDraft.map((srv, idx) => {
                  const sKey = srv.serverId || String(idx);
                  const tRes = serverTestMap[sKey];
                  const isReplacing = editingServerIdx === idx;
                  return (
                    <div
                      key={sKey}
                      className={`rounded-lg border p-2.5 space-y-2 ${
                        srv.isDefault
                          ? 'bg-[#121212] border-[#E50914]/45'
                          : 'bg-[#121212] border-white/10'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <input
                          type="text"
                          value={srv.name}
                          onChange={(e) =>
                            setLiveServersDraft((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x))
                            )
                          }
                          className="w-28 bg-[#080808] border border-white/10 rounded px-2 py-1 text-[11px] text-white font-semibold"
                        />
                        <select
                          value={srv.streamType}
                          onChange={(e) =>
                            updateServersAndSyncPrimary((prev) =>
                              prev.map((x, i) =>
                                i === idx ? { ...x, streamType: e.target.value as LiveStreamType } : x
                              )
                            )
                          }
                          className="bg-[#080808] border border-white/10 rounded px-1.5 py-1 text-[10px] text-white"
                        >
                          <option value="hls">HLS</option>
                          <option value="html5">MP4</option>
                          <option value="dash">DASH</option>
                          <option value="embed">Embed</option>
                          <option value="youtube">YouTube</option>
                          <option value="playlist">M3U</option>
                        </select>
                        <input
                          type="text"
                          value={srv.quality || 'HD'}
                          onChange={(e) =>
                            updateServersAndSyncPrimary((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, quality: e.target.value } : x))
                            )
                          }
                          placeholder="HD"
                          className="w-14 bg-[#080808] border border-white/10 rounded px-1.5 py-1 text-[10px] text-white text-center"
                        />
                        <div className="flex items-center gap-1 ms-auto">
                          <button
                            type="button"
                            onClick={() =>
                              updateServersAndSyncPrimary((prev) =>
                                prev.map((x, i) => ({ ...x, isDefault: i === idx, enabled: i === idx ? true : x.enabled }))
                              )
                            }
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              srv.isDefault
                                ? 'bg-[#E50914] text-white'
                                : 'bg-white/10 text-neutral-300 hover:bg-white/20'
                            }`}
                            title={lang === 'ar' ? 'تعيين كافتراضي' : 'Set Default'}
                          >
                            {srv.isDefault ? (lang === 'ar' ? 'افتراضي' : 'Default') : lang === 'ar' ? 'تفعيل افتراضي' : 'Set Default'}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              updateServersAndSyncPrimary((prev) =>
                                prev.map((x, i) => (i === idx ? { ...x, pinned: !x.pinned } : x))
                              )
                            }
                            className={`p-1 rounded ${
                              srv.pinned ? 'bg-[#D4AF37]/25 text-[#D4AF37]' : 'bg-white/5 text-neutral-400'
                            }`}
                            title={lang === 'ar' ? 'تثبيت وحماية السيرفر' : 'Pin / Lock Server'}
                          >
                            <Pin className="w-3 h-3" />
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              updateServersAndSyncPrimary((prev) =>
                                prev.map((x, i) =>
                                  i === idx ? { ...x, enabled: x.enabled === false } : x
                                )
                              )
                            }
                            className={`p-1 rounded ${
                              srv.enabled !== false
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : 'bg-white/5 text-neutral-500'
                            }`}
                            title={srv.enabled !== false ? 'Enabled' : 'Disabled'}
                          >
                            {srv.enabled !== false ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                          </button>

                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() =>
                              updateServersAndSyncPrimary((prev) => {
                                const copy = [...prev];
                                [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
                                return copy;
                              })
                            }
                            className="p-1 rounded bg-white/5 text-neutral-300 disabled:opacity-30"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === liveServersDraft.length - 1}
                            onClick={() =>
                              updateServersAndSyncPrimary((prev) => {
                                const copy = [...prev];
                                [copy[idx], copy[idx + 1]] = [copy[idx + 1], copy[idx]];
                                return copy;
                              })
                            }
                            className="p-1 rounded bg-white/5 text-neutral-300 disabled:opacity-30"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <input
                          type="text"
                          dir="ltr"
                          value={srv.url}
                          onChange={(e) =>
                            updateServersAndSyncPrimary((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, url: e.target.value } : x))
                            )
                          }
                          placeholder="https://..."
                          className="flex-1 bg-[#080808] border border-white/10 rounded px-2 py-1 text-[11px] font-mono text-white"
                        />
                        <button
                          type="button"
                          onClick={() => void handleTestSingleServerRow(srv, idx)}
                          className="px-2 py-1 rounded bg-white/10 hover:bg-white/15 text-[10px] text-white"
                        >
                          {lang === 'ar' ? 'فحص' : 'Test'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setInlinePreviewDiag(null);
                            setInlinePreviewSrc(
                              channelToPreviewVideoSource(
                                `${liveNameAr || liveNameEn} - ${srv.name}`,
                                srv.url,
                                srv.streamType,
                                `live_preview_${sKey}`,
                                srv.iframeMode || liveIframeMode
                              )
                            );
                          }}
                          className="px-2 py-1 rounded bg-[#D4AF37]/15 text-[#D4AF37] text-[10px] font-bold"
                        >
                          <Play className="w-3 h-3 inline" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingServerIdx(isReplacing ? null : idx);
                            setReplaceServerUrlDraft('');
                          }}
                          className="px-2 py-1 rounded bg-sky-500/15 text-sky-300 text-[10px]"
                          title={lang === 'ar' ? 'استبدال الرابط مع حفظ السابق' : 'Replace URL Safely'}
                        >
                          {lang === 'ar' ? 'استبدال' : 'Replace'}
                        </button>
                        {!srv.pinned && (
                          <button
                            type="button"
                            onClick={() =>
                              updateServersAndSyncPrimary((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="p-1 text-red-400 hover:text-red-300"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {(srv.streamType === 'embed' || srv.streamType === 'youtube') && (
                        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-white/10 text-[10px]">
                          <span className="text-neutral-400">
                            {lang === 'ar' ? 'توافق iframe:' : 'Iframe Mode:'}
                          </span>
                          <select
                            value={srv.iframeMode || 'auto'}
                            onChange={(e) =>
                              updateServersAndSyncPrimary((prev) =>
                                prev.map((x, i) =>
                                  i === idx
                                    ? {
                                        ...x,
                                        iframeMode: e.target.value as IframeCompatibilityMode,
                                      }
                                    : x
                                )
                              )
                            }
                            className="bg-[#080808] border border-white/15 rounded px-2 py-1 text-[10px] text-white"
                          >
                            <option value="auto">auto (Safe Sandbox)</option>
                            <option value="strict_sandbox">strict_sandbox</option>
                            <option value="relaxed_sandbox">relaxed_sandbox</option>
                            <option value="verified_unsandboxed">verified_unsandboxed</option>
                            <option value="official_external">official_external</option>
                            <option value="external_only">external_only</option>
                          </select>
                        </div>
                      )}

                      {isReplacing && (
                        <div className="flex items-center gap-1.5 pt-1 border-t border-white/10">
                          <input
                            type="url"
                            dir="ltr"
                            value={replaceServerUrlDraft}
                            onChange={(e) => setReplaceServerUrlDraft(e.target.value)}
                            placeholder={lang === 'ar' ? 'الصق الرابط الجديد البديل...' : 'Paste replacement URL...'}
                            className="flex-1 bg-[#080808] border border-sky-500/40 rounded px-2 py-1 text-[11px] font-mono text-white"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              const newUrl = replaceServerUrlDraft.trim();
                              if (!newUrl) return;
                              updateServersAndSyncPrimary((prev) =>
                                prev.map((x, i) =>
                                  i === idx
                                    ? {
                                        ...x,
                                        previousUrl: x.url,
                                        url: newUrl,
                                        status: 'checking',
                                      }
                                    : x
                                )
                              );
                              setEditingServerIdx(null);
                              setReplaceServerUrlDraft('');
                            }}
                            className="px-2.5 py-1 rounded bg-sky-600 text-white text-[10px] font-bold"
                          >
                            {lang === 'ar' ? 'تثبيت البديل' : 'Apply'}
                          </button>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                        {srv.previousUrl ? (
                          <button
                            type="button"
                            onClick={() =>
                              setLiveServersDraft((prev) =>
                                prev.map((x, i) =>
                                  i === idx && x.previousUrl
                                    ? { ...x, url: x.previousUrl, previousUrl: x.url }
                                    : x
                                )
                              )
                            }
                            className="inline-flex items-center gap-1 text-amber-300 hover:text-amber-200"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>{lang === 'ar' ? 'استعادة الرابط السابق' : 'Restore previousUrl'}</span>
                          </button>
                        ) : (
                          <span className="text-neutral-500 font-mono">
                            {srv.pinned ? 'PINNED' : `Priority #${idx + 1}`}
                          </span>
                        )}
                        {tRes && (
                          <span className={tRes.ok ? 'text-emerald-400' : 'text-red-400'}>
                            {tRes.msg}
                          </span>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Embedded Universal Multi-Mode Source Input for this Channel */}
            <UniversalSourceInputPanel
              lang={lang}
              getIdToken={getIdToken}
              mode="channel_servers"
              compact
              onImportRows={handleAddServersFromPanel}
            />
          </div>

          {inlinePreviewSrc && (
            <div className="bg-[#080808] border border-white/10 rounded-xl p-2 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-neutral-300 px-1">
                <span>{inlinePreviewSrc.providerName}</span>
                <button
                  type="button"
                  onClick={() => {
                    setInlinePreviewSrc(null);
                    setInlinePreviewDiag(null);
                  }}
                  className="text-neutral-400 hover:text-white"
                >
                  ×
                </button>
              </div>
              <UniversalPlayer
                key={`${inlinePreviewSrc.id}-${inlinePreviewSrc.iframeMode || 'auto'}`}
                contentId={inlinePreviewSrc.id}
                title={inlinePreviewSrc.providerName}
                lang={lang}
                source={inlinePreviewSrc}
                customProfilesJson={customProfilesJson}
                onPlaybackStateChange={setInlinePreviewDiag}
                isAdminTestMode
              />
            </div>
          )}

          <div className="flex items-center gap-4">
            <label className="flex items-center gap-2 text-xs text-neutral-200 cursor-pointer">
              <input
                type="checkbox"
                checked={liveIsActive}
                onChange={(e) => {
                  setLiveIsActive(e.target.checked);
                  setLivePublishStatus(e.target.checked ? 'published' : 'hidden');
                }}
                className="accent-[#E50914]"
              />
              <span>{t(lang, 'isActiveLabel')}</span>
            </label>
            <label className="flex items-center gap-2 text-xs text-[#E50914] cursor-pointer">
              <input
                type="checkbox"
                checked={liveIsFeatured}
                onChange={(e) => setLiveIsFeatured(e.target.checked)}
                className="accent-[#E50914]"
              />
              <span>Featured</span>
            </label>
          </div>

          {liveTestResult && (
            <div
              className={`p-3 rounded-xl border text-xs space-y-1 ${
                liveTestResult.ok
                  ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-red-500/10 border-red-500/30 text-red-300'
              }`}
            >
              <div className="flex items-center justify-between font-bold">
                <span>{liveTestResult.ok ? 'Stream Reachable' : 'Stream Failed'}</span>
                <span className="font-mono">{liveTestResult.corsAllowed ? 'CORS OK' : 'CORS Check'}</span>
              </div>
              <p className="text-[11px]">{liveTestResult.message}</p>
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={liveTesting || (!liveStreamUrl.trim() && !liveYtChannelId.trim())}
              onClick={() => void handleTestLiveChannel()}
              className="px-4 py-2.5 rounded-lg bg-white/10 hover:bg-white/15 text-white text-xs font-semibold disabled:opacity-40"
            >
              {liveTesting ? t(lang, 'testingSource') : t(lang, 'testSource')}
            </button>
            <button
              type="submit"
              disabled={busy}
              className="flex-1 py-2.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold"
            >
              {liveEditId ? t(lang, 'saveChanges') : lang === 'ar' ? 'حفظ ونشر القناة' : 'Save & Publish'}
            </button>
          </div>
        </form>

        {/* RIGHT COLUMN: Global Server-Side Search + 16 Filters + Responsive Desktop/Mobile List */}
        <div className="xl:col-span-7 bg-[#121212] border border-white/10 rounded-2xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <span>{t(lang, 'liveTvTitle')}</span>
              <span className="text-xs px-2 py-0.5 rounded bg-white/10 text-neutral-300 tabular-nums">
                {adminChannels.length} / {adminTotalMatched}
              </span>
            </h3>
            <button
              type="button"
              onClick={() => void fetchAdminChannels(0, false)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-xs text-neutral-200"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${adminListLoading ? 'animate-spin' : ''}`} />
              <span>{lang === 'ar' ? 'تحديث' : 'Refresh'}</span>
            </button>
          </div>

          {/* Search & Multi-Filter Matrix */}
          <div className="bg-[#080808] border border-white/10 rounded-xl p-3 space-y-2.5">
            <div className="relative">
              <Search className="w-4 h-4 text-neutral-400 absolute start-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={fltSearch}
                onChange={(e) => setFltSearch(e.target.value)}
                placeholder={
                  lang === 'ar'
                    ? 'بحث شامل في كل القنوات (الاسم، الدولة، الشبكة، المعرّف، رقم القناة)...'
                    : 'Global Admin Channel Search (name, altName, country, network, ID)...'
                }
                className="w-full bg-[#121212] border border-white/15 rounded-lg ps-9 pe-8 py-2 text-xs text-white"
              />
              {fltSearch && (
                <button
                  type="button"
                  onClick={() => setFltSearch('')}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-white"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <select
                value={fltCategory}
                onChange={(e) => setFltCategory(e.target.value)}
                className="bg-[#121212] border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white"
              >
                <option value="all">{lang === 'ar' ? 'كل التصنيفات' : 'All Categories'}</option>
                {ALL_LIVE_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {t(lang, c.labelKey as Parameters<typeof t>[1])}
                  </option>
                ))}
              </select>

              <select
                value={fltCountry}
                onChange={(e) => setFltCountry(e.target.value)}
                className="bg-[#121212] border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white"
              >
                <option value="ALL">{lang === 'ar' ? 'كل الدول' : 'All Countries'}</option>
                {liveCountries.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.flag} {lang === 'ar' ? c.nameAr : c.nameEn} ({c.totalCount})
                  </option>
                ))}
              </select>

              <select
                value={fltPublish}
                onChange={(e) => setFltPublish(e.target.value as typeof fltPublish)}
                className="bg-[#121212] border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white"
              >
                <option value="all">{lang === 'ar' ? 'كل حالات النشر' : 'All Publish States'}</option>
                <option value="published">{lang === 'ar' ? 'منشورة' : 'Published'}</option>
                <option value="draft">{lang === 'ar' ? 'مسودة' : 'Draft'}</option>
                <option value="hidden">{lang === 'ar' ? 'مخفية' : 'Hidden'}</option>
              </select>

              <select
                value={fltHealth}
                onChange={(e) => setFltHealth(e.target.value as typeof fltHealth)}
                className="bg-[#121212] border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white"
              >
                <option value="all">{lang === 'ar' ? 'كل حالات البث' : 'All Health States'}</option>
                <option value="healthy">{lang === 'ar' ? 'تعمل (Healthy)' : 'Healthy'}</option>
                <option value="broken">{lang === 'ar' ? 'متعطلة (Broken)' : 'Broken'}</option>
                <option value="unverified">{lang === 'ar' ? 'غير مفحوصة' : 'Unverified'}</option>
              </select>

              <select
                value={fltOrigin}
                onChange={(e) => setFltOrigin(e.target.value as typeof fltOrigin)}
                className="bg-[#121212] border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white"
              >
                <option value="all">{lang === 'ar' ? 'كل المصادر' : 'All Origins'}</option>
                <option value="manual">{lang === 'ar' ? 'يدوية فقط' : 'Manual'}</option>
                <option value="uploaded">{lang === 'ar' ? 'مستوردة من ملفات' : 'Uploaded Files'}</option>
                <option value="auto">{lang === 'ar' ? 'تلقائية' : 'Auto Discovered'}</option>
              </select>

              <select
                value={fltHasServers}
                onChange={(e) => setFltHasServers(e.target.value as typeof fltHasServers)}
                className="bg-[#121212] border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white"
              >
                <option value="all">{lang === 'ar' ? 'السيرفرات: الكل' : 'Servers: All'}</option>
                <option value="yes">{lang === 'ar' ? 'لها سيرفرات' : 'Has Servers'}</option>
                <option value="no">{lang === 'ar' ? 'بدون سيرفرات' : 'Missing Servers'}</option>
              </select>

              <select
                value={fltStreamType}
                onChange={(e) => setFltStreamType(e.target.value as typeof fltStreamType)}
                className="bg-[#121212] border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white"
              >
                <option value="all">{lang === 'ar' ? 'كل الصيغ' : 'All Formats'}</option>
                <option value="hls">HLS</option>
                <option value="html5">MP4</option>
                <option value="dash">DASH</option>
                <option value="embed">Embed</option>
                <option value="youtube">YouTube</option>
              </select>

              <select
                value={fltSort}
                onChange={(e) => setFltSort(e.target.value as typeof fltSort)}
                className="bg-[#121212] border border-white/10 rounded-lg px-2 py-1.5 text-[11px] text-white"
              >
                <option value="sortOrder">{lang === 'ar' ? 'الترتيب الافتراضي' : 'Sort: Order'}</option>
                <option value="name">{lang === 'ar' ? 'الترتيب بالاسم' : 'Sort: Name'}</option>
                <option value="number">{lang === 'ar' ? 'الترتيب برقم القناة' : 'Sort: Channel #'}</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-[11px] text-neutral-300">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={fltMultiServer}
                  onChange={(e) => setFltMultiServer(e.target.checked)}
                  className="accent-[#E50914]"
                />
                <span>{lang === 'ar' ? 'متعددة السيرفرات (2+)' : 'Multi-Server Only'}</span>
              </label>
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={fltPlayableOnly}
                  onChange={(e) => setFltPlayableOnly(e.target.checked)}
                  className="accent-[#E50914]"
                />
                <span>{lang === 'ar' ? 'شغالة مباشرة فقط' : 'Playable Only'}</span>
              </label>
              <select
                value={fltAccess}
                onChange={(e) => setFltAccess(e.target.value as typeof fltAccess)}
                className="bg-[#121212] border border-white/10 rounded px-2 py-1 text-[10px] text-white ms-auto"
              >
                <option value="all">{lang === 'ar' ? 'كل الوصول' : 'All Access'}</option>
                <option value="free">{lang === 'ar' ? 'مفتوحة' : 'Free'}</option>
                <option value="subscription_required">{lang === 'ar' ? 'اشتراك رسمي' : 'Subscription'}</option>
              </select>
            </div>
          </div>

          {adminChannels.length === 0 ? (
            <p className="text-xs text-neutral-400 py-8 text-center">
              {adminListLoading
                ? lang === 'ar'
                  ? 'جاري تحميل القنوات...'
                  : 'Loading channels...'
                : lang === 'ar'
                  ? 'لا توجد قنوات مطابقة للبحث أو الفلاتر الحالية.'
                  : 'No channels match the current filters.'}
            </p>
          ) : (
            <div className="space-y-2.5 max-h-[680px] overflow-y-auto pe-1">
              {adminChannels.map((ch) => {
                const pub = ch.publishStatus || (ch.isActive === false ? 'hidden' : 'published');
                const srvCount = ch.servers?.length || (ch.streamUrl || ch.embedUrl ? 1 : 0);
                return (
                  <div
                    key={ch.id}
                    className="bg-[#080808] border border-white/10 rounded-xl p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      {ch.logoUrl ? (
                        <img
                          src={ch.logoUrl}
                          alt={ch.nameEn}
                          referrerPolicy="no-referrer"
                          className="w-10 h-10 rounded-lg object-contain bg-black p-1 border border-white/10 shrink-0"
                        />
                      ) : (
                        <div className="w-10 h-10 rounded-lg bg-white/5 border border-white/10 flex items-center justify-center text-xs font-bold text-neutral-400 shrink-0">
                          TV
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="text-sm font-bold text-white truncate">
                            {lang === 'ar' ? ch.nameAr : ch.nameEn}
                          </p>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                              pub === 'published'
                                ? 'bg-emerald-500/20 text-emerald-300'
                                : pub === 'draft'
                                  ? 'bg-amber-500/20 text-amber-300'
                                  : 'bg-red-500/20 text-red-300'
                            }`}
                          >
                            {pub}
                          </span>
                          {ch.isManual && (
                            <span className="px-1.5 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[9px] font-bold">
                              MANUAL
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-neutral-400 truncate">
                          {ch.countryFlag ? `${ch.countryFlag} ` : ''}
                          {ch.country || 'INT'} · {ch.category} · {ch.streamType.toUpperCase()} · {srvCount}{' '}
                          {lang === 'ar' ? 'سيرفر' : 'srv'}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                      <button
                        type="button"
                        onClick={() =>
                          void handleTogglePublish(
                            ch,
                            pub === 'published' ? 'hidden' : 'published'
                          )
                        }
                        className="p-1.5 rounded bg-white/5 hover:bg-white/10 text-neutral-300"
                        title={pub === 'published' ? 'Hide' : 'Publish'}
                      >
                        {pub === 'published' ? <Eye className="w-3.5 h-3.5 text-emerald-400" /> : <EyeOff className="w-3.5 h-3.5 text-amber-400" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => loadChannelIntoEditor(ch)}
                        className="p-1.5 rounded bg-white/10 hover:bg-white/20 text-white"
                        title={lang === 'ar' ? 'تعديل القناة والسيرفرات' : 'Edit'}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteOrExcludeChannel(ch)}
                        className="p-1.5 rounded bg-red-500/15 hover:bg-red-500/25 text-red-300"
                        title={ch.isManual ? 'Delete' : 'Exclude'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}

              {adminNextCursor !== null && (
                <button
                  type="button"
                  disabled={adminListLoading}
                  onClick={() => void fetchAdminChannels(adminNextCursor, true)}
                  className="w-full py-2.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-bold text-white"
                >
                  {adminListLoading
                    ? '...'
                    : lang === 'ar'
                      ? 'تحميل المزيد من القنوات'
                      : 'Load More Channels'}
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* MODAL 1: SMART ADD CHANNEL */}
      {smartModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-[#121212] border border-white/15 rounded-2xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#E50914]" />
                <span>{lang === 'ar' ? 'إضافة قناة ذكية بالتحليل التلقائي' : 'Smart Add Channel Analyzer'}</span>
              </h3>
              <button
                type="button"
                onClick={() => setSmartModalOpen(false)}
                className="p-1.5 rounded-lg bg-white/5 text-neutral-300"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5">
              <textarea
                rows={3}
                dir="ltr"
                value={smartInput}
                onChange={(e) => setSmartInput(e.target.value)}
                placeholder="https://.../master.m3u8 | YouTube Live URL | <iframe> embed | #EXTM3U snippet"
                className="w-full bg-[#080808] border border-white/15 rounded-xl px-3 py-2 text-xs font-mono text-white"
              />
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={smartCategoryOverride}
                  onChange={(e) => setSmartCategoryOverride(e.target.value)}
                  className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                >
                  <option value="">{lang === 'ar' ? 'تصنيف تلقائي ذكي' : 'Auto-Detect Category'}</option>
                  {ALL_LIVE_CATEGORIES.map((c) => (
                    <option key={c.value} value={c.value}>
                      {t(lang, c.labelKey as Parameters<typeof t>[1])}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={smartAnalyzing || !smartInput.trim()}
                  onClick={() => void handleSmartAnalyze()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold disabled:opacity-40"
                >
                  {smartAnalyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  <span>{lang === 'ar' ? 'تحليل الرابط فوراً' : 'Analyze Stream'}</span>
                </button>
              </div>
            </div>

            {smartRes && (
              <div className="space-y-3 border-t border-white/10 pt-3">
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  <span
                    className={`px-2 py-0.5 rounded font-bold ${
                      smartRes.probe?.reachable ? 'bg-emerald-500/20 text-emerald-300' : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {smartRes.probe?.reachable ? `Reachable (${smartRes.probe.statusCode || 200})` : 'Probe Pending / Blocked'}
                  </span>
                  {smartRes.kind === 'hls_master_stream' && (
                    <span className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 font-bold">
                      HLS ABR Master ({smartRes.abrVariantCount || 1} qualities · 1 channel)
                    </span>
                  )}
                  {smartRes.recommendedChannel?.countryFlag && (
                    <span className="px-2 py-0.5 rounded bg-white/10 text-white">
                      {smartRes.recommendedChannel.countryFlag} {smartRes.recommendedChannel.countryNameAr || smartRes.recommendedChannel.country}
                    </span>
                  )}
                </div>

                {smartRes.matchedExisting && smartRes.matchedExisting.length > 0 && (
                  <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 space-y-2">
                    <p className="text-xs font-bold text-amber-300">
                      {lang === 'ar'
                        ? 'تم العثور على قنوات مطابقة في المنصة — يمكنك الإضافة كسيرفر احتياطي:'
                        : 'Matching channels found — attach as backup server:'}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {smartRes.matchedExisting.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          disabled={smartSaving}
                          onClick={() => void handleSaveSmartChannel(m.id)}
                          className="px-3 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-xs text-amber-100 font-semibold"
                        >
                          + {lang === 'ar' ? m.nameAr : m.nameEn} ({m.serverCount} srv)
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    value={smartNameAr}
                    onChange={(e) => setSmartNameAr(e.target.value)}
                    placeholder="الاسم بالعربية"
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={smartNameEn}
                    onChange={(e) => setSmartNameEn(e.target.value)}
                    placeholder="Channel Name EN"
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={smartCountry}
                    onChange={(e) => setSmartCountry(e.target.value)}
                    placeholder="Country ISO (DE, QA, EG)"
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <select
                    value={smartCategory}
                    onChange={(e) => setSmartCategory(e.target.value as LiveChannelCategory)}
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    {ALL_LIVE_CATEGORIES.map((c) => (
                      <option key={c.value} value={c.value}>
                        {t(lang, c.labelKey as Parameters<typeof t>[1])}
                      </option>
                    ))}
                  </select>
                  <select
                    value={smartStreamType}
                    onChange={(e) => setSmartStreamType(e.target.value as LiveStreamType)}
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="hls">HLS</option>
                    <option value="html5">MP4</option>
                    <option value="dash">DASH</option>
                    <option value="embed">Embed</option>
                    <option value="youtube">YouTube</option>
                  </select>
                  <input
                    type="url"
                    dir="ltr"
                    value={smartLogoUrl}
                    onChange={(e) => setSmartLogoUrl(e.target.value)}
                    placeholder="Logo URL (optional)"
                    className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>

                {(smartStreamType === 'embed' || smartStreamType === 'youtube' || smartRes.probe?.sandboxHintDetected) && (
                  <PlayerCompatibilityPanel
                    lang={lang}
                    sourceUrl={smartStreamUrl}
                    detectedType={smartStreamType}
                    iframeMode={smartIframeMode}
                    onIframeModeChange={setSmartIframeMode}
                    customProfilesJson={customProfilesJson}
                    serverProbeResult={{
                      ok: Boolean(smartRes.probe?.reachable),
                      isVerified: Boolean(smartRes.probe?.reachable),
                      allowEmbed: !smartRes.probe?.blocksFrame,
                      corsAllowed: Boolean(smartRes.probe?.corsAllowed),
                      blocksFrame: Boolean(smartRes.probe?.blocksFrame),
                      xFrameOptions: smartRes.probe?.xFrameOptions,
                      cspFrameAncestors: smartRes.probe?.cspFrameAncestors,
                      serverCheckStatus: smartRes.probe?.serverCheckStatus,
                      providerHost: smartRes.probe?.providerHost,
                      sandboxHintDetected: smartRes.probe?.sandboxHintDetected,
                      requiresAdminApproval: smartRes.probe?.requiresAdminApproval,
                      recommendedIframeMode: smartRes.probe?.recommendedIframeMode,
                      statusCode: smartRes.probe?.statusCode,
                      verificationStatus: smartRes.probe?.serverCheckStatus === 'http_403_waf' ? 'unverified' : 'valid',
                      detectedStreamType: smartStreamType,
                      normalizedUrl: smartStreamUrl,
                      message:
                        smartRes.probe?.error ||
                        (smartRes.probe?.serverCheckStatus === 'http_403_waf'
                          ? 'HTTP 403 WAF'
                          : smartRes.probe?.reachable
                            ? 'Reachable'
                            : 'Check completed'),
                    }}
                    playerDiagnostics={smartPreviewDiag}
                    compact
                  />
                )}

                {smartPreviewOpen && smartStreamUrl && (
                  <UniversalPlayer
                    key={`smart_prev_${smartStreamUrl}_${smartIframeMode}`}
                    contentId="smart_add_preview"
                    title={smartNameAr || smartNameEn}
                    lang={lang}
                    source={channelToPreviewVideoSource(
                      smartNameAr || smartNameEn,
                      smartStreamUrl,
                      smartStreamType,
                      'smart_add_preview',
                      smartIframeMode
                    )}
                    customProfilesJson={customProfilesJson}
                    onPlaybackStateChange={setSmartPreviewDiag}
                    isAdminTestMode
                  />
                )}

                <div className="flex items-center justify-between pt-2">
                  <button
                    type="button"
                    onClick={() => setSmartPreviewOpen((p) => !p)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#D4AF37]/15 text-[#D4AF37] text-xs font-bold"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>{lang === 'ar' ? 'معاينة البث' : 'Preview Stream'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={smartSaving || !smartStreamUrl.trim()}
                    onClick={() => void handleSaveSmartChannel()}
                    className="px-5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-40"
                  >
                    {smartSaving ? '...' : lang === 'ar' ? 'حفظ ونشر القناة' : 'Save & Publish Channel'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL 2: BULK MULTI-FILE IMPORTER (.m3u, .m3u8, .txt, .html, .json, .csv, .xml) */}
      {bulkModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-5xl bg-[#121212] border border-white/15 rounded-2xl p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <div>
                <h3 className="text-base font-bold text-white flex items-center gap-2">
                  <FileCode2 className="w-4 h-4 text-[#D4AF37]" />
                  <span>
                    {lang === 'ar'
                      ? 'مستورد ملفات القنوات المتعدد الصيغ (Web Worker + دمج ذكي)'
                      : 'Multi-Format Bulk Channel Importer'}
                  </span>
                </h3>
                <p className="text-[11px] text-neutral-400" dir="ltr">
                  .m3u · .m3u8 · .txt · .html · .json · .csv · .xml (ABR Master Protected)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBulkModalOpen(false)}
                className="p-1.5 rounded-lg bg-white/5 text-neutral-300"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
              <input
                type="text"
                dir="ltr"
                value={bulkBaseUrl}
                onChange={(e) => setBulkBaseUrl(e.target.value)}
                placeholder="Optional Base URL for relative .m3u8"
                className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
              />
              <select
                value={bulkCategoryOverride}
                onChange={(e) => setBulkCategoryOverride(e.target.value)}
                className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value="">{lang === 'ar' ? 'تصنيف تلقائي' : 'Auto Category'}</option>
                {ALL_LIVE_CATEGORIES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {t(lang, c.labelKey as Parameters<typeof t>[1])}
                  </option>
                ))}
              </select>
              <select
                value={bulkMergeMode}
                onChange={(e) => setBulkMergeMode(e.target.value as typeof bulkMergeMode)}
                className="bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
              >
                <option value="smart_merge">{lang === 'ar' ? 'دمج ذكي (أضف كاحتياطي أو أنشئ جديد)' : 'Smart Merge'}</option>
                <option value="add_new">{lang === 'ar' ? 'إنشاء قنوات جديدة فقط' : 'Add New Only'}</option>
                <option value="add_backup_servers">{lang === 'ar' ? 'إضافة سيرفرات احتياطية للمطابقة' : 'Attach Backup Servers Only'}</option>
                <option value="replace_failed_servers">{lang === 'ar' ? 'استبدال السيرفرات المعطلة فقط' : 'Replace Broken Servers'}</option>
              </select>
              <label className="flex items-center gap-2 text-xs text-white px-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bulkPublishImmediately}
                  onChange={(e) => setBulkPublishImmediately(e.target.checked)}
                  className="accent-[#E50914]"
                />
                <span>{lang === 'ar' ? 'نشر مباشر فوراً' : 'Publish Immediately'}</span>
              </label>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setBulkDragOver(true);
              }}
              onDragLeave={() => setBulkDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setBulkDragOver(false);
                if (e.dataTransfer.files?.length) void handleBulkFilesSelected(e.dataTransfer.files);
              }}
              onClick={() => bulkFileInputRef.current?.click()}
              className={`cursor-pointer rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
                bulkDragOver
                  ? 'border-[#E50914] bg-[#E50914]/10'
                  : 'border-white/15 bg-[#080808] hover:border-white/30'
              }`}
            >
              <input
                ref={bulkFileInputRef}
                type="file"
                multiple
                accept=".m3u,.m3u8,.txt,.html,.htm,.json,.csv,.xml"
                className="hidden"
                onChange={(e) => {
                  if (e.target.files?.length) void handleBulkFilesSelected(e.target.files);
                  e.currentTarget.value = '';
                }}
              />
              {bulkParsing ? (
                <Loader2 className="w-7 h-7 text-[#E50914] mx-auto animate-spin mb-2" />
              ) : (
                <Upload className="w-7 h-7 text-[#D4AF37] mx-auto mb-2" />
              )}
              <p className="text-xs font-bold text-white">
                {lang === 'ar'
                  ? 'اسحب وأفلت ملفات القنوات هنا أو اضغط للاختيار'
                  : 'Drag & drop channel playlist files here or click to choose'}
              </p>
              {bulkParseNote && <p className="text-xs text-emerald-300 mt-2">{bulkParseNote}</p>}
            </div>

            {bulkItems.length > 0 && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {(['all', 'new', 'exact_match', 'ambiguous_match', 'duplicate'] as const).map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setBulkFilterMatch(m)}
                        className={`px-2.5 py-1 rounded-lg font-bold ${
                          bulkFilterMatch === m ? 'bg-[#E50914] text-white' : 'bg-white/10 text-neutral-300'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setBulkItems((prev) =>
                          prev.map((x) => ({ ...x, selected: x.matchStatus !== 'duplicate' }))
                        )
                      }
                      className="px-2.5 py-1 rounded bg-white/10 text-neutral-200"
                    >
                      {lang === 'ar' ? 'تحديد غير المكررة' : 'Select Non-Duplicates'}
                    </button>
                    <button
                      type="button"
                      disabled={bulkTestingAll}
                      onClick={() => void handleBulkSequentialHealthTest()}
                      className="px-3 py-1 rounded bg-sky-500/20 text-sky-300 font-bold"
                    >
                      {bulkTestingAll ? '...' : lang === 'ar' ? 'فحص الروابط المحددة' : 'Test Selected (30)'}
                    </button>
                    <button
                      type="button"
                      disabled={bulkSaving || bulkItems.every((x) => !x.selected)}
                      onClick={() => void handleCommitBulkImport()}
                      className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold disabled:opacity-40"
                    >
                      {bulkSaving
                        ? '...'
                        : lang === 'ar'
                          ? `حفظ ونشر (${bulkItems.filter((x) => x.selected).length})`
                          : `Commit (${bulkItems.filter((x) => x.selected).length})`}
                    </button>
                  </div>
                </div>

                <div className="max-h-72 overflow-y-auto space-y-1.5 pe-1">
                  {filteredBulkItems.slice(0, 300).map((it) => (
                    <div
                      key={it.rowId}
                      className="flex flex-wrap items-center justify-between gap-2 bg-[#080808] border border-white/10 rounded-lg px-3 py-2 text-xs"
                    >
                      <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={it.selected}
                          onChange={(e) =>
                            setBulkItems((prev) =>
                              prev.map((x) =>
                                x.rowId === it.rowId ? { ...x, selected: e.target.checked } : x
                              )
                            )
                          }
                          className="accent-[#E50914] shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-bold text-white truncate">
                              {it.countryFlag ? `${it.countryFlag} ` : ''}
                              {it.nameAr}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${
                                it.matchStatus === 'new'
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : it.matchStatus === 'exact_match'
                                    ? 'bg-sky-500/20 text-sky-300'
                                    : it.matchStatus === 'ambiguous_match'
                                      ? 'bg-amber-500/20 text-amber-300'
                                      : 'bg-red-500/20 text-red-300'
                              }`}
                            >
                              {it.matchStatus}
                            </span>
                            {it.testStatus === 'ok' && <span className="text-[10px] text-emerald-400">OK</span>}
                            {it.testStatus === 'error' && <span className="text-[10px] text-red-400">{it.testMsg || 'Fail'}</span>}
                          </div>
                          <p className="text-[10px] font-mono text-neutral-400 truncate" dir="ltr">
                            {it.streamUrl}
                          </p>
                        </div>
                      </label>
                      <span className="text-[10px] text-neutral-400 shrink-0 font-mono">
                        {it.country || 'INT'} · {it.category}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL 3: IMPORT HISTORY & ROLLBACK */}
      {historyModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-[#121212] border border-white/15 rounded-2xl p-6 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <History className="w-4 h-4 text-sky-400" />
                <span>{lang === 'ar' ? 'سجل دفعات الاستيراد والتراجع الفوري' : 'Import History & Rollback'}</span>
              </h3>
              <button
                type="button"
                onClick={() => setHistoryModalOpen(false)}
                className="p-1.5 rounded-lg bg-white/5 text-neutral-300"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {historyLoading ? (
              <p className="text-xs text-neutral-400">...</p>
            ) : historyItems.length === 0 ? (
              <p className="text-xs text-neutral-400">
                {lang === 'ar' ? 'لا توجد دفعات استيراد مسجلة بعد.' : 'No bulk imports recorded yet.'}
              </p>
            ) : (
              <div className="space-y-2.5">
                {historyItems.map((imp) => (
                  <div
                    key={imp.id}
                    className="bg-[#080808] border border-white/10 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <p className="font-bold text-white">
                        {imp.mode} · {imp.fileNames?.join(', ') || 'Upload'}
                      </p>
                      <p className="text-[11px] text-neutral-400 tabular-nums">
                        +{imp.addedCount} new · {imp.mergedCount} merged · {imp.replacedCount} replaced · {imp.skippedCount} skipped ·{' '}
                        {new Date(imp.importedAt).toLocaleString()}
                      </p>
                    </div>
                    {imp.rolledBack ? (
                      <span className="px-2.5 py-1 rounded bg-white/10 text-neutral-400 text-[11px]">
                        {lang === 'ar' ? 'تم التراجع' : 'Rolled Back'}
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={rollingBackId === imp.id}
                        onClick={() => void handleRollbackImport(imp.id)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-500/20 hover:bg-red-500/30 text-red-300 font-bold"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>{rollingBackId === imp.id ? '...' : lang === 'ar' ? 'تراجع الآن' : 'Rollback'}</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODAL 4: HIDDEN CHANNELS DIAGNOSIS & REPAIR */}
      {diagModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl bg-[#121212] border border-white/15 rounded-2xl p-6 space-y-4 max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                <span>
                  {lang === 'ar'
                    ? `تشخيص القنوات المخفية (${diagHiddenItems.length} / ${diagTotal})`
                    : `Hidden Channels Diagnosis (${diagHiddenItems.length} / ${diagTotal})`}
                </span>
              </h3>
              <button
                type="button"
                onClick={() => setDiagModalOpen(false)}
                className="p-1.5 rounded-lg bg-white/5 text-neutral-300"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {diagLoading ? (
              <p className="text-xs text-neutral-400">...</p>
            ) : diagHiddenItems.length === 0 ? (
              <p className="text-xs text-emerald-300">
                {lang === 'ar'
                  ? 'جميع القنوات القابلة للتشغيل ظاهرة ومنشورة بالفعل!'
                  : 'No unexpectedly hidden channels detected.'}
              </p>
            ) : (
              <>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={diagRepairing}
                    onClick={() => void handleRepairHiddenChannels()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold"
                  >
                    <Lock className="w-3.5 h-3.5" />
                    <span>
                      {diagRepairing
                        ? '...'
                        : lang === 'ar'
                          ? 'إصلاح وإعادة نشر القنوات القابلة للتشغيل'
                          : 'Repair & Publish Valid Channels'}
                    </span>
                  </button>
                </div>
                <div className="space-y-2 max-h-72 overflow-y-auto pe-1">
                  {diagHiddenItems.map((it) => (
                    <div
                      key={it.id}
                      className="bg-[#080808] border border-white/10 rounded-lg p-2.5 flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-bold text-white truncate">{it.name}</span>
                      <span className="font-mono text-[10px] text-amber-300 shrink-0" dir="ltr">
                        {it.reasons.join(', ')}
                      </span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
