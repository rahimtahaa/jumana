import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  Film,
  Globe,
  Image as ImageIcon,
  Link2,
  Lock,
  Plus,
  RefreshCw,
  Search,
  Shield,
  Sparkles,
  Star,
  Trash2,
  Tv,
  Upload,
  UserPlus,
  Users,
  Video,
  X,
} from 'lucide-react';
import { CountryMultiSelect } from './CountryMultiSelect';
import { PlayerCompatibilityPanel } from './PlayerCompatibilityPanel';
import { SmartImage } from './SmartImage';
import { UniversalPlayer, type UniversalPlayerDiagnostics } from './UniversalPlayer';
import { UniversalSourceInputPanel, type ImportedSourceRow } from './UniversalSourceInputPanel';
import { deriveOriginRegionFromCountriesAndLang, parseCountriesToIsoList } from '../lib/countries';
import { detectSourceKindFromInput, sanitizeAdminSourceInput } from '../lib/sourceSanitizer';
import {
  deleteVideoSourceRecord,
  fetchVideoSourcesForContent,
  isSaveStageError,
  saveVideoSourceRecord,
  setDefaultVideoSource,
  syncActorProfilesForWork,
  testVideoSourceOnServer,
  toggleVideoSourceActive,
  upsertMovieRecord,
  upsertSeriesWithSeasons,
  type SaveStageDetails,
} from '../services/firestoreService';
import type {
  AdminSourceType,
  CastMember,
  CategoryItem,
  ContentStatus,
  IframeCompatibilityMode,
  Language,
  Movie,
  MovieRegion,
  Series,
  SeriesRegion,
  SourceTestResult,
  TrailerItem,
  VideoSource,
} from '../types/streaming';

type EditorTabId =
  | 'basic'
  | 'artwork'
  | 'cast'
  | 'trailers'
  | 'sources'
  | 'categories'
  | 'publishing'
  | 'audit';

interface EnrichCandidate {
  tmdbId?: number;
  mediaType?: 'movie' | 'tv';
  titleAr: string;
  titleEn: string;
  releaseYear?: number;
  posterPath?: string;
  voteAverage?: number;
  originalLanguage?: string;
  overview?: string;
}

interface PendingSourceDraft {
  tempId: string;
  providerName: string;
  sourceType: AdminSourceType;
  sourceUrl: string;
  quality: string;
  language: string;
  subtitle: string;
  iframeMode: IframeCompatibilityMode;
  sandboxNote?: string;
  isDefault: boolean;
  isActive: boolean;
}

export interface UnifiedContentEditorModalProps {
  open: boolean;
  lang: Language;
  adminUid: string;
  getIdToken: () => Promise<string>;
  initialWork: Movie | Series | null;
  initialKind: 'movie' | 'series';
  isPersistedInFirestore?: boolean;
  categories: CategoryItem[];
  customProfilesJson?: string;
  onApproveIframeHost?: (host: string, mode: Exclude<IframeCompatibilityMode, 'auto'>) => void;
  onClose: () => void;
  onSaved: (savedId: string, kind: 'movie' | 'series', action: 'save' | 'preview' | 'publish') => void;
  onToggleHeroPin?: (workId: string, kind: 'movie' | 'series', pin: boolean) => Promise<void>;
}

const LOCKABLE_FIELDS: Array<{ key: string; labelAr: string; labelEn: string }> = [
  { key: 'titleAr', labelAr: 'العنوان العربي', labelEn: 'Arabic Title' },
  { key: 'titleEn', labelAr: 'العنوان الإنجليزي', labelEn: 'English Title' },
  { key: 'overview', labelAr: 'القصة / الوصف', labelEn: 'Overview (AR/EN)' },
  { key: 'posterPath', labelAr: 'بوستر العمل', labelEn: 'Poster Image' },
  { key: 'backdropPath', labelAr: 'خلفية العمل', labelEn: 'Backdrop Image' },
  { key: 'heroImageUrl', labelAr: 'صورة السلايدر', labelEn: 'Hero Image' },
  { key: 'cast', labelAr: 'طاقم التمثيل', labelEn: 'Cast Profiles' },
  { key: 'trailers', labelAr: 'الإعلانات الترويجية', labelEn: 'Trailers' },
  { key: 'countries', labelAr: 'دول الإنتاج', labelEn: 'Countries' },
  { key: 'genres', labelAr: 'التصنيفات', labelEn: 'Genres' },
  { key: 'originRegion', labelAr: 'المنطقة / القسم', labelEn: 'Origin Region' },
];

async function compressImageFileToDataUrl(
  file: File,
  maxWidth: number,
  maxHeight: number
): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Failed loading image file'));
      el.src = objectUrl;
    });
    const ratio = Math.min(1, maxWidth / Math.max(1, img.width), maxHeight / Math.max(1, img.height));
    const width = Math.max(1, Math.round(img.width * ratio));
    const height = Math.max(1, Math.round(img.height * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas context unavailable');
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function extractYoutubeKeyFromText(raw: string): string {
  const trimmed = raw.trim();
  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) return trimmed;
  try {
    const u = new URL(trimmed);
    const v = u.searchParams.get('v');
    if (v && /^[A-Za-z0-9_-]{11}$/.test(v)) return v;
    const segs = u.pathname.split('/').filter(Boolean);
    const last = segs[segs.length - 1] || '';
    if (/^[A-Za-z0-9_-]{11}$/.test(last)) return last;
  } catch {
    // ignore URL parse error
  }
  return '';
}

function formatPublishedDate(val: unknown): string {
  if (!val) return '—';
  if (typeof val === 'number') return new Date(val).toLocaleString();
  if (typeof val === 'object' && val !== null) {
    const obj = val as { toMillis?: () => number; seconds?: number };
    if (typeof obj.toMillis === 'function') return new Date(obj.toMillis()).toLocaleString();
    if (typeof obj.seconds === 'number') return new Date(obj.seconds * 1000).toLocaleString();
  }
  return String(val);
}

export const UnifiedContentEditorModal: React.FC<UnifiedContentEditorModalProps> = ({
  open,
  lang,
  adminUid,
  getIdToken,
  initialWork,
  initialKind,
  isPersistedInFirestore,
  categories,
  customProfilesJson,
  onApproveIframeHost,
  onClose,
  onSaved,
  onToggleHeroPin,
}) => {
  const [persistedFlag, setPersistedFlag] = useState<boolean>(
    () => isPersistedInFirestore ?? Boolean(initialWork?.id)
  );
  const isEditing = persistedFlag;
  const [activeTab, setActiveTab] = useState<EditorTabId>('basic');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);
  const [saveErrorDetails, setSaveErrorDetails] = useState<SaveStageDetails | null>(null);
  const [modalInfo, setModalInfo] = useState<string | null>(null);

  // Core metadata fields
  const [kind, setKind] = useState<'movie' | 'series'>(initialKind);
  const [titleAr, setTitleAr] = useState('');
  const [titleEn, setTitleEn] = useState('');
  const [alternateNamesText, setAlternateNamesText] = useState('');
  const [releaseYear, setReleaseYear] = useState(2026);
  const [runtime, setRuntime] = useState(110);
  const [originalLanguage, setOriginalLanguage] = useState('en');
  const [tmdbId, setTmdbId] = useState(0);
  const [imdbId, setImdbId] = useState('');
  const [overviewAr, setOverviewAr] = useState('');
  const [overviewEn, setOverviewEn] = useState('');

  // Artwork & fallbacks
  const [posterPath, setPosterPath] = useState('');
  const [backdropPath, setBackdropPath] = useState('');
  const [heroImageUrl, setHeroImageUrl] = useState('');
  const [thumbnailUrl, setThumbnailUrl] = useState('');
  const [posterFallbackText, setPosterFallbackText] = useState('');
  const [backdropFallbackText, setBackdropFallbackText] = useState('');
  const [uploadingField, setUploadingField] = useState<string | null>(null);

  // Cast & Crew
  const [director, setDirector] = useState('');
  const [writer, setWriter] = useState('');
  const [productionCompany, setProductionCompany] = useState('');
  const [castProfiles, setCastProfiles] = useState<CastMember[]>([]);
  const [crewProfiles, setCrewProfiles] = useState<CastMember[]>([]);
  const [newCastName, setNewCastName] = useState('');
  const [newCastNameAr, setNewCastNameAr] = useState('');
  const [newCastCharacter, setNewCastCharacter] = useState('');
  const [newCastPhoto, setNewCastPhoto] = useState('');
  const [newCastTmdbPersonId, setNewCastTmdbPersonId] = useState('');
  const [lookingUpPerson, setLookingUpPerson] = useState(false);
  const [lookingUpCrew, setLookingUpCrew] = useState(false);

  // Trailers
  const [trailerKey, setTrailerKey] = useState('');
  const [trailers, setTrailers] = useState<TrailerItem[]>([]);
  const [newTrailerTitle, setNewTrailerTitle] = useState('');
  const [newTrailerUrl, setNewTrailerUrl] = useState('');
  const [newTrailerLang, setNewTrailerLang] = useState('en');
  const [newTrailerOfficial, setNewTrailerOfficial] = useState(true);
  const [previewTrailer, setPreviewTrailer] = useState<TrailerItem | null>(null);

  // Categories & ISO Countries
  const [genresText, setGenresText] = useState('');
  const [countries, setCountries] = useState<string[]>([]);
  const [originRegion, setOriginRegion] = useState<string>('foreign');
  const [isRamadan, setIsRamadan] = useState(false);

  // Publishing & Hero
  const [isDraft, setIsDraft] = useState(false);
  const [status, setStatus] = useState<ContentStatus>('Pending');
  const [isFeatured, setIsFeatured] = useState(false);

  // Audit & Locks
  const [manualOverride, setManualOverride] = useState(true);
  const [lockedFields, setLockedFields] = useState<string[]>([]);

  // Enrichment & Disambiguation
  const [enrichBusy, setEnrichBusy] = useState(false);
  const [enrichCandidates, setEnrichCandidates] = useState<EnrichCandidate[]>([]);

  // Playback Sources inside modal
  const [attachedSources, setAttachedSources] = useState<VideoSource[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [pendingSources, setPendingSources] = useState<PendingSourceDraft[]>([]);
  const [srcName, setSrcName] = useState('Server 1');
  const [srcType, setSrcType] = useState<AdminSourceType>('direct');
  const [srcUrl, setSrcUrl] = useState('');
  const [srcQuality, setSrcQuality] = useState('1080p');
  const [srcLang, setSrcLang] = useState('ar');
  const [srcSub, setSrcSub] = useState('');
  const [srcIframeMode, setSrcIframeMode] = useState<IframeCompatibilityMode>('auto');
  const [srcSandboxNote, setSrcSandboxNote] = useState('');
  const [srcDefault, setSrcDefault] = useState(false);
  const [srcTesting, setSrcTesting] = useState(false);
  const [srcTestRes, setSrcTestRes] = useState<SourceTestResult | null>(null);
  const [srcPreviewOpen, setSrcPreviewOpen] = useState(false);
  const [srcTestDiag, setSrcTestDiag] = useState<UniversalPlayerDiagnostics | null>(null);
  const [srcSaving, setSrcSaving] = useState(false);

  const hydratedIdRef = useRef<string>('');
  const persistedWorkIdRef = useRef<string | undefined>(initialWork?.id);
  const lastSaveActionRef = useRef<'save' | 'preview' | 'publish'>('publish');

  // Hydrate fields whenever modal opens or target changes
  useEffect(() => {
    if (!open) return;
    const initialPersisted = isPersistedInFirestore ?? Boolean(initialWork?.id);
    const targetKey = `${initialKind}:${initialWork?.id || 'new'}:${initialPersisted ? 'fs' : 'ext'}`;
    hydratedIdRef.current = targetKey;
    persistedWorkIdRef.current = initialWork?.id;
    setPersistedFlag(initialPersisted);

    setActiveTab('basic');
    setDirty(false);
    setModalError(null);
    setSaveErrorDetails(null);
    setModalInfo(
      !initialPersisted && initialWork?.id
        ? lang === 'ar'
          ? `عمل خارجي (${initialWork.id}) — اضغط "حفظ" أو "نشر" لإنشاء سجله الموحد في Firestore دون تكرار.`
          : `External work (${initialWork.id}) — Save or Publish to create its canonical Firestore record cleanly.`
        : null
    );
    setEnrichCandidates([]);
    setPreviewTrailer(null);
    setSrcTestRes(null);
    setPendingSources([]);

    if (initialWork) {
      setKind(initialKind);
      setTitleAr(initialWork.titleAr || '');
      setTitleEn(initialWork.titleEn || '');
      setAlternateNamesText((initialWork.alternateNames || []).join(', '));
      setReleaseYear(initialWork.releaseYear || 2026);
      setRuntime('runtime' in initialWork ? Number(initialWork.runtime || 100) : 45);
      setOriginalLanguage(initialWork.originalLanguage || 'en');
      setTmdbId(Number(initialWork.tmdbId || 0));
      setImdbId(initialWork.imdbId || '');
      setOverviewAr(initialWork.overviewAr || '');
      setOverviewEn(initialWork.overviewEn || '');

      setPosterPath(initialWork.posterPath || '');
      setBackdropPath(initialWork.backdropPath || '');
      setHeroImageUrl(initialWork.heroImageUrl || '');
      setThumbnailUrl(initialWork.thumbnailUrl || '');
      setPosterFallbackText((initialWork.posterFallbackUrls || []).join('\n'));
      setBackdropFallbackText((initialWork.backdropFallbackUrls || []).join('\n'));

      setDirector(
        initialKind === 'movie'
          ? (initialWork as Movie).director || ''
          : (initialWork as Series).creator || ''
      );
      setWriter(initialWork.writer || '');
      setProductionCompany(initialWork.productionCompany || '');

      if (initialWork.castProfiles?.length) {
        setCastProfiles(initialWork.castProfiles);
      } else if (initialWork.cast?.length) {
        setCastProfiles(
          initialWork.cast.map((name, idx) => ({
            id: `legacy_${idx}`,
            name,
            order: idx,
          }))
        );
      } else {
        setCastProfiles([]);
      }
      setCrewProfiles(Array.isArray(initialWork.crewProfiles) ? initialWork.crewProfiles : []);

      setTrailerKey(initialWork.trailerKey || '');
      setTrailers(initialWork.trailers || []);

      setGenresText((initialWork.genres || []).join(', '));
      const iso = parseCountriesToIsoList(
        initialWork.countries?.length ? initialWork.countries : initialWork.productionCountries
      );
      setCountries(iso);
      setOriginRegion(initialWork.originRegion || 'foreign');
      setIsRamadan(Boolean((initialWork as Series).isRamadan));

      setIsDraft(Boolean(initialWork.isDraft));
      setStatus(initialWork.status || 'Pending');
      setIsFeatured(Boolean(initialWork.isFeatured));
      setManualOverride(initialWork.manualOverride !== false);
      setLockedFields(initialWork.lockedFields || []);

      if (initialKind === 'movie' && (isPersistedInFirestore ?? Boolean(initialWork?.id))) {
        setSourcesLoading(true);
        fetchVideoSourcesForContent(initialWork.id, { includeInactive: true })
          .then((list) => {
            setAttachedSources(list);
            setSrcName(`Server ${list.length + 1}`);
          })
          .catch(() => setAttachedSources([]))
          .finally(() => setSourcesLoading(false));
      } else {
        setAttachedSources([]);
      }
    } else {
      setKind(initialKind);
      setTitleAr('');
      setTitleEn('');
      setAlternateNamesText('');
      setReleaseYear(2026);
      setRuntime(initialKind === 'movie' ? 110 : 45);
      setOriginalLanguage('ar');
      setTmdbId(0);
      setImdbId('');
      setOverviewAr('');
      setOverviewEn('');
      setPosterPath('');
      setBackdropPath('');
      setHeroImageUrl('');
      setThumbnailUrl('');
      setPosterFallbackText('');
      setBackdropFallbackText('');
      setDirector('');
      setWriter('');
      setProductionCompany('');
      setCastProfiles([]);
      setCrewProfiles([]);
      setTrailerKey('');
      setTrailers([]);
      setGenresText('');
      setCountries([]);
      setOriginRegion('foreign');
      setIsRamadan(false);
      setIsDraft(false);
      setStatus('Pending');
      setIsFeatured(false);
      setManualOverride(true);
      setLockedFields([]);
      setAttachedSources([]);
      setSrcName('Server 1');
      setSrcIframeMode('auto');
      setSrcSandboxNote('');
      setSrcPreviewOpen(false);
      setSrcTestDiag(null);
    }
  }, [open, initialWork, initialKind, isPersistedInFirestore, lang]);

  const markDirty = () => {
    if (!dirty) setDirty(true);
  };

  const isFieldLocked = (key: string) => lockedFields.includes(key);

  const toggleLockedField = (key: string) => {
    markDirty();
    setLockedFields((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const activeGenresList = useMemo(
    () =>
      genresText
        .split(',')
        .map((g) => g.trim())
        .filter(Boolean),
    [genresText]
  );

  const toggleGenreTag = (label: string) => {
    markDirty();
    const cur = new Set(activeGenresList.map((g) => g.toLowerCase()));
    if (cur.has(label.toLowerCase())) {
      const next = activeGenresList.filter((g) => g.toLowerCase() !== label.toLowerCase());
      setGenresText(next.join(', '));
    } else {
      setGenresText([...activeGenresList, label].join(', '));
    }
  };

  const applyEnrichedMatch = (match: Record<string, unknown>) => {
    markDirty();
    if (Number(match.tmdbId || 0) > 0) setTmdbId(Number(match.tmdbId));
    if (typeof match.imdbId === 'string' && match.imdbId) setImdbId(match.imdbId);
    if (!isFieldLocked('titleAr') && typeof match.titleAr === 'string' && match.titleAr) {
      setTitleAr(match.titleAr);
    }
    if (!isFieldLocked('titleEn') && typeof match.titleEn === 'string' && match.titleEn) {
      setTitleEn(match.titleEn);
    }
    if (!isFieldLocked('overview')) {
      if (typeof match.overviewAr === 'string' && match.overviewAr) setOverviewAr(match.overviewAr);
      if (typeof match.overviewEn === 'string' && match.overviewEn) setOverviewEn(match.overviewEn);
    }
    if (!isFieldLocked('posterPath') && typeof match.posterPath === 'string' && match.posterPath) {
      setPosterPath(match.posterPath);
    }
    if (!isFieldLocked('backdropPath') && typeof match.backdropPath === 'string' && match.backdropPath) {
      setBackdropPath(match.backdropPath);
    }
    if (Number(match.releaseYear || 0) >= 1880) setReleaseYear(Number(match.releaseYear));
    if (Number(match.runtime || 0) > 0) setRuntime(Number(match.runtime));
    if (typeof match.originalLanguage === 'string' && match.originalLanguage) {
      setOriginalLanguage(match.originalLanguage);
    }
    if (!isFieldLocked('countries') && Array.isArray(match.countries) && match.countries.length > 0) {
      const iso = parseCountriesToIsoList(match.countries as string[]);
      setCountries(iso);
      if (!isFieldLocked('originRegion') && typeof match.originRegion === 'string') {
        setOriginRegion(match.originRegion);
      }
    }
    if (!isFieldLocked('genres') && Array.isArray(match.genres) && match.genres.length > 0) {
      setGenresText((match.genres as string[]).join(', '));
    }
    if (!isFieldLocked('cast') && Array.isArray(match.castProfiles) && match.castProfiles.length > 0) {
      const pinned = castProfiles.filter((c) => c.pinned);
      const pinnedNames = new Set(pinned.map((p) => p.name.toLowerCase()));
      const incoming = (match.castProfiles as CastMember[]).filter(
        (c) => !pinnedNames.has((c.name || '').toLowerCase())
      );
      setCastProfiles([...pinned, ...incoming].slice(0, 30));
    }
    if (!isFieldLocked('cast') && Array.isArray(match.crewProfiles) && match.crewProfiles.length > 0) {
      const pinnedCrew = crewProfiles.filter((c) => c.pinned);
      const pinnedKeys = new Set(pinnedCrew.map((p) => `${(p.name || '').toLowerCase()}:${p.department || ''}`));
      const incomingCrew = (match.crewProfiles as CastMember[]).filter(
        (c) => !pinnedKeys.has(`${(c.name || '').toLowerCase()}:${c.department || ''}`)
      );
      setCrewProfiles([...pinnedCrew, ...incomingCrew].slice(0, 16));
    }
    if (typeof match.director === 'string' && match.director && !director) setDirector(match.director);
    if (typeof match.writer === 'string' && match.writer && !writer) setWriter(match.writer);
    if (typeof match.productionCompany === 'string' && match.productionCompany && !productionCompany) {
      setProductionCompany(match.productionCompany);
    }
    if (!isFieldLocked('trailers')) {
      if (typeof match.trailerKey === 'string' && match.trailerKey) {
        setTrailerKey(match.trailerKey);
      }
      if (Array.isArray(match.trailers) && match.trailers.length > 0) {
        const pinnedT = trailers.filter((t) => t.pinned);
        const mapped = (match.trailers as Array<Record<string, unknown>>).map((v, idx) => {
          const key = String(v.key || '');
          const url = String(v.url || (key ? `https://www.youtube.com/watch?v=${key}` : ''));
          return {
            id: String(v.id || `tr_${idx}_${key}`),
            title: String(v.title || 'Trailer'),
            sourceUrl: url,
            embedUrl: String(v.embedUrl || (key ? `https://www.youtube-nocookie.com/embed/${key}` : '')),
            site: 'youtube' as const,
            key,
            language: String(v.language || 'en'),
            official: Boolean(v.official),
            isPrimary: idx === 0 && pinnedT.length === 0,
            isActive: true,
          };
        });
        const existingKeys = new Set(pinnedT.map((t) => t.key || t.sourceUrl));
        setTrailers([...pinnedT, ...mapped.filter((m) => !existingKeys.has(m.key || m.sourceUrl))].slice(0, 12));
      }
    }
  };

  const handleEnrichMetadata = async (overrideTmdbId?: number) => {
    const queryTitle = titleEn.trim() || titleAr.trim();
    if (!queryTitle && !overrideTmdbId && !tmdbId) {
      setModalError(
        lang === 'ar' ? 'أدخل عنوان العمل أو رقم TMDB أولاً.' : 'Enter a title or TMDB ID first.'
      );
      return;
    }
    setEnrichBusy(true);
    setModalError(null);
    setModalInfo(null);
    try {
      const token = await getIdToken();
      const resp = await fetch('/api/metadata/enrich-work', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: queryTitle,
          titleAr: titleAr.trim(),
          year: releaseYear,
          mediaType: kind === 'series' ? 'tv' : 'movie',
          countries,
          tmdbId: overrideTmdbId ?? (overrideTmdbId === undefined && tmdbId > 0 ? tmdbId : undefined),
        }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        match?: Record<string, unknown> | null;
        candidates?: EnrichCandidate[];
        error?: string;
      };
      if (!resp.ok || json.error) {
        throw new Error(json.error || 'Metadata enrichment failed');
      }
      if (json.candidates) setEnrichCandidates(json.candidates);
      if (json.match) {
        applyEnrichedMatch(json.match);
        setModalInfo(
          lang === 'ar'
            ? 'تم جلب البيانات وتعبئة الحقول غير المقفلة بنجاح. راجع النتائج ثم اضغط حفظ.'
            : 'Metadata enriched into unlocked fields. Review and save when ready.'
        );
      } else {
        setModalInfo(
          lang === 'ar'
            ? 'لم يتم العثور على تطابق تلقائي. جرّب تعديل العنوان أو السنة.'
            : 'No automatic match found. Try refining the title or release year.'
        );
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Metadata enrichment failed');
    } finally {
      setEnrichBusy(false);
    }
  };

  const handleArtworkFileUpload = async (
    field: 'poster' | 'backdrop' | 'hero' | 'thumbnail',
    file: File | undefined
  ) => {
    if (!file) return;
    setUploadingField(field);
    setModalError(null);
    try {
      const isPoster = field === 'poster';
      const dataUrl = await compressImageFileToDataUrl(
        file,
        isPoster ? 500 : 1200,
        isPoster ? 750 : 675
      );
      const token = await getIdToken();
      const resp = await fetch('/api/admin/upload-artwork', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ dataUrl, prefix: `${kind}_${field}` }),
      });
      const res = (await resp.json()) as { ok?: boolean; url?: string; error?: string };
      if (!resp.ok || !res.url) throw new Error(res.error || 'Upload failed');
      markDirty();
      if (field === 'poster') setPosterPath(res.url);
      else if (field === 'backdrop') setBackdropPath(res.url);
      else if (field === 'hero') setHeroImageUrl(res.url);
      else setThumbnailUrl(res.url);
      setModalInfo(lang === 'ar' ? 'تم رفع الصورة وضغطها بنجاح.' : 'Artwork uploaded & optimized.');
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Image upload failed');
    } finally {
      setUploadingField(null);
    }
  };

  const handleLookupCastPerson = async () => {
    const pid = Number(newCastTmdbPersonId.trim());
    const nameQ = newCastName.trim() || newCastNameAr.trim();
    if (!pid && !nameQ) return;
    setLookingUpPerson(true);
    setModalError(null);
    try {
      const url = pid
        ? `/api/tmdb/person/${pid}`
        : `/api/tmdb/person/0?name=${encodeURIComponent(nameQ)}`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error('Person not found');
      const data = (await resp.json()) as { person?: CastMember } & Partial<CastMember>;
      const p = data.person || data;
      if (p && (p.name || p.nameAr || p.profilePath || p.tmdbPersonId)) {
        if (p.tmdbPersonId) setNewCastTmdbPersonId(String(p.tmdbPersonId));
        if (p.name && !newCastName) setNewCastName(p.name);
        if (p.nameAr && !newCastNameAr) setNewCastNameAr(p.nameAr);
        if (p.profilePath) setNewCastPhoto(p.profilePath);
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Actor lookup failed');
    } finally {
      setLookingUpPerson(false);
    }
  };

  const handleLookupCrewAndMissingCastPhotos = async () => {
    setLookingUpCrew(true);
    setModalError(null);
    try {
      const crewRequests: Array<{ name: string; role: string; department: string }> = [];
      for (const n of director.split(/[,،/]/).map((s) => s.trim()).filter(Boolean)) {
        crewRequests.push({ name: n, role: kind === 'series' ? 'Creator' : 'Director', department: 'Directing' });
      }
      for (const n of writer.split(/[,،/]/).map((s) => s.trim()).filter(Boolean)) {
        crewRequests.push({ name: n, role: 'Writer', department: 'Writing' });
      }

      const nextCrew = [...crewProfiles];
      for (const reqCrew of crewRequests) {
        const existingIdx = nextCrew.findIndex(
          (c) =>
            (c.name.toLowerCase() === reqCrew.name.toLowerCase() ||
              (c.nameAr || '').toLowerCase() === reqCrew.name.toLowerCase()) &&
            c.department === reqCrew.department
        );
        if (existingIdx >= 0 && nextCrew[existingIdx].profilePath) continue;
        try {
          const resp = await fetch(`/api/tmdb/person/0?name=${encodeURIComponent(reqCrew.name)}`);
          if (!resp.ok) continue;
          const raw = (await resp.json()) as { person?: CastMember } & Partial<CastMember>;
          const p = raw.person || raw;
          const entry: CastMember = {
            id: p.tmdbPersonId ? `tmdb_person_${p.tmdbPersonId}` : `crew_${Date.now()}_${nextCrew.length}`,
            ...(p.tmdbPersonId ? { tmdbPersonId: Number(p.tmdbPersonId) } : {}),
            name: p.name || reqCrew.name,
            ...(p.nameAr ? { nameAr: p.nameAr } : {}),
            character: reqCrew.role,
            department: reqCrew.department,
            ...(p.profilePath ? { profilePath: p.profilePath } : {}),
            order: existingIdx >= 0 ? nextCrew[existingIdx].order : nextCrew.length,
            pinned: true,
          };
          if (existingIdx >= 0) {
            nextCrew[existingIdx] = { ...nextCrew[existingIdx], ...entry };
          } else {
            nextCrew.push(entry);
          }
        } catch {
          // continue looking up remaining people
        }
      }

      // Also enrich any existing cast members that have names but are missing photos
      const nextCast = await Promise.all(
        castProfiles.map(async (member) => {
          if (member.profilePath) return member;
          const qName = (member.name || member.nameAr || '').trim();
          if (!qName && !member.tmdbPersonId) return member;
          try {
            const url = member.tmdbPersonId
              ? `/api/tmdb/person/${member.tmdbPersonId}`
              : `/api/tmdb/person/0?name=${encodeURIComponent(qName)}`;
            const resp = await fetch(url);
            if (!resp.ok) return member;
            const raw = (await resp.json()) as { person?: CastMember } & Partial<CastMember>;
            const p = raw.person || raw;
            if (!p?.profilePath && !p?.tmdbPersonId) return member;
            return {
              ...member,
              ...(p.tmdbPersonId ? { tmdbPersonId: Number(p.tmdbPersonId), id: `tmdb_person_${p.tmdbPersonId}` } : {}),
              name: member.name || p.name || qName,
              ...(p.nameAr && !member.nameAr ? { nameAr: p.nameAr } : {}),
              ...(p.profilePath ? { profilePath: p.profilePath } : {}),
            };
          } catch {
            return member;
          }
        })
      );

      markDirty();
      setCrewProfiles(nextCrew);
      setCastProfiles(nextCast);
      setModalInfo(
        lang === 'ar'
          ? 'تم البحث وتحديث صور طاقم العمل والممثلين.'
          : 'Updated cast & crew portraits from TMDB / Wikimedia.'
      );
    } finally {
      setLookingUpCrew(false);
    }
  };

  const handleAddCastMember = () => {
    const name = newCastName.trim() || newCastNameAr.trim();
    if (!name) return;
    markDirty();
    const pid = Number(newCastTmdbPersonId.trim());
    setCastProfiles((prev) => [
      ...prev,
      {
        id: pid > 0 ? `tmdb_person_${pid}` : `custom_cast_${Date.now()}`,
        tmdbPersonId: pid > 0 ? pid : undefined,
        name,
        nameAr: newCastNameAr.trim() || undefined,
        character: newCastCharacter.trim() || undefined,
        profilePath: newCastPhoto.trim() || undefined,
        order: prev.length,
        pinned: true,
      },
    ]);
    setNewCastName('');
    setNewCastNameAr('');
    setNewCastCharacter('');
    setNewCastPhoto('');
    setNewCastTmdbPersonId('');
  };

  const handleAddTrailer = () => {
    const raw = newTrailerUrl.trim();
    if (!raw) return;
    markDirty();
    const ytKey = extractYoutubeKeyFromText(raw);
    const isHls = /\.m3u8(\?|$)/i.test(raw);
    const isMp4 = /\.(mp4|webm)(\?|$)/i.test(raw);
    const site: TrailerItem['site'] = ytKey
      ? 'youtube'
      : isHls
        ? 'hls'
        : isMp4
          ? 'mp4'
          : 'embed';
    const nextItem: TrailerItem = {
      id: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: newTrailerTitle.trim() || (lang === 'ar' ? 'الإعلان الرسمي' : 'Official Trailer'),
      sourceUrl: ytKey ? `https://www.youtube.com/watch?v=${ytKey}` : raw,
      embedUrl: ytKey ? `https://www.youtube-nocookie.com/embed/${ytKey}` : raw,
      playbackUrl: isHls || isMp4 ? raw : undefined,
      site,
      key: ytKey || undefined,
      language: newTrailerLang,
      official: newTrailerOfficial,
      isPrimary: trailers.length === 0,
      pinned: true,
      isActive: true,
    };
    setTrailers((prev) => [...prev, nextItem]);
    if (!trailerKey && ytKey) setTrailerKey(ytKey);
    setNewTrailerTitle('');
    setNewTrailerUrl('');
  };

  const handleTestModalSource = async () => {
    if (!srcUrl.trim()) return;
    setSrcTesting(true);
    setSrcTestRes(null);
    try {
      const res = await testVideoSourceOnServer(srcUrl.trim(), srcType);
      setSrcTestRes(res);
    } catch (err) {
      setSrcTestRes({
        ok: false,
        isVerified: false,
        allowEmbed: false,
        verificationStatus: 'broken',
        detectedStreamType: 'external',
        normalizedUrl: srcUrl.trim(),
        message: err instanceof Error ? err.message : 'Test failed',
      });
    } finally {
      setSrcTesting(false);
    }
  };

  const handleAddSourceInsideModal = async () => {
    if (!srcUrl.trim()) return;
    const computedVerifStatus: 'valid' | 'broken' | 'external_only' | 'unverified' =
      srcTestRes &&
      !srcTestRes.ok &&
      srcTestRes.serverCheckStatus !== 'http_403_waf' &&
      srcType !== 'external'
        ? 'broken'
        : srcType === 'external'
          ? 'external_only'
          : srcType === 'embed'
            ? srcTestRes?.ok
              ? 'valid'
              : 'unverified'
            : 'valid';
    const computedVerified =
      srcType === 'direct'
        ? !srcTestRes || srcTestRes.ok || srcTestRes.serverCheckStatus === 'http_403_waf'
        : Boolean(srcTestRes?.ok);

    const existingWorkId = persistedWorkIdRef.current || initialWork?.id;
    if (persistedFlag && existingWorkId && kind === 'movie') {
      setSrcSaving(true);
      setModalError(null);
      try {
        await saveVideoSourceRecord(
          {
            contentId: existingWorkId,
            contentType: 'movie',
            tmdbId: tmdbId || initialWork?.tmdbId || 0,
            imdbId: imdbId || initialWork?.imdbId || '',
            providerName: srcName.trim() || `Server ${attachedSources.length + 1}`,
            sourceType: srcType,
            sourceUrl: srcUrl.trim(),
            quality: srcQuality,
            language: srcLang,
            subtitle: srcSub.trim(),
            iframeMode: srcIframeMode,
            sandboxNote: srcSandboxNote.trim() || undefined,
            isActive: true,
            isDefault: srcDefault,
            isVerified: computedVerified,
            verificationStatus: computedVerifStatus,
          },
          adminUid
        );
        const refreshed = await fetchVideoSourcesForContent(existingWorkId, { includeInactive: true });
        setAttachedSources(refreshed);
        setSrcUrl('');
        setSrcSub('');
        setSrcSandboxNote('');
        setSrcIframeMode('auto');
        setSrcTestRes(null);
        setSrcPreviewOpen(false);
        setSrcTestDiag(null);
        setSrcName(`Server ${refreshed.length + 1}`);
        setModalInfo(lang === 'ar' ? 'تم ربط السيرفر بالفيلم وحفظه فوراً.' : 'Playback server saved & attached.');
      } catch (err) {
        if (isSaveStageError(err)) {
          const d = err.details;
          setSaveErrorDetails(d);
          setModalError(
            `${err.message} [${d.stage} · ${d.errorCode} · ${d.collection}/${d.documentId} · ${d.authStatus} · ${d.adminStatus}]`
          );
        } else {
          setSaveErrorDetails(null);
          setModalError(err instanceof Error ? err.message : 'Failed saving source');
        }
      } finally {
        setSrcSaving(false);
      }
    } else {
      markDirty();
      setPendingSources((prev) => [
        ...prev,
        {
          tempId: `tmp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          providerName: srcName.trim() || `Server ${prev.length + 1}`,
          sourceType: srcType,
          sourceUrl: srcUrl.trim(),
          quality: srcQuality,
          language: srcLang,
          subtitle: srcSub.trim(),
          iframeMode: srcIframeMode,
          sandboxNote: srcSandboxNote.trim() || undefined,
          isDefault: srcDefault || prev.length === 0,
          isActive: true,
        },
      ]);
      setSrcUrl('');
      setSrcSub('');
      setSrcSandboxNote('');
      setSrcIframeMode('auto');
      setSrcTestRes(null);
      setSrcPreviewOpen(false);
      setSrcTestDiag(null);
      setSrcName(`Server ${pendingSources.length + 2}`);
    }
  };

  const handleSave = async (action: 'save' | 'preview' | 'publish') => {
    lastSaveActionRef.current = action;
    if (!titleAr.trim() && !titleEn.trim()) {
      setModalError(
        lang === 'ar' ? 'يرجى إدخال عنوان الفيلم أو المسلسل.' : 'Please provide an Arabic or English title.'
      );
      setActiveTab('basic');
      return;
    }
    setSaving(true);
    setModalError(null);
    setSaveErrorDetails(null);
    try {
      const normalizedIso = parseCountriesToIsoList(countries);
      const genresList = activeGenresList;
      const altNames = alternateNamesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const posterFallbacks = posterFallbackText
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const backdropFallbacks = backdropFallbackText
        .split(/[\n,]/)
        .map((s) => s.trim())
        .filter(Boolean);
      let effectiveCastProfiles = castProfiles;
      let effectiveCrewProfiles = crewProfiles;
      let effectiveDirector = director.trim();
      let effectiveWriter = writer.trim();
      let effectivePoster = posterPath.trim();
      let effectiveBackdrop = backdropPath.trim();
      let effectiveOverviewAr = overviewAr.trim();
      let effectiveOverviewEn = overviewEn.trim();
      let effectiveTmdbId = Number(tmdbId) || 0;
      let effectiveImdbId = imdbId.trim();
      let effectiveGenres = genresList;
      let effectiveCountries = normalizedIso;

      // V7.5 Automatic Cast & Crew Photo Discovery when adding/saving manually without profiles
      if (
        !isFieldLocked('cast') &&
        (effectiveCastProfiles.length === 0 || effectiveCastProfiles.every((c) => !c.profilePath) || effectiveCrewProfiles.length === 0)
      ) {
        try {
          const token = await getIdToken();
          const enrichResp = await fetch('/api/metadata/enrich-work', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            signal: AbortSignal.timeout(8000),
            body: JSON.stringify({
              title: titleEn.trim() || titleAr.trim(),
              titleAr: titleAr.trim(),
              year: releaseYear,
              mediaType: kind === 'series' ? 'tv' : 'movie',
              countries: normalizedIso,
              tmdbId: effectiveTmdbId > 0 ? effectiveTmdbId : undefined,
            }),
          });
          if (enrichResp.ok) {
            const enrichedJson = (await enrichResp.json()) as { match?: Record<string, unknown> | null };
            const m = enrichedJson.match;
            if (m) {
              if (effectiveCastProfiles.length === 0 && Array.isArray(m.castProfiles) && m.castProfiles.length > 0) {
                effectiveCastProfiles = (m.castProfiles as CastMember[]).slice(0, 24);
                setCastProfiles(effectiveCastProfiles);
              }
              if (effectiveCrewProfiles.length === 0 && Array.isArray(m.crewProfiles) && m.crewProfiles.length > 0) {
                effectiveCrewProfiles = (m.crewProfiles as CastMember[]).slice(0, 14);
                setCrewProfiles(effectiveCrewProfiles);
              }
              if (!effectiveDirector && typeof m.director === 'string' && m.director) {
                effectiveDirector = m.director;
                setDirector(m.director);
              }
              if (!effectiveWriter && typeof m.writer === 'string' && m.writer) {
                effectiveWriter = m.writer;
                setWriter(m.writer);
              }
              if (!effectivePoster && !isFieldLocked('posterPath') && typeof m.posterPath === 'string' && m.posterPath) {
                effectivePoster = m.posterPath;
              }
              if (!effectiveBackdrop && !isFieldLocked('backdropPath') && typeof m.backdropPath === 'string' && m.backdropPath) {
                effectiveBackdrop = m.backdropPath;
              }
              if (!effectiveOverviewAr && !isFieldLocked('overview') && typeof m.overviewAr === 'string' && m.overviewAr) {
                effectiveOverviewAr = m.overviewAr;
              }
              if (!effectiveOverviewEn && !isFieldLocked('overview') && typeof m.overviewEn === 'string' && m.overviewEn) {
                effectiveOverviewEn = m.overviewEn;
              }
              if (!effectiveTmdbId && Number(m.tmdbId || 0) > 0) effectiveTmdbId = Number(m.tmdbId);
              if (!effectiveImdbId && typeof m.imdbId === 'string' && m.imdbId) effectiveImdbId = m.imdbId;
              if (effectiveGenres.length === 0 && Array.isArray(m.genres) && m.genres.length > 0) {
                effectiveGenres = m.genres as string[];
              }
              if (effectiveCountries.length === 0 && Array.isArray(m.countries) && m.countries.length > 0) {
                effectiveCountries = parseCountriesToIsoList(m.countries as string[]);
              }
            }
          }
        } catch {
          // Non-blocking: proceed with manual save even if auto-discovery times out
        }
      }

      // If director/writer names exist manually without crewProfiles yet, resolve their portraits cleanly
      if ((effectiveDirector || effectiveWriter) && effectiveCrewProfiles.length === 0) {
        const manualCrewNames = [
          ...effectiveDirector.split(/[,،/]/).map((n) => ({ name: n.trim(), role: kind === 'series' ? 'Creator' : 'Director', dept: 'Directing' })),
          ...effectiveWriter.split(/[,،/]/).map((n) => ({ name: n.trim(), role: 'Writer', dept: 'Writing' })),
        ].filter((x) => x.name);
        const resolvedCrew: CastMember[] = [];
        for (const item of manualCrewNames.slice(0, 6)) {
          try {
            const pResp = await fetch(`/api/tmdb/person/0?name=${encodeURIComponent(item.name)}`, {
              signal: AbortSignal.timeout(4000),
            });
            if (pResp.ok) {
              const raw = (await pResp.json()) as { person?: CastMember } & Partial<CastMember>;
              const p = raw.person || raw;
              resolvedCrew.push({
                id: p.tmdbPersonId ? `tmdb_person_${p.tmdbPersonId}` : `crew_${resolvedCrew.length}`,
                ...(p.tmdbPersonId ? { tmdbPersonId: Number(p.tmdbPersonId) } : {}),
                name: p.name || item.name,
                ...(p.nameAr ? { nameAr: p.nameAr } : {}),
                character: item.role,
                department: item.dept,
                ...(p.profilePath ? { profilePath: p.profilePath } : {}),
                order: resolvedCrew.length,
              });
              continue;
            }
          } catch {
            // fallback without photo
          }
          resolvedCrew.push({
            id: `crew_${resolvedCrew.length}`,
            name: item.name,
            character: item.role,
            department: item.dept,
            order: resolvedCrew.length,
          });
        }
        effectiveCrewProfiles = resolvedCrew;
      }

      const castNames = effectiveCastProfiles.map((c) => c.name).filter(Boolean);
      const effectiveDraft = action === 'publish' ? false : isDraft;
      const primaryTrailer = trailers.find((t) => t.isPrimary) || trailers[0];
      const effectiveTrailerKey =
        trailerKey.trim() || primaryTrailer?.key || primaryTrailer?.embedUrl || '';

      const validSeriesRegions = new Set(['arab', 'turkish', 'korean', 'foreign', 'animation']);
      const rawComputedRegion =
        originRegion ||
        deriveOriginRegionFromCountriesAndLang(effectiveCountries, originalLanguage, effectiveGenres);
      const safeSeriesRegion = (
        validSeriesRegions.has(rawComputedRegion) ? rawComputedRegion : 'foreign'
      ) as SeriesRegion;

      const targetWorkId = initialWork?.id || persistedWorkIdRef.current;

      // Include any unsaved source currently typed into Tab 5 so clicking "Save & Publish" saves both cleanly
      const allPendingSources: PendingSourceDraft[] = [...pendingSources];
      if (kind === 'movie' && srcUrl.trim()) {
        allPendingSources.push({
          tempId: `tmp_inline_${Date.now()}`,
          providerName: srcName.trim() || `Server ${attachedSources.length + allPendingSources.length + 1}`,
          sourceType: srcType,
          sourceUrl: srcUrl.trim(),
          quality: srcQuality,
          language: srcLang,
          subtitle: srcSub.trim(),
          iframeMode: srcIframeMode,
          sandboxNote: srcSandboxNote.trim() || undefined,
          isDefault: srcDefault || (attachedSources.length === 0 && allPendingSources.length === 0),
          isActive: true,
        });
      }

      let savedId = '';
      try {
        if (kind === 'movie') {
          savedId = await upsertMovieRecord(
            {
              id: targetWorkId,
              tmdbId: effectiveTmdbId,
              imdbId: effectiveImdbId,
              titleAr: titleAr.trim() || titleEn.trim(),
              titleEn: titleEn.trim() || titleAr.trim(),
              alternateNames: altNames,
              overviewAr: effectiveOverviewAr,
              overviewEn: effectiveOverviewEn,
              posterPath: effectivePoster,
              backdropPath: effectiveBackdrop,
              heroImageUrl: heroImageUrl.trim(),
              thumbnailUrl: thumbnailUrl.trim(),
              posterFallbackUrls: posterFallbacks,
              backdropFallbackUrls: backdropFallbacks,
              releaseDate: (initialWork as Movie | null)?.releaseDate || '',
              releaseYear: Math.min(2100, Math.max(1880, Math.round(Number(releaseYear) || 2026))),
              runtime: Math.min(2000, Math.max(0, Math.round(Number(runtime) || 0))),
              voteAverage: initialWork?.voteAverage ?? 0,
              popularity: initialWork?.popularity ?? 0,
              originalLanguage: originalLanguage.trim() || 'en',
              countries: effectiveCountries.slice(0, 15),
              productionCountries: effectiveCountries.slice(0, 15).join(', '),
              originRegion: rawComputedRegion as MovieRegion,
              genres: effectiveGenres,
              cast: castNames,
              castProfiles: effectiveCastProfiles,
              crewProfiles: effectiveCrewProfiles,
              director: effectiveDirector,
              writer: effectiveWriter,
              productionCompany: productionCompany.trim(),
              trailerKey: effectiveTrailerKey,
              trailers,
              lockedFields,
              isDraft: effectiveDraft,
              status,
              viewsCount: initialWork?.viewsCount ?? 0,
              isFeatured,
              manualOverride,
            },
            { isManualEdit: true, preserveExistingStatus: false }
          );
          persistedWorkIdRef.current = savedId;
          setPersistedFlag(true);

          const failedSources: Array<{ draft: PendingSourceDraft; reason: string }> = [];
          const committedTempIds = new Set<string>();
          for (const ps of allPendingSources) {
            try {
              await saveVideoSourceRecord(
                {
                  contentId: savedId,
                  contentType: 'movie',
                  tmdbId: effectiveTmdbId,
                  imdbId: effectiveImdbId,
                  providerName: ps.providerName,
                  sourceType: ps.sourceType,
                  sourceUrl: ps.sourceUrl,
                  quality: ps.quality,
                  language: ps.language,
                  subtitle: ps.subtitle,
                  iframeMode: ps.iframeMode,
                  sandboxNote: ps.sandboxNote,
                  isActive: ps.isActive,
                  isDefault: ps.isDefault,
                  matchedTitle: titleEn.trim() || titleAr.trim(),
                  matchedYear: Math.min(2100, Math.max(1880, Math.round(Number(releaseYear) || 2026))),
                },
                adminUid
              );
              committedTempIds.add(ps.tempId);
            } catch (srcErr) {
              failedSources.push({
                draft: ps,
                reason: srcErr instanceof Error ? srcErr.message : 'Server save failed',
              });
            }
          }

          if (failedSources.length > 0) {
            setPendingSources((prev) => prev.filter((p) => !committedTempIds.has(p.tempId)));
            if (committedTempIds.size > 0) {
              const refreshed = await fetchVideoSourcesForContent(savedId, { includeInactive: true }).catch(() => attachedSources);
              setAttachedSources(refreshed);
            }
            const firstMsg = failedSources[0].reason;
            throw new Error(
              lang === 'ar'
                ? `تم حفظ بيانات العمل (${savedId}) ولكن تعذر حفظ السيرفر: ${firstMsg}. جميع تعديلاتك محفوظة في النموذج ويمكنك إعادة المحاولة دون تكرار العمل.`
                : `Work saved (${savedId}) but attaching playback server failed: ${firstMsg}. Your form edits are preserved for retry.`
            );
          }

          if (srcUrl.trim()) {
            setSrcUrl('');
            setSrcSub('');
            setSrcSandboxNote('');
            setSrcIframeMode('auto');
            setSrcTestRes(null);
            setSrcPreviewOpen(false);
            setSrcTestDiag(null);
          }
          setPendingSources([]);
        } else {
          const existingSeries = initialWork as Series | null;
          savedId = await upsertSeriesWithSeasons(
            {
              id: targetWorkId,
              tmdbId: effectiveTmdbId,
              imdbId: effectiveImdbId,
              titleAr: titleAr.trim() || titleEn.trim(),
              titleEn: titleEn.trim() || titleAr.trim(),
              alternateNames: altNames,
              overviewAr: effectiveOverviewAr,
              overviewEn: effectiveOverviewEn,
              posterPath: effectivePoster,
              backdropPath: effectiveBackdrop,
              heroImageUrl: heroImageUrl.trim(),
              thumbnailUrl: thumbnailUrl.trim(),
              posterFallbackUrls: posterFallbacks,
              backdropFallbackUrls: backdropFallbacks,
              firstAirDate: existingSeries?.firstAirDate || '',
              releaseYear: Math.min(2100, Math.max(1880, Math.round(Number(releaseYear) || 2026))),
              voteAverage: existingSeries?.voteAverage ?? 0,
              popularity: existingSeries?.popularity ?? 0,
              originalLanguage: originalLanguage.trim() || 'en',
              countries: effectiveCountries.slice(0, 15),
              productionCountries: effectiveCountries.slice(0, 15).join(', '),
              originRegion: safeSeriesRegion,
              genres: effectiveGenres,
              cast: castNames,
              castProfiles: effectiveCastProfiles,
              crewProfiles: effectiveCrewProfiles,
              creator: effectiveDirector,
              writer: effectiveWriter,
              productionCompany: productionCompany.trim(),
              seasonsCount: existingSeries?.seasonsCount || 1,
              episodesCount: existingSeries?.episodesCount || 0,
              trailerKey: effectiveTrailerKey,
              trailers,
              lockedFields,
              isDraft: effectiveDraft,
              isRamadan,
              status,
              viewsCount: existingSeries?.viewsCount ?? 0,
              isFeatured,
              manualOverride,
            },
            [],
            { isManualEdit: true, preserveExistingStatus: false }
          );
          persistedWorkIdRef.current = savedId;
          setPersistedFlag(true);
        }
      } catch (writeErr) {
        const rawMsg = writeErr instanceof Error ? writeErr.message : String(writeErr);
        try {
          const parsed = JSON.parse(rawMsg) as { error?: string; path?: string; authInfo?: { email?: string; emailVerified?: boolean } };
          if (parsed?.error) {
            const authNote = parsed.authInfo?.email
              ? ` [${parsed.authInfo.email}, verified=${String(parsed.authInfo.emailVerified)}]`
              : '';
            throw new Error(`${parsed.error}${parsed.path ? ` (${parsed.path})` : ''}${authNote}`);
          }
        } catch (parseFallback) {
          if (parseFallback !== writeErr && parseFallback instanceof Error && !parseFallback.message.startsWith('Unexpected')) {
            throw parseFallback;
          }
        }
        throw writeErr;
      }

      if (savedId && (effectiveCastProfiles.length > 0 || effectiveCrewProfiles.length > 0)) {
        void syncActorProfilesForWork({
          contentId: savedId,
          contentType: kind,
          tmdbId: effectiveTmdbId,
          titleAr: titleAr.trim() || titleEn.trim(),
          titleEn: titleEn.trim() || titleAr.trim(),
          releaseYear: Math.min(2100, Math.max(1880, Math.round(Number(releaseYear) || 2026))),
          posterPath: effectivePoster,
          backdropPath: effectiveBackdrop,
          voteAverage: initialWork?.voteAverage ?? 0,
          castProfiles: effectiveCastProfiles,
          crewProfiles: effectiveCrewProfiles,
        }).catch(() => undefined);
      }

      setDirty(false);
      onSaved(savedId, kind, action);
    } catch (err) {
      if (isSaveStageError(err)) {
        const d = err.details;
        setSaveErrorDetails(d);
        setModalError(
          `${err.message} [${d.stage} · ${d.errorCode} · ${d.collection}/${d.documentId} · ${d.authStatus} · ${d.adminStatus}]`
        );
      } else {
        setSaveErrorDetails(null);
        setModalError(err instanceof Error ? err.message : 'Save failed');
      }
    } finally {
      setSaving(false);
    }
  };

  const requestClose = () => {
    if (dirty && !saving) {
      // Inline non-blocking safeguard using explicit confirmation state banner
      setModalError(
        lang === 'ar'
          ? 'لديك تعديلات غير محفوظة! اضغط "تجاهل وإغلاق" إذا أردت الإغلاق دون حفظ.'
          : 'You have unsaved changes! Click "Discard & Close" below to exit without saving.'
      );
      setShowDiscardConfirm(true);
      return;
    }
    onClose();
  };

  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  useEffect(() => {
    if (!open) setShowDiscardConfirm(false);
  }, [open]);

  if (!open) return null;

  const tabs: Array<{ id: EditorTabId; labelAr: string; labelEn: string; icon: React.ReactNode }> = [
    { id: 'basic', labelAr: 'الأساسية', labelEn: 'Basic Info', icon: <Film className="w-3.5 h-3.5" /> },
    { id: 'artwork', labelAr: 'الصور والخلفيات', labelEn: 'Artwork', icon: <ImageIcon className="w-3.5 h-3.5" /> },
    { id: 'cast', labelAr: 'الطاقم والممثلون', labelEn: 'Cast & Crew', icon: <Users className="w-3.5 h-3.5" /> },
    { id: 'trailers', labelAr: 'الإعلانات', labelEn: 'Trailers', icon: <Video className="w-3.5 h-3.5" /> },
    { id: 'sources', labelAr: 'السيرفرات', labelEn: 'Servers', icon: <Link2 className="w-3.5 h-3.5" /> },
    { id: 'categories', labelAr: 'التصنيف والدول', labelEn: 'Categories & ISO', icon: <Globe className="w-3.5 h-3.5" /> },
    { id: 'publishing', labelAr: 'النشر والبانر', labelEn: 'Publishing & Hero', icon: <Star className="w-3.5 h-3.5" /> },
    { id: 'audit', labelAr: 'الحماية والأقفال', labelEn: 'Locks & Audit', icon: <Lock className="w-3.5 h-3.5" /> },
  ];

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4">
      <div className="w-full max-w-5xl bg-[#121212] border border-white/15 rounded-2xl shadow-2xl flex flex-col max-h-[94vh] overflow-hidden">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 border-b border-white/10 bg-[#0d0d0d]">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              {kind === 'movie' ? (
                <Film className="w-4 h-4 text-[#E50914]" />
              ) : (
                <Tv className="w-4 h-4 text-[#D4AF37]" />
              )}
              <h2 className="text-base sm:text-lg font-extrabold text-white truncate">
                {isEditing || Boolean(initialWork?.id)
                  ? lang === 'ar'
                    ? `تعديل: ${titleAr || titleEn}`
                    : `Edit: ${titleEn || titleAr}`
                  : lang === 'ar'
                    ? 'إضافة عمل جديد (المحرر الموحد)'
                    : 'Add New Content (Unified Editor)'}
              </h2>
              {!isEditing && Boolean(initialWork?.id) && (
                <span className="px-2 py-0.5 rounded bg-sky-500/20 text-sky-300 text-[10px] font-bold">
                  {lang === 'ar' ? 'خارجي (سيُحفظ محليًا)' : 'External Preview'}
                </span>
              )}
              {dirty && (
                <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-bold">
                  {lang === 'ar' ? 'تعديلات غير محفوظة' : 'Unsaved'}
                </span>
              )}
            </div>
            <p className="text-[11px] text-neutral-400 font-mono truncate mt-0.5" dir="ltr">
              {initialWork?.id ? `ID: ${persistedWorkIdRef.current || initialWork.id}` : 'New Record'} · TMDB: {tmdbId || 0} · Locks: {lockedFields.length}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={enrichBusy}
              onClick={() => void handleEnrichMetadata()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#D4AF37]/20 hover:bg-[#D4AF37]/30 border border-[#D4AF37]/40 text-[#D4AF37] text-xs font-bold disabled:opacity-50"
            >
              <Sparkles className={`w-3.5 h-3.5 ${enrichBusy ? 'animate-spin' : ''}`} />
              <span>
                {enrichBusy
                  ? lang === 'ar'
                    ? 'جاري الجلب...'
                    : 'Enriching...'
                  : lang === 'ar'
                    ? 'جلب جميع البيانات'
                    : 'Fetch All Metadata'}
              </span>
            </button>
            <button
              type="button"
              onClick={requestClose}
              className="p-2 rounded-xl bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-white"
              aria-label="Close editor"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 8-Tab Bar */}
        <div className="flex items-center gap-1.5 px-4 py-2.5 border-b border-white/10 bg-[#0b0b0b] overflow-x-auto no-scrollbar">
          {tabs.map((tabItem) => (
            <button
              key={tabItem.id}
              type="button"
              onClick={() => setActiveTab(tabItem.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-colors ${
                activeTab === tabItem.id
                  ? 'bg-[#E50914] text-white'
                  : 'bg-white/[0.04] text-neutral-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              {tabItem.icon}
              <span>{lang === 'ar' ? tabItem.labelAr : tabItem.labelEn}</span>
            </button>
          ))}
        </div>

        {/* Feedback Banners */}
        {(modalError || modalInfo) && (
          <div className="px-5 pt-3 space-y-2">
            {modalError && (
              <div className="px-3.5 py-2.5 rounded-xl bg-red-500/15 border border-red-500/30 text-red-200 text-xs space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="break-all font-medium">{modalError}</span>
                  <div className="flex items-center gap-2 shrink-0">
                    {!showDiscardConfirm && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSave(lastSaveActionRef.current)}
                        className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white font-bold disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3 h-3 ${saving ? 'animate-spin' : ''}`} />
                        <span>{lang === 'ar' ? 'إعادة المحاولة' : 'Retry Save'}</span>
                      </button>
                    )}
                    {showDiscardConfirm && (
                      <button
                        type="button"
                        onClick={onClose}
                        className="px-3 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white font-bold"
                      >
                        {lang === 'ar' ? 'تجاهل وإغلاق' : 'Discard & Close'}
                      </button>
                    )}
                  </div>
                </div>
                {saveErrorDetails && !showDiscardConfirm && (
                  <div className="p-2 rounded-lg bg-black/40 border border-red-500/20 text-[11px] font-mono text-red-100/90 space-y-1" dir="ltr">
                    <div>
                      stage={saveErrorDetails.stage} | code={saveErrorDetails.errorCode} | mode={saveErrorDetails.mode} | path={saveErrorDetails.documentPath || `${saveErrorDetails.collection}/${saveErrorDetails.documentId}`}
                    </div>
                    <div>
                      project={saveErrorDetails.projectId || '-'} | db={saveErrorDetails.databaseId || '-'} | admin={saveErrorDetails.adminStatus} | req={saveErrorDetails.requestId || '-'}
                    </div>
                    {saveErrorDetails.payloadDiagnostics && (
                      <div className="text-amber-200">
                        preflight={saveErrorDetails.payloadDiagnostics.ok ? 'PASS' : 'FAIL'} · {saveErrorDetails.payloadDiagnostics.summaryEn}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
            {modalInfo && (
              <div className="px-3.5 py-2 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-200 text-xs flex items-center justify-between gap-2">
                <span>{modalInfo}</span>
                <button type="button" onClick={() => setModalInfo(null)}>
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        )}

        {/* Disambiguation Candidates Picker (when Fetch All Metadata returns options) */}
        {enrichCandidates.length > 0 && activeTab === 'basic' && (
          <div className="mx-5 mt-3 p-3 rounded-xl bg-[#080808] border border-[#D4AF37]/30 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[#D4AF37]">
                {lang === 'ar'
                  ? 'نتائج المطابقة المقترحة — اختر النسخة الدقيقة إذا لزم:'
                  : 'Disambiguation Candidates — Pick exact match if needed:'}
              </span>
              <button
                type="button"
                onClick={() => setEnrichCandidates([])}
                className="text-[11px] text-neutral-400 hover:text-white"
              >
                {lang === 'ar' ? 'إخفاء' : 'Dismiss'}
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 max-h-36 overflow-y-auto">
              {enrichCandidates.map((c, idx) => (
                <button
                  key={`${c.tmdbId || idx}`}
                  type="button"
                  onClick={() => c.tmdbId && void handleEnrichMetadata(c.tmdbId)}
                  className={`flex items-center gap-2 p-2 rounded-lg border text-start transition-colors ${
                    Number(c.tmdbId) === Number(tmdbId)
                      ? 'bg-[#E50914]/15 border-[#E50914]'
                      : 'bg-white/[0.03] border-white/10 hover:bg-white/10'
                  }`}
                >
                  {c.posterPath && (
                    <img src={c.posterPath} alt={c.titleEn} className="w-8 h-12 rounded object-cover shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p className="text-[11px] font-bold text-white truncate">{lang === 'ar' ? c.titleAr : c.titleEn}</p>
                    <p className="text-[10px] text-neutral-400 tabular-nums">
                      {c.releaseYear || '—'} · {c.originalLanguage?.toUpperCase() || ''} · ★ {(c.voteAverage || 0).toFixed(1)}
                    </p>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* TAB 1: BASIC INFO */}
          {activeTab === 'basic' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'النوع' : 'Content Type'}
                  </label>
                  <select
                    disabled={isEditing}
                    value={kind}
                    onChange={(e) => {
                      markDirty();
                      setKind(e.target.value as 'movie' | 'series');
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white disabled:opacity-60"
                  >
                    <option value="movie">{lang === 'ar' ? 'فيلم (Movie)' : 'Movie'}</option>
                    <option value="series">{lang === 'ar' ? 'مسلسل (Series)' : 'Series'}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'سنة الإصدار' : 'Release Year'}
                  </label>
                  <input
                    type="number"
                    min={1880}
                    max={2100}
                    value={releaseYear}
                    onChange={(e) => {
                      markDirty();
                      setReleaseYear(Number(e.target.value) || 2026);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'المدة (دقيقة)' : 'Runtime (min)'}
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={2000}
                    value={runtime}
                    onChange={(e) => {
                      markDirty();
                      setRuntime(Number(e.target.value) || 0);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'اللغة الأصلية' : 'Original Language'}
                  </label>
                  <select
                    value={originalLanguage}
                    onChange={(e) => {
                      markDirty();
                      setOriginalLanguage(e.target.value);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="ar">العربية (ar)</option>
                    <option value="en">English (en)</option>
                    <option value="tr">Türkçe (tr)</option>
                    <option value="ko">한국어 (ko)</option>
                    <option value="hi">हिन्दी (hi)</option>
                    <option value="ja">日本語 (ja)</option>
                    <option value="fr">Français (fr)</option>
                    <option value="es">Español (es)</option>
                    <option value="de">Deutsch (de)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'العنوان بالعربية *' : 'Arabic Title *'}
                  </label>
                  <input
                    type="text"
                    value={titleAr}
                    onChange={(e) => {
                      markDirty();
                      setTitleAr(e.target.value);
                    }}
                    placeholder="مثال: ولاد رزق 3"
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'العنوان بالإنجليزية *' : 'English Title *'}
                  </label>
                  <input
                    type="text"
                    value={titleEn}
                    onChange={(e) => {
                      markDirty();
                      setTitleEn(e.target.value);
                    }}
                    placeholder="e.g. Sons of Rizk 3"
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'الأسماء البديلة (مفصولة بفاصلة)' : 'Alternate Names (comma separated)'}
                  </label>
                  <input
                    type="text"
                    value={alternateNamesText}
                    onChange={(e) => {
                      markDirty();
                      setAlternateNamesText(e.target.value);
                    }}
                    placeholder="Alias 1, Alias 2..."
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-neutral-400 mb-1">TMDB ID</label>
                    <input
                      type="number"
                      min={0}
                      dir="ltr"
                      value={tmdbId}
                      onChange={(e) => {
                        markDirty();
                        setTmdbId(Number(e.target.value) || 0);
                      }}
                      className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-neutral-400 mb-1">IMDb ID</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={imdbId}
                      onChange={(e) => {
                        markDirty();
                        setImdbId(e.target.value);
                      }}
                      placeholder="tt1234567"
                      className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                    />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'القصة بالعربية' : 'Arabic Overview'}
                  </label>
                  <textarea
                    rows={4}
                    value={overviewAr}
                    onChange={(e) => {
                      markDirty();
                      setOverviewAr(e.target.value);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'القصة بالإنجليزية' : 'English Overview'}
                  </label>
                  <textarea
                    rows={4}
                    value={overviewEn}
                    onChange={(e) => {
                      markDirty();
                      setOverviewEn(e.target.value);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: ARTWORK & FALLBACKS */}
          {activeTab === 'artwork' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* Poster Card */}
                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white">Poster (2:3)</span>
                    <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-white cursor-pointer">
                      <Upload className="w-3 h-3" />
                      <span>{uploadingField === 'poster' ? '...' : lang === 'ar' ? 'رفع صورة' : 'Upload File'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => void handleArtworkFileUpload('poster', e.target.files?.[0])}
                      />
                    </label>
                  </div>
                  <input
                    type="text"
                    dir="ltr"
                    value={posterPath}
                    onChange={(e) => {
                      markDirty();
                      setPosterPath(e.target.value);
                    }}
                    placeholder="https://image.tmdb.org/t/p/w500/..."
                    className="w-full bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  />
                  <div className="w-28 aspect-[2/3] rounded-lg overflow-hidden bg-neutral-900 border border-white/10">
                    <SmartImage src={posterPath} alt="Poster preview" className="w-full h-full object-cover" />
                  </div>
                </div>

                {/* Backdrop Card */}
                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-white">Backdrop (16:9)</span>
                    <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-white cursor-pointer">
                      <Upload className="w-3 h-3" />
                      <span>{uploadingField === 'backdrop' ? '...' : lang === 'ar' ? 'رفع صورة' : 'Upload File'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => void handleArtworkFileUpload('backdrop', e.target.files?.[0])}
                      />
                    </label>
                  </div>
                  <input
                    type="text"
                    dir="ltr"
                    value={backdropPath}
                    onChange={(e) => {
                      markDirty();
                      setBackdropPath(e.target.value);
                    }}
                    placeholder="https://image.tmdb.org/t/p/w1280/..."
                    className="w-full bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  />
                  <div className="w-full aspect-video rounded-lg overflow-hidden bg-neutral-900 border border-white/10">
                    <SmartImage src={backdropPath} alt="Backdrop preview" className="w-full h-full object-cover" />
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-white">Hero Banner Override (16:9)</label>
                    <label className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/10 text-[11px] text-white cursor-pointer">
                      <Upload className="w-3 h-3" />
                      <span>{uploadingField === 'hero' ? '...' : lang === 'ar' ? 'رفع' : 'Upload'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => void handleArtworkFileUpload('hero', e.target.files?.[0])}
                      />
                    </label>
                  </div>
                  <input
                    type="text"
                    dir="ltr"
                    value={heroImageUrl}
                    onChange={(e) => {
                      markDirty();
                      setHeroImageUrl(e.target.value);
                    }}
                    placeholder="Optional wide banner image..."
                    className="w-full bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  />
                </div>

                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-white">Thumbnail Override</label>
                    <label className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white/10 text-[11px] text-white cursor-pointer">
                      <Upload className="w-3 h-3" />
                      <span>{uploadingField === 'thumbnail' ? '...' : lang === 'ar' ? 'رفع' : 'Upload'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => void handleArtworkFileUpload('thumbnail', e.target.files?.[0])}
                      />
                    </label>
                  </div>
                  <input
                    type="text"
                    dir="ltr"
                    value={thumbnailUrl}
                    onChange={(e) => {
                      markDirty();
                      setThumbnailUrl(e.target.value);
                    }}
                    placeholder="Optional card thumbnail..."
                    className="w-full bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'روابط بوستر احتياطية (رابط في كل سطر)' : 'Poster Fallback URLs (one per line)'}
                  </label>
                  <textarea
                    rows={3}
                    dir="ltr"
                    value={posterFallbackText}
                    onChange={(e) => {
                      markDirty();
                      setPosterFallbackText(e.target.value);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'روابط خلفية احتياطية (رابط في كل سطر)' : 'Backdrop Fallback URLs (one per line)'}
                  </label>
                  <textarea
                    rows={3}
                    dir="ltr"
                    value={backdropFallbackText}
                    onChange={(e) => {
                      markDirty();
                      setBackdropFallbackText(e.target.value);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
              </div>
            </div>
          )}

          {/* TAB 3: CAST & CREW */}
          {activeTab === 'cast' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {kind === 'movie'
                      ? lang === 'ar'
                        ? 'المخرج'
                        : 'Director'
                      : lang === 'ar'
                        ? 'المبدع / المخرج'
                        : 'Creator'}
                  </label>
                  <input
                    type="text"
                    value={director}
                    onChange={(e) => {
                      markDirty();
                      setDirector(e.target.value);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'الكاتب / السيناريست' : 'Writer'}
                  </label>
                  <input
                    type="text"
                    value={writer}
                    onChange={(e) => {
                      markDirty();
                      setWriter(e.target.value);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'شركة الإنتاج' : 'Production Company'}
                  </label>
                  <input
                    type="text"
                    value={productionCompany}
                    onChange={(e) => {
                      markDirty();
                      setProductionCompany(e.target.value);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                </div>
                  <div className="flex items-end gap-2 sm:col-span-3">
                    <button
                      type="button"
                      disabled={lookingUpCrew}
                      onClick={() => void handleLookupCrewAndMissingCastPhotos()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#D4AF37]/20 hover:bg-[#D4AF37]/30 border border-[#D4AF37]/40 text-[#D4AF37] text-xs font-bold disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${lookingUpCrew ? 'animate-spin' : ''}`} />
                      <span>
                        {lookingUpCrew
                          ? lang === 'ar'
                            ? 'جاري جلب الصور...'
                            : 'Fetching Portraits...'
                          : lang === 'ar'
                            ? 'جلب صور المخرجين والمؤلفين والممثلين'
                            : 'Fetch Crew & Missing Cast Photos'}
                      </span>
                    </button>
                  </div>
              </div>

              {/* Directors & Writers (Crew Profiles with Portraits) */}
              {crewProfiles.length > 0 && (
                <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-2.5">
                  <p className="text-xs font-bold text-[#D4AF37]">
                    {lang === 'ar' ? `صناع العمل (المخرجون والمؤلفون) (${crewProfiles.length})` : `Directors & Writers (${crewProfiles.length})`}
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {crewProfiles.map((member, idx) => (
                      <div
                        key={`crew_${member.id}_${idx}`}
                        className="bg-[#121212] border border-white/10 rounded-xl p-2.5 flex items-center gap-3"
                      >
                        <div className="w-11 h-11 rounded-full overflow-hidden bg-neutral-900 shrink-0">
                          <SmartImage
                            src={member.profilePath}
                            alt={member.name}
                            className="w-full h-full object-cover"
                          />
                        </div>
                        <div className="flex-1 min-w-0">
                          <p className="text-xs font-bold text-white truncate">
                            {(lang === 'ar' ? member.nameAr : member.name) || member.name}
                          </p>
                          <p className="text-[10px] text-[#D4AF37] truncate">
                            {member.character || member.department || 'Crew'}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            markDirty();
                            setCrewProfiles((prev) => prev.filter((_, i) => i !== idx));
                          }}
                          className="p-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-300"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Add Cast Member Box */}
              <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white flex items-center gap-1.5">
                    <UserPlus className="w-3.5 h-3.5 text-[#E50914]" />
                    <span>{lang === 'ar' ? 'إضافة ممثل للطاقم' : 'Add Cast Member'}</span>
                  </span>
                  <button
                    type="button"
                    disabled={lookingUpPerson}
                    onClick={() => void handleLookupCastPerson()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-white disabled:opacity-40"
                  >
                    <Search className="w-3 h-3" />
                    <span>{lookingUpPerson ? '...' : lang === 'ar' ? 'بحث TMDB' : 'Lookup TMDB'}</span>
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                  <input
                    type="text"
                    value={newCastName}
                    onChange={(e) => setNewCastName(e.target.value)}
                    placeholder={lang === 'ar' ? 'الاسم بالإنجليزية' : 'Actor Name (EN)'}
                    className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={newCastNameAr}
                    onChange={(e) => setNewCastNameAr(e.target.value)}
                    placeholder={lang === 'ar' ? 'الاسم بالعربية' : 'Arabic Name'}
                    className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <input
                    type="text"
                    value={newCastCharacter}
                    onChange={(e) => setNewCastCharacter(e.target.value)}
                    placeholder={lang === 'ar' ? 'اسم الشخصية' : 'Character'}
                    className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <input
                    type="text"
                    dir="ltr"
                    value={newCastTmdbPersonId}
                    onChange={(e) => setNewCastTmdbPersonId(e.target.value)}
                    placeholder="TMDB Person ID"
                    className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  />
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      dir="ltr"
                      value={newCastPhoto}
                      onChange={(e) => setNewCastPhoto(e.target.value)}
                      placeholder="Photo URL"
                      className="w-full bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                    />
                    <button
                      type="button"
                      onClick={handleAddCastMember}
                      className="px-3 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold shrink-0"
                    >
                      <Plus className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>

              {/* Cast List */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {castProfiles.map((member, idx) => (
                  <div
                    key={`${member.id}_${idx}`}
                    className="bg-[#080808] border border-white/10 rounded-xl p-2.5 flex items-center gap-3"
                  >
                    <div className="w-11 h-11 rounded-full overflow-hidden bg-neutral-900 shrink-0">
                      <SmartImage
                        src={member.profilePath}
                        alt={member.name}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-xs font-bold text-white truncate">
                        {(lang === 'ar' ? member.nameAr : member.name) || member.name}
                      </p>
                      <p className="text-[10px] text-neutral-400 truncate">{member.character || 'Actor'}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        markDirty();
                        setCastProfiles((prev) => prev.filter((_, i) => i !== idx));
                      }}
                      className="p-1.5 rounded-lg bg-red-500/15 hover:bg-red-500/25 text-red-300"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {castProfiles.length === 0 && (
                  <p className="col-span-full text-xs text-neutral-500 text-center py-4">
                    {lang === 'ar'
                      ? 'لا يوجد ممثلون مضافون بعد. استخدم "جلب جميع البيانات" أو أضفهم يدوياً.'
                      : 'No cast profiles yet. Use Fetch All Metadata or add manually above.'}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: TRAILERS */}
          {activeTab === 'trailers' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'مفتاح YouTube الرئيسي (Trailer Key)' : 'Primary YouTube Trailer Key'}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={trailerKey}
                    onChange={(e) => {
                      markDirty();
                      setTrailerKey(e.target.value);
                    }}
                    placeholder="e.g. dQw4w9WgXcQ"
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  />
                </div>
              </div>

              <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
                <p className="text-xs font-bold text-white">
                  {lang === 'ar' ? 'إضافة إعلان ترويجي' : 'Add Trailer / Teaser'}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <input
                    type="text"
                    value={newTrailerTitle}
                    onChange={(e) => setNewTrailerTitle(e.target.value)}
                    placeholder={lang === 'ar' ? 'عنوان الإعلان' : 'Trailer Title'}
                    className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  />
                  <input
                    type="text"
                    dir="ltr"
                    value={newTrailerUrl}
                    onChange={(e) => setNewTrailerUrl(e.target.value)}
                    placeholder="YouTube URL / ID / MP4 / M3U8"
                    className="sm:col-span-2 bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                  />
                  <div className="flex gap-1.5">
                    <select
                      value={newTrailerLang}
                      onChange={(e) => setNewTrailerLang(e.target.value)}
                      className="bg-[#121212] border border-white/15 rounded-lg px-2 py-2 text-xs text-white"
                    >
                      <option value="ar">AR</option>
                      <option value="en">EN</option>
                    </select>
                    <label className="flex items-center gap-1 text-[11px] text-neutral-300 px-1">
                      <input
                        type="checkbox"
                        checked={newTrailerOfficial}
                        onChange={(e) => setNewTrailerOfficial(e.target.checked)}
                        className="accent-[#E50914]"
                      />
                      <span>Official</span>
                    </label>
                    <button
                      type="button"
                      onClick={handleAddTrailer}
                      className="px-3 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold shrink-0"
                    >
                      +
                    </button>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                {trailers.map((tr, idx) => (
                  <div
                    key={`${tr.id}_${idx}`}
                    className="bg-[#080808] border border-white/10 rounded-xl p-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-white">{tr.title || 'Trailer'}</span>
                        {tr.isPrimary && (
                          <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/20 text-[#D4AF37] text-[10px] font-bold">
                            Primary
                          </span>
                        )}
                        <span className="px-1.5 py-0.5 rounded bg-white/10 text-neutral-300 text-[10px] font-mono">
                          {tr.site || 'youtube'}
                        </span>
                      </div>
                      <p className="text-[11px] font-mono text-neutral-400 truncate" dir="ltr">
                        {tr.sourceUrl || tr.embedUrl || tr.key}
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setPreviewTrailer(previewTrailer?.id === tr.id ? null : tr)}
                        className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-xs text-white"
                      >
                        {lang === 'ar' ? 'معاينة' : 'Preview'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          markDirty();
                          setTrailers((prev) =>
                            prev.map((x, i) => ({ ...x, isPrimary: i === idx }))
                          );
                          if (tr.key) setTrailerKey(tr.key);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[#D4AF37]/15 text-[#D4AF37] text-xs font-semibold"
                      >
                        {lang === 'ar' ? 'تثبيت كرئيسي' : 'Set Primary'}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          markDirty();
                          setTrailers((prev) => prev.filter((_, i) => i !== idx));
                        }}
                        className="p-1.5 rounded-lg bg-red-500/15 text-red-300"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {previewTrailer && (
                <div className="aspect-video w-full rounded-xl overflow-hidden bg-black border border-white/15">
                  <UniversalPlayer
                    contentId={initialWork?.id || 'trailer_preview'}
                    lang={lang}
                    source={{
                      id: `trailer_prev_${previewTrailer.id}`,
                      contentId: initialWork?.id || 'preview',
                      contentType: 'movie',
                      providerId: 'trailer',
                      providerName: previewTrailer.title || 'Trailer',
                      streamType:
                        previewTrailer.site === 'hls'
                          ? 'hls'
                          : previewTrailer.site === 'mp4'
                            ? 'html5'
                            : 'youtube',
                      playbackUrl: previewTrailer.playbackUrl || previewTrailer.sourceUrl,
                      embedUrl: previewTrailer.embedUrl || previewTrailer.sourceUrl,
                      allowEmbed: true,
                      isVerified: true,
                      verificationStatus: 'valid',
                    }}
                    title={previewTrailer.title || 'Trailer Preview'}
                  />
                </div>
              )}
            </div>
          )}

          {/* TAB 5: PLAYBACK SERVERS */}
          {activeTab === 'sources' && (
            <div className="space-y-4">
              {kind === 'series' && (
                <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-xs text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>
                    {lang === 'ar'
                      ? 'سيرفرات المسلسلات تُربط على مستوى كل حلقة من تبويب "المواسم والحلقات" أو "سيرفرات المشاهدة".'
                      : 'Series servers attach per episode in the Seasons & Episodes / Video Sources tabs.'}
                  </span>
                </div>
              )}

              {kind === 'movie' && (
                <>
                  <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
                    <p className="text-xs font-bold text-white">
                      {lang === 'ar' ? 'إضافة / فحص سيرفر مشاهدة مباشر للفيلم' : 'Add & Test Playback Server'}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                      <input
                        type="text"
                        value={srcName}
                        onChange={(e) => setSrcName(e.target.value)}
                        placeholder="Server 1"
                        className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      />
                      <select
                        value={srcType}
                        onChange={(e) => setSrcType(e.target.value as AdminSourceType)}
                        className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      >
                        <option value="direct">direct (MP4 / M3U8)</option>
                        <option value="embed">embed (Iframe)</option>
                        <option value="external">external (Official)</option>
                      </select>
                      <select
                        value={srcQuality}
                        onChange={(e) => setSrcQuality(e.target.value)}
                        className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      >
                        <option value="4K">4K</option>
                        <option value="1080p">1080p</option>
                        <option value="720p">720p</option>
                        <option value="HD">HD</option>
                      </select>
                      <select
                        value={srcIframeMode}
                        onChange={(e) => setSrcIframeMode(e.target.value as IframeCompatibilityMode)}
                        className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                      >
                        <option value="auto">auto</option>
                        <option value="strict_sandbox">strict_sandbox</option>
                        <option value="relaxed_sandbox">relaxed_sandbox</option>
                        <option value="verified_unsandboxed">verified_unsandboxed</option>
                        <option value="official_external">official_external</option>
                        <option value="external_only">external_only</option>
                      </select>
                    </div>
                    <textarea
                      rows={2}
                      dir="ltr"
                      value={srcUrl}
                      onChange={(e) => {
                        const raw = e.target.value;
                        setSrcUrl(raw);
                        setSrcTestRes(null);
                        setSrcTestDiag(null);
                        const detected = detectSourceKindFromInput(raw);
                        if (detected?.suggestedAdminType) setSrcType(detected.suggestedAdminType);
                      }}
                      placeholder="https://... or <iframe src='https://...'></iframe>"
                      className="w-full bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
                    />

                    {(srcType === 'embed' ||
                      srcType === 'external' ||
                      srcIframeMode !== 'auto' ||
                      srcUrl.trim().length > 0) && (
                      <PlayerCompatibilityPanel
                        lang={lang}
                        sourceUrl={srcUrl}
                        detectedType={srcTestRes?.detectedStreamType || srcType}
                        iframeMode={srcIframeMode}
                        onIframeModeChange={(mode) => {
                          setSrcIframeMode(mode);
                          setSrcTestDiag(null);
                        }}
                        sandboxNote={srcSandboxNote}
                        onSandboxNoteChange={setSrcSandboxNote}
                        customProfilesJson={customProfilesJson}
                        serverProbeResult={srcTestRes}
                        playerDiagnostics={srcTestDiag}
                        onApproveHost={onApproveIframeHost}
                        compact
                      />
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="flex items-center gap-2 text-xs text-neutral-300">
                        <input
                          type="checkbox"
                          checked={srcDefault}
                          onChange={(e) => setSrcDefault(e.target.checked)}
                          className="accent-[#D4AF37]"
                        />
                        <span>{lang === 'ar' ? 'تعيين كسيرفر افتراضي' : 'Set as default'}</span>
                      </label>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={srcTesting || !srcUrl.trim()}
                          onClick={() => void handleTestModalSource()}
                          className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white disabled:opacity-40"
                        >
                          {srcTesting ? '...' : lang === 'ar' ? 'فحص السيرفر' : 'Test Server'}
                        </button>
                        <button
                          type="button"
                          disabled={!srcUrl.trim()}
                          onClick={() => {
                            setSrcPreviewOpen((prev) => !prev);
                            setSrcTestDiag(null);
                          }}
                          className="px-3 py-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/30 text-xs font-semibold text-sky-200 disabled:opacity-40"
                        >
                          {srcPreviewOpen
                            ? lang === 'ar'
                              ? 'إغلاق المعاينة'
                              : 'Close Preview'
                            : lang === 'ar'
                              ? 'معاينة المشغل'
                              : 'Preview Player'}
                        </button>
                        <button
                          type="button"
                          disabled={srcSaving || !srcUrl.trim()}
                          onClick={() => void handleAddSourceInsideModal()}
                          className="px-3.5 py-1.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-xs font-bold text-white disabled:opacity-40"
                        >
                          {srcSaving ? '...' : lang === 'ar' ? 'إضافة السيرفر' : 'Add Server'}
                        </button>
                      </div>
                    </div>
                    {srcTestRes && (
                      <div className="p-2.5 rounded-lg bg-black/50 border border-white/10 text-[11px] flex flex-wrap items-center justify-between gap-2">
                        <span
                          className={
                            srcTestRes.ok
                              ? 'text-emerald-300'
                              : srcTestRes.serverCheckStatus === 'http_403_waf'
                                ? 'text-sky-300'
                                : 'text-amber-300'
                          }
                        >
                          {srcTestRes.message}
                        </span>
                        <span className="font-mono text-neutral-400">
                          {srcTestRes.detectedStreamType} · HTTP {srcTestRes.statusCode || '—'}
                        </span>
                      </div>
                    )}
                    {srcPreviewOpen && srcUrl.trim() && (() => {
                      let previewInfo: ReturnType<typeof sanitizeAdminSourceInput> | null = null;
                      let previewErr = '';
                      try {
                        previewInfo = sanitizeAdminSourceInput(srcUrl.trim(), srcType);
                      } catch (err) {
                        previewErr = err instanceof Error ? err.message : 'Invalid source URL';
                      }
                      const previewSourceObj: VideoSource | null = previewInfo
                        ? {
                            id: `modal_preview_${srcIframeMode}`,
                            contentId: initialWork?.id || 'modal_preview',
                            contentType: 'movie',
                            providerId: 'manual_admin',
                            providerName: srcName || 'Preview Server',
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
                      return (
                        <div className="bg-black/60 border border-white/15 rounded-xl p-2.5 space-y-2">
                          {previewErr ? (
                            <p className="text-xs text-red-400 p-2">{previewErr}</p>
                          ) : previewSourceObj ? (
                            <UniversalPlayer
                              contentId={initialWork?.id || 'modal_preview'}
                              contentType="movie"
                              title={srcName || 'Preview Server'}
                              lang={lang}
                              source={previewSourceObj}
                              customProfilesJson={customProfilesJson}
                              isAdminTestMode
                              onPlaybackStateChange={setSrcTestDiag}
                              onSaveDomainCompatible={onApproveIframeHost}
                            />
                          ) : null}
                        </div>
                      );
                    })()}
                  </div>

                  {/* Universal Multi-Mode Importer (URL / Embed / Batch Files) */}
                  <UniversalSourceInputPanel
                    lang={lang}
                    getIdToken={getIdToken}
                    mode="vod_servers"
                    compact
                    onImportRows={async (imported: ImportedSourceRow[]) => {
                      if (isEditing && initialWork) {
                        setSrcSaving(true);
                        try {
                          for (const r of imported) {
                            await saveVideoSourceRecord(
                              {
                                contentId: initialWork.id,
                                contentType: 'movie',
                                tmdbId: tmdbId || initialWork.tmdbId || 0,
                                imdbId: imdbId || initialWork.imdbId || '',
                                providerName: r.label,
                                sourceType: r.suggestedAdminType,
                                sourceUrl: r.normalizedUrl || r.url,
                                quality: r.quality || '1080p',
                                language: r.language || 'ar',
                                iframeMode: r.iframeMode || 'auto',
                                isActive: true,
                                isDefault: attachedSources.length === 0 && imported.indexOf(r) === 0,
                                isVerified: r.testStatus === 'ok' || r.suggestedAdminType !== 'external',
                                verificationStatus:
                                  r.testStatus === 'ok'
                                    ? 'valid'
                                    : r.suggestedAdminType === 'external'
                                      ? 'external_only'
                                      : 'unverified',
                              },
                              adminUid
                            );
                          }
                          const refreshed = await fetchVideoSourcesForContent(initialWork.id, { includeInactive: true });
                          setAttachedSources(refreshed);
                          setModalInfo(
                            lang === 'ar'
                              ? `تم استيراد وحفظ ${imported.length} سيرفر للفيلم.`
                              : `Imported and saved ${imported.length} server(s).`
                          );
                        } finally {
                          setSrcSaving(false);
                        }
                      } else {
                        markDirty();
                        setPendingSources((prev) => [
                          ...prev,
                          ...imported.map((r, idx) => ({
                            tempId: `tmp_${Date.now()}_${idx}`,
                            providerName: r.label || `Server ${prev.length + idx + 1}`,
                            sourceType: r.suggestedAdminType,
                            sourceUrl: r.normalizedUrl || r.url,
                            quality: r.quality || '1080p',
                            language: r.language || 'ar',
                            subtitle: '',
                            iframeMode: (r.iframeMode || 'auto') as IframeCompatibilityMode,
                            isDefault: prev.length === 0 && idx === 0,
                            isActive: true,
                          })),
                        ]);
                      }
                    }}
                  />

                  {/* Attached / Pending Servers List */}
                  <div className="space-y-2">
                    {sourcesLoading ? (
                      <p className="text-xs text-neutral-400">{lang === 'ar' ? 'جاري تحميل السيرفرات...' : 'Loading servers...'}</p>
                    ) : attachedSources.length === 0 && pendingSources.length === 0 ? (
                      <p className="text-xs text-neutral-500">
                        {lang === 'ar' ? 'لا توجد سيرفرات مضافة لهذا الفيلم بعد.' : 'No servers attached yet.'}
                      </p>
                    ) : (
                      <>
                        {attachedSources.map((s) => (
                          <div
                            key={s.id}
                            className="bg-[#080808] border border-white/10 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-xs font-bold text-white">{s.providerName}</span>
                                <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-mono text-neutral-300">
                                  {s.streamType} · {s.quality || 'HD'}
                                </span>
                                {s.iframeMode && s.iframeMode !== 'auto' && (
                                  <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-mono">
                                    {s.iframeMode}
                                  </span>
                                )}
                                {s.isDefault && (
                                  <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/20 text-[#D4AF37] text-[10px] font-bold">
                                    Default
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] font-mono text-neutral-400 truncate" dir="ltr">
                                {s.sourceUrl || s.playbackUrl || s.embedUrl}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5">
                              {!s.isDefault && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await setDefaultVideoSource(s);
                                    if (initialWork) setAttachedSources(await fetchVideoSourcesForContent(initialWork.id, { includeInactive: true }));
                                  }}
                                  className="px-2 py-1 rounded bg-[#D4AF37]/15 text-[#D4AF37] text-[11px] font-semibold"
                                >
                                  Default
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={async () => {
                                  await toggleVideoSourceActive(s, s.isActive === false);
                                  if (initialWork) setAttachedSources(await fetchVideoSourcesForContent(initialWork.id, { includeInactive: true }));
                                }}
                                className="px-2 py-1 rounded bg-white/10 text-neutral-200 text-[11px]"
                              >
                                {s.isActive === false ? (lang === 'ar' ? 'تفعيل' : 'Enable') : (lang === 'ar' ? 'تعطيل' : 'Disable')}
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await deleteVideoSourceRecord(s);
                                  if (initialWork) setAttachedSources(await fetchVideoSourcesForContent(initialWork.id, { includeInactive: true }));
                                }}
                                className="p-1.5 rounded bg-red-500/15 text-red-300"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                        {pendingSources.map((ps) => (
                          <div
                            key={ps.tempId}
                            className="bg-[#080808] border border-[#D4AF37]/30 rounded-xl p-3 flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-xs font-bold text-[#D4AF37]">
                                  [Queued] {ps.providerName} ({ps.sourceType})
                                </span>
                                {ps.iframeMode && ps.iframeMode !== 'auto' && (
                                  <span className="px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-mono">
                                    {ps.iframeMode}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] font-mono text-neutral-400 truncate" dir="ltr">
                                {ps.sourceUrl}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => setPendingSources((prev) => prev.filter((x) => x.tempId !== ps.tempId))}
                              className="p-1.5 rounded bg-red-500/15 text-red-300"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* TAB 6: CATEGORIES & ISO COUNTRIES */}
          {activeTab === 'categories' && (
            <div className="space-y-5">
              <div>
                <label className="block text-xs font-bold text-white mb-2">
                  {lang === 'ar' ? 'دول الإنتاج (رموز ISO القياسية)' : 'Production Countries (ISO 3166-1 Alpha-2)'}
                </label>
                <CountryMultiSelect
                  lang={lang}
                  value={countries}
                  onChange={(next) => {
                    markDirty();
                    setCountries(next);
                  }}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'تصنيف القسم / المنطقة' : 'Origin Region'}
                  </label>
                  <select
                    value={originRegion}
                    onChange={(e) => {
                      const nextReg = e.target.value;
                      markDirty();
                      setOriginRegion(nextReg);
                      if (nextReg === 'arab' && !tmdbId && originalLanguage === 'en') {
                        setOriginalLanguage('ar');
                      }
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="arab">{lang === 'ar' ? 'عربي (arab)' : 'Arabic (arab)'}</option>
                    <option value="foreign">{lang === 'ar' ? 'أجنبي / عالمي (foreign)' : 'Foreign (foreign)'}</option>
                    <option value="turkish">{lang === 'ar' ? 'تركي (turkish)' : 'Turkish (turkish)'}</option>
                    <option value="korean">{lang === 'ar' ? 'كوري (korean)' : 'Korean (korean)'}</option>
                    <option value="indian">{lang === 'ar' ? 'هندي (indian)' : 'Indian (indian)'}</option>
                    <option value="animation">{lang === 'ar' ? 'أنيميشن (animation)' : 'Animation (animation)'}</option>
                    {kind === 'movie' && <option value="family">{lang === 'ar' ? 'عائلي (family)' : 'Family (family)'}</option>}
                  </select>
                </div>

                {kind === 'series' && (
                  <div className="flex items-end pb-2">
                    <label className="flex items-center gap-2 text-xs text-white cursor-pointer">
                      <input
                        type="checkbox"
                        checked={isRamadan}
                        onChange={(e) => {
                          markDirty();
                          setIsRamadan(e.target.checked);
                        }}
                        className="accent-[#E50914]"
                      />
                      <span>{lang === 'ar' ? 'مسلسل رمضاني' : 'Ramadan Series'}</span>
                    </label>
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <label className="block text-xs font-bold text-white">
                  {lang === 'ar' ? 'الأنواع والتصنيفات (Genres)' : 'Genres & Categories'}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {categories.map((c) => {
                    const label = c.nameEn;
                    const active = activeGenresList.some(
                      (g) => g.toLowerCase() === c.nameEn.toLowerCase() || g.toLowerCase() === c.nameAr.toLowerCase()
                    );
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => toggleGenreTag(label)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors ${
                          active ? 'bg-[#E50914] text-white' : 'bg-white/5 text-neutral-300 hover:bg-white/10'
                        }`}
                      >
                        {lang === 'ar' ? c.nameAr : c.nameEn}
                      </button>
                    );
                  })}
                </div>
                <input
                  type="text"
                  value={genresText}
                  onChange={(e) => {
                    markDirty();
                    setGenresText(e.target.value);
                  }}
                  placeholder="Action, Drama, Thriller..."
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                />
              </div>
            </div>
          )}

          {/* TAB 7: PUBLISHING & HERO SLIDER */}
          {activeTab === 'publishing' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'حالة النشر' : 'Publication State'}
                  </label>
                  <select
                    value={isDraft ? 'draft' : 'published'}
                    onChange={(e) => {
                      markDirty();
                      setIsDraft(e.target.value === 'draft');
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="published">{lang === 'ar' ? 'منشور للعامة' : 'Published'}</option>
                    <option value="draft">{lang === 'ar' ? 'مسودة (مخفي)' : 'Draft (Hidden)'}</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] text-neutral-400 mb-1">
                    {lang === 'ar' ? 'حالة المشاهدة' : 'Playback Status'}
                  </label>
                  <select
                    value={status}
                    onChange={(e) => {
                      markDirty();
                      setStatus(e.target.value as ContentStatus);
                    }}
                    className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
                  >
                    <option value="Available">Available</option>
                    <option value="External">External</option>
                    <option value="Pending">Pending</option>
                    <option value="Unavailable">Unavailable</option>
                  </select>
                </div>

                <div className="bg-[#080808] border border-white/10 rounded-xl p-3">
                  <span className="block text-[10px] text-neutral-400">
                    {lang === 'ar' ? 'تاريخ أول نشر (ثابت لا يتغير)' : 'First Published At (Immutable)'}
                  </span>
                  <span className="text-xs font-mono text-emerald-300 mt-1 block">
                    {formatPublishedDate(initialWork?.firstPublishedAt || initialWork?.createdAt)}
                  </span>
                </div>
              </div>

              <div className="bg-[#080808] border border-white/10 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                <label className="flex items-center gap-2.5 text-xs text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={isFeatured}
                    onChange={(e) => {
                      markDirty();
                      setIsFeatured(e.target.checked);
                    }}
                    className="accent-[#D4AF37]"
                  />
                  <span>
                    {lang === 'ar'
                      ? 'تمييز العمل كـ Featured وإظهاره في خيارات البانر'
                      : 'Mark as Featured for Hero Banner inclusion'}
                  </span>
                </label>

                {isEditing && initialWork && onToggleHeroPin && (
                  <button
                    type="button"
                    onClick={() => void onToggleHeroPin(initialWork.id, kind, true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#D4AF37]/20 hover:bg-[#D4AF37]/30 text-[#D4AF37] text-xs font-bold"
                  >
                    <Star className="w-3.5 h-3.5" />
                    <span>{lang === 'ar' ? 'تثبيت في Hero Slider' : 'Pin in Hero Slider'}</span>
                  </button>
                )}
              </div>
            </div>
          )}

          {/* TAB 8: AUDIT & FIELD LOCKS */}
          {activeTab === 'audit' && (
            <div className="space-y-4">
              <div className="bg-[#080808] border border-white/10 rounded-xl p-4 flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Shield className="w-4 h-4 text-[#D4AF37]" />
                    <span>{lang === 'ar' ? 'حماية التعديل اليدوي (Manual Override)' : 'Manual Override Protection'}</span>
                  </p>
                  <p className="text-[11px] text-neutral-400 mt-0.5">
                    {lang === 'ar'
                      ? 'عند التفعيل، لا يقوم الزاحف أو التحديث التلقائي باستبدال البيانات المعدلة يدوياً.'
                      : 'Prevents background syncs from overwriting manual edits on this item.'}
                  </p>
                </div>
                <input
                  type="checkbox"
                  checked={manualOverride}
                  onChange={(e) => {
                    markDirty();
                    setManualOverride(e.target.checked);
                  }}
                  className="w-4 h-4 accent-[#D4AF37]"
                />
              </div>

              <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
                <p className="text-xs font-bold text-white">
                  {lang === 'ar'
                    ? 'قفل الحقول الفردية (تُحفظ ولا تتأثر بالمزامنة التلقائية أو الجلب):'
                    : 'Per-Field Locks (Protected from auto-sync & metadata enrichment):'}
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {LOCKABLE_FIELDS.map((f) => {
                    const locked = lockedFields.includes(f.key);
                    return (
                      <button
                        key={f.key}
                        type="button"
                        onClick={() => toggleLockedField(f.key)}
                        className={`flex items-center justify-between px-3 py-2 rounded-lg border text-xs transition-colors ${
                          locked
                            ? 'bg-[#D4AF37]/15 border-[#D4AF37]/50 text-[#D4AF37] font-bold'
                            : 'bg-[#121212] border-white/10 text-neutral-300 hover:bg-white/5'
                        }`}
                      >
                        <span>{lang === 'ar' ? f.labelAr : f.labelEn}</span>
                        {locked && <Lock className="w-3.5 h-3.5 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-t border-white/10 bg-[#0d0d0d]">
          <div className="text-[11px] text-neutral-400">
            {pendingSources.length > 0 && (
              <span className="text-[#D4AF37]">
                {pendingSources.length} {lang === 'ar' ? 'سيرفر قيد الانتظار للحفظ' : 'queued server(s)'}
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={requestClose}
              className="px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-neutral-300 text-xs font-semibold"
            >
              {lang === 'ar' ? 'إلغاء' : 'Cancel'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave('save')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white/15 hover:bg-white/25 text-white text-xs font-bold disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{saving ? '...' : lang === 'ar' ? 'حفظ' : 'Save'}</span>
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave('preview')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#D4AF37]/20 hover:bg-[#D4AF37]/30 border border-[#D4AF37]/40 text-[#D4AF37] text-xs font-bold disabled:opacity-50"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>{lang === 'ar' ? 'حفظ ومعاينة' : 'Save & Preview'}</span>
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSave('publish')}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-50"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{saving ? '...' : lang === 'ar' ? 'حفظ ونشر' : 'Save & Publish'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
