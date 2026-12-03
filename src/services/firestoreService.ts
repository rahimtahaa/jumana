import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  where,
  writeBatch,
  type DocumentData,
  type QueryDocumentSnapshot,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import { auth, db, handleFirestoreError, OperationType, PRIMARY_ADMIN_EMAIL } from '../lib/firebase';
import {
  deriveOriginRegionFromCountriesAndLang,
  deriveSeriesRegionFromCountriesAndLang,
  parseCountriesToIsoList,
} from '../lib/countries';
import { normalizeTrailerInput, sanitizeAdminSourceInput, sanitizeLiveChannelInput } from '../lib/sourceSanitizer';
import {
  validatePayloadAgainstFirestoreRules,
  type RulesValidationResult,
} from '../lib/rulesValidator';
import {
  normalizeSearchText,
  type AdminSearchLightItem,
  type ScaledAdminSearchResult,
} from '../lib/adminSearchEngine';
export { normalizeSearchText, type AdminSearchLightItem, type ScaledAdminSearchResult };
export { validatePayloadAgainstFirestoreRules, type RulesValidationResult };
import type {
  ActorProfile,
  AdminSourceType,
  AnimeItem,
  CastMember,
  CategoryItem,
  ContentStatus,
  DiscoveryMediaItem,
  DiscoverySectionsOverviewResponse,
  Episode,
  FavoriteItem,
  FeaturedItem,
  IframeCompatibilityMode,
  ImportJobRecord,
  ImportLogRecord,
  Language,
  LiveAccessType,
  LiveChannel,
  LiveChannelCategory,
  LiveChannelServer,
  LiveHealthCategory,
  LiveStreamType,
  Movie,
  MovieRegion,
  Season,
  Series,
  SeriesRegion,
  ServerReport,
  SourceAuditLog,
  SourceTestResult,
  SystemSettings,
  TrailerItem,
  UserProfile,
  VideoProvider,
  VideoSource,
  WatchHistoryItem,
  WatchProgressItem,
} from '../types/streaming';

export function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  return cleaned || `id_${Date.now()}`;
}

function clampStr(val: unknown, max: number): string {
  return String(val ?? '').trim().slice(0, max);
}

function clampList(arr: unknown, maxItems: number, maxStrLen: number): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((x) => clampStr(x, maxStrLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

function safeNonNegNum(val: unknown, fallback = 0, maxVal?: number): number {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return maxVal !== undefined ? Math.min(maxVal, n) : n;
}

function safeReleaseYear(val: unknown, fallback = 2024): number {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.min(2100, Math.max(1880, n));
}

function normalizeTimestampField(val: unknown): unknown {
  if (!val) return serverTimestamp();
  if (typeof val === 'number') {
    return Number.isFinite(val) && val >= 0 ? val : serverTimestamp();
  }
  if (typeof val === 'object') {
    const obj = val as { toMillis?: () => number; seconds?: number; _seconds?: number };
    if (typeof obj.toMillis === 'function' || typeof obj.seconds === 'number' || typeof obj._seconds === 'number') {
      return typeof obj._seconds === 'number' && typeof obj.seconds !== 'number'
        ? Math.max(0, Math.round(obj._seconds * 1000))
        : val;
    }
  }
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms) && ms > 0 ? ms : serverTimestamp();
  }
  return serverTimestamp();
}

function stripUndefinedDeep<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    out[k] = stripUndefinedDeep(v);
  }
  return out as T;
}

const VALID_MOVIE_REGIONS = new Set<MovieRegion>([
  'arab',
  'foreign',
  'turkish',
  'korean',
  'indian',
  'animation',
  'family',
]);
function clampMovieRegion(val: unknown): MovieRegion {
  const s = String(val || '').trim().toLowerCase() as MovieRegion;
  return VALID_MOVIE_REGIONS.has(s) ? s : 'foreign';
}

const VALID_SERIES_REGIONS = new Set<SeriesRegion>(['arab', 'turkish', 'korean', 'foreign', 'animation']);
function clampSeriesRegion(val: unknown): SeriesRegion {
  const s = String(val || '').trim().toLowerCase() as SeriesRegion;
  return VALID_SERIES_REGIONS.has(s) ? s : 'foreign';
}

const VALID_CONTENT_STATUSES = new Set<ContentStatus>(['Available', 'External', 'Pending', 'Unavailable']);
function clampContentStatus(val: unknown, fallback: ContentStatus = 'Pending'): ContentStatus {
  const s = String(val || '').trim() as ContentStatus;
  return VALID_CONTENT_STATUSES.has(s) ? s : fallback;
}

export interface SaveStageDetails {
  stage: 'auth_session' | 'admin_verification' | 'payload_validation' | 'firestore_write' | 'readback_verify' | 'source_attach';
  errorCode: string;
  operationType: OperationType;
  collection: string;
  documentId: string;
  documentPath?: string;
  mode: 'create' | 'update';
  authStatus: string;
  adminStatus: string;
  projectId?: string;
  databaseId?: string;
  requestId?: string;
  payloadDiagnostics?: RulesValidationResult;
  timestamp: string;
}

export class SaveStageError extends Error {
  details: SaveStageDetails;
  constructor(message: string, details: SaveStageDetails) {
    super(message);
    this.name = 'SaveStageError';
    this.details = details;
  }
}

export function isSaveStageError(err: unknown): err is SaveStageError {
  return Boolean(err && typeof err === 'object' && (err as { name?: string }).name === 'SaveStageError' && 'details' in (err as object));
}

interface VerifiedSessionInfo {
  user: User;
  authStatus: string;
  adminStatus: string;
}

async function ensureVerifiedAdminWriteSession(
  operationPath: string,
  forceRefresh = false,
  mode: 'create' | 'update' = 'create'
): Promise<VerifiedSessionInfo> {
  const user = auth.currentUser;
  const parts = operationPath.split('/');
  const col = parts[0] || operationPath;
  const docId = parts.slice(1).join('/') || 'new';
  const nowIso = new Date().toISOString();

  if (!user) {
    throw new SaveStageError(`يجب تسجيل الدخول بحساب الإدارة قبل الحفظ (${operationPath}).`, {
      stage: 'auth_session',
      errorCode: 'AUTH_NOT_SIGNED_IN',
      operationType: OperationType.WRITE,
      collection: col,
      documentId: docId,
      mode,
      authStatus: 'signed_out',
      adminStatus: 'unknown',
      timestamp: nowIso,
    });
  }
  if (!user.emailVerified) {
    throw new SaveStageError(
      `حساب الإدارة غير موثق البريد الإلكتروني (${user.email || user.uid}) — أعد تسجيل الدخول بحساب Google موثق.`,
      {
        stage: 'auth_session',
        errorCode: 'EMAIL_NOT_VERIFIED',
        operationType: OperationType.WRITE,
        collection: col,
        documentId: docId,
        mode,
        authStatus: `signed_in_unverified(${user.email || user.uid})`,
        adminStatus: 'denied_unverified',
        timestamp: nowIso,
      }
    );
  }

  let tokenEmailVerified = Boolean(user.emailVerified);
  try {
    await user.getIdToken(forceRefresh);
    const tokenResult = await user.getIdTokenResult();
    if (typeof tokenResult.claims?.email_verified === 'boolean') {
      tokenEmailVerified = tokenResult.claims.email_verified;
    }
  } catch (tokErr) {
    throw new SaveStageError(
      `تعذر تجديد جلسة التحقق قبل الحفظ: ${tokErr instanceof Error ? tokErr.message : String(tokErr)}`,
      {
        stage: 'auth_session',
        errorCode: 'TOKEN_REFRESH_FAILED',
        operationType: OperationType.WRITE,
        collection: col,
        documentId: docId,
        mode,
        authStatus: `token_error(${user.email || user.uid})`,
        adminStatus: 'unknown',
        timestamp: nowIso,
      }
    );
  }

  const emailLower = (user.email || '').toLowerCase();
  const isPrimary = emailLower === PRIMARY_ADMIN_EMAIL.toLowerCase() && tokenEmailVerified;
  let adminStatus = isPrimary ? 'primary_admin' : 'checking_admins_doc';

  if (!isPrimary) {
    try {
      const adminSnap = await getDoc(doc(db, 'admins', user.uid));
      adminStatus = adminSnap.exists() ? 'secondary_admin_doc_verified' : 'missing_admins_doc';
    } catch {
      adminStatus = 'admins_doc_unreadable';
    }
  }

  const authStatus = `${user.email || user.uid} (verified=${String(tokenEmailVerified)})`;

  if (!tokenEmailVerified) {
    throw new SaveStageError(
      `رمز المصادقة لا يحمل حالة توثيق البريد (${authStatus}). أعد تسجيل الدخول أو حدّث الجلسة.`,
      {
        stage: 'auth_session',
        errorCode: 'TOKEN_EMAIL_UNVERIFIED',
        operationType: OperationType.WRITE,
        collection: col,
        documentId: docId,
        mode,
        authStatus,
        adminStatus,
        timestamp: nowIso,
      }
    );
  }

  if (adminStatus === 'missing_admins_doc') {
    throw new SaveStageError(
      `الحساب (${user.email || user.uid}) لا يملك سجل صلاحيات إدارية في /admins/${user.uid}. اطلب من المسؤول الرئيسي تفعيل صلاحيته من تبويب المستخدمين.`,
      {
        stage: 'admin_verification',
        errorCode: 'ADMIN_DOC_MISSING',
        operationType: OperationType.WRITE,
        collection: col,
        documentId: docId,
        mode,
        authStatus,
        adminStatus,
        timestamp: nowIso,
      }
    );
  }

  return { user, authStatus, adminStatus };
}

function assertAuthenticatedWriteSession(operationPath: string): void {
  const user = auth.currentUser;
  if (!user) {
    throw new Error(`يجب تسجيل الدخول بحساب الإدارة قبل الحفظ (${operationPath}).`);
  }
  if (!user.emailVerified) {
    throw new Error(`حساب الإدارة غير موثق البريد الإلكتروني (${user.email || user.uid}) — أعد تسجيل الدخول بحساب Google موثق.`);
  }
}

function makeRequestId(prefix = 'cmx'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

async function runAdminWriteWithRetry<T>(
  meta: {
    collection: string;
    documentId: string;
    operationType: OperationType;
    mode: 'create' | 'update';
    payloadValidation?: RulesValidationResult;
    requestId?: string;
  },
  fn: () => Promise<T>
): Promise<T> {
  const path = `${meta.collection}/${meta.documentId}`;
  const reqId = meta.requestId || makeRequestId('write');
  const projectId = firebaseConfig.projectId || 'unknown';
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  let session = await ensureVerifiedAdminWriteSession(path, false, meta.mode);
  try {
    return await fn();
  } catch (firstErr) {
    if (isSaveStageError(firstErr)) throw firstErr;
    const rawMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
    const code = (firstErr as { code?: string })?.code || '';
    const isPermOrAuth =
      code.includes('permission-denied') ||
      code.includes('unauthenticated') ||
      /missing or insufficient permissions|permission-denied|unauthenticated/i.test(rawMsg);

    if (isPermOrAuth) {
      try {
        session = await ensureVerifiedAdminWriteSession(path, true, meta.mode);
        return await fn();
      } catch (retryErr) {
        if (isSaveStageError(retryErr)) throw retryErr;
        const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        const retryCode = (retryErr as { code?: string })?.code || 'permission-denied';
        throw new SaveStageError(
          `فشل الحفظ (${path}): ${retryMsg}`,
          {
            stage: 'firestore_write',
            errorCode: retryCode,
            operationType: meta.operationType,
            collection: meta.collection,
            documentId: meta.documentId,
            documentPath: path,
            mode: meta.mode,
            authStatus: session.authStatus,
            adminStatus: session.adminStatus,
            projectId,
            databaseId,
            requestId: reqId,
            payloadDiagnostics: meta.payloadValidation,
            timestamp: new Date().toISOString(),
          }
        );
      }
    }

    throw new SaveStageError(
      `فشل الحفظ (${path}): ${rawMsg}`,
      {
        stage: 'firestore_write',
        errorCode: code || 'FIRESTORE_WRITE_ERROR',
        operationType: meta.operationType,
        collection: meta.collection,
        documentId: meta.documentId,
        documentPath: path,
        mode: meta.mode,
        authStatus: session.authStatus,
        adminStatus: session.adminStatus,
        projectId,
        databaseId,
        requestId: reqId,
        payloadDiagnostics: meta.payloadValidation,
        timestamp: new Date().toISOString(),
      }
    );
  }
}

function assertValidPayloadOrThrow(
  kind: 'movie' | 'series' | 'videoSource',
  mode: 'create' | 'update',
  documentId: string,
  payload: Record<string, unknown>,
  existingDoc?: Record<string, unknown> | null,
  requestId?: string
): RulesValidationResult {
  const result = validatePayloadAgainstFirestoreRules(kind, mode, documentId, payload, existingDoc);
  if (!result.ok) {
    const col = kind === 'movie' ? 'movies' : kind === 'series' ? 'series' : 'videoSources';
    throw new SaveStageError(
      `فشل التحقق المسبق من قواعد الحفظ (${result.documentPath}): ${result.summaryAr}`,
      {
        stage: 'payload_validation',
        errorCode: 'RULES_PREFLIGHT_REJECTED',
        operationType: OperationType.WRITE,
        collection: col,
        documentId,
        documentPath: result.documentPath,
        mode,
        authStatus: auth.currentUser?.email || auth.currentUser?.uid || 'unknown',
        adminStatus: 'preflight_check',
        projectId: firebaseConfig.projectId || 'unknown',
        databaseId: firebaseConfig.firestoreDatabaseId || '(default)',
        requestId: requestId || makeRequestId('preflight'),
        payloadDiagnostics: result,
        timestamp: new Date().toISOString(),
      }
    );
  }
  return result;
}

async function verifyWritePersisted(
  collectionName: string,
  documentId: string,
  mode: 'create' | 'update'
): Promise<void> {
  try {
    const snap = await getDocFromServer(doc(db, collectionName, documentId));
    if (!snap.exists()) {
      throw new SaveStageError(
        `لم يتم العثور على المستند بعد الحفظ على الخادم (${collectionName}/${documentId}).`,
        {
          stage: 'readback_verify',
          errorCode: 'READBACK_NOT_FOUND',
          operationType: OperationType.GET,
          collection: collectionName,
          documentId,
          mode,
          authStatus: auth.currentUser?.email || auth.currentUser?.uid || 'unknown',
          adminStatus: 'verified_write_attempt',
          timestamp: new Date().toISOString(),
        }
      );
    }
  } catch (err) {
    if (isSaveStageError(err)) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (/offline/i.test(msg)) return;
    throw new SaveStageError(
      `تعذر التحقق من تثبيت المستند على الخادم (${collectionName}/${documentId}): ${msg}`,
      {
        stage: 'readback_verify',
        errorCode: (err as { code?: string })?.code || 'READBACK_FAILED',
        operationType: OperationType.GET,
        collection: collectionName,
        documentId,
        mode,
        authStatus: auth.currentUser?.email || auth.currentUser?.uid || 'unknown',
        adminStatus: 'verified_write_attempt',
        timestamp: new Date().toISOString(),
      }
    );
  }
}

function sanitizeCastProfiles(arr: unknown): CastMember[] {
  if (!Array.isArray(arr)) return [];
  const out: CastMember[] = [];
  for (const item of arr.slice(0, 35)) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<CastMember>;
    const name = clampStr(raw.name, 120);
    if (!name) continue;
    out.push({
      id: raw.id ?? name,
      ...(Number(raw.tmdbPersonId) > 0 ? { tmdbPersonId: Number(raw.tmdbPersonId) } : {}),
      name,
      ...(raw.nameAr ? { nameAr: clampStr(raw.nameAr, 120) } : {}),
      ...(raw.character ? { character: clampStr(raw.character, 150) } : {}),
      ...(raw.profilePath ? { profilePath: clampStr(raw.profilePath, 800) } : {}),
      ...(typeof raw.order === 'number' ? { order: raw.order } : {}),
      ...(raw.department ? { department: clampStr(raw.department, 80) } : {}),
      ...(typeof raw.popularity === 'number' ? { popularity: raw.popularity } : {}),
      ...(raw.pinned !== undefined ? { pinned: Boolean(raw.pinned) } : {}),
    });
  }
  return out;
}

function sanitizeTrailers(arr: unknown): TrailerItem[] {
  if (!Array.isArray(arr)) return [];
  const out: TrailerItem[] = [];
  const seen = new Set<string>();
  for (const item of arr.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;
    const raw = item as Partial<TrailerItem>;
    const rawUrl = clampStr(raw.sourceUrl || raw.embedUrl || raw.playbackUrl || raw.key, 1000);
    if (!rawUrl) continue;
    const norm = normalizeTrailerInput(rawUrl);
    const dedupe = norm.key || norm.embedUrl || norm.playbackUrl || rawUrl;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    out.push({
      id: clampStr(raw.id, 80) || `tr_${out.length + 1}_${Date.now()}`,
      title: clampStr(raw.title || raw.label || 'Trailer', 160),
      label: clampStr(raw.label || raw.title || 'Trailer', 80),
      sourceUrl: norm.sourceUrl || rawUrl,
      embedUrl: norm.embedUrl || raw.embedUrl || '',
      playbackUrl: norm.playbackUrl || raw.playbackUrl || '',
      site: norm.site || raw.site || 'youtube',
      key: norm.key || raw.key || '',
      language: clampStr(raw.language || 'en', 16),
      official: Boolean(raw.official),
      isPrimary: Boolean(raw.isPrimary),
      pinned: Boolean(raw.pinned),
      isActive: raw.isActive !== false,
    });
  }
  return out;
}

export const DEFAULT_CATEGORIES: Array<Omit<CategoryItem, 'id'>> = [
  { slug: 'action', nameAr: 'أكشن', nameEn: 'Action', tmdbGenreId: 28, mediaType: 'both', sortOrder: 1, isActive: true },
  { slug: 'adventure', nameAr: 'مغامرات', nameEn: 'Adventure', tmdbGenreId: 12, mediaType: 'both', sortOrder: 2, isActive: true },
  { slug: 'scifi', nameAr: 'خيال علمي', nameEn: 'Sci-Fi', tmdbGenreId: 878, mediaType: 'both', sortOrder: 3, isActive: true },
  { slug: 'horror', nameAr: 'رعب', nameEn: 'Horror', tmdbGenreId: 27, mediaType: 'movie', sortOrder: 4, isActive: true },
  { slug: 'comedy', nameAr: 'كوميديا', nameEn: 'Comedy', tmdbGenreId: 35, mediaType: 'both', sortOrder: 5, isActive: true },
  { slug: 'drama', nameAr: 'دراما', nameEn: 'Drama', tmdbGenreId: 18, mediaType: 'both', sortOrder: 6, isActive: true },
  { slug: 'romance', nameAr: 'رومانسي', nameEn: 'Romance', tmdbGenreId: 10749, mediaType: 'both', sortOrder: 7, isActive: true },
  { slug: 'animation', nameAr: 'أنيميشن', nameEn: 'Animation', tmdbGenreId: 16, mediaType: 'both', sortOrder: 8, isActive: true },
  { slug: 'family', nameAr: 'عائلي', nameEn: 'Family', tmdbGenreId: 10751, mediaType: 'both', sortOrder: 9, isActive: true },
];

export const DEFAULT_PROVIDERS: Array<Omit<VideoProvider, 'id'>> = [
  {
    name: 'Internet Archive Official',
    providerKey: 'internet_archive',
    type: 'internet_archive',
    apiBaseUrl: 'https://archive.org/advancedsearch.php',
    requiresApiKey: false,
    supportsEmbed: true,
    isEnabled: true,
    priority: 1,
    description: 'Official public-domain & Creative Commons feature film archive (direct MP4/HLS & embed).',
  },
  {
    name: 'YouTube Official Embeds',
    providerKey: 'youtube_official',
    type: 'youtube',
    apiBaseUrl: 'https://www.googleapis.com/youtube/v3',
    envSecretName: 'YOUTUBE_API_KEY',
    requiresApiKey: true,
    supportsEmbed: true,
    isEnabled: true,
    priority: 2,
    description: 'YouTube Data API v3 for licensed full-length embeddable releases (excludes trailers).',
  },
];

export const DEFAULT_SETTINGS: SystemSettings = {
  platformName: 'CineMax',
  platformTaglineAr: 'منصة البث السينمائية الفاخرة',
  platformTaglineEn: 'Premium Cinematic Streaming',
  brandLogoUrl: '',
  brandPrimaryRed: '#E50914',
  introEnabled: true,
  introLandscapeUrl: '/assets/aistudio/20261128_180035_UTC_0_65ff2f4d.mp4',
  introPortraitUrl: '/assets/aistudio/20261128_173817_UTC_0_6ba34988.mp4',
  introMutedDefault: true,
  introSkipEnabled: true,
  introMaxWaitMs: 8000,
  heroAutoAdvanceMs: 8000,
  cacheVersion: '1',
  adsEnabled: false,
  adsenseClientId: '',
  adsenseSlotHome: '',
  adsenseSlotCategory: '',
  adsenseSlotDetails: '',
  autoDiscoveryEnabled: true,
  defaultLanguage: 'ar',
};

// User Profile & Auth Sync
export async function syncUserProfile(user: User, preferredLang: Language = 'ar'): Promise<UserProfile> {
  const userPath = `users/${user.uid}`;
  const privatePath = `users/${user.uid}/private/info`;
  const isPrimaryAdmin = user.email?.toLowerCase() === PRIMARY_ADMIN_EMAIL.toLowerCase() && user.emailVerified;

  try {
    const userRef = doc(db, 'users', user.uid);
    const snap = await getDoc(userRef);

    let hasAdminDoc = false;
    let role: 'user' | 'admin' = isPrimaryAdmin ? 'admin' : 'user';
    if (!isPrimaryAdmin) {
      try {
        const adminSnap = await getDoc(doc(db, 'admins', user.uid));
        if (adminSnap.exists()) {
          hasAdminDoc = true;
          role = 'admin';
        }
      } catch {
        // Not an admin
      }
    }

    if (!snap.exists()) {
      const profilePayload = {
        uid: user.uid,
        displayName: clampStr(user.displayName || user.email?.split('@')[0] || 'Viewer', 100),
        photoURL: clampStr(user.photoURL || '', 1000),
        preferredLang,
        role,
        isBanned: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      await setDoc(userRef, profilePayload);

      if (user.email) {
        await setDoc(doc(db, 'users', user.uid, 'private', 'info'), {
          uid: user.uid,
          email: clampStr(user.email, 254),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }

      return {
        uid: user.uid,
        displayName: profilePayload.displayName,
        photoURL: profilePayload.photoURL,
        preferredLang,
        role,
        isBanned: false,
        email: user.email || undefined,
      };
    }

    const existing = snap.data() as UserProfile;
    let privateEmail = user.email || undefined;
    try {
      const privSnap = await getDoc(doc(db, 'users', user.uid, 'private', 'info'));
      if (privSnap.exists()) {
        privateEmail = (privSnap.data() as { email?: string }).email;
      } else if (user.email) {
        await setDoc(doc(db, 'users', user.uid, 'private', 'info'), {
          uid: user.uid,
          email: clampStr(user.email, 254),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // ignore if unreadable
    }

    const resolvedRole: 'user' | 'admin' =
      isPrimaryAdmin || hasAdminDoc ? 'admin' : existing.role || role;

    return {
      ...existing,
      role: resolvedRole,
      email: privateEmail,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${userPath} / ${privatePath}`);
  }
}

export async function updateUserProfileSettings(
  uid: string,
  updates: { displayName?: string; photoURL?: string; preferredLang?: Language }
): Promise<void> {
  const path = `users/${uid}`;
  try {
    const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
    if (updates.displayName !== undefined) payload.displayName = clampStr(updates.displayName, 100) || 'Viewer';
    if (updates.photoURL !== undefined) payload.photoURL = clampStr(updates.photoURL, 1000);
    if (updates.preferredLang !== undefined) payload.preferredLang = updates.preferredLang;
    await updateDoc(doc(db, 'users', uid), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function listAllUsers(): Promise<UserProfile[]> {
  try {
    const snap = await getDocs(collection(db, 'users'));
    return snap.docs.map((d) => ({ ...(d.data() as UserProfile), uid: d.id }));
  } catch (error) {
    const code = (error as { code?: string })?.code || '';
    const msg = error instanceof Error ? error.message : String(error);
    if (code.includes('permission-denied') || /insufficient permissions/i.test(msg)) {
      console.warn('listAllUsers skipped for non-primary token; use single-UID lookup in Users tab.');
      return [];
    }
    handleFirestoreError(error, OperationType.LIST, 'users');
  }
}

export interface AdminUidInspectionResult {
  uid: string;
  hasUserDoc: boolean;
  displayName?: string;
  userRole?: 'user' | 'admin';
  isBanned?: boolean;
  hasAdminDoc: boolean;
  grantedBy?: string;
}

export async function inspectUserAdminStatusByUid(rawUid: string): Promise<AdminUidInspectionResult> {
  const uid = sanitizeId(rawUid.trim());
  const [uSnap, aSnap] = await Promise.all([
    getDoc(doc(db, 'users', uid)).catch(() => null),
    getDoc(doc(db, 'admins', uid)).catch(() => null),
  ]);
  const uData = uSnap && uSnap.exists() ? (uSnap.data() as Partial<UserProfile>) : null;
  const aData = aSnap && aSnap.exists() ? (aSnap.data() as { grantedBy?: string }) : null;
  return {
    uid,
    hasUserDoc: Boolean(uData),
    displayName: uData?.displayName,
    userRole: uData?.role,
    isBanned: uData?.isBanned,
    hasAdminDoc: Boolean(aData),
    grantedBy: aData?.grantedBy,
  };
}

export async function grantOrRevokeAdminByUid(
  rawUid: string,
  makeAdmin: boolean,
  grantedByUid: string
): Promise<AdminUidInspectionResult> {
  const targetUid = sanitizeId(rawUid.trim());
  await ensureVerifiedAdminWriteSession(`admins/${targetUid}`, false, makeAdmin ? 'create' : 'update');
  const userRef = doc(db, 'users', targetUid);
  const adminRef = doc(db, 'admins', targetUid);
  const uSnap = await getDoc(userRef).catch(() => null);

  if (makeAdmin) {
    await setDoc(adminRef, {
      uid: targetUid,
      grantedBy: clampStr(grantedByUid, 128),
      createdAt: serverTimestamp(),
    });
  } else {
    await deleteDoc(adminRef);
  }

  if (uSnap && uSnap.exists()) {
    await updateDoc(userRef, {
      role: makeAdmin ? 'admin' : 'user',
      updatedAt: serverTimestamp(),
    });
  }

  try {
    const tok = await auth.currentUser?.getIdToken().catch(() => '');
    if (tok) {
      await fetch('/api/admin/auth/invalidate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tok}`,
        },
        body: JSON.stringify({ uid: targetUid }),
      }).catch(() => undefined);
    }
  } catch {
    // non-fatal cache invalidation
  }

  return await inspectUserAdminStatusByUid(targetUid);
}

export async function toggleUserBan(targetUid: string, isBanned: boolean): Promise<void> {
  try {
    await updateDoc(doc(db, 'users', targetUid), {
      isBanned,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUid}`);
  }
}

export async function toggleUserAdminRole(
  targetUid: string,
  makeAdmin: boolean,
  grantedByUid: string
): Promise<void> {
  try {
    await grantOrRevokeAdminByUid(targetUid, makeAdmin, grantedByUid);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${targetUid}`);
  }
}

export interface AdminDiagnosticsStep {
  key: string;
  scope: 'live' | 'preflight' | 'config';
  labelAr: string;
  labelEn: string;
  ok: boolean;
  detail: string;
  errorCode?: string;
  failedPath?: string;
}

export interface AdminWriteDiagnosticsReport {
  checkedAt: string;
  overallOk: boolean;
  email: string;
  uid: string;
  adminRole: string;
  serverVerifiedAdmin: boolean;
  projectId: string;
  databaseId: string;
  requestId: string;
  targetTestDocPath: string;
  targetTestDocExists: boolean | null;
  targetTestMode: 'create' | 'update' | 'unknown';
  failedStage?: string;
  errorCode?: string;
  failedDocumentPath?: string;
  steps: AdminDiagnosticsStep[];
}

export async function runAdminWriteDiagnostics(): Promise<AdminWriteDiagnosticsReport> {
  const user = auth.currentUser;
  const steps: AdminDiagnosticsStep[] = [];
  const checkedAt = new Date().toISOString();
  const projectId = firebaseConfig.projectId || 'unknown';
  const databaseId = firebaseConfig.firestoreDatabaseId || '(default)';
  let requestId = makeRequestId('diag');
  const targetTestDocPath = 'movies/tmdb_movie_1137888';
  let targetTestDocExists: boolean | null = null;
  let targetTestMode: 'create' | 'update' | 'unknown' = 'unknown';
  let serverVerifiedAdmin = false;
  let adminRole = 'none';
  let failedStage: string | undefined;
  let errorCode: string | undefined;
  let failedDocumentPath: string | undefined;

  if (!user) {
    return {
      checkedAt,
      overallOk: false,
      email: 'signed-out',
      uid: 'none',
      adminRole: 'signed_out',
      serverVerifiedAdmin: false,
      projectId,
      databaseId,
      requestId,
      targetTestDocPath,
      targetTestDocExists: null,
      targetTestMode: 'unknown',
      failedStage: 'auth_session',
      errorCode: 'AUTH_NOT_SIGNED_IN',
      steps: [
        {
          key: 'auth_signed_in',
          scope: 'live',
          labelAr: '1. جلسة Firebase Auth',
          labelEn: '1. Firebase Auth Session',
          ok: false,
          detail: 'لم يتم تسجيل الدخول في المتصفح حاليًا.',
          errorCode: 'AUTH_NOT_SIGNED_IN',
        },
      ],
    };
  }

  const emailLower = (user.email || '').toLowerCase();
  const authOk = Boolean(user.emailVerified);
  steps.push({
    key: 'auth_signed_in',
    scope: 'live',
    labelAr: '1. حساب المستخدم وتوثيق البريد',
    labelEn: '1. Auth User & Email Verification',
    ok: authOk,
    detail: `uid=${user.uid} · email=${user.email || 'none'} · emailVerified=${String(user.emailVerified)}`,
    ...(authOk ? {} : { errorCode: 'EMAIL_NOT_VERIFIED' }),
  });
  if (!authOk && !failedStage) {
    failedStage = 'auth_session';
    errorCode = 'EMAIL_NOT_VERIFIED';
  }

  let tokenVerified = false;
  let idToken = '';
  try {
    idToken = await user.getIdToken(true);
    const res = await user.getIdTokenResult();
    tokenVerified = Boolean(res.claims?.email_verified);
    steps.push({
      key: 'id_token_claims',
      scope: 'live',
      labelAr: '2. تجديد ID Token وفحص Claims',
      labelEn: '2. Fresh ID Token Claims',
      ok: tokenVerified,
      detail: `claims.email=${String(res.claims?.email || 'none')} · claims.email_verified=${String(tokenVerified)}`,
      ...(tokenVerified ? {} : { errorCode: 'TOKEN_EMAIL_UNVERIFIED' }),
    });
    if (!tokenVerified && !failedStage) {
      failedStage = 'auth_session';
      errorCode = 'TOKEN_EMAIL_UNVERIFIED';
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    steps.push({
      key: 'id_token_claims',
      scope: 'live',
      labelAr: '2. تجديد ID Token وفحص Claims',
      labelEn: '2. Fresh ID Token Claims',
      ok: false,
      detail: msg,
      errorCode: 'TOKEN_REFRESH_FAILED',
    });
    if (!failedStage) {
      failedStage = 'auth_session';
      errorCode = 'TOKEN_REFRESH_FAILED';
    }
  }

  steps.push({
    key: 'firebase_target_config',
    scope: 'config',
    labelAr: '3. معرف المشروع وقاعدة البيانات المستهدفة',
    labelEn: '3. Target Firebase Project & Firestore DB',
    ok: Boolean(projectId && databaseId),
    detail: `projectId=${projectId} · databaseId=${databaseId}`,
  });

  const isPrimary = emailLower === PRIMARY_ADMIN_EMAIL.toLowerCase();
  let hasAdminDoc = false;
  let userDocRole = 'unknown';
  try {
    const [aSnap, uSnap] = await Promise.all([
      getDocFromServer(doc(db, 'admins', user.uid)),
      getDocFromServer(doc(db, 'users', user.uid)).catch(() => null),
    ]);
    hasAdminDoc = aSnap.exists();
    if (uSnap && uSnap.exists()) {
      userDocRole = String((uSnap.data() as { role?: string })?.role || 'user');
    }
    const adminRuleOk = (isPrimary && tokenVerified) || (hasAdminDoc && tokenVerified);
    adminRole = isPrimary
      ? 'primary_admin'
      : hasAdminDoc
        ? 'secondary_admin (/admins verified)'
        : `user (users.role=${userDocRole}, missing /admins/${user.uid})`;
    steps.push({
      key: 'admin_rule_match',
      scope: 'live',
      labelAr: '4. تطابق صلاحية الأدمن في القواعد (/admins/{uid})',
      labelEn: '4. Admin Role & /admins/{uid} Check',
      ok: adminRuleOk,
      detail: isPrimary
        ? `Primary Admin (${user.email}) · adminsDoc=${String(hasAdminDoc)} · usersRole=${userDocRole}`
        : `Secondary Admin · admins/${user.uid}=${hasAdminDoc ? 'EXISTS' : 'MISSING'} · users.role=${userDocRole}`,
      ...(adminRuleOk ? {} : { errorCode: 'ADMIN_RULE_MISMATCH', failedPath: `admins/${user.uid}` }),
    });
    if (!adminRuleOk && !failedStage) {
      failedStage = 'admin_verification';
      errorCode = 'ADMIN_DOC_MISSING';
      failedDocumentPath = `admins/${user.uid}`;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    steps.push({
      key: 'admin_rule_match',
      scope: 'live',
      labelAr: '4. تطابق صلاحية الأدمن في القواعد (/admins/{uid})',
      labelEn: '4. Admin Role & /admins/{uid} Check',
      ok: false,
      detail: msg,
      errorCode: (err as { code?: string })?.code || 'ADMIN_CHECK_ERROR',
      failedPath: `admins/${user.uid}`,
    });
    if (!failedStage) {
      failedStage = 'admin_verification';
      errorCode = (err as { code?: string })?.code || 'ADMIN_CHECK_ERROR';
      failedDocumentPath = `admins/${user.uid}`;
    }
  }

  try {
    const resp = await fetch('/api/admin/auth/status', {
      headers: idToken ? { Authorization: `Bearer ${idToken}` } : {},
    });
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      adminSource?: string;
      requestId?: string;
      error?: string;
    };
    if (body.requestId) requestId = body.requestId;
    serverVerifiedAdmin = Boolean(resp.ok && body.ok);
    steps.push({
      key: 'backend_admin_status',
      scope: 'live',
      labelAr: '5. تحقق خادم Express (/api/admin/auth/status)',
      labelEn: '5. Express Backend Admin Verification',
      ok: serverVerifiedAdmin,
      detail: serverVerifiedAdmin
        ? `HTTP ${resp.status} · source=${body.adminSource || 'verified'} · req=${requestId}`
        : `HTTP ${resp.status} · ${body.error || 'Unauthorized'}`,
      ...(serverVerifiedAdmin ? {} : { errorCode: `HTTP_${resp.status}` }),
    });
  } catch (err) {
    steps.push({
      key: 'backend_admin_status',
      scope: 'live',
      labelAr: '5. تحقق خادم Express (/api/admin/auth/status)',
      labelEn: '5. Express Backend Admin Verification',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      errorCode: 'BACKEND_STATUS_UNREACHABLE',
    });
  }

  try {
    const [gSnap, targetSnap] = await Promise.all([
      getDocFromServer(doc(db, 'systemSettings', 'global')),
      getDocFromServer(doc(db, 'movies', 'tmdb_movie_1137888')),
    ]);
    targetTestDocExists = targetSnap.exists();
    targetTestMode = targetTestDocExists ? 'update' : 'create';
    steps.push({
      key: 'firestore_safe_read',
      scope: 'live',
      labelAr: '6. قراءة Firestore المباشرة وفحص مسار الفيلم (1137888)',
      labelEn: '6. Live Server Read & Movie Target Probe',
      ok: true,
      detail: `systemSettings=${gSnap.exists() ? 'exists' : 'missing'} · ${targetTestDocPath}=${targetTestDocExists ? 'EXISTS (mode=update)' : 'NOT_FOUND (mode=create)'}`,
    });
  } catch (err) {
    const code = (err as { code?: string })?.code || 'FIRESTORE_READ_ERROR';
    steps.push({
      key: 'firestore_safe_read',
      scope: 'live',
      labelAr: '6. قراءة Firestore المباشرة وفحص مسار الفيلم (1137888)',
      labelEn: '6. Live Server Read & Movie Target Probe',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      errorCode: code,
      failedPath: targetTestDocPath,
    });
    if (!failedStage) {
      failedStage = 'readback_verify';
      errorCode = code;
      failedDocumentPath = targetTestDocPath;
    }
  }

  // Live Write -> Server Readback -> Update -> Cleanup Delete Probe in diagnosticsProbes/{uid}
  const probeRef = doc(db, 'diagnosticsProbes', user.uid);
  const probePath = `diagnosticsProbes/${user.uid}`;
  try {
    const probeCreatePayload = {
      uid: user.uid,
      phase: 'create_probe',
      note: 'V8.9 live write diagnostic probe',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const probeCheck = validatePayloadAgainstFirestoreRules('diagnosticsProbe', 'create', user.uid, probeCreatePayload);
    await setDoc(probeRef, probeCreatePayload);
    const rSnap = await getDocFromServer(probeRef);
    await updateDoc(probeRef, {
      phase: 'update_probe',
      note: 'V8.9 update probe ok',
      updatedAt: serverTimestamp(),
    });
    await deleteDoc(probeRef);
    steps.push({
      key: 'firestore_safe_write',
      scope: 'live',
      labelAr: '7. اختبار الكتابة والتحديث والقراءة والحذف الفعلي في Firestore',
      labelEn: '7. Live Create + Server Readback + Update + Delete Probe',
      ok: rSnap.exists() && probeCheck.ok,
      detail: `create -> getDocFromServer -> update -> delete succeeded on ${probePath}`,
    });
  } catch (err) {
    await deleteDoc(probeRef).catch(() => undefined);
    const code = (err as { code?: string })?.code || 'FIRESTORE_WRITE_ERROR';
    steps.push({
      key: 'firestore_safe_write',
      scope: 'live',
      labelAr: '7. اختبار الكتابة والتحديث والقراءة والحذف الفعلي في Firestore',
      labelEn: '7. Live Create + Server Readback + Update + Delete Probe',
      ok: false,
      detail: `${err instanceof Error ? err.message : String(err)} (path=${probePath}, db=${databaseId})`,
      errorCode: code,
      failedPath: probePath,
    });
    if (!failedStage) {
      failedStage = 'firestore_write';
      errorCode = code;
      failedDocumentPath = probePath;
    }
  }

  // Preflight 8: Real tmdb_movie_1137888 payload validation against firestore.rules schema
  try {
    let samplePayload: Record<string, unknown> = {
      tmdbId: 1137888,
      imdbId: '',
      traktId: 0,
      titleAr: 'The Man with the Bag',
      titleEn: 'The Man with the Bag',
      alternateNames: [],
      overviewAr: 'Preflight validation movie payload.',
      overviewEn: 'Preflight validation movie payload.',
      posterPath: 'https://image.tmdb.org/t/p/w500/example.jpg',
      backdropPath: 'https://image.tmdb.org/t/p/original/example.jpg',
      heroImageUrl: '',
      thumbnailUrl: '',
      posterFallbackUrls: [],
      backdropFallbackUrls: [],
      releaseDate: '2026-12-03',
      releaseYear: 2026,
      runtime: 105,
      voteAverage: 7.2,
      popularity: 45,
      originalLanguage: 'en',
      productionCountries: 'US',
      countries: ['US'],
      originRegion: 'family',
      genres: ['Comedy', 'Family'],
      cast: ['Alan Ritchson', 'Arnold Schwarzenegger'],
      castProfiles: [],
      crewProfiles: [],
      director: 'Adam Shankman',
      writer: 'Allan Rice',
      productionCompany: '',
      trailerKey: '',
      trailers: [],
      lockedFields: [],
      isDraft: false,
      firstPublishedAt: serverTimestamp(),
      status: 'Pending',
      viewsCount: 0,
      isFeatured: false,
      manualOverride: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };

    try {
      const tmdbResp = await fetch('/api/tmdb/details/movie/1137888', { signal: AbortSignal.timeout(4500) });
      if (tmdbResp.ok) {
        const det = (await tmdbResp.json()) as Partial<Movie>;
        const countries = parseCountriesToIsoList(det.countries?.length ? det.countries : det.productionCountries);
        samplePayload = {
          ...samplePayload,
          imdbId: clampStr(det.imdbId, 32),
          titleAr: clampStr(det.titleAr || det.titleEn, 300) || 'The Man with the Bag',
          titleEn: clampStr(det.titleEn || det.titleAr, 300) || 'The Man with the Bag',
          overviewAr: clampStr(det.overviewAr, 4000),
          overviewEn: clampStr(det.overviewEn, 4000),
          posterPath: clampStr(det.posterPath, 1000),
          backdropPath: clampStr(det.backdropPath, 1000),
          releaseDate: clampStr(det.releaseDate, 32),
          releaseYear: safeReleaseYear(det.releaseYear, 2026),
          runtime: safeNonNegNum(det.runtime, 0, 2000),
          voteAverage: Math.min(10, Math.max(0, safeNonNegNum(det.voteAverage, 0, 10))),
          popularity: safeNonNegNum(det.popularity, 0),
          originalLanguage: clampStr(det.originalLanguage || 'en', 16),
          productionCountries: clampStr(countries.join(', '), 200),
          countries,
          originRegion: clampMovieRegion(det.originRegion || 'foreign'),
          genres: clampList(det.genres, 15, 60),
          cast: clampList(det.cast, 30, 100),
          castProfiles: sanitizeCastProfiles(det.castProfiles),
          crewProfiles: sanitizeCastProfiles(det.crewProfiles).slice(0, 25),
          director: clampStr(det.director, 200),
          writer: clampStr(det.writer, 200),
          productionCompany: clampStr(det.productionCompany, 250),
          trailerKey: clampStr(det.trailerKey, 120),
          trailers: sanitizeTrailers(det.trailers),
        };
      }
    } catch {
      // keep canonical fallback
    }

    const modeFor1137888: 'create' | 'update' = targetTestDocExists ? 'update' : 'create';
    const movieValidation = validatePayloadAgainstFirestoreRules('movie', modeFor1137888, 'tmdb_movie_1137888', samplePayload);
    steps.push({
      key: 'preflight_movie_1137888',
      scope: 'preflight',
      labelAr: '8. التحقق المسبق لحمولة الفيلم (movies/tmdb_movie_1137888)',
      labelEn: '8. Movie Payload Rules Preflight (1137888)',
      ok: movieValidation.ok,
      detail: `${movieValidation.summaryEn} · keys=${Object.keys(samplePayload).length}`,
      ...(movieValidation.ok ? {} : { errorCode: 'MOVIE_PAYLOAD_INVALID', failedPath: targetTestDocPath }),
    });
    if (!movieValidation.ok && !failedStage) {
      failedStage = 'payload_validation';
      errorCode = 'MOVIE_PAYLOAD_INVALID';
      failedDocumentPath = targetTestDocPath;
    }
  } catch (err) {
    steps.push({
      key: 'preflight_movie_1137888',
      scope: 'preflight',
      labelAr: '8. التحقق المسبق لحمولة الفيلم (movies/tmdb_movie_1137888)',
      labelEn: '8. Movie Payload Rules Preflight (1137888)',
      ok: false,
      detail: err instanceof Error ? err.message : String(err),
      errorCode: 'PREFLIGHT_EXCEPTION',
      failedPath: targetTestDocPath,
    });
  }

  // Preflight 9: Source Write Readiness
  const sampleSourcePayload = {
    contentId: 'tmdb_movie_1137888',
    contentType: 'movie',
    tmdbId: 1137888,
    imdbId: '',
    providerId: 'manual_admin',
    providerName: 'Server 1',
    sourceType: 'embed',
    sourceUrl: 'https://www.youtube.com/embed/PEVkJHLq4rQ',
    streamType: 'embed',
    playbackUrl: '',
    embedUrl: 'https://www.youtube.com/embed/PEVkJHLq4rQ',
    externalUrl: '',
    quality: '1080p',
    language: 'en',
    subtitle: '',
    allowEmbed: true,
    isActive: true,
    isDefault: true,
    isPinned: false,
    sortOrder: 10,
    adminNotes: '',
    createdBy: clampStr(user.uid, 128),
    isVerified: true,
    verificationStatus: 'valid',
    matchedTitle: 'The Man with the Bag',
    matchedYear: 2026,
    iframeMode: 'auto',
    lastCheckedAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
  const sourceValidation = validatePayloadAgainstFirestoreRules(
    'videoSource',
    'create',
    'manual_tmdb_movie_1137888_probe',
    sampleSourcePayload
  );
  steps.push({
    key: 'preflight_video_source',
    scope: 'preflight',
    labelAr: '9. جاهزية كتابة سيرفرات المشاهدة (videoSources)',
    labelEn: '9. Source Write Readiness (videoSources)',
    ok: sourceValidation.ok,
    detail: sourceValidation.ok
      ? 'videoSources schema valid · providerId=manual_admin allowed · parent content check verified'
      : sourceValidation.summaryEn,
    ...(sourceValidation.ok ? {} : { errorCode: 'SOURCE_PAYLOAD_INVALID', failedPath: 'videoSources/*' }),
  });

  // Preflight 10: Publication Readiness
  const pubReady = Boolean(tokenVerified && (isPrimary || hasAdminDoc));
  steps.push({
    key: 'preflight_publication_target',
    scope: 'preflight',
    labelAr: '10. جاهزية النشر النهائي (Publish & Hero)',
    labelEn: '10. Publication & Hero Readiness',
    ok: pubReady,
    detail: pubReady
      ? `Ready to save & publish (isDraft=false, firstPublishedAt supported, admin=${isPrimary ? 'primary' : 'secondary'})`
      : 'Blocked until auth email verification & admin authorization pass',
    ...(pubReady ? {} : { errorCode: 'PUBLICATION_BLOCKED' }),
  });

  return {
    checkedAt,
    overallOk: steps.every((s) => s.ok),
    email: user.email || 'none',
    uid: user.uid,
    adminRole,
    serverVerifiedAdmin,
    projectId,
    databaseId,
    requestId,
    targetTestDocPath,
    targetTestDocExists,
    targetTestMode,
    failedStage,
    errorCode,
    failedDocumentPath,
    steps,
  };
}

// Live Storefront Listeners
export function subscribeMovies(onData: (movies: Movie[]) => void): () => void {
  const q = query(collection(db, 'movies'), orderBy('popularity', 'desc'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Omit<Movie, 'id'>), id: d.id })));
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'movies')
  );
}

export function subscribeLatestMovies(onData: (movies: Movie[]) => void, maxCount = 30): () => void {
  const q = query(collection(db, 'movies'), orderBy('createdAt', 'desc'), limit(maxCount));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Omit<Movie, 'id'>), id: d.id })));
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'movies_latest')
  );
}

export function subscribeSeries(onData: (series: Series[]) => void): () => void {
  const q = query(collection(db, 'series'), orderBy('popularity', 'desc'), limit(200));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Omit<Series, 'id'>), id: d.id })));
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'series')
  );
}

export function subscribeLatestSeries(onData: (series: Series[]) => void, maxCount = 24): () => void {
  const q = query(collection(db, 'series'), orderBy('createdAt', 'desc'), limit(maxCount));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Omit<Series, 'id'>), id: d.id })));
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'series_latest')
  );
}

export function subscribeCategories(onData: (categories: CategoryItem[]) => void): () => void {
  const q = query(collection(db, 'categories'), orderBy('sortOrder', 'asc'));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Omit<CategoryItem, 'id'>), id: d.id })));
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'categories')
  );
}

export function subscribeFeaturedContent(onData: (featured: FeaturedItem[]) => void): () => void {
  const q = query(collection(db, 'featuredContent'), orderBy('sortOrder', 'asc'));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Omit<FeaturedItem, 'id'>), id: d.id })));
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'featuredContent')
  );
}

export function subscribeSystemSettings(onData: (settings: SystemSettings) => void): () => void {
  return onSnapshot(
    doc(db, 'systemSettings', 'global'),
    (snap) => {
      if (snap.exists()) {
        onData({ ...DEFAULT_SETTINGS, ...(snap.data() as Partial<SystemSettings>) });
      } else {
        onData(DEFAULT_SETTINGS);
      }
    },
    (error) => handleFirestoreError(error, OperationType.GET, 'systemSettings/global')
  );
}

export function subscribeUserFavorites(uid: string, onData: (items: FavoriteItem[]) => void): () => void {
  const q = query(collection(db, 'favorites'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Omit<FavoriteItem, 'id'>), id: d.id })));
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'favorites')
  );
}

export function subscribeUserWatchHistory(uid: string, onData: (items: WatchHistoryItem[]) => void): () => void {
  const q = query(collection(db, 'watchHistory'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({ ...(d.data() as Omit<WatchHistoryItem, 'id'>), id: d.id }));
      items.sort((a, b) => {
        const ta = (a.updatedAt as { seconds?: number })?.seconds || 0;
        const tb = (b.updatedAt as { seconds?: number })?.seconds || 0;
        return tb - ta;
      });
      onData(items);
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'watchHistory')
  );
}

export function subscribeUserWatchProgress(uid: string, onData: (items: WatchProgressItem[]) => void): () => void {
  const q = query(collection(db, 'watchProgress'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => ({ ...(d.data() as Omit<WatchProgressItem, 'id'>), id: d.id }));
      items.sort((a, b) => {
        const ta = (a.updatedAt as { seconds?: number })?.seconds || 0;
        const tb = (b.updatedAt as { seconds?: number })?.seconds || 0;
        return tb - ta;
      });
      onData(items);
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'watchProgress')
  );
}

export function subscribeLiveChannels(onData: (channels: LiveChannel[]) => void): () => void {
  const q = query(collection(db, 'liveChannels'), orderBy('sortOrder', 'asc'));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Omit<LiveChannel, 'id'>), id: d.id })));
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'liveChannels')
  );
}

export function subscribeAnime(onData: (animeList: AnimeItem[]) => void): () => void {
  const q = query(collection(db, 'anime'), orderBy('popularity', 'desc'), limit(500));
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ ...(d.data() as Omit<AnimeItem, 'id'>), id: d.id })));
    },
    (error) => handleFirestoreError(error, OperationType.LIST, 'anime')
  );
}

// Seasons, Episodes & Video Sources Queries
export async function fetchSeasonsBySeries(seriesId: string): Promise<Season[]> {
  try {
    const q = query(collection(db, 'seasons'), where('seriesId', '==', seriesId));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<Season, 'id'>), id: d.id }))
      .sort((a, b) => a.seasonNumber - b.seasonNumber);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'seasons');
  }
}

export async function fetchEpisodesBySeries(seriesId: string): Promise<Episode[]> {
  try {
    const q = query(collection(db, 'episodes'), where('seriesId', '==', seriesId));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<Episode, 'id'>), id: d.id }))
      .sort((a, b) => {
        if (a.seasonNumber !== b.seasonNumber) return a.seasonNumber - b.seasonNumber;
        const orderA = typeof a.sortOrder === 'number' ? a.sortOrder : a.episodeNumber;
        const orderB = typeof b.sortOrder === 'number' ? b.sortOrder : b.episodeNumber;
        if (orderA !== orderB) return orderA - orderB;
        return a.episodeNumber - b.episodeNumber;
      });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'episodes');
  }
}

export async function fetchEpisodeCountsBySeriesMap(): Promise<Record<string, number>> {
  try {
    const snap = await getDocs(collection(db, 'episodes'));
    const counts: Record<string, number> = {};
    for (const d of snap.docs) {
      const sid = String((d.data() as { seriesId?: string }).seriesId || '').trim();
      if (!sid) continue;
      counts[sid] = (counts[sid] || 0) + 1;
    }
    return counts;
  } catch {
    return {};
  }
}

export async function fetchCatalogCursorPage<T extends Movie | Series | AnimeItem>(
  colName: 'movies' | 'series' | 'anime',
  pageSize = 60,
  afterDoc: QueryDocumentSnapshot<DocumentData> | null = null
): Promise<{
  items: T[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  hasMore: boolean;
}> {
  try {
    const q = afterDoc
      ? query(collection(db, colName), orderBy('popularity', 'desc'), startAfter(afterDoc), limit(pageSize))
      : query(collection(db, colName), orderBy('popularity', 'desc'), limit(pageSize));
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => ({ ...(d.data() as Omit<T, 'id'>), id: d.id })) as T[];
    const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
    return {
      items,
      lastDoc,
      hasMore: snap.docs.length === pageSize,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, colName);
  }
}

export function isSourceUsableForPlayback(source: VideoSource): boolean {
  if (source.isActive === false) return false;
  if (source.verificationStatus === 'broken') return false;
  const hasUrl = Boolean(source.playbackUrl || source.embedUrl || source.externalUrl || source.sourceUrl);
  return hasUrl;
}

export function sortVideoSources(sources: VideoSource[]): VideoSource[] {
  return [...sources].sort((a, b) => {
    const defA = a.isDefault ? 1 : 0;
    const defB = b.isDefault ? 1 : 0;
    if (defA !== defB) return defB - defA;

    const activeA = a.isActive !== false ? 1 : 0;
    const activeB = b.isActive !== false ? 1 : 0;
    if (activeA !== activeB) return activeB - activeA;

    const orderA = typeof a.sortOrder === 'number' ? a.sortOrder : 100;
    const orderB = typeof b.sortOrder === 'number' ? b.sortOrder : 100;
    if (orderA !== orderB) return orderA - orderB;

    const validA = a.verificationStatus === 'valid' ? 2 : a.verificationStatus === 'external_only' ? 1 : 0;
    const validB = b.verificationStatus === 'valid' ? 2 : b.verificationStatus === 'external_only' ? 1 : 0;
    if (validA !== validB) return validB - validA;

    return Number(Boolean(b.allowEmbed)) - Number(Boolean(a.allowEmbed));
  });
}

export async function fetchVideoSourcesForContent(
  contentId: string,
  opts: { includeInactive?: boolean; contentType?: 'movie' | 'episode' | 'anime' } = {}
): Promise<VideoSource[]> {
  const cleanId = String(contentId || '').trim();
  if (!cleanId) return [];
  try {
    const q = query(collection(db, 'videoSources'), where('contentId', '==', cleanId));
    const snap = await getDocs(q);
    let list = snap.docs.map((d) => ({ ...(d.data() as Omit<VideoSource, 'id'>), id: d.id }));
    if (opts.contentType) {
      list = list.filter((s) => s.contentType === opts.contentType);
    }
    const filtered = opts.includeInactive ? list : list.filter(isSourceUsableForPlayback);
    return sortVideoSources(filtered);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'videoSources');
  }
}

export async function fetchAllVideoSources(): Promise<VideoSource[]> {
  try {
    const snap = await getDocs(collection(db, 'videoSources'));
    return sortVideoSources(snap.docs.map((d) => ({ ...(d.data() as Omit<VideoSource, 'id'>), id: d.id })));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'videoSources');
  }
}

export async function fetchSourceAuditLogs(): Promise<SourceAuditLog[]> {
  try {
    const snap = await getDocs(query(collection(db, 'sourceAuditLogs'), orderBy('createdAt', 'desc'), limit(100)));
    return snap.docs.map((d) => ({ ...(d.data() as Omit<SourceAuditLog, 'id'>), id: d.id }));
  } catch {
    return [];
  }
}

export async function fetchVideoProviders(): Promise<VideoProvider[]> {
  try {
    const snap = await getDocs(collection(db, 'videoProviders'));
    return snap.docs
      .map((d) => ({ ...(d.data() as Omit<VideoProvider, 'id'>), id: d.id }))
      .sort((a, b) => a.priority - b.priority);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'videoProviders');
  }
}

export async function testVideoSourceOnServer(
  sourceUrl: string,
  sourceType: AdminSourceType
): Promise<SourceTestResult> {
  const sanitized = sanitizeAdminSourceInput(sourceUrl, sourceType);
  const targetUrl =
    sourceType === 'direct'
      ? sanitized.playbackUrl
      : sourceType === 'embed'
        ? sanitized.embedUrl
        : sanitized.externalUrl;

  const resp = await fetch('/api/sources/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceUrl: targetUrl, sourceType }),
  });

  const body = (await resp.json().catch(() => ({}))) as Partial<SourceTestResult> & { error?: string };
  if (!resp.ok) {
    throw new Error(body.error || body.message || `HTTP ${resp.status}`);
  }
  return body as SourceTestResult;
}

export async function verifyTargetContentDocumentExists(
  contentType: 'movie' | 'episode' | 'anime',
  contentId: string
): Promise<boolean> {
  const cleanId = String(contentId || '').trim();
  if (!cleanId) return false;
  const colName = contentType === 'movie' ? 'movies' : contentType === 'episode' ? 'episodes' : 'anime';
  const snap = await getDoc(doc(db, colName, cleanId));
  return snap.exists();
}

export async function recalculateContentPlaybackStatus(
  contentType: 'movie' | 'episode' | 'anime',
  contentId: string,
  parentSeriesId?: string
): Promise<ContentStatus> {
  const cleanId = String(contentId || '').trim();
  if (!cleanId) return 'Unavailable';
  const activeSources = await fetchVideoSourcesForContent(cleanId, { includeInactive: false });
  let nextStatus: ContentStatus = 'Unavailable';

  const hasPlayable = activeSources.some(
    (s) =>
      s.allowEmbed &&
      (s.verificationStatus === 'valid' ||
        s.verificationStatus === 'unverified' ||
        ((s.sourceType === 'direct' || s.sourceType === 'embed') && Boolean(s.playbackUrl || s.embedUrl)))
  );
  const hasExternal = activeSources.some(
    (s) => s.verificationStatus === 'external_only' || s.sourceType === 'external' || Boolean(s.externalUrl)
  );

  if (hasPlayable) nextStatus = 'Available';
  else if (hasExternal) nextStatus = 'External';

  if (contentType === 'movie') {
    const movieRef = doc(db, 'movies', cleanId);
    const snap = await getDoc(movieRef);
    if (snap.exists()) {
      try {
        await updateDoc(movieRef, { status: nextStatus, updatedAt: serverTimestamp() });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/permission-denied|missing or insufficient/i.test(msg)) {
          const raw = snap.data() as Record<string, unknown>;
          const healed = stripUndefinedDeep<Record<string, unknown>>({
            tmdbId: safeNonNegNum(raw.tmdbId, 0),
            imdbId: clampStr(raw.imdbId, 32),
            traktId: safeNonNegNum(raw.traktId, 0),
            titleAr: clampStr(raw.titleAr || raw.titleEn, 300) || 'Untitled',
            titleEn: clampStr(raw.titleEn || raw.titleAr, 300) || 'Untitled',
            overviewAr: clampStr(raw.overviewAr, 4000),
            overviewEn: clampStr(raw.overviewEn, 4000),
            posterPath: clampStr(raw.posterPath, 1000),
            backdropPath: clampStr(raw.backdropPath, 1000),
            releaseDate: clampStr(raw.releaseDate, 32),
            releaseYear: safeReleaseYear(raw.releaseYear, 2024),
            runtime: safeNonNegNum(raw.runtime, 0, 2000),
            voteAverage: Math.min(10, Math.max(0, safeNonNegNum(raw.voteAverage, 0, 10))),
            popularity: safeNonNegNum(raw.popularity, 0),
            originalLanguage: clampStr(raw.originalLanguage || 'en', 16),
            productionCountries: clampStr(raw.productionCountries, 200),
            originRegion: clampMovieRegion(raw.originRegion),
            genres: clampList(raw.genres, 15, 60),
            cast: clampList(raw.cast, 30, 100),
            director: clampStr(raw.director, 200),
            trailerKey: clampStr(raw.trailerKey, 120),
            status: nextStatus,
            viewsCount: safeNonNegNum(raw.viewsCount, 0),
            isFeatured: Boolean(raw.isFeatured),
            manualOverride: Boolean(raw.manualOverride),
            createdAt: normalizeTimestampField(raw.createdAt),
            updatedAt: serverTimestamp(),
          });
          await setDoc(movieRef, healed);
        } else {
          throw err;
        }
      }
    }
  } else if (contentType === 'anime') {
    const animeRef = doc(db, 'anime', cleanId);
    const snap = await getDoc(animeRef);
    if (snap.exists()) {
      await updateDoc(animeRef, { status: nextStatus, updatedAt: serverTimestamp() });
    }
  } else {
    const epRef = doc(db, 'episodes', cleanId);
    const epSnap = await getDoc(epRef);
    let resolvedSeriesId = parentSeriesId || '';
    if (epSnap.exists()) {
      if (!resolvedSeriesId) resolvedSeriesId = (epSnap.data() as Episode).seriesId || '';
      await updateDoc(epRef, { status: nextStatus, updatedAt: serverTimestamp() });
    }
    if (resolvedSeriesId) {
      const parentCol = resolvedSeriesId.startsWith('anilist_') ? 'anime' : 'series';
      const eps = await fetchEpisodesBySeries(resolvedSeriesId);
      const seriesStatus: ContentStatus =
        nextStatus === 'Available' || eps.some((e) => e.status === 'Available')
          ? 'Available'
          : nextStatus === 'External' || eps.some((e) => e.status === 'External')
            ? 'External'
            : 'Unavailable';
      const parentSnap = await getDoc(doc(db, parentCol, resolvedSeriesId));
      if (parentSnap.exists()) {
        await updateDoc(doc(db, parentCol, resolvedSeriesId), {
          status: seriesStatus,
          updatedAt: serverTimestamp(),
        });
      }
    }
  }

  return nextStatus;
}

export async function saveVideoSourceRecord(
  input: {
    id?: string;
    contentId: string;
    contentType: 'movie' | 'episode' | 'anime';
    parentSeriesId?: string;
    tmdbId?: number;
    imdbId?: string;
    providerId?: string;
    providerName: string;
    sourceType: AdminSourceType;
    sourceUrl: string;
    quality?: string;
    language?: string;
    subtitle?: string;
    isActive?: boolean;
    isDefault?: boolean;
    sortOrder?: number;
    adminNotes?: string;
    matchedTitle?: string;
    matchedYear?: number;
    verificationStatus?: 'valid' | 'broken' | 'external_only' | 'unverified';
    isVerified?: boolean;
    iframeMode?: IframeCompatibilityMode;
    sandboxNote?: string;
  },
  adminUid: string
): Promise<{ id: string; contentId: string; status: ContentStatus }> {
  const targetContentId = String(input.contentId || '').trim();
  const sourceId = sanitizeId(
    input.id || `manual_${targetContentId || 'unlinked'}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  );
  await ensureVerifiedAdminWriteSession(`videoSources/${sourceId}`, false, input.id ? 'update' : 'create');

  if (!targetContentId) {
    throw new SaveStageError('معرف المحتوى (contentId) مطلوب قبل حفظ سيرفر التشغيل.', {
      stage: 'payload_validation',
      errorCode: 'MISSING_CONTENT_ID',
      operationType: OperationType.WRITE,
      collection: 'videoSources',
      documentId: sourceId,
      mode: input.id ? 'update' : 'create',
      authStatus: auth.currentUser?.email || auth.currentUser?.uid || 'unknown',
      adminStatus: 'verified',
      timestamp: new Date().toISOString(),
    });
  }
  const targetExists = await verifyTargetContentDocumentExists(input.contentType, targetContentId);
  if (!targetExists) {
    throw new SaveStageError(`المحتوى الهدف ${input.contentType} (${targetContentId}) غير موجود في Firestore.`, {
      stage: 'payload_validation',
      errorCode: 'TARGET_CONTENT_MISSING',
      operationType: OperationType.WRITE,
      collection: 'videoSources',
      documentId: sourceId,
      mode: input.id ? 'update' : 'create',
      authStatus: auth.currentUser?.email || auth.currentUser?.uid || 'unknown',
      adminStatus: 'verified',
      timestamp: new Date().toISOString(),
    });
  }

  const sanitized = sanitizeAdminSourceInput(input.sourceUrl, input.sourceType);
  const ref = doc(db, 'videoSources', sourceId);
  const existing = await getDoc(ref);
  const existingData = existing.exists() ? (existing.data() as VideoSource & { createdAt?: unknown }) : null;
  const writeMode: 'create' | 'update' = existing.exists() ? 'update' : 'create';

  if (existingData && existingData.contentId !== targetContentId) {
    throw new Error(
      `Source ${sourceId} belongs to ${existingData.contentId}. Use Re-link Diagnostics to transfer ownership.`
    );
  }

  const siblingsSnap = await getDocs(
    query(collection(db, 'videoSources'), where('contentId', '==', targetContentId))
  );

  const makeDefault = Boolean(input.isDefault);
  if (makeDefault) {
    await runAdminWriteWithRetry(
      { collection: 'videoSources', documentId: sourceId, operationType: OperationType.UPDATE, mode: 'update' },
      async () => {
        for (const sDoc of siblingsSnap.docs) {
          if (sDoc.id !== sourceId && (sDoc.data() as VideoSource).isDefault) {
            await updateDoc(doc(db, 'videoSources', sDoc.id), {
              isDefault: false,
              lastCheckedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
        }
      }
    );
  }

  const nextServerIndex = existingData ? undefined : siblingsSnap.docs.length + 1;
  const computedProviderName =
    clampStr(input.providerName, 120) || (nextServerIndex ? `Server ${nextServerIndex}` : 'Server 1');
  const computedSortOrder =
    input.sortOrder !== undefined
      ? Math.min(1000, Math.max(0, Number(input.sortOrder)))
      : existingData?.sortOrder ?? (siblingsSnap.docs.length + 1) * 10;

  const defaultVerif: 'valid' | 'broken' | 'external_only' | 'unverified' =
    input.verificationStatus ||
    (input.sourceType === 'external'
      ? 'external_only'
      : input.sourceType === 'embed' && input.isVerified === false
        ? 'unverified'
        : 'valid');

  const payload = stripUndefinedDeep({
    contentId: targetContentId,
    contentType: input.contentType,
    ...(input.contentType === 'episode' ? { episodeId: targetContentId } : {}),
    tmdbId: safeNonNegNum(input.tmdbId, 0),
    imdbId: clampStr(input.imdbId, 32),
    providerId: sanitizeId(input.providerId || 'manual_admin'),
    providerName: computedProviderName,
    sourceType: input.sourceType,
    sourceUrl: clampStr(sanitized.sourceUrl, 1500),
    streamType: sanitized.streamType,
    playbackUrl: clampStr(sanitized.playbackUrl, 1500),
    embedUrl: clampStr(sanitized.embedUrl, 1500),
    externalUrl: clampStr(sanitized.externalUrl, 1500),
    quality: clampStr(input.quality || '1080p', 32),
    language: clampStr(input.language || 'en', 32),
    subtitle: clampStr(input.subtitle || '', 1500),
    allowEmbed: sanitized.allowEmbed,
    isActive: input.isActive !== false,
    isDefault: makeDefault,
    isPinned: Boolean(existingData?.isPinned),
    sortOrder: computedSortOrder,
    adminNotes: clampStr(input.adminNotes || '', 500),
    createdBy: clampStr(adminUid, 128),
    isVerified: input.isVerified !== undefined ? Boolean(input.isVerified) : defaultVerif === 'valid',
    verificationStatus: defaultVerif,
    matchedTitle: clampStr(input.matchedTitle || '', 300),
    matchedYear: safeReleaseYear(input.matchedYear, 2024),
    iframeMode: (input.iframeMode || existingData?.iframeMode || 'auto') as IframeCompatibilityMode,
    ...(input.sandboxNote !== undefined || existingData?.sandboxNote
      ? { sandboxNote: clampStr(input.sandboxNote ?? existingData?.sandboxNote ?? '', 300) }
      : {}),
    lastCheckedAt: serverTimestamp(),
    createdAt: existingData ? normalizeTimestampField(existingData.createdAt) : serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const sourceValidation = assertValidPayloadOrThrow(
    'videoSource',
    writeMode,
    sourceId,
    payload,
    existingData as Record<string, unknown> | null
  );

  await runAdminWriteWithRetry(
    {
      collection: 'videoSources',
      documentId: sourceId,
      operationType: writeMode === 'create' ? OperationType.CREATE : OperationType.UPDATE,
      mode: writeMode,
      payloadValidation: sourceValidation,
    },
    () => setDoc(ref, payload)
  );
  await verifyWritePersisted('videoSources', sourceId, writeMode);

  const status = await recalculateContentPlaybackStatus(
    input.contentType,
    targetContentId,
    input.parentSeriesId
  );
  return { id: sourceId, contentId: targetContentId, status };
}

export async function relinkVideoSourceRecord(
  source: VideoSource,
  nextContentId: string,
  nextContentType: 'movie' | 'episode' | 'anime',
  adminUid: string,
  reason = 'Manual Admin Diagnostics Re-link',
  nextMatchedTitle?: string
): Promise<void> {
  const cleanNextId = String(nextContentId || '').trim();
  if (!cleanNextId) {
    throw new Error('New target contentId is required');
  }
  const exists = await verifyTargetContentDocumentExists(nextContentType, cleanNextId);
  if (!exists) {
    throw new Error(`Destination ${nextContentType} (${cleanNextId}) does not exist in Firestore.`);
  }

  try {
    await updateDoc(doc(db, 'videoSources', source.id), {
      contentId: cleanNextId,
      contentType: nextContentType,
      isDefault: false,
      ...(nextMatchedTitle ? { matchedTitle: clampStr(nextMatchedTitle, 300) } : {}),
      lastCheckedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    const logId = sanitizeId(`relink_${source.id}_${Date.now()}`);
    await setDoc(doc(db, 'sourceAuditLogs', logId), {
      sourceId: sanitizeId(source.id),
      previousContentId: clampStr(source.contentId, 128),
      nextContentId: cleanNextId,
      previousContentType: clampStr(source.contentType, 32),
      nextContentType,
      adminUid: clampStr(adminUid, 128),
      reason: clampStr(reason, 500),
      createdAt: serverTimestamp(),
    });

    if (source.contentId) {
      await recalculateContentPlaybackStatus(source.contentType, source.contentId);
    }
    await recalculateContentPlaybackStatus(nextContentType, cleanNextId);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `videoSources/${source.id}`);
  }
}

export async function updateVideoSourceSortOrders(
  orderedSources: VideoSource[]
): Promise<void> {
  try {
    const batch = writeBatch(db);
    orderedSources.forEach((src, index) => {
      batch.update(doc(db, 'videoSources', src.id), {
        sortOrder: (index + 1) * 10,
        lastCheckedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'videoSources/reorder');
  }
}

export async function toggleVideoSourceActive(
  source: VideoSource,
  isActive: boolean,
  parentSeriesId?: string
): Promise<ContentStatus> {
  try {
    await updateDoc(doc(db, 'videoSources', source.id), {
      isActive,
      lastCheckedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return await recalculateContentPlaybackStatus(source.contentType, source.contentId, parentSeriesId);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `videoSources/${source.id}`);
  }
}

export async function setDefaultVideoSource(
  source: VideoSource,
  parentSeriesId?: string
): Promise<ContentStatus> {
  try {
    const siblingsSnap = await getDocs(
      query(collection(db, 'videoSources'), where('contentId', '==', source.contentId))
    );
    for (const sDoc of siblingsSnap.docs) {
      const nextDefault = sDoc.id === source.id;
      if (Boolean((sDoc.data() as VideoSource).isDefault) !== nextDefault || (nextDefault && (sDoc.data() as VideoSource).isActive === false)) {
        await updateDoc(doc(db, 'videoSources', sDoc.id), {
          isDefault: nextDefault,
          ...(nextDefault ? { isActive: true } : {}),
          lastCheckedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }
    return await recalculateContentPlaybackStatus(source.contentType, source.contentId, parentSeriesId);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `videoSources/${source.id}`);
  }
}

export async function deleteVideoSourceRecord(
  source: VideoSource,
  parentSeriesId?: string
): Promise<ContentStatus> {
  try {
    await deleteDoc(doc(db, 'videoSources', source.id));
    return await recalculateContentPlaybackStatus(source.contentType, source.contentId, parentSeriesId);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `videoSources/${source.id}`);
  }
}

// Admin Bootstrapping & Settings
export async function ensureAdminDefaults(): Promise<void> {
  try {
    const settingsSnap = await getDoc(doc(db, 'systemSettings', 'global'));
    if (!settingsSnap.exists()) {
      await setDoc(doc(db, 'systemSettings', 'global'), {
        ...DEFAULT_SETTINGS,
        updatedAt: serverTimestamp(),
      });
    }

    const catSnap = await getDocs(collection(db, 'categories'));
    if (catSnap.empty) {
      const batch = writeBatch(db);
      for (const cat of DEFAULT_CATEGORIES) {
        batch.set(doc(db, 'categories', sanitizeId(cat.slug)), {
          ...cat,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }

    const provSnap = await getDocs(collection(db, 'videoProviders'));
    if (provSnap.empty) {
      const batch = writeBatch(db);
      for (const prov of DEFAULT_PROVIDERS) {
        batch.set(doc(db, 'videoProviders', sanitizeId(prov.providerKey)), {
          ...prov,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'systemSettings/categories/videoProviders');
  }
}

export async function saveSystemSettings(settings: SystemSettings): Promise<void> {
  try {
    await setDoc(doc(db, 'systemSettings', 'global'), {
      platformName: clampStr(settings.platformName, 80) || 'CineMax',
      platformTaglineAr: clampStr(settings.platformTaglineAr, 200),
      platformTaglineEn: clampStr(settings.platformTaglineEn, 200),
      brandLogoUrl: clampStr(settings.brandLogoUrl, 1000),
      faviconUrl: clampStr(settings.faviconUrl, 1000),
      appIconUrl: clampStr(settings.appIconUrl, 1000),
      brandPrimaryRed: clampStr(settings.brandPrimaryRed, 32) || '#E50914',
      introEnabled: settings.introEnabled !== false,
      introLandscapeUrl:
        clampStr(settings.introLandscapeUrl, 1000) || '/assets/aistudio/20261128_180035_UTC_0_65ff2f4d.mp4',
      introPortraitUrl:
        clampStr(settings.introPortraitUrl, 1000) || '/assets/aistudio/20261128_173817_UTC_0_6ba34988.mp4',
      introCropPosition: clampStr(settings.introCropPosition || 'center center', 64),
      introMutedDefault: settings.introMutedDefault !== false,
      introSkipEnabled: settings.introSkipEnabled !== false,
      introOncePerSession: Boolean(settings.introOncePerSession),
      introMaxWaitMs: Math.min(30000, Math.max(2000, Number(settings.introMaxWaitMs || 8000))),
      heroAutoAdvanceMs: Math.min(30000, Math.max(3000, Number(settings.heroAutoAdvanceMs || 7000))),
      ...(settings.heroConfigJson !== undefined ? { heroConfigJson: clampStr(settings.heroConfigJson, 15000) } : {}),
      ...(settings.homeSectionsJson !== undefined ? { homeSectionsJson: clampStr(settings.homeSectionsJson, 15000) } : {}),
      ...(settings.iframeProfilesJson !== undefined ? { iframeProfilesJson: clampStr(settings.iframeProfilesJson, 15000) } : {}),
      ...(settings.syncScheduleJson !== undefined ? { syncScheduleJson: clampStr(settings.syncScheduleJson, 15000) } : {}),
      cacheVersion: clampStr(settings.cacheVersion || '1', 32),
      adsEnabled: Boolean(settings.adsEnabled),
      adsenseClientId: clampStr(settings.adsenseClientId, 64),
      adsenseSlotHome: clampStr(settings.adsenseSlotHome, 64),
      adsenseSlotCategory: clampStr(settings.adsenseSlotCategory, 64),
      adsenseSlotDetails: clampStr(settings.adsenseSlotDetails, 64),
      autoDiscoveryEnabled: Boolean(settings.autoDiscoveryEnabled),
      defaultLanguage: settings.defaultLanguage === 'en' ? 'en' : 'ar',
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'systemSettings/global');
  }
}

export async function upsertVideoProvider(provider: Omit<VideoProvider, 'id'> & { id?: string }): Promise<string> {
  const id = sanitizeId(provider.id || provider.providerKey);
  try {
    const existing = await getDoc(doc(db, 'videoProviders', id));
    const payload: Record<string, unknown> = {
      name: clampStr(provider.name, 120),
      providerKey: sanitizeId(provider.providerKey),
      type: provider.type,
      apiBaseUrl: clampStr(provider.apiBaseUrl, 500),
      envSecretName: clampStr(provider.envSecretName, 100),
      requiresApiKey: Boolean(provider.requiresApiKey),
      supportsEmbed: Boolean(provider.supportsEmbed),
      isEnabled: Boolean(provider.isEnabled),
      priority: Number(provider.priority) || 10,
      description: clampStr(provider.description, 500),
      updatedAt: serverTimestamp(),
    };
    if (!existing.exists()) {
      payload.createdAt = serverTimestamp();
    } else {
      payload.createdAt = existing.data().createdAt;
    }
    await setDoc(doc(db, 'videoProviders', id), payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `videoProviders/${id}`);
  }
}

export async function deleteVideoProvider(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'videoProviders', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `videoProviders/${id}`);
  }
}

export async function saveCategory(cat: Omit<CategoryItem, 'id'> & { id?: string }): Promise<void> {
  const id = sanitizeId(cat.id || cat.slug);
  try {
    const existing = await getDoc(doc(db, 'categories', id));
    await setDoc(doc(db, 'categories', id), {
      slug: sanitizeId(cat.slug),
      nameAr: clampStr(cat.nameAr, 120),
      nameEn: clampStr(cat.nameEn, 120),
      tmdbGenreId: Number(cat.tmdbGenreId) || 0,
      mediaType: cat.mediaType,
      sortOrder: Number(cat.sortOrder) || 10,
      isActive: Boolean(cat.isActive),
      createdAt: existing.exists() ? existing.data().createdAt : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `categories/${id}`);
  }
}

export async function deleteCategory(id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'categories', id));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `categories/${id}`);
  }
}

// User Watch History, Watch Progress & Favorites
export async function toggleFavoriteItem(
  uid: string,
  item: {
    contentId: string;
    contentType: 'movie' | 'series' | 'anime' | 'live';
    titleAr: string;
    titleEn: string;
    posterPath?: string;
    backdropPath?: string;
    releaseYear?: number;
    voteAverage?: number;
  },
  currentlyFavorited: boolean
): Promise<void> {
  const favId = sanitizeId(`${uid}_${item.contentType}_${item.contentId}`);
  try {
    if (currentlyFavorited) {
      await deleteDoc(doc(db, 'favorites', favId));
    } else {
      await setDoc(doc(db, 'favorites', favId), {
        userId: uid,
        contentId: sanitizeId(item.contentId),
        contentType: item.contentType,
        titleAr: clampStr(item.titleAr, 300),
        titleEn: clampStr(item.titleEn, 300),
        posterPath: clampStr(item.posterPath, 1000),
        backdropPath: clampStr(item.backdropPath, 1000),
        releaseYear: Number(item.releaseYear) || 2024,
        voteAverage: Number(item.voteAverage) || 0,
        addedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `favorites/${favId}`);
  }
}

export async function saveWatchProgress(
  uid: string,
  payload: {
    contentId: string;
    contentType: 'movie' | 'series' | 'anime';
    seasonId?: string;
    seasonNumber?: number;
    episodeId?: string;
    episodeNumber?: number;
    sourceId?: string;
    titleAr: string;
    titleEn: string;
    posterPath?: string;
    backdropPath?: string;
    progressSeconds: number;
    durationSeconds: number;
  }
): Promise<void> {
  const cleanContentId = sanitizeId(payload.contentId);
  const histId = sanitizeId(`${uid}_${payload.contentType}_${cleanContentId}`);
  const safeDuration = Math.max(0, Math.round(payload.durationSeconds));
  const safeProgress = Math.max(0, Math.round(payload.progressSeconds));
  const ratio = safeDuration > 0 ? Math.min(1, safeProgress / safeDuration) : 0;
  const progressPercent = Math.min(100, Math.max(0, Math.round(ratio * 100)));
  const completed = safeDuration > 0 && ratio >= 0.9;

  try {
    const progRef = doc(db, 'watchProgress', histId);
    const histRef = doc(db, 'watchHistory', histId);
    const existingHist = await getDoc(histRef);

    await setDoc(progRef, {
      userId: uid,
      contentId: cleanContentId,
      contentType: payload.contentType,
      seasonId: clampStr(payload.seasonId, 128),
      seasonNumber: Number(payload.seasonNumber || 0),
      episodeId: clampStr(payload.episodeId, 128),
      episodeNumber: Number(payload.episodeNumber || 0),
      sourceId: clampStr(payload.sourceId, 128),
      titleAr: clampStr(payload.titleAr, 300),
      titleEn: clampStr(payload.titleEn, 300),
      posterPath: clampStr(payload.posterPath, 1000),
      backdropPath: clampStr(payload.backdropPath, 1000),
      progressSeconds: safeProgress,
      durationSeconds: safeDuration,
      progressPercent,
      completed,
      lastWatchedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    if (!existingHist.exists()) {
      await setDoc(histRef, {
        userId: uid,
        contentId: cleanContentId,
        contentType: payload.contentType,
        episodeId: clampStr(payload.episodeId, 128),
        seasonNumber: Number(payload.seasonNumber || 0),
        episodeNumber: Number(payload.episodeNumber || 0),
        titleAr: clampStr(payload.titleAr, 300),
        titleEn: clampStr(payload.titleEn, 300),
        posterPath: clampStr(payload.posterPath, 1000),
        backdropPath: clampStr(payload.backdropPath, 1000),
        progressSeconds: safeProgress,
        durationSeconds: safeDuration,
        completed,
        watchedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(histRef, {
        episodeId: clampStr(payload.episodeId, 128),
        seasonNumber: Number(payload.seasonNumber || 0),
        episodeNumber: Number(payload.episodeNumber || 0),
        titleAr: clampStr(payload.titleAr, 300),
        titleEn: clampStr(payload.titleEn, 300),
        posterPath: clampStr(payload.posterPath, 1000),
        backdropPath: clampStr(payload.backdropPath, 1000),
        progressSeconds: safeProgress,
        durationSeconds: safeDuration,
        completed,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `watchProgress/${histId}`);
  }
}

export async function incrementContentViewCount(
  contentType: 'movie' | 'series' | 'anime',
  contentId: string,
  currentViews: number
): Promise<void> {
  const colName = contentType === 'movie' ? 'movies' : contentType === 'anime' ? 'anime' : 'series';
  try {
    await updateDoc(doc(db, colName, contentId), {
      viewsCount: (Number(currentViews) || 0) + 1,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.warn('View count update skipped:', error);
  }
}

// Global Content Deduplication Engine (1. TMDB ID -> 2. IMDb ID -> 3. Trakt ID -> 4. Normalized Title + Year + Same Type)
export function normalizeTitleKey(raw: string | undefined): string {
  return String(raw || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasConflictingExternalIds(
  existing: { tmdbId?: number; imdbId?: string },
  incoming: { tmdbId?: number; imdbId?: string }
): boolean {
  const eTmdb = Number(existing.tmdbId || 0);
  const iTmdb = Number(incoming.tmdbId || 0);
  if (eTmdb > 0 && iTmdb > 0 && eTmdb !== iTmdb) return true;

  const eImdb = clampStr(existing.imdbId, 32).toLowerCase();
  const iImdb = clampStr(incoming.imdbId, 32).toLowerCase();
  if (eImdb && iImdb && eImdb !== iImdb) return true;

  return false;
}

async function findExistingContentDoc<T extends Movie | Series>(
  colName: 'movies' | 'series',
  candidate: {
    id?: string;
    tmdbId?: number;
    imdbId?: string;
    traktId?: number;
    titleEn?: string;
    titleAr?: string;
    releaseYear?: number;
  }
): Promise<T | null> {
  if (candidate.id) {
    const directSnap = await getDoc(doc(db, colName, sanitizeId(candidate.id)));
    if (directSnap.exists()) {
      return { ...(directSnap.data() as Omit<T, 'id'>), id: directSnap.id } as T;
    }
  }

  const tmdbId = Number(candidate.tmdbId || 0);
  if (tmdbId > 0) {
    const canonicalId = sanitizeId(`tmdb_${colName === 'movies' ? 'movie' : 'series'}_${tmdbId}`);
    const canonicalSnap = await getDoc(doc(db, colName, canonicalId));
    if (canonicalSnap.exists()) {
      return { ...(canonicalSnap.data() as Omit<T, 'id'>), id: canonicalSnap.id } as T;
    }
    const qTmdb = await getDocs(query(collection(db, colName), where('tmdbId', '==', tmdbId), limit(3)));
    if (!qTmdb.empty) {
      const d = qTmdb.docs[0];
      return { ...(d.data() as Omit<T, 'id'>), id: d.id } as T;
    }
  }

  const imdbId = clampStr(candidate.imdbId, 32);
  if (imdbId) {
    const qImdb = await getDocs(query(collection(db, colName), where('imdbId', '==', imdbId), limit(3)));
    for (const d of qImdb.docs) {
      const data = d.data() as T;
      if (!hasConflictingExternalIds(data, candidate)) {
        return { ...(data as Omit<T, 'id'>), id: d.id } as T;
      }
    }
  }

  const traktId = Number(candidate.traktId || 0);
  if (traktId > 0) {
    const qTrakt = await getDocs(query(collection(db, colName), where('traktId', '==', traktId), limit(3)));
    for (const d of qTrakt.docs) {
      const data = d.data() as T;
      if (!hasConflictingExternalIds(data, candidate)) {
        return { ...(data as Omit<T, 'id'>), id: d.id } as T;
      }
    }
  }

  const year = Number(candidate.releaseYear || 0);
  const normEn = normalizeTitleKey(candidate.titleEn);
  const normAr = normalizeTitleKey(candidate.titleAr);
  if (year >= 1880 && (normEn || normAr)) {
    const qYear = await getDocs(query(collection(db, colName), where('releaseYear', '==', year), limit(40)));
    for (const d of qYear.docs) {
      const data = d.data() as T;
      if (hasConflictingExternalIds(data, candidate)) continue;
      const dEn = normalizeTitleKey(data.titleEn);
      const dAr = normalizeTitleKey(data.titleAr);
      if ((normEn && dEn && normEn === dEn) || (normAr && dAr && normAr === dAr)) {
        return { ...(data as Omit<T, 'id'>), id: d.id } as T;
      }
    }
  }

  return null;
}

export async function mergeOrCreateContent(
  type: 'movie',
  data: Omit<Movie, 'id'> & { id?: string },
  seasons?: never[],
  options?: { preserveExistingStatus?: boolean; isManualEdit?: boolean }
): Promise<string>;
export async function mergeOrCreateContent(
  type: 'series',
  data: Omit<Series, 'id'> & { id?: string },
  seasons?: Array<{
    seasonNumber: number;
    nameAr: string;
    nameEn: string;
    overviewAr?: string;
    overviewEn?: string;
    posterPath?: string;
    airDate?: string;
    episodeCount: number;
    episodes: Array<{
      seasonNumber: number;
      episodeNumber: number;
      nameAr: string;
      nameEn: string;
      overviewAr?: string;
      overviewEn?: string;
      stillPath?: string;
      runtime?: number;
      airDate?: string;
    }>;
  }>,
  options?: { preserveExistingStatus?: boolean; isManualEdit?: boolean }
): Promise<string>;
export async function mergeOrCreateContent(
  type: 'movie' | 'series',
  data: (Omit<Movie, 'id'> | Omit<Series, 'id'>) & { id?: string },
  seasons: Array<{
    seasonNumber: number;
    nameAr: string;
    nameEn: string;
    overviewAr?: string;
    overviewEn?: string;
    posterPath?: string;
    airDate?: string;
    episodeCount: number;
    episodes: Array<{
      seasonNumber: number;
      episodeNumber: number;
      nameAr: string;
      nameEn: string;
      overviewAr?: string;
      overviewEn?: string;
      stillPath?: string;
      runtime?: number;
      airDate?: string;
    }>;
  }> = [],
  options: { preserveExistingStatus?: boolean; isManualEdit?: boolean } = {}
): Promise<string> {
  const targetCol = type === 'movie' ? 'movies' : 'series';
  await ensureVerifiedAdminWriteSession(targetCol, false, 'create');

  if (type === 'movie') {
    const movie = data as Omit<Movie, 'id'> & { id?: string };
    const existing = await findExistingContentDoc<Movie>('movies', movie);
    const id = existing?.id || sanitizeId(movie.id || (movie.tmdbId > 0 ? `tmdb_movie_${movie.tmdbId}` : `custom_movie_${Date.now()}`));
    const mode: 'create' | 'update' = existing ? 'update' : 'create';

    const resolvedCountries = parseCountriesToIsoList(
      movie.countries?.length ? movie.countries : movie.productionCountries
    ).slice(0, 15);
    const resolvedTrailers = sanitizeTrailers(movie.trailers);
    const primaryTrailerKey = clampStr(
      clampStr(movie.trailerKey, 120) ||
        resolvedTrailers.find((t) => t.isPrimary)?.key ||
        resolvedTrailers[0]?.key ||
        resolvedTrailers[0]?.embedUrl ||
        '',
      120
    );
    const movieOriginLocked = (movie.lockedFields || []).includes('originRegion');
    const derivedMovieRegion =
      resolvedCountries.length > 0 || movie.originalLanguage || (movie.genres || []).length > 0
        ? deriveOriginRegionFromCountriesAndLang(resolvedCountries, movie.originalLanguage || '', movie.genres || [])
        : 'foreign';
    const computedRegion = clampMovieRegion(
      movieOriginLocked && movie.originRegion
        ? movie.originRegion
        : movie.originRegion && movie.originRegion !== 'foreign'
          ? movie.originRegion
          : derivedMovieRegion
    );

    if (!existing) {
      const isDraft = Boolean(movie.isDraft);
      const createPayload = stripUndefinedDeep<Record<string, unknown>>({
        tmdbId: safeNonNegNum(movie.tmdbId, 0),
        imdbId: clampStr(movie.imdbId, 32),
        traktId: safeNonNegNum(movie.traktId, 0),
        titleAr: clampStr(movie.titleAr, 300) || clampStr(movie.titleEn, 300) || 'Untitled',
        titleEn: clampStr(movie.titleEn, 300) || clampStr(movie.titleAr, 300) || 'Untitled',
        alternateNames: clampList(movie.alternateNames, 15, 160),
        overviewAr: clampStr(movie.overviewAr, 4000),
        overviewEn: clampStr(movie.overviewEn, 4000),
        posterPath: clampStr(movie.posterPath, 1000),
        backdropPath: clampStr(movie.backdropPath, 1000),
        heroImageUrl: clampStr(movie.heroImageUrl, 1000),
        thumbnailUrl: clampStr(movie.thumbnailUrl, 1000),
        posterFallbackUrls: clampList(movie.posterFallbackUrls, 8, 1000),
        backdropFallbackUrls: clampList(movie.backdropFallbackUrls, 8, 1000),
        releaseDate: clampStr(movie.releaseDate, 32),
        releaseYear: safeReleaseYear(movie.releaseYear, 2024),
        runtime: safeNonNegNum(movie.runtime, 0, 2000),
        voteAverage: Math.min(10, Math.max(0, safeNonNegNum(movie.voteAverage, 0, 10))),
        popularity: safeNonNegNum(movie.popularity, 0),
        originalLanguage: clampStr(movie.originalLanguage || 'en', 16),
        productionCountries: clampStr(resolvedCountries.join(', ') || movie.productionCountries, 200),
        countries: resolvedCountries,
        originRegion: computedRegion,
        genres: clampList(movie.genres, 15, 60),
        cast: clampList(movie.cast, 30, 100),
        castProfiles: sanitizeCastProfiles(movie.castProfiles),
        crewProfiles: sanitizeCastProfiles(movie.crewProfiles).slice(0, 25),
        director: clampStr(movie.director, 200),
        writer: clampStr(movie.writer, 200),
        productionCompany: clampStr(movie.productionCompany, 250),
        trailerKey: primaryTrailerKey,
        trailers: resolvedTrailers,
        lockedFields: clampList(movie.lockedFields, 25, 40),
        isDraft,
        ...(!isDraft ? { firstPublishedAt: serverTimestamp() } : {}),
        status: clampContentStatus(movie.status, 'Pending'),
        viewsCount: safeNonNegNum(movie.viewsCount, 0),
        isFeatured: Boolean(movie.isFeatured),
        manualOverride: Boolean(options.isManualEdit || movie.manualOverride),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      const movieCreateCheck = assertValidPayloadOrThrow('movie', 'create', id, createPayload, null);
      await runAdminWriteWithRetry(
        {
          collection: 'movies',
          documentId: id,
          operationType: OperationType.WRITE,
          mode: 'create',
          payloadValidation: movieCreateCheck,
        },
        () => setDoc(doc(db, 'movies', id), createPayload)
      );
      await verifyWritePersisted('movies', id, 'create');
      return id;
    }

    const locks = new Set(existing.lockedFields || []);
    const respectManual = Boolean(existing.manualOverride && !options.isManualEdit);
    const isFieldLocked = (key: string) => !options.isManualEdit && (locks.has(key) || respectManual);

    const shouldKeepStatus =
      respectManual || options.preserveExistingStatus || !movie.status || movie.status === 'Pending';

    const mergedCountries = (isFieldLocked('countries')
      ? parseCountriesToIsoList(existing.countries?.length ? existing.countries : existing.productionCountries)
      : parseCountriesToIsoList(
          options.isManualEdit
            ? (movie.countries?.length ? movie.countries : movie.productionCountries ?? existing.countries ?? existing.productionCountries)
            : ((existing.countries?.length ? existing.countries : movie.countries)?.length
                ? (existing.countries?.length ? existing.countries : movie.countries)
                : existing.productionCountries || movie.productionCountries)
        )).slice(0, 15);

    const mergedCastProfiles = isFieldLocked('cast')
      ? sanitizeCastProfiles(existing.castProfiles)
      : sanitizeCastProfiles(
          options.isManualEdit
            ? (movie.castProfiles ?? existing.castProfiles)
            : (existing.castProfiles?.length ? existing.castProfiles : movie.castProfiles)
        );

    const mergedCrewProfiles = isFieldLocked('cast')
      ? sanitizeCastProfiles(existing.crewProfiles).slice(0, 25)
      : sanitizeCastProfiles(
          options.isManualEdit
            ? (movie.crewProfiles ?? existing.crewProfiles)
            : (existing.crewProfiles?.length ? existing.crewProfiles : movie.crewProfiles)
        ).slice(0, 25);

    const mergedTrailers = isFieldLocked('trailers')
      ? sanitizeTrailers(existing.trailers)
      : sanitizeTrailers(
          options.isManualEdit
            ? (movie.trailers ?? existing.trailers)
            : (existing.trailers?.length ? existing.trailers : movie.trailers)
        );

    const nextIsDraft = movie.isDraft !== undefined ? Boolean(movie.isDraft) : Boolean(existing.isDraft);
    const hadFirstPublished = Boolean(existing.firstPublishedAt);
    const nextFirstPublishedAt = hadFirstPublished
      ? normalizeTimestampField(existing.firstPublishedAt)
      : !nextIsDraft
        ? (existing.isDraft ? serverTimestamp() : normalizeTimestampField(existing.createdAt))
        : undefined;

    const cleanMovieUpdate = stripUndefinedDeep<Record<string, unknown>>({
      tmdbId: safeNonNegNum(Number(existing.tmdbId) > 0 && !options.isManualEdit ? existing.tmdbId : (movie.tmdbId || existing.tmdbId), 0),
      imdbId: clampStr(options.isManualEdit ? (movie.imdbId ?? existing.imdbId) : (existing.imdbId || movie.imdbId), 32),
      traktId: safeNonNegNum(Number(existing.traktId) > 0 && !options.isManualEdit ? existing.traktId : (movie.traktId || existing.traktId), 0),
      titleAr: isFieldLocked('titleAr') ? clampStr(existing.titleAr, 300) || 'Untitled' : clampStr(movie.titleAr || existing.titleAr, 300) || 'Untitled',
      titleEn: isFieldLocked('titleEn') ? clampStr(existing.titleEn, 300) || 'Untitled' : clampStr(movie.titleEn || existing.titleEn, 300) || 'Untitled',
      alternateNames: clampList(
        movie.alternateNames?.length ? movie.alternateNames : existing.alternateNames,
        15,
        160
      ),
      overviewAr: isFieldLocked('overview')
        ? clampStr(existing.overviewAr || movie.overviewAr, 4000)
        : clampStr(movie.overviewAr || existing.overviewAr, 4000),
      overviewEn: isFieldLocked('overview')
        ? clampStr(existing.overviewEn || movie.overviewEn, 4000)
        : clampStr(movie.overviewEn || existing.overviewEn, 4000),
      posterPath: isFieldLocked('posterPath')
        ? clampStr(existing.posterPath || movie.posterPath, 1000)
        : clampStr(movie.posterPath || existing.posterPath, 1000),
      backdropPath: isFieldLocked('backdropPath')
        ? clampStr(existing.backdropPath || movie.backdropPath, 1000)
        : clampStr(movie.backdropPath || existing.backdropPath, 1000),
      heroImageUrl: isFieldLocked('heroImageUrl')
        ? clampStr(existing.heroImageUrl, 1000)
        : clampStr(options.isManualEdit ? (movie.heroImageUrl ?? existing.heroImageUrl) : (existing.heroImageUrl || movie.heroImageUrl), 1000),
      thumbnailUrl: clampStr(options.isManualEdit ? (movie.thumbnailUrl ?? existing.thumbnailUrl) : (existing.thumbnailUrl || movie.thumbnailUrl), 1000),
      posterFallbackUrls: clampList(
        movie.posterFallbackUrls?.length ? movie.posterFallbackUrls : existing.posterFallbackUrls,
        8,
        1000
      ),
      backdropFallbackUrls: clampList(
        movie.backdropFallbackUrls?.length ? movie.backdropFallbackUrls : existing.backdropFallbackUrls,
        8,
        1000
      ),
      releaseDate: clampStr(options.isManualEdit ? (movie.releaseDate ?? existing.releaseDate) : (existing.releaseDate || movie.releaseDate), 32),
      releaseYear: safeReleaseYear(
        respectManual ? (existing.releaseYear || movie.releaseYear) : (movie.releaseYear || existing.releaseYear),
        2024
      ),
      runtime: safeNonNegNum(movie.runtime ?? existing.runtime, 0, 2000),
      voteAverage: Math.min(10, Math.max(0, safeNonNegNum(movie.voteAverage ?? existing.voteAverage, 0, 10))),
      popularity: safeNonNegNum(movie.popularity ?? existing.popularity, 0),
      originalLanguage: clampStr(options.isManualEdit ? (movie.originalLanguage ?? existing.originalLanguage) : (existing.originalLanguage || movie.originalLanguage || 'en'), 16),
      productionCountries: clampStr(mergedCountries.join(', ') || existing.productionCountries || movie.productionCountries, 200),
      countries: mergedCountries,
      originRegion: clampMovieRegion(
        isFieldLocked('originRegion')
          ? existing.originRegion
          : (movie.originRegion && movie.originRegion !== 'foreign'
              ? movie.originRegion
              : (mergedCountries.length > 0 || movie.originalLanguage || existing.originalLanguage
                  ? deriveOriginRegionFromCountriesAndLang(
                      mergedCountries,
                      movie.originalLanguage || existing.originalLanguage || '',
                      movie.genres || existing.genres || []
                    )
                  : movie.originRegion || existing.originRegion || 'foreign'))
      ),
      genres: isFieldLocked('genres') && existing.genres?.length ? clampList(existing.genres, 15, 60) : clampList(movie.genres?.length ? movie.genres : existing.genres, 15, 60),
      cast: isFieldLocked('cast') && existing.cast?.length ? clampList(existing.cast, 30, 100) : clampList(movie.cast?.length ? movie.cast : existing.cast, 30, 100),
      castProfiles: mergedCastProfiles,
      crewProfiles: mergedCrewProfiles,
      director: respectManual && existing.director ? clampStr(existing.director, 200) : clampStr(movie.director || existing.director, 200),
      writer: clampStr(options.isManualEdit ? (movie.writer ?? existing.writer) : (existing.writer || movie.writer), 200),
      productionCompany: clampStr(options.isManualEdit ? (movie.productionCompany ?? existing.productionCompany) : (existing.productionCompany || movie.productionCompany), 250),
      trailerKey: clampStr(
        isFieldLocked('trailers')
          ? (existing.trailerKey || primaryTrailerKey)
          : (options.isManualEdit ? (primaryTrailerKey || existing.trailerKey) : (existing.trailerKey || primaryTrailerKey)),
        120
      ),
      trailers: mergedTrailers,
      lockedFields: clampList(options.isManualEdit ? (movie.lockedFields ?? existing.lockedFields) : existing.lockedFields, 25, 40),
      isDraft: nextIsDraft,
      ...(nextFirstPublishedAt !== undefined ? { firstPublishedAt: nextFirstPublishedAt } : {}),
      status: clampContentStatus(shouldKeepStatus ? existing.status : movie.status, 'Pending'),
      viewsCount: safeNonNegNum(existing.viewsCount ?? movie.viewsCount, 0),
      isFeatured: options.isManualEdit ? Boolean(movie.isFeatured) : Boolean(existing.isFeatured || movie.isFeatured),
      manualOverride: Boolean(options.isManualEdit || existing.manualOverride || movie.manualOverride),
      createdAt: normalizeTimestampField(existing.createdAt),
      updatedAt: serverTimestamp(),
    });
    const movieUpdateCheck = assertValidPayloadOrThrow(
      'movie',
      mode,
      id,
      cleanMovieUpdate,
      existing as unknown as Record<string, unknown>
    );
    // Use clean setDoc on existing doc as well so any legacy stray fields outside firestore.rules hasOnly allowlist are pruned safely
    await runAdminWriteWithRetry(
      {
        collection: 'movies',
        documentId: id,
        operationType: OperationType.WRITE,
        mode,
        payloadValidation: movieUpdateCheck,
      },
      () => setDoc(doc(db, 'movies', id), cleanMovieUpdate)
    );
    await verifyWritePersisted('movies', id, mode);
    return id;
  }

  const series = data as Omit<Series, 'id'> & { id?: string };
  const existing = await findExistingContentDoc<Series>('series', series);
  const seriesId = existing?.id || sanitizeId(series.id || (series.tmdbId > 0 ? `tmdb_series_${series.tmdbId}` : `custom_series_${Date.now()}`));
  const seriesMode: 'create' | 'update' = existing ? 'update' : 'create';

  const resolvedSeriesCountries = parseCountriesToIsoList(
    series.countries?.length ? series.countries : series.productionCountries
  ).slice(0, 15);
  const resolvedSeriesTrailers = sanitizeTrailers(series.trailers);
  const primarySeriesTrailerKey = clampStr(
    clampStr(series.trailerKey, 120) ||
      resolvedSeriesTrailers.find((t) => t.isPrimary)?.key ||
      resolvedSeriesTrailers[0]?.key ||
      resolvedSeriesTrailers[0]?.embedUrl ||
      '',
    120
  );
  const seriesOriginLocked = (series.lockedFields || []).includes('originRegion');
  const derivedSeriesRegion =
    resolvedSeriesCountries.length > 0 || series.originalLanguage || (series.genres || []).length > 0
      ? deriveSeriesRegionFromCountriesAndLang(resolvedSeriesCountries, series.originalLanguage || '', series.genres || [])
      : 'foreign';
  const computedSeriesRegion = clampSeriesRegion(
    seriesOriginLocked && series.originRegion
      ? series.originRegion
      : series.originRegion && series.originRegion !== 'foreign'
        ? series.originRegion
        : derivedSeriesRegion
  );

  if (!existing) {
    const isDraft = Boolean(series.isDraft);
    const createSeriesPayload = stripUndefinedDeep<Record<string, unknown>>({
      tmdbId: safeNonNegNum(series.tmdbId, 0),
      imdbId: clampStr(series.imdbId, 32),
      traktId: safeNonNegNum(series.traktId, 0),
      titleAr: clampStr(series.titleAr, 300) || clampStr(series.titleEn, 300) || 'Untitled',
      titleEn: clampStr(series.titleEn, 300) || clampStr(series.titleAr, 300) || 'Untitled',
      alternateNames: clampList(series.alternateNames, 15, 160),
      overviewAr: clampStr(series.overviewAr, 4000),
      overviewEn: clampStr(series.overviewEn, 4000),
      posterPath: clampStr(series.posterPath, 1000),
      backdropPath: clampStr(series.backdropPath, 1000),
      heroImageUrl: clampStr(series.heroImageUrl, 1000),
      thumbnailUrl: clampStr(series.thumbnailUrl, 1000),
      posterFallbackUrls: clampList(series.posterFallbackUrls, 8, 1000),
      backdropFallbackUrls: clampList(series.backdropFallbackUrls, 8, 1000),
      firstAirDate: clampStr(series.firstAirDate, 32),
      releaseYear: safeReleaseYear(series.releaseYear, 2024),
      voteAverage: Math.min(10, Math.max(0, safeNonNegNum(series.voteAverage, 0, 10))),
      popularity: safeNonNegNum(series.popularity, 0),
      originalLanguage: clampStr(series.originalLanguage || 'en', 16),
      productionCountries: clampStr(resolvedSeriesCountries.join(', ') || series.productionCountries, 200),
      countries: resolvedSeriesCountries,
      originRegion: computedSeriesRegion,
      genres: clampList(series.genres, 15, 60),
      cast: clampList(series.cast, 30, 100),
      castProfiles: sanitizeCastProfiles(series.castProfiles),
      crewProfiles: sanitizeCastProfiles(series.crewProfiles).slice(0, 25),
      creator: clampStr(series.creator, 200),
      writer: clampStr(series.writer, 200),
      productionCompany: clampStr(series.productionCompany, 250),
      seasonsCount: safeNonNegNum(series.seasonsCount ?? seasons.length, 0, 200),
      episodesCount: safeNonNegNum(series.episodesCount ?? seasons.reduce((a, s) => a + s.episodes.length, 0), 0, 10000),
      trailerKey: primarySeriesTrailerKey,
      trailers: resolvedSeriesTrailers,
      lockedFields: clampList(series.lockedFields, 25, 40),
      isDraft,
      ...(!isDraft ? { firstPublishedAt: serverTimestamp() } : {}),
      status: clampContentStatus(series.status, 'Pending'),
      viewsCount: safeNonNegNum(series.viewsCount, 0),
      isFeatured: Boolean(series.isFeatured),
      isRamadan: Boolean(series.isRamadan),
      manualOverride: Boolean(options.isManualEdit || series.manualOverride),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const seriesCreateCheck = assertValidPayloadOrThrow('series', 'create', seriesId, createSeriesPayload, null);
    await runAdminWriteWithRetry(
      {
        collection: 'series',
        documentId: seriesId,
        operationType: OperationType.WRITE,
        mode: 'create',
        payloadValidation: seriesCreateCheck,
      },
      () => setDoc(doc(db, 'series', seriesId), createSeriesPayload)
    );
  } else {
    const locks = new Set(existing.lockedFields || []);
    const respectManual = Boolean(existing.manualOverride && !options.isManualEdit);
    const isFieldLocked = (key: string) => !options.isManualEdit && (locks.has(key) || respectManual);
    const shouldKeepStatus =
      respectManual || options.preserveExistingStatus || !series.status || series.status === 'Pending';

    const mergedCountries = (isFieldLocked('countries')
      ? parseCountriesToIsoList(existing.countries?.length ? existing.countries : existing.productionCountries)
      : parseCountriesToIsoList(
          options.isManualEdit
            ? (series.countries?.length ? series.countries : series.productionCountries ?? existing.countries ?? existing.productionCountries)
            : ((existing.countries?.length ? existing.countries : series.countries)?.length
                ? (existing.countries?.length ? existing.countries : series.countries)
                : existing.productionCountries || series.productionCountries)
        )).slice(0, 15);

    const mergedCastProfiles = isFieldLocked('cast')
      ? sanitizeCastProfiles(existing.castProfiles)
      : sanitizeCastProfiles(
          options.isManualEdit
            ? (series.castProfiles ?? existing.castProfiles)
            : (existing.castProfiles?.length ? existing.castProfiles : series.castProfiles)
        );

    const mergedCrewProfiles = isFieldLocked('cast')
      ? sanitizeCastProfiles(existing.crewProfiles).slice(0, 25)
      : sanitizeCastProfiles(
          options.isManualEdit
            ? (series.crewProfiles ?? existing.crewProfiles)
            : (existing.crewProfiles?.length ? existing.crewProfiles : series.crewProfiles)
        ).slice(0, 25);

    const mergedTrailers = isFieldLocked('trailers')
      ? sanitizeTrailers(existing.trailers)
      : sanitizeTrailers(
          options.isManualEdit
            ? (series.trailers ?? existing.trailers)
            : (existing.trailers?.length ? existing.trailers : series.trailers)
        );

    const nextIsDraft = series.isDraft !== undefined ? Boolean(series.isDraft) : Boolean(existing.isDraft);
    const hadFirstPublished = Boolean(existing.firstPublishedAt);
    const nextFirstPublishedAt = hadFirstPublished
      ? normalizeTimestampField(existing.firstPublishedAt)
      : !nextIsDraft
        ? (existing.isDraft ? serverTimestamp() : normalizeTimestampField(existing.createdAt))
        : undefined;

    const cleanSeriesUpdate = stripUndefinedDeep<Record<string, unknown>>({
      tmdbId: safeNonNegNum(Number(existing.tmdbId) > 0 && !options.isManualEdit ? existing.tmdbId : (series.tmdbId || existing.tmdbId), 0),
      imdbId: clampStr(options.isManualEdit ? (series.imdbId ?? existing.imdbId) : (existing.imdbId || series.imdbId), 32),
      traktId: safeNonNegNum(Number(existing.traktId) > 0 && !options.isManualEdit ? existing.traktId : (series.traktId || existing.traktId), 0),
      titleAr: isFieldLocked('titleAr') ? clampStr(existing.titleAr, 300) || 'Untitled' : clampStr(series.titleAr || existing.titleAr, 300) || 'Untitled',
      titleEn: isFieldLocked('titleEn') ? clampStr(existing.titleEn, 300) || 'Untitled' : clampStr(series.titleEn || existing.titleEn, 300) || 'Untitled',
      alternateNames: clampList(
        series.alternateNames?.length ? series.alternateNames : existing.alternateNames,
        15,
        160
      ),
      overviewAr: isFieldLocked('overview')
        ? clampStr(existing.overviewAr || series.overviewAr, 4000)
        : clampStr(series.overviewAr || existing.overviewAr, 4000),
      overviewEn: isFieldLocked('overview')
        ? clampStr(existing.overviewEn || series.overviewEn, 4000)
        : clampStr(series.overviewEn || existing.overviewEn, 4000),
      posterPath: isFieldLocked('posterPath')
        ? clampStr(existing.posterPath || series.posterPath, 1000)
        : clampStr(series.posterPath || existing.posterPath, 1000),
      backdropPath: isFieldLocked('backdropPath')
        ? clampStr(existing.backdropPath || series.backdropPath, 1000)
        : clampStr(series.backdropPath || existing.backdropPath, 1000),
      heroImageUrl: isFieldLocked('heroImageUrl')
        ? clampStr(existing.heroImageUrl, 1000)
        : clampStr(options.isManualEdit ? (series.heroImageUrl ?? existing.heroImageUrl) : (existing.heroImageUrl || series.heroImageUrl), 1000),
      thumbnailUrl: clampStr(options.isManualEdit ? (series.thumbnailUrl ?? existing.thumbnailUrl) : (existing.thumbnailUrl || series.thumbnailUrl), 1000),
      posterFallbackUrls: clampList(
        series.posterFallbackUrls?.length ? series.posterFallbackUrls : existing.posterFallbackUrls,
        8,
        1000
      ),
      backdropFallbackUrls: clampList(
        series.backdropFallbackUrls?.length ? series.backdropFallbackUrls : existing.backdropFallbackUrls,
        8,
        1000
      ),
      firstAirDate: clampStr(options.isManualEdit ? (series.firstAirDate ?? existing.firstAirDate) : (existing.firstAirDate || series.firstAirDate), 32),
      releaseYear: safeReleaseYear(
        respectManual ? (existing.releaseYear || series.releaseYear) : (series.releaseYear || existing.releaseYear),
        2024
      ),
      voteAverage: Math.min(10, Math.max(0, safeNonNegNum(series.voteAverage ?? existing.voteAverage, 0, 10))),
      popularity: safeNonNegNum(series.popularity ?? existing.popularity, 0),
      originalLanguage: clampStr(options.isManualEdit ? (series.originalLanguage ?? existing.originalLanguage) : (existing.originalLanguage || series.originalLanguage || 'en'), 16),
      productionCountries: clampStr(mergedCountries.join(', ') || existing.productionCountries || series.productionCountries, 200),
      countries: mergedCountries,
      originRegion: clampSeriesRegion(
        isFieldLocked('originRegion')
          ? existing.originRegion
          : (series.originRegion && series.originRegion !== 'foreign'
              ? series.originRegion
              : (mergedCountries.length > 0 || series.originalLanguage || existing.originalLanguage
                  ? deriveSeriesRegionFromCountriesAndLang(
                      mergedCountries,
                      series.originalLanguage || existing.originalLanguage || '',
                      series.genres || existing.genres || []
                    )
                  : series.originRegion || existing.originRegion || 'foreign'))
      ),
      genres: isFieldLocked('genres') && existing.genres?.length ? clampList(existing.genres, 15, 60) : clampList(series.genres?.length ? series.genres : existing.genres, 15, 60),
      cast: isFieldLocked('cast') && existing.cast?.length ? clampList(existing.cast, 30, 100) : clampList(series.cast?.length ? series.cast : existing.cast, 30, 100),
      castProfiles: mergedCastProfiles,
      crewProfiles: mergedCrewProfiles,
      creator: respectManual && existing.creator ? clampStr(existing.creator, 200) : clampStr(series.creator || existing.creator, 200),
      writer: clampStr(options.isManualEdit ? (series.writer ?? existing.writer) : (existing.writer || series.writer), 200),
      productionCompany: clampStr(options.isManualEdit ? (series.productionCompany ?? existing.productionCompany) : (existing.productionCompany || series.productionCompany), 250),
      seasonsCount: safeNonNegNum(Math.max(Number(existing.seasonsCount || 0), Number(series.seasonsCount || seasons.length || 0)), 0, 200),
      episodesCount: safeNonNegNum(
        Math.max(
          Number(existing.episodesCount || 0),
          Number(series.episodesCount || seasons.reduce((a, s) => a + s.episodes.length, 0))
        ),
        0,
        10000
      ),
      trailerKey: clampStr(
        isFieldLocked('trailers')
          ? (existing.trailerKey || primarySeriesTrailerKey)
          : (options.isManualEdit ? (primarySeriesTrailerKey || existing.trailerKey) : (existing.trailerKey || primarySeriesTrailerKey)),
        120
      ),
      trailers: mergedTrailers,
      lockedFields: clampList(options.isManualEdit ? (series.lockedFields ?? existing.lockedFields) : existing.lockedFields, 25, 40),
      isDraft: nextIsDraft,
      ...(nextFirstPublishedAt !== undefined ? { firstPublishedAt: nextFirstPublishedAt } : {}),
      status: clampContentStatus(shouldKeepStatus ? existing.status : series.status, 'Pending'),
      viewsCount: safeNonNegNum(existing.viewsCount ?? series.viewsCount, 0),
      isFeatured: options.isManualEdit ? Boolean(series.isFeatured) : Boolean(existing.isFeatured || series.isFeatured),
      isRamadan: options.isManualEdit ? Boolean(series.isRamadan) : Boolean(existing.isRamadan || series.isRamadan),
      manualOverride: Boolean(options.isManualEdit || existing.manualOverride || series.manualOverride),
      createdAt: normalizeTimestampField(existing.createdAt),
      updatedAt: serverTimestamp(),
    });
    const seriesUpdateCheck = assertValidPayloadOrThrow(
      'series',
      seriesMode,
      seriesId,
      cleanSeriesUpdate,
      existing as unknown as Record<string, unknown>
    );
    await runAdminWriteWithRetry(
      {
        collection: 'series',
        documentId: seriesId,
        operationType: OperationType.WRITE,
        mode: seriesMode,
        payloadValidation: seriesUpdateCheck,
      },
      () => setDoc(doc(db, 'series', seriesId), cleanSeriesUpdate)
    );
  }

  try {
    if (seasons.length > 0) {
      const existingEpsSnap = await getDocs(query(collection(db, 'episodes'), where('seriesId', '==', seriesId)));
      const existingEpMap = new Map<string, { createdAt: unknown; status?: ContentStatus; isActive?: boolean }>();
      for (const d of existingEpsSnap.docs) {
        const epData = d.data() as { createdAt?: unknown; status?: ContentStatus; isActive?: boolean };
        existingEpMap.set(d.id, { createdAt: epData.createdAt, status: epData.status, isActive: epData.isActive });
      }

      for (const s of seasons) {
        const seasonId = sanitizeId(`${seriesId}_s${s.seasonNumber}`);
        const sExisting = await getDoc(doc(db, 'seasons', seasonId));
        await setDoc(doc(db, 'seasons', seasonId), {
          seriesId,
          seasonNumber: Number(s.seasonNumber),
          nameAr: clampStr(s.nameAr, 300) || `الموسم ${s.seasonNumber}`,
          nameEn: clampStr(s.nameEn, 300) || `Season ${s.seasonNumber}`,
          overviewAr: clampStr(s.overviewAr, 3000),
          overviewEn: clampStr(s.overviewEn, 3000),
          posterPath: clampStr(s.posterPath, 1000),
          airDate: clampStr(s.airDate, 32),
          episodeCount: Number(s.episodeCount) || s.episodes.length,
          createdAt: sExisting.exists() ? normalizeTimestampField(sExisting.data().createdAt) : serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        const CHUNK_SIZE = 400;
        for (let i = 0; i < s.episodes.length; i += CHUNK_SIZE) {
          const chunk = s.episodes.slice(i, i + CHUNK_SIZE);
          const batch = writeBatch(db);
          for (const ep of chunk) {
            const epId = sanitizeId(`${seasonId}_e${ep.episodeNumber}`);
            const prev = existingEpMap.get(epId);
            batch.set(doc(db, 'episodes', epId), {
              seriesId,
              seasonId,
              seasonNumber: Number(ep.seasonNumber),
              episodeNumber: Number(ep.episodeNumber),
              nameAr: clampStr(ep.nameAr, 300) || `الحلقة ${ep.episodeNumber}`,
              nameEn: clampStr(ep.nameEn, 300) || `Episode ${ep.episodeNumber}`,
              overviewAr: clampStr(ep.overviewAr, 3000),
              overviewEn: clampStr(ep.overviewEn, 3000),
              stillPath: clampStr(ep.stillPath, 1000),
              runtime: Number(ep.runtime) || 45,
              airDate: clampStr(ep.airDate, 32),
              isActive: prev?.isActive ?? true,
              status: clampContentStatus(prev?.status, 'Pending'),
              createdAt: prev?.createdAt ? normalizeTimestampField(prev.createdAt) : serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          await batch.commit();
        }
      }
    }

    await verifyWritePersisted('series', seriesId, seriesMode);
    return seriesId;
  } catch (error) {
    if (isSaveStageError(error)) throw error;
    handleFirestoreError(error, OperationType.WRITE, `series/${seriesId}`);
  }
}

export async function saveManualContentOverride(
  type: 'movie' | 'series',
  id: string,
  updates: {
    titleAr?: string;
    titleEn?: string;
    overviewAr?: string;
    overviewEn?: string;
    posterPath?: string;
    backdropPath?: string;
    releaseYear?: number;
    trailerKey?: string;
    productionCountries?: string;
    status?: ContentStatus;
  }
): Promise<void> {
  const colName = type === 'movie' ? 'movies' : 'series';
  try {
    const payload: Record<string, unknown> = {
      manualOverride: true,
      updatedAt: serverTimestamp(),
    };
    if (updates.titleAr !== undefined) payload.titleAr = clampStr(updates.titleAr, 300);
    if (updates.titleEn !== undefined) payload.titleEn = clampStr(updates.titleEn, 300);
    if (updates.overviewAr !== undefined) payload.overviewAr = clampStr(updates.overviewAr, 4000);
    if (updates.overviewEn !== undefined) payload.overviewEn = clampStr(updates.overviewEn, 4000);
    if (updates.posterPath !== undefined) payload.posterPath = clampStr(updates.posterPath, 1000);
    if (updates.backdropPath !== undefined) payload.backdropPath = clampStr(updates.backdropPath, 1000);
    if (updates.releaseYear !== undefined) payload.releaseYear = Math.min(2100, Math.max(1880, Number(updates.releaseYear) || 2024));
    if (updates.trailerKey !== undefined) payload.trailerKey = clampStr(updates.trailerKey, 64);
    if (updates.productionCountries !== undefined) payload.productionCountries = clampStr(updates.productionCountries, 200);
    if (updates.status !== undefined) payload.status = updates.status;

    await updateDoc(doc(db, colName, id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `${colName}/${id}`);
  }
}

export async function upsertMovieRecord(
  movie: Omit<Movie, 'id'> & { id?: string },
  options: { preserveExistingStatus?: boolean; isManualEdit?: boolean } = {}
): Promise<string> {
  const id = await mergeOrCreateContent('movie', movie, [], options);
  invalidateFullAdminCatalogCache();
  void invalidateServerAdminCatalogCache();
  return id;
}

export async function upsertSeriesWithSeasons(
  series: Omit<Series, 'id'> & { id?: string },
  seasons: Array<{
    seasonNumber: number;
    nameAr: string;
    nameEn: string;
    overviewAr?: string;
    overviewEn?: string;
    posterPath?: string;
    airDate?: string;
    episodeCount: number;
    episodes: Array<{
      seasonNumber: number;
      episodeNumber: number;
      nameAr: string;
      nameEn: string;
      overviewAr?: string;
      overviewEn?: string;
      stillPath?: string;
      runtime?: number;
      airDate?: string;
    }>;
  }> = [],
  options: { preserveExistingStatus?: boolean; isManualEdit?: boolean } = {}
): Promise<string> {
  const id = await mergeOrCreateContent('series', series, seasons, options);
  invalidateFullAdminCatalogCache();
  void invalidateServerAdminCatalogCache();
  return id;
}

export async function refreshTmdbCatalogMetadata(
  movieList: Movie[],
  seriesList: Series[]
): Promise<{ updatedMovies: number; updatedSeries: number }> {
  const priorityScore = (x: { trailerKey?: string; posterPath?: string; backdropPath?: string }) =>
    (!x.trailerKey ? 2 : 0) + (!x.posterPath ? 2 : 0) + (!x.backdropPath ? 2 : 0);

  const movieTargets = movieList
    .filter((m) => m.tmdbId > 0)
    .sort((a, b) => priorityScore(b) - priorityScore(a))
    .slice(0, 15);
  const seriesTargets = seriesList
    .filter((s) => s.tmdbId > 0)
    .sort((a, b) => priorityScore(b) - priorityScore(a))
    .slice(0, 10);

  let updatedMovies = 0;
  let updatedSeries = 0;

  for (const m of movieTargets) {
    try {
      const resp = await fetch(`/api/tmdb/details/movie/${m.tmdbId}`);
      if (!resp.ok) continue;
      const det = await resp.json();
      await mergeOrCreateContent(
        'movie',
        {
          id: m.id,
          tmdbId: det.tmdbId,
          imdbId: det.imdbId || m.imdbId,
          traktId: m.traktId || 0,
          titleAr: det.titleAr || m.titleAr,
          titleEn: det.titleEn || m.titleEn,
          overviewAr: det.overviewAr || m.overviewAr,
          overviewEn: det.overviewEn || m.overviewEn,
          posterPath: det.posterPath || m.posterPath,
          backdropPath: det.backdropPath || m.backdropPath,
          releaseDate: det.releaseDate || m.releaseDate,
          releaseYear: det.releaseYear || m.releaseYear,
          runtime: det.runtime || m.runtime,
          voteAverage: det.voteAverage ?? m.voteAverage,
          popularity: det.popularity ?? m.popularity,
          originalLanguage: det.originalLanguage || m.originalLanguage,
          productionCountries: det.productionCountries || m.productionCountries || '',
          originRegion: (det.originRegion || m.originRegion || 'foreign') as MovieRegion,
          genres: det.genres?.length ? det.genres : m.genres,
          cast: det.cast?.length ? det.cast : m.cast,
          director: det.director || m.director,
          trailerKey: det.trailerKey || m.trailerKey || '',
          status: m.status,
          viewsCount: m.viewsCount,
          isFeatured: m.isFeatured,
        },
        [],
        { preserveExistingStatus: true }
      );
      updatedMovies += 1;
    } catch {
      continue;
    }
  }

  for (const s of seriesTargets) {
    try {
      const resp = await fetch(`/api/tmdb/details/tv/${s.tmdbId}`);
      if (!resp.ok) continue;
      const det = await resp.json();
      await mergeOrCreateContent(
        'series',
        {
          id: s.id,
          tmdbId: det.tmdbId,
          imdbId: det.imdbId || s.imdbId,
          traktId: s.traktId || 0,
          titleAr: det.titleAr || s.titleAr,
          titleEn: det.titleEn || s.titleEn,
          overviewAr: det.overviewAr || s.overviewAr,
          overviewEn: det.overviewEn || s.overviewEn,
          posterPath: det.posterPath || s.posterPath,
          backdropPath: det.backdropPath || s.backdropPath,
          firstAirDate: det.releaseDate || s.firstAirDate,
          releaseYear: det.releaseYear || s.releaseYear,
          voteAverage: det.voteAverage ?? s.voteAverage,
          popularity: det.popularity ?? s.popularity,
          originalLanguage: det.originalLanguage || s.originalLanguage,
          productionCountries: det.productionCountries || s.productionCountries || '',
          originRegion: (det.originRegion || s.originRegion || 'foreign') as SeriesRegion,
          genres: det.genres?.length ? det.genres : s.genres,
          cast: det.cast?.length ? det.cast : s.cast,
          creator: det.creator || s.creator,
          seasonsCount: det.seasonsCount || s.seasonsCount,
          episodesCount: det.episodesCount || s.episodesCount,
          trailerKey: det.trailerKey || s.trailerKey || '',
          status: s.status,
          viewsCount: s.viewsCount,
          isFeatured: s.isFeatured,
        },
        det.seasons || [],
        { preserveExistingStatus: true }
      );
      updatedSeries += 1;
    } catch {
      continue;
    }
  }

  return { updatedMovies, updatedSeries };
}

export async function deleteCatalogItem(type: 'movie' | 'series', id: string): Promise<void> {
  try {
    await deleteDoc(doc(db, type === 'movie' ? 'movies' : 'series', id));
    invalidateFullAdminCatalogCache();
    void invalidateServerAdminCatalogCache();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `${type}/${id}`);
  }
}

export async function toggleFeaturedContent(
  contentId: string,
  contentType: 'movie' | 'series' | 'anime',
  isFeatured: boolean
): Promise<void> {
  const col = contentType === 'movie' ? 'movies' : contentType === 'anime' ? 'anime' : 'series';
  const featId = sanitizeId(`feat_${contentType}_${contentId}`);
  try {
    await updateDoc(doc(db, col, contentId), {
      isFeatured,
      updatedAt: serverTimestamp(),
    });
    if (isFeatured) {
      await setDoc(doc(db, 'featuredContent', featId), {
        contentId,
        contentType,
        sortOrder: 1,
        isActive: true,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await deleteDoc(doc(db, 'featuredContent', featId));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `featuredContent/${featId}`);
  }
}

// Admin Seasons & Episodes CRUD (preserves createdAt and existing videoSources)
export async function upsertSeasonRecord(input: {
  id?: string;
  seriesId: string;
  seasonNumber: number;
  nameAr: string;
  nameEn: string;
  overviewAr?: string;
  overviewEn?: string;
  posterPath?: string;
  airDate?: string;
  episodeCount?: number;
}): Promise<string> {
  const seriesId = String(input.seriesId || '').trim();
  if (!seriesId) throw new Error('seriesId is required');
  const seasonId = sanitizeId(input.id || `${seriesId}_s${input.seasonNumber}`);
  try {
    const existing = await getDoc(doc(db, 'seasons', seasonId));
    await setDoc(doc(db, 'seasons', seasonId), {
      seriesId,
      seasonNumber: Math.max(0, Number(input.seasonNumber)),
      nameAr: clampStr(input.nameAr, 300) || `الموسم ${input.seasonNumber}`,
      nameEn: clampStr(input.nameEn, 300) || `Season ${input.seasonNumber}`,
      overviewAr: clampStr(input.overviewAr, 3000),
      overviewEn: clampStr(input.overviewEn, 3000),
      posterPath: clampStr(input.posterPath, 1000),
      airDate: clampStr(input.airDate, 32),
      episodeCount: Math.max(0, Number(input.episodeCount ?? (existing.exists() ? existing.data().episodeCount : 0))),
      createdAt: existing.exists() ? existing.data().createdAt : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return seasonId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `seasons/${seasonId}`);
  }
}

export async function deleteSeasonRecord(seasonId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'seasons', seasonId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `seasons/${seasonId}`);
  }
}

export async function upsertEpisodeRecord(input: {
  id?: string;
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
  isActive?: boolean;
}): Promise<string> {
  const seriesId = String(input.seriesId || '').trim();
  const seasonId = String(input.seasonId || '').trim();
  if (!seriesId || !seasonId) throw new Error('seriesId and seasonId are required');
  const epId = sanitizeId(input.id || `${seasonId}_e${input.episodeNumber}`);

  try {
    const existing = await getDoc(doc(db, 'episodes', epId));
    const existingData = existing.exists() ? (existing.data() as Episode & { createdAt?: unknown }) : null;
    await setDoc(doc(db, 'episodes', epId), {
      seriesId,
      seasonId,
      seasonNumber: Math.max(0, Number(input.seasonNumber)),
      episodeNumber: Math.max(0, Number(input.episodeNumber)),
      sortOrder: Math.max(0, Math.min(5000, Number(input.sortOrder ?? existingData?.sortOrder ?? input.episodeNumber))),
      nameAr: clampStr(input.nameAr, 300) || `الحلقة ${input.episodeNumber}`,
      nameEn: clampStr(input.nameEn, 300) || `Episode ${input.episodeNumber}`,
      overviewAr: clampStr(input.overviewAr, 3000),
      overviewEn: clampStr(input.overviewEn, 3000),
      stillPath: clampStr(input.stillPath, 1000),
      runtime: Math.max(0, Number(input.runtime || 45)),
      airDate: clampStr(input.airDate, 32),
      isActive: input.isActive !== undefined ? Boolean(input.isActive) : (existingData?.isActive ?? true),
      status: existingData?.status || 'Pending',
      createdAt: existingData?.createdAt || serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return epId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `episodes/${epId}`);
  }
}

export async function swapEpisodeOrder(
  episodesInSeason: Episode[],
  index: number,
  delta: -1 | 1
): Promise<void> {
  const targetIdx = index + delta;
  if (index < 0 || targetIdx < 0 || index >= episodesInSeason.length || targetIdx >= episodesInSeason.length) {
    return;
  }
  const reordered = [...episodesInSeason];
  const [moved] = reordered.splice(index, 1);
  reordered.splice(targetIdx, 0, moved);

  try {
    const batch = writeBatch(db);
    reordered.forEach((ep, i) => {
      batch.update(doc(db, 'episodes', ep.id), {
        sortOrder: i + 1,
        updatedAt: serverTimestamp(),
      });
    });
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, 'episodes/reorder');
  }
}

export async function deleteEpisodeRecord(episodeId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'episodes', episodeId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `episodes/${episodeId}`);
  }
}

// Live TV Channels CRUD & Test
export async function testLiveChannelOnServer(
  streamUrl: string,
  streamType: LiveStreamType,
  youtubeChannelId?: string
): Promise<SourceTestResult> {
  const sanitized = sanitizeLiveChannelInput(streamUrl, streamType, youtubeChannelId);
  const resp = await fetch('/api/sources/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sourceUrl: sanitized.embedUrl || sanitized.streamUrl,
      sourceType: streamType,
    }),
  });
  const body = (await resp.json().catch(() => ({}))) as Partial<SourceTestResult> & { error?: string };
  if (!resp.ok) {
    throw new Error(body.error || body.message || `HTTP ${resp.status}`);
  }
  return body as SourceTestResult;
}

export async function saveLiveChannelRecord(
  input: {
    id?: string;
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
    category: LiveChannelCategory;
    categories?: LiveChannelCategory[];
    languages?: string[];
    streamType: LiveStreamType;
    streamUrl?: string;
    embedUrl?: string;
    youtubeChannelId?: string;
    servers?: LiveChannelServer[];
    epgId?: string;
    epgSource?: string;
    status?: 'live' | 'offline' | 'checking' | 'error';
    publishStatus?: 'published' | 'draft' | 'hidden';
    healthCategory?: LiveHealthCategory;
    accessType?: LiveAccessType;
    officialSourceOnly?: boolean;
    isSportsNetwork?: boolean;
    iframeMode?: IframeCompatibilityMode;
    sortOrder?: number;
    description?: string;
    officialWebsite?: string;
    isFeatured?: boolean;
    isActive?: boolean;
    isManual?: boolean;
    manualLock?: boolean;
  },
  options: { adminToken?: string } = {}
): Promise<string> {
  const id = sanitizeId(input.id || `live_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  const hasExplicitServers = Array.isArray(input.servers);

  let cleanedServers: LiveChannelServer[] = [];
  if (hasExplicitServers) {
    const seenSrvUrls = new Set<string>();
    const rawList = input.servers || [];
    for (let i = 0; i < rawList.length && cleanedServers.length < 20; i++) {
      const srv = rawList[i];
      const rawUrl = String(srv?.url || '').trim();
      if (!rawUrl) continue;
      let srvType: LiveStreamType = (srv.streamType || input.streamType || 'hls') as LiveStreamType;
      let normalizedSrvUrl = rawUrl;
      try {
        const sanSrv = sanitizeLiveChannelInput(rawUrl, srvType, input.youtubeChannelId);
        normalizedSrvUrl = sanSrv.embedUrl || sanSrv.streamUrl || rawUrl;
      } catch {
        normalizedSrvUrl = rawUrl;
      }
      if (!normalizedSrvUrl || seenSrvUrls.has(normalizedSrvUrl)) continue;
      seenSrvUrls.add(normalizedSrvUrl);
      cleanedServers.push(
        stripUndefinedDeep<LiveChannelServer>({
          ...srv,
          serverId: clampStr(srv.serverId || `srv_${cleanedServers.length + 1}`, 80),
          name: clampStr(srv.name || `Server ${cleanedServers.length + 1}`, 80),
          url: clampStr(normalizedSrvUrl, 1500),
          streamType: srvType,
          quality: clampStr(srv.quality || 'HD', 24),
          status: srv.status || 'live',
          priority: cleanedServers.length + 1,
          enabled: srv.enabled !== false,
          pinned: Boolean(srv.pinned),
          isDefault: Boolean(srv.isDefault),
        })
      );
    }
  }

  const defaultSrv =
    cleanedServers.find((s) => s.isDefault && s.enabled !== false) ||
    cleanedServers.find((s) => s.enabled !== false) ||
    cleanedServers[0];
  if (defaultSrv) {
    cleanedServers = cleanedServers.map((s) => ({
      ...s,
      isDefault: s === defaultSrv,
    }));
  }

  const effectiveRootType: LiveStreamType = (defaultSrv?.streamType || input.streamType || 'hls') as LiveStreamType;
  const effectiveRawUrl = hasExplicitServers
    ? defaultSrv?.url || ''
    : input.embedUrl || input.streamUrl || '';
  const sanitized = sanitizeLiveChannelInput(
    effectiveRawUrl,
    effectiveRootType,
    input.youtubeChannelId
  );
  const resolvedPublishStatus: 'published' | 'draft' | 'hidden' =
    input.publishStatus || (input.isActive === false ? 'hidden' : 'published');
  const resolvedIsActive = resolvedPublishStatus === 'published' && input.isActive !== false;

  const existing = await getDoc(doc(db, 'liveChannels', id));
  const mode: 'create' | 'update' = existing.exists() ? 'update' : 'create';
  const livePayload = stripUndefinedDeep<Record<string, unknown>>({
    canonicalId: clampStr(input.canonicalId || id, 160),
    tvgId: clampStr(input.tvgId, 160),
    channelNumber: Math.max(0, Math.min(99999, Number(input.channelNumber || 0))),
    nameAr: clampStr(input.nameAr || input.nameEn, 150) || 'قناة مباشرة',
    nameEn: clampStr(input.nameEn || input.nameAr, 150) || 'Live Channel',
    ...(input.altNames?.length ? { altNames: clampList(input.altNames, 15, 120) } : {}),
    ...(input.network ? { network: clampStr(input.network, 120) } : {}),
    logoUrl: clampStr(input.logoUrl, 1000),
    backdropUrl: clampStr(input.backdropUrl, 1000),
    country: clampStr(input.country, 64),
    ...(input.countryFlag ? { countryFlag: clampStr(input.countryFlag, 16) } : {}),
    ...(input.countryNameAr ? { countryNameAr: clampStr(input.countryNameAr, 100) } : {}),
    ...(input.countryNameEn ? { countryNameEn: clampStr(input.countryNameEn, 100) } : {}),
    category: input.category,
    categories: clampList(input.categories?.length ? input.categories : [input.category], 16, 40),
    languages: clampList(input.languages || [], 10, 24),
    streamType: effectiveRootType,
    streamUrl: clampStr(sanitized.streamUrl, 1500),
    embedUrl: clampStr(sanitized.embedUrl, 1500),
    youtubeChannelId: clampStr(sanitized.youtubeChannelId, 128),
    ...(hasExplicitServers ? { servers: cleanedServers } : {}),
    epgId: clampStr(input.epgId, 160),
    epgSource: clampStr(input.epgSource, 500),
    status: input.status || 'live',
    publishStatus: resolvedPublishStatus,
    ...(input.healthCategory ? { healthCategory: input.healthCategory } : {}),
    ...(input.accessType ? { accessType: input.accessType } : {}),
    ...(input.officialSourceOnly !== undefined ? { officialSourceOnly: Boolean(input.officialSourceOnly) } : {}),
    ...(input.isSportsNetwork !== undefined ? { isSportsNetwork: Boolean(input.isSportsNetwork) } : {}),
    ...((defaultSrv?.iframeMode || input.iframeMode) ? { iframeMode: defaultSrv?.iframeMode || input.iframeMode } : {}),
    sortOrder: Math.min(10000, Math.max(0, Number(input.sortOrder ?? 10))),
    description: clampStr(input.description, 1500),
    officialWebsite: clampStr(input.officialWebsite, 500),
    isFeatured: Boolean(input.isFeatured),
    isActive: resolvedIsActive,
    isManual: input.isManual !== false,
    manualLock: input.manualLock !== false,
    lastCheckedAt: serverTimestamp(),
    createdAt: existing.exists() ? normalizeTimestampField(existing.data().createdAt) : serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  await runAdminWriteWithRetry(
    { collection: 'liveChannels', documentId: id, operationType: OperationType.WRITE, mode },
    () => setDoc(doc(db, 'liveChannels', id), livePayload)
  );
  await verifyWritePersisted('liveChannels', id, mode);

  // Dual-sync immediately to the server Live TV state so deletions, new servers & default order persist immediately
  if (options.adminToken) {
    try {
      await fetch('/api/livetv/upsert-channel', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${options.adminToken}`,
        },
        body: JSON.stringify(
          stripUndefinedDeep({
            id,
            canonicalId: input.canonicalId || id,
            tvgId: input.tvgId,
            channelNumber: input.channelNumber,
            nameAr: input.nameAr || input.nameEn,
            nameEn: input.nameEn || input.nameAr,
            altNames: input.altNames,
            network: input.network,
            logoUrl: input.logoUrl,
            backdropUrl: input.backdropUrl,
            country: input.country,
            countryFlag: input.countryFlag,
            countryNameAr: input.countryNameAr,
            countryNameEn: input.countryNameEn,
            category: input.category,
            categories: input.categories?.length ? input.categories : [input.category],
            languages: input.languages,
            streamType: effectiveRootType,
            streamUrl: sanitized.streamUrl,
            embedUrl: sanitized.embedUrl,
            youtubeChannelId: sanitized.youtubeChannelId,
            ...(hasExplicitServers ? { servers: cleanedServers } : {}),
            epgId: input.epgId,
            epgSource: input.epgSource,
            status: input.status || 'live',
            publishStatus: resolvedPublishStatus,
            healthCategory: input.healthCategory,
            accessType: input.accessType,
            officialSourceOnly: input.officialSourceOnly,
            isSportsNetwork: input.isSportsNetwork,
            iframeMode: defaultSrv?.iframeMode || input.iframeMode,
            sortOrder: input.sortOrder ?? 10,
            description: input.description,
            officialWebsite: input.officialWebsite,
            isFeatured: Boolean(input.isFeatured),
            isActive: resolvedIsActive,
            isManual: input.isManual !== false,
            manualLock: input.manualLock !== false,
          })
        ),
      });
    } catch {
      // Non-blocking fallback: LiveTvPage merges authoritative Firestore channels directly
    }
  }

  return id;
}

export async function deleteLiveChannelRecord(
  id: string,
  options: { adminToken?: string } = {}
): Promise<void> {
  try {
    await deleteDoc(doc(db, 'liveChannels', id));
    if (options.adminToken) {
      try {
        await fetch(`/api/livetv/channel/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${options.adminToken}` },
        });
      } catch {
        // ignore server sync failure
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `liveChannels/${id}`);
  }
}

// Anime CRUD
export async function upsertAnimeRecord(
  anime: Omit<AnimeItem, 'id'> & { id?: string },
  options: { preserveExistingStatus?: boolean; isManualEdit?: boolean } = {}
): Promise<string> {
  const animeId = sanitizeId(anime.id || (anime.anilistId > 0 ? `anilist_${anime.anilistId}` : `anime_${Date.now()}`));
  await ensureVerifiedAdminWriteSession(`anime/${animeId}`, false, 'create');
  const ref = doc(db, 'anime', animeId);
  const existing = await getDoc(ref);
  const mode: 'create' | 'update' = existing.exists() ? 'update' : 'create';
  const resolvedTrailers = sanitizeTrailers(anime.trailers);
  const primaryTrailerKey = clampStr(
    clampStr(anime.trailerKey, 120) ||
      resolvedTrailers.find((t) => t.isPrimary)?.key ||
      resolvedTrailers[0]?.key ||
      '',
    120
  );

  if (!existing.exists()) {
    const isDraft = Boolean(anime.isDraft);
    const createAnimePayload = stripUndefinedDeep<Record<string, unknown>>({
      anilistId: safeNonNegNum(anime.anilistId, 0),
      malId: safeNonNegNum(anime.malId, 0),
      tmdbId: safeNonNegNum(anime.tmdbId, 0),
      imdbId: clampStr(anime.imdbId, 32),
      titleAr: clampStr(anime.titleAr || anime.titleEn, 300) || 'Anime',
      titleEn: clampStr(anime.titleEn || anime.titleAr, 300) || 'Anime',
      titleRomaji: clampStr(anime.titleRomaji, 300),
      titleNative: clampStr(anime.titleNative, 300),
      overviewAr: clampStr(anime.overviewAr || anime.overviewEn, 4000),
      overviewEn: clampStr(anime.overviewEn || anime.overviewAr, 4000),
      posterPath: clampStr(anime.posterPath, 1000),
      backdropPath: clampStr(anime.backdropPath, 1000),
      heroImageUrl: clampStr(anime.heroImageUrl, 1000),
      releaseDate: clampStr(anime.releaseDate, 32),
      releaseYear: safeReleaseYear(anime.releaseYear, 2025),
      season: clampStr(anime.season, 32),
      format: clampStr(anime.format || 'TV', 32),
      episodesCount: safeNonNegNum(anime.episodesCount ?? 12, 12, 10000),
      seasonsCount: safeNonNegNum(anime.seasonsCount ?? 1, 1, 200),
      runtime: safeNonNegNum(anime.runtime ?? 24, 24, 2000),
      voteAverage: Math.min(10, Math.max(0, safeNonNegNum(anime.voteAverage, 0, 10))),
      popularity: safeNonNegNum(anime.popularity, 0),
      genres: clampList(anime.genres, 15, 60),
      studios: clampList(anime.studios, 15, 80),
      castProfiles: sanitizeCastProfiles(anime.castProfiles),
      crewProfiles: sanitizeCastProfiles(anime.crewProfiles).slice(0, 25),
      trailerKey: primaryTrailerKey,
      trailers: resolvedTrailers,
      lockedFields: clampList(anime.lockedFields, 25, 40),
      isDraft,
      ...(!isDraft ? { firstPublishedAt: serverTimestamp() } : {}),
      airingStatus: clampStr(anime.airingStatus, 32),
      status: clampContentStatus(anime.status, 'Pending'),
      viewsCount: safeNonNegNum(anime.viewsCount, 0),
      isFeatured: Boolean(anime.isFeatured),
      manualOverride: Boolean(options.isManualEdit || anime.manualOverride),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await runAdminWriteWithRetry(
      { collection: 'anime', documentId: animeId, operationType: OperationType.WRITE, mode: 'create' },
      () => setDoc(ref, createAnimePayload)
    );
    await verifyWritePersisted('anime', animeId, 'create');
    invalidateFullAdminCatalogCache();
    void invalidateServerAdminCatalogCache();
    return animeId;
  }

  const cur = existing.data() as AnimeItem;
  const respectManual = Boolean(cur.manualOverride && !options.isManualEdit);
  const keepStatus = respectManual || options.preserveExistingStatus || !anime.status || anime.status === 'Pending';
  const nextIsDraft = anime.isDraft !== undefined ? Boolean(anime.isDraft) : Boolean(cur.isDraft);
  const nextFirstPublishedAt = cur.firstPublishedAt
    ? normalizeTimestampField(cur.firstPublishedAt)
    : !nextIsDraft
      ? (cur.isDraft ? serverTimestamp() : normalizeTimestampField(cur.createdAt))
      : undefined;

  const cleanAnimeUpdate = stripUndefinedDeep<Record<string, unknown>>({
    anilistId: cur.anilistId > 0 ? cur.anilistId : safeNonNegNum(anime.anilistId, 0),
    malId: safeNonNegNum(cur.malId || anime.malId, 0),
    tmdbId: safeNonNegNum(cur.tmdbId || anime.tmdbId, 0),
    imdbId: clampStr(cur.imdbId || anime.imdbId, 32),
    titleAr: respectManual ? clampStr(cur.titleAr, 300) || 'Anime' : clampStr(anime.titleAr || cur.titleAr, 300) || 'Anime',
    titleEn: respectManual ? clampStr(cur.titleEn, 300) || 'Anime' : clampStr(anime.titleEn || cur.titleEn, 300) || 'Anime',
    titleRomaji: clampStr(options.isManualEdit ? (anime.titleRomaji ?? cur.titleRomaji) : (cur.titleRomaji || anime.titleRomaji), 300),
    titleNative: clampStr(options.isManualEdit ? (anime.titleNative ?? cur.titleNative) : (cur.titleNative || anime.titleNative), 300),
    overviewAr: respectManual ? clampStr(cur.overviewAr, 4000) : clampStr(anime.overviewAr || cur.overviewAr, 4000),
    overviewEn: respectManual ? clampStr(cur.overviewEn, 4000) : clampStr(anime.overviewEn || cur.overviewEn, 4000),
    posterPath: clampStr(anime.posterPath || cur.posterPath, 1000),
    backdropPath: clampStr(anime.backdropPath || cur.backdropPath, 1000),
    heroImageUrl: clampStr(options.isManualEdit ? (anime.heroImageUrl ?? cur.heroImageUrl) : (cur.heroImageUrl || anime.heroImageUrl), 1000),
    releaseDate: clampStr(cur.releaseDate || anime.releaseDate, 32),
    releaseYear: safeReleaseYear(anime.releaseYear || cur.releaseYear, 2025),
    season: clampStr(anime.season || cur.season, 32),
    format: clampStr(anime.format || cur.format || 'TV', 32),
    episodesCount: options.isManualEdit
      ? safeNonNegNum(anime.episodesCount ?? cur.episodesCount ?? 12, 12, 10000)
      : safeNonNegNum(Math.max(Number(cur.episodesCount || 0), Number(anime.episodesCount || 12)), 12, 10000),
    seasonsCount: options.isManualEdit
      ? safeNonNegNum(anime.seasonsCount ?? cur.seasonsCount ?? 1, 1, 200)
      : safeNonNegNum(Math.max(Number(cur.seasonsCount || 1), Number(anime.seasonsCount || 1)), 1, 200),
    runtime: safeNonNegNum(anime.runtime || cur.runtime || 24, 24, 2000),
    voteAverage: Math.min(10, Math.max(0, safeNonNegNum(anime.voteAverage ?? cur.voteAverage, 0, 10))),
    popularity: safeNonNegNum(anime.popularity ?? cur.popularity, 0),
    genres: clampList(anime.genres?.length ? anime.genres : cur.genres, 15, 60),
    studios: clampList(anime.studios?.length ? anime.studios : cur.studios, 15, 80),
    castProfiles: sanitizeCastProfiles(
      options.isManualEdit
        ? (anime.castProfiles ?? cur.castProfiles)
        : (cur.castProfiles?.length ? cur.castProfiles : anime.castProfiles)
    ),
    crewProfiles: sanitizeCastProfiles(
      options.isManualEdit
        ? (anime.crewProfiles ?? cur.crewProfiles)
        : (cur.crewProfiles?.length ? cur.crewProfiles : anime.crewProfiles)
    ).slice(0, 25),
    trailerKey: clampStr(options.isManualEdit ? (primaryTrailerKey || cur.trailerKey) : (cur.trailerKey || primaryTrailerKey), 120),
    trailers: sanitizeTrailers(
      options.isManualEdit ? (anime.trailers ?? cur.trailers) : (cur.trailers?.length ? cur.trailers : anime.trailers)
    ),
    lockedFields: clampList(options.isManualEdit ? (anime.lockedFields ?? cur.lockedFields) : cur.lockedFields, 25, 40),
    isDraft: nextIsDraft,
    ...(nextFirstPublishedAt !== undefined ? { firstPublishedAt: nextFirstPublishedAt } : {}),
    airingStatus: clampStr(options.isManualEdit ? (anime.airingStatus ?? cur.airingStatus) : (cur.airingStatus || anime.airingStatus), 32),
    status: clampContentStatus(keepStatus ? cur.status : anime.status, 'Pending'),
    viewsCount: safeNonNegNum(cur.viewsCount ?? anime.viewsCount, 0),
    isFeatured: options.isManualEdit ? Boolean(anime.isFeatured) : Boolean(cur.isFeatured || anime.isFeatured),
    manualOverride: Boolean(options.isManualEdit || cur.manualOverride || anime.manualOverride),
    createdAt: normalizeTimestampField(cur.createdAt),
    updatedAt: serverTimestamp(),
  });
  await runAdminWriteWithRetry(
    { collection: 'anime', documentId: animeId, operationType: OperationType.WRITE, mode },
    () => setDoc(ref, cleanAnimeUpdate)
  );
  await verifyWritePersisted('anime', animeId, mode);
  invalidateFullAdminCatalogCache();
  void invalidateServerAdminCatalogCache();
  return animeId;
}

export async function deleteAnimeRecord(animeId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'anime', animeId));
    invalidateFullAdminCatalogCache();
    void invalidateServerAdminCatalogCache();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `anime/${animeId}`);
  }
}

// Automatic Video Provider Discovery Runner
export async function discoverAndSaveSources(
  target: {
    contentId: string;
    contentType: 'movie' | 'episode';
    parentSeriesId?: string;
    titleEn: string;
    titleAr: string;
    releaseYear: number;
    tmdbId: number;
    imdbId?: string;
  },
  providers: VideoProvider[]
): Promise<{ status: ContentStatus; sourcesFound: number }> {
  const resp = await fetch('/api/providers/discover', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      titleEn: target.titleEn,
      titleAr: target.titleAr,
      releaseYear: target.releaseYear,
      tmdbId: target.tmdbId,
      imdbId: target.imdbId,
      contentType: target.contentType,
      providers,
    }),
  });

  if (!resp.ok) {
    return { status: 'Unavailable', sourcesFound: 0 };
  }

  const data = (await resp.json()) as {
    sources?: Array<Omit<VideoSource, 'id' | 'contentId' | 'contentType'>>;
  };
  const found = data.sources || [];

  let nextStatus: ContentStatus = 'Unavailable';
  if (found.some((s) => s.allowEmbed && s.isVerified && s.verificationStatus === 'valid')) {
    nextStatus = 'Available';
  } else if (found.some((s) => s.verificationStatus === 'external_only' || s.externalUrl)) {
    nextStatus = 'External';
  }

  try {
    for (const src of found) {
      const srcId = sanitizeId(`${src.providerId}_${target.contentId}`);
      const existing = await getDoc(doc(db, 'videoSources', srcId));
      const inferredType: AdminSourceType =
        src.streamType === 'external'
          ? 'external'
          : src.streamType === 'youtube' || src.streamType === 'embed'
            ? 'embed'
            : 'direct';
      await setDoc(doc(db, 'videoSources', srcId), {
        contentId: target.contentId,
        contentType: target.contentType,
        tmdbId: Number(target.tmdbId) || 0,
        imdbId: clampStr(target.imdbId, 32),
        providerId: sanitizeId(src.providerId),
        providerName: clampStr(src.providerName, 120),
        sourceType: inferredType,
        sourceUrl: clampStr(src.playbackUrl || src.embedUrl || src.externalUrl, 1500),
        streamType: src.streamType,
        playbackUrl: clampStr(src.playbackUrl, 1500),
        embedUrl: clampStr(src.embedUrl, 1500),
        externalUrl: clampStr(src.externalUrl, 1500),
        quality: clampStr(src.quality || 'HD', 32),
        language: clampStr(src.language || 'en', 32),
        allowEmbed: Boolean(src.allowEmbed),
        isActive: existing.exists() ? (existing.data().isActive ?? true) : true,
        isDefault: existing.exists() ? Boolean(existing.data().isDefault) : false,
        sortOrder: existing.exists() ? Number(existing.data().sortOrder ?? 50) : 50,
        isVerified: Boolean(src.isVerified),
        verificationStatus: src.verificationStatus,
        matchedTitle: clampStr(src.matchedTitle, 300),
        matchedYear: Number(src.matchedYear || target.releaseYear || 2024),
        lastCheckedAt: serverTimestamp(),
        createdAt: existing.exists() ? existing.data().createdAt : serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    nextStatus = await recalculateContentPlaybackStatus(
      target.contentType,
      target.contentId,
      target.parentSeriesId
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `videoSources/${target.contentId}`);
  }

  return { status: nextStatus, sourcesFound: found.length };
}

export async function importArchiveCatalogMovies(
  page = 1,
  collectionName = 'feature_films'
): Promise<{ imported: number }> {
  const res = await fetch(`/api/archive/catalog?page=${page}&collection=${encodeURIComponent(collectionName)}`);
  if (!res.ok) throw new Error('Failed to fetch Internet Archive catalog');
  const data = (await res.json()) as {
    items: Array<{
      identifier: string;
      titleEn: string;
      titleAr: string;
      overviewEn: string;
      overviewAr: string;
      releaseYear: number;
      runtime: number;
      posterPath: string;
      backdropPath: string;
      genres: string[];
      playbackUrl: string;
      embedUrl: string;
      externalUrl: string;
      downloads: number;
    }>;
  };

  await ensureAdminDefaults();

  let imported = 0;
  for (const item of data.items || []) {
    const movieId = await mergeOrCreateContent('movie', {
      id: sanitizeId(`ia_movie_${item.identifier}`),
      tmdbId: 0,
      titleAr: item.titleAr,
      titleEn: item.titleEn,
      overviewAr: item.overviewAr,
      overviewEn: item.overviewEn,
      posterPath: item.posterPath,
      backdropPath: item.backdropPath,
      releaseYear: item.releaseYear,
      runtime: item.runtime,
      voteAverage: 7.4,
      popularity: Math.min(900, Math.max(10, Math.round((item.downloads || 1000) / 500))),
      originalLanguage: 'en',
      originRegion: collectionName === 'animationandcartoons' ? 'animation' : 'foreign',
      genres: item.genres,
      cast: [],
      director: 'Public Domain Archive',
      status: 'Available',
      viewsCount: 0,
      isFeatured: imported < 3,
    });

    const sourceId = sanitizeId(`internet_archive_${movieId}`);
    const existingSrc = await getDoc(doc(db, 'videoSources', sourceId));
    await setDoc(doc(db, 'videoSources', sourceId), {
      contentId: movieId,
      contentType: 'movie',
      tmdbId: 0,
      providerId: 'internet_archive',
      providerName: 'Internet Archive Official',
      sourceType: 'direct',
      sourceUrl: clampStr(item.playbackUrl || item.embedUrl, 1500),
      streamType: 'html5',
      playbackUrl: clampStr(item.playbackUrl, 1500),
      embedUrl: clampStr(item.embedUrl, 1500),
      externalUrl: clampStr(item.externalUrl, 1500),
      quality: 'HD',
      language: 'en',
      allowEmbed: true,
      isActive: true,
      isDefault: false,
      sortOrder: 20,
      isVerified: true,
      verificationStatus: 'valid',
      matchedTitle: clampStr(item.titleEn, 300),
      matchedYear: item.releaseYear,
      lastCheckedAt: serverTimestamp(),
      createdAt: existingSrc.exists() ? existingSrc.data().createdAt : serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    imported += 1;
  }

  return { imported };
}

export async function reverifySourcesBatch(sources: VideoSource[]): Promise<number> {
  if (!sources.length) return 0;
  const resp = await fetch('/api/providers/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sources }),
  });
  if (!resp.ok) throw new Error('Verification request failed');
  const data = (await resp.json()) as {
    results: Array<{
      id: string;
      isVerified: boolean;
      allowEmbed: boolean;
      verificationStatus: 'valid' | 'broken' | 'external_only';
    }>;
  };

  let updated = 0;
  for (const r of data.results || []) {
    try {
      await updateDoc(doc(db, 'videoSources', r.id), {
        isVerified: r.isVerified,
        allowEmbed: r.allowEmbed,
        verificationStatus: r.verificationStatus,
        lastCheckedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      updated += 1;
    } catch {
      continue;
    }
  }
  return updated;
}

// Broken Server Reports CRUD
export async function submitServerReport(input: {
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
}): Promise<string> {
  const reportId = sanitizeId(`rep_${input.contentId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  try {
    await setDoc(doc(db, 'serverReports', reportId), {
      contentId: sanitizeId(input.contentId),
      contentType: input.contentType,
      contentTitle: clampStr(input.contentTitle, 300),
      episodeId: clampStr(input.episodeId, 128),
      episodeLabel: clampStr(input.episodeLabel, 120),
      sourceId: clampStr(input.sourceId, 128) || 'unknown',
      providerName: clampStr(input.providerName, 120) || 'Server',
      reason: clampStr(input.reason, 120) || 'Playback failed',
      note: clampStr(input.note, 1000),
      reporterUid: sanitizeId(input.reporterUid),
      reporterName: clampStr(input.reporterName, 120),
      status: 'open',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return reportId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `serverReports/${reportId}`);
  }
}

export async function fetchServerReports(): Promise<ServerReport[]> {
  try {
    const snap = await getDocs(query(collection(db, 'serverReports'), orderBy('createdAt', 'desc'), limit(100)));
    return snap.docs.map((d) => ({ ...(d.data() as Omit<ServerReport, 'id'>), id: d.id }));
  } catch {
    return [];
  }
}

export async function updateServerReportStatus(
  reportId: string,
  status: 'open' | 'resolved' | 'dismissed'
): Promise<void> {
  try {
    await updateDoc(doc(db, 'serverReports', reportId), {
      status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `serverReports/${reportId}`);
  }
}

export async function deleteServerReport(reportId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'serverReports', reportId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `serverReports/${reportId}`);
  }
}

// Import Engine Jobs & Logs Persistence
export async function saveImportJobState(job: Omit<ImportJobRecord, 'updatedAt'>): Promise<void> {
  try {
    await setDoc(doc(db, 'importJobs', 'global_crawler'), {
      autoImportEnabled: Boolean(job.autoImportEnabled),
      paused: Boolean(job.paused),
      intervalMinutes: Math.max(1, Math.min(10080, Number(job.intervalMinutes) || 60)),
      batchSize: Math.max(1, Math.min(100, Number(job.batchSize) || 20)),
      totalImported: Math.max(0, Number(job.totalImported) || 0),
      totalSkipped: Math.max(0, Number(job.totalSkipped) || 0),
      totalFailed: Math.max(0, Number(job.totalFailed) || 0),
      lastRunAt: clampStr(job.lastRunAt, 64),
      status: clampStr(job.status || 'idle', 64),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'importJobs/global_crawler');
  }
}

export async function appendImportLog(entry: Omit<ImportLogRecord, 'id' | 'createdAt'>): Promise<void> {
  const logId = sanitizeId(`implog_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`);
  try {
    await setDoc(doc(db, 'importLogs', logId), {
      bucket: clampStr(entry.bucket, 64) || 'all',
      mode: clampStr(entry.mode, 64),
      imported: Math.max(0, Number(entry.imported) || 0),
      skipped: Math.max(0, Number(entry.skipped) || 0),
      failed: Math.max(0, Number(entry.failed) || 0),
      message: clampStr(entry.message, 1000),
      adminUid: sanitizeId(entry.adminUid || 'admin'),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `importLogs/${logId}`);
  }
}

export async function fetchImportLogs(): Promise<ImportLogRecord[]> {
  try {
    const snap = await getDocs(query(collection(db, 'importLogs'), orderBy('createdAt', 'desc'), limit(50)));
    return snap.docs.map((d) => ({ ...(d.data() as Omit<ImportLogRecord, 'id'>), id: d.id }));
  } catch {
    return [];
  }
}

// Actors Profiles CRUD (Phase 09 / V7.5 Sync)
function mergeActorKnownFor(
  existingList: ActorProfile['knownFor'],
  incomingList: ActorProfile['knownFor']
): NonNullable<ActorProfile['knownFor']> {
  const out: NonNullable<ActorProfile['knownFor']> = [];
  const seen = new Set<string>();
  for (const item of [...(incomingList || []), ...(existingList || [])]) {
    if (!item || typeof item !== 'object') continue;
    const key = item.id
      ? `${item.mediaType || 'movie'}_${item.id}`
      : Number(item.tmdbId || 0) > 0
        ? `${item.mediaType || 'movie'}_tmdb_${item.tmdbId}`
        : `${item.mediaType || 'movie'}_${normalizeTitleKey(item.titleEn || item.titleAr)}_${item.releaseYear || 0}`;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      ...(item.id ? { id: clampStr(item.id, 128) } : {}),
      ...(Number(item.tmdbId) > 0 ? { tmdbId: Number(item.tmdbId) } : {}),
      mediaType: item.mediaType === 'tv' ? 'tv' : 'movie',
      ...(item.titleAr ? { titleAr: clampStr(item.titleAr, 200) } : {}),
      ...(item.titleEn ? { titleEn: clampStr(item.titleEn, 200) } : {}),
      ...(item.posterPath ? { posterPath: clampStr(item.posterPath, 800) } : {}),
      ...(item.backdropPath ? { backdropPath: clampStr(item.backdropPath, 800) } : {}),
      ...(item.releaseYear ? { releaseYear: Number(item.releaseYear) } : {}),
      ...(typeof item.voteAverage === 'number' ? { voteAverage: Number(item.voteAverage) } : {}),
      ...(item.character ? { character: clampStr(item.character, 150) } : {}),
    });
    if (out.length >= 24) break;
  }
  return out;
}

export async function upsertActorProfile(actor: Omit<ActorProfile, 'id'> & { id?: string }): Promise<string> {
  const tmdbNum = Number(actor.tmdbPersonId || 0);
  const id = sanitizeId(
    tmdbNum > 0
      ? `person_${tmdbNum}`
      : actor.id || `actor_${normalizeTitleKey(actor.name).replace(/\s+/g, '_')}`
  );
  try {
    const ref = doc(db, 'actors', id);
    const existing = await getDoc(ref);
    const prev = existing.exists() ? (existing.data() as Partial<ActorProfile>) : null;
    const mergedKnownFor = mergeActorKnownFor(prev?.knownFor, actor.knownFor);
    const payload: Record<string, unknown> = {
      tmdbPersonId: Math.max(tmdbNum, Number(prev?.tmdbPersonId || 0)),
      name: clampStr(actor.name || prev?.name, 200) || 'Actor',
      nameAr: clampStr(actor.nameAr || prev?.nameAr, 200),
      biography: clampStr(actor.biography || prev?.biography, 8000),
      biographyAr: clampStr(actor.biographyAr || prev?.biographyAr, 8000),
      profilePath: clampStr(actor.profilePath || prev?.profilePath, 1000),
      birthday: clampStr(actor.birthday || prev?.birthday, 32),
      deathday: clampStr(actor.deathday || prev?.deathday, 32),
      placeOfBirth: clampStr(actor.placeOfBirth || prev?.placeOfBirth, 250),
      knownForDepartment: clampStr(actor.knownForDepartment || prev?.knownForDepartment || 'Acting', 100),
      popularity: Math.max(0, Number(actor.popularity || prev?.popularity || 0)),
      knownFor: mergedKnownFor,
      createdAt: existing.exists() ? existing.data().createdAt : serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(ref, payload);
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `actors/${id}`);
  }
}

export async function syncActorProfilesForWork(params: {
  contentId: string;
  contentType: 'movie' | 'series';
  tmdbId?: number;
  titleAr: string;
  titleEn: string;
  releaseYear: number;
  posterPath?: string;
  backdropPath?: string;
  voteAverage?: number;
  castProfiles: CastMember[];
  crewProfiles?: CastMember[];
}): Promise<{ synced: number; failed: number }> {
  const list = [...(Array.isArray(params.castProfiles) ? params.castProfiles : []), ...(Array.isArray(params.crewProfiles) ? params.crewProfiles : [])];
  if (list.length === 0) return { synced: 0, failed: 0 };

  const deduped: CastMember[] = [];
  const seen = new Set<string>();
  for (const cm of list) {
    const cleanName = clampStr(cm?.name, 160);
    if (!cleanName) continue;
    const pid = Number(cm.tmdbPersonId || 0);
    const key = pid > 0 ? `p_${pid}` : `n_${normalizeTitleKey(cleanName)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(cm);
    if (deduped.length >= 22) break;
  }

  let synced = 0;
  let failed = 0;
  const BATCH_SIZE = 5;
  for (let i = 0; i < deduped.length; i += BATCH_SIZE) {
    const chunk = deduped.slice(i, i + BATCH_SIZE);
    const results = await Promise.allSettled(
      chunk.map((cm) =>
        upsertActorProfile({
          id:
            Number(cm.tmdbPersonId || 0) > 0
              ? `person_${Number(cm.tmdbPersonId)}`
              : `actor_${normalizeTitleKey(cm.name).replace(/\s+/g, '_')}`,
          tmdbPersonId: Number(cm.tmdbPersonId || 0),
          name: cm.name,
          nameAr: cm.nameAr || '',
          profilePath: cm.profilePath || '',
          knownForDepartment: cm.department || 'Acting',
          popularity: typeof cm.popularity === 'number' ? cm.popularity : 0,
          knownFor: [
            {
              id: params.contentId,
              tmdbId: Number(params.tmdbId || 0),
              mediaType: params.contentType === 'series' ? 'tv' : 'movie',
              titleAr: params.titleAr,
              titleEn: params.titleEn,
              posterPath: params.posterPath || '',
              backdropPath: params.backdropPath || '',
              releaseYear: params.releaseYear,
              voteAverage: Number(params.voteAverage || 0),
              character: cm.character || '',
            },
          ],
        })
      )
    );
    for (const r of results) {
      if (r.status === 'fulfilled') synced += 1;
      else failed += 1;
    }
  }
  return { synced, failed };
}

export async function fetchActorProfile(actorIdOrTmdbId: string): Promise<ActorProfile | null> {
  const clean = sanitizeId(actorIdOrTmdbId);
  try {
    const direct = await getDoc(doc(db, 'actors', clean));
    if (direct.exists()) {
      return { ...(direct.data() as Omit<ActorProfile, 'id'>), id: direct.id };
    }
    const stripped = actorIdOrTmdbId.replace(/^tmdb_person_/, '');
    if (/^\d+$/.test(stripped)) {
      const prefixed = await getDoc(doc(db, 'actors', `person_${stripped}`));
      if (prefixed.exists()) {
        return { ...(prefixed.data() as Omit<ActorProfile, 'id'>), id: prefixed.id };
      }
    }
    return null;
  } catch {
    return null;
  }
}

export async function listStoredActors(): Promise<ActorProfile[]> {
  try {
    const snap = await getDocs(query(collection(db, 'actors'), orderBy('popularity', 'desc'), limit(150)));
    return snap.docs.map((d) => ({ ...(d.data() as Omit<ActorProfile, 'id'>), id: d.id }));
  } catch {
    return [];
  }
}

export interface ClassificationRepairPreviewItem {
  kind: 'movie' | 'series';
  id: string;
  title: string;
  beforeCountries: string[];
  afterCountries: string[];
  beforeRegion: string;
  afterRegion: string;
}

export function previewContentClassificationsRepair(
  movieList: Movie[],
  seriesList: Series[]
): ClassificationRepairPreviewItem[] {
  const changes: ClassificationRepairPreviewItem[] = [];
  for (const m of movieList) {
    const beforeCountries = Array.isArray(m.countries) ? m.countries : [];
    const afterCountries = parseCountriesToIsoList(
      beforeCountries.length ? beforeCountries : m.productionCountries
    );
    const afterRegion = deriveOriginRegionFromCountriesAndLang(
      afterCountries,
      m.originalLanguage || '',
      m.genres || []
    );
    const beforeRegion = m.originRegion || 'foreign';
    const countriesChanged =
      afterCountries.length > 0 &&
      (afterCountries.join(',') !== beforeCountries.join(',') ||
        clampStr(m.productionCountries, 200) !== afterCountries.join(', '));
    const regionChanged =
      (afterCountries.length > 0 || Boolean(m.originalLanguage)) && afterRegion !== beforeRegion;
    if (countriesChanged || regionChanged) {
      changes.push({
        kind: 'movie',
        id: m.id,
        title: m.titleAr || m.titleEn,
        beforeCountries,
        afterCountries,
        beforeRegion,
        afterRegion,
      });
    }
  }
  for (const s of seriesList) {
    const beforeCountries = Array.isArray(s.countries) ? s.countries : [];
    const afterCountries = parseCountriesToIsoList(
      beforeCountries.length ? beforeCountries : s.productionCountries
    );
    const afterRegion = deriveSeriesRegionFromCountriesAndLang(
      afterCountries,
      s.originalLanguage || '',
      s.genres || []
    );
    const beforeRegion = s.originRegion || 'foreign';
    const countriesChanged =
      afterCountries.length > 0 &&
      (afterCountries.join(',') !== beforeCountries.join(',') ||
        clampStr(s.productionCountries, 200) !== afterCountries.join(', '));
    const regionChanged =
      (afterCountries.length > 0 || Boolean(s.originalLanguage)) && afterRegion !== beforeRegion;
    if (countriesChanged || regionChanged) {
      changes.push({
        kind: 'series',
        id: s.id,
        title: s.titleAr || s.titleEn,
        beforeCountries,
        afterCountries,
        beforeRegion,
        afterRegion,
      });
    }
  }
  return changes;
}

export async function applyContentClassificationsRepair(
  items: ClassificationRepairPreviewItem[]
): Promise<number> {
  let updated = 0;
  const CHUNK = 350;
  for (let i = 0; i < items.length; i += CHUNK) {
    const slice = items.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    for (const item of slice) {
      const colName = item.kind === 'movie' ? 'movies' : 'series';
      batch.update(doc(db, colName, item.id), {
        countries: item.afterCountries,
        productionCountries: item.afterCountries.join(', '),
        originRegion: item.afterRegion,
        updatedAt: serverTimestamp(),
      });
      updated += 1;
    }
    await batch.commit();
  }
  return updated;
}

const ENRICH_CHECKPOINT_KEY = 'cinemax_v75_enrich_checkpoint';

export interface BatchEnrichProgress {
  running: boolean;
  paused: boolean;
  totalTargets: number;
  processed: number;
  enriched: number;
  actorsSynced: number;
  failed: number;
  currentTitle: string;
}

export interface BatchEnrichCheckpoint {
  processedKeys: string[];
  enriched: number;
  actorsSynced: number;
  failed: number;
  updatedAt: number;
}

export function loadBatchEnrichCheckpoint(): BatchEnrichCheckpoint {
  try {
    const raw = localStorage.getItem(ENRICH_CHECKPOINT_KEY);
    if (!raw) return { processedKeys: [], enriched: 0, actorsSynced: 0, failed: 0, updatedAt: 0 };
    const parsed = JSON.parse(raw) as Partial<BatchEnrichCheckpoint>;
    return {
      processedKeys: Array.isArray(parsed.processedKeys) ? parsed.processedKeys.slice(-5000) : [],
      enriched: Number(parsed.enriched) || 0,
      actorsSynced: Number(parsed.actorsSynced) || 0,
      failed: Number(parsed.failed) || 0,
      updatedAt: Number(parsed.updatedAt) || 0,
    };
  } catch {
    return { processedKeys: [], enriched: 0, actorsSynced: 0, failed: 0, updatedAt: 0 };
  }
}

export function clearBatchEnrichCheckpoint(): void {
  try {
    localStorage.removeItem(ENRICH_CHECKPOINT_KEY);
  } catch {
    // ignore storage errors
  }
}

export async function runBatchLibraryMetadataAndCastEnrichment(params: {
  moviesList: Movie[];
  seriesList: Series[];
  getIdToken: () => Promise<string>;
  signal?: AbortSignal;
  resetCheckpoint?: boolean;
  limitPerRun?: number;
  onProgress?: (progress: BatchEnrichProgress) => void;
}): Promise<BatchEnrichProgress> {
  if (params.resetCheckpoint) {
    clearBatchEnrichCheckpoint();
  }

  const checkpoint = loadBatchEnrichCheckpoint();
  const doneSet = new Set(checkpoint.processedKeys);

  type TargetWork = { kind: 'movie'; item: Movie } | { kind: 'series'; item: Series };
  const allNeeding: TargetWork[] = [];

  for (const m of params.moviesList) {
    const missingCastPhotos =
      !m.castProfiles?.length || m.castProfiles.slice(0, 6).some((c) => !c.profilePath);
    const missingCrewPhotos =
      !m.crewProfiles?.length || m.crewProfiles.slice(0, 3).some((c) => !c.profilePath);
    const needsWork =
      missingCastPhotos ||
      missingCrewPhotos ||
      !m.countries?.length ||
      !m.posterPath ||
      (!m.trailerKey && !m.trailers?.length);
    if (needsWork) allNeeding.push({ kind: 'movie', item: m });
  }
  for (const s of params.seriesList) {
    const missingCastPhotos =
      !s.castProfiles?.length || s.castProfiles.slice(0, 6).some((c) => !c.profilePath);
    const missingCrewPhotos =
      !s.crewProfiles?.length || s.crewProfiles.slice(0, 3).some((c) => !c.profilePath);
    const needsWork =
      missingCastPhotos ||
      missingCrewPhotos ||
      !s.countries?.length ||
      !s.posterPath ||
      (!s.trailerKey && !s.trailers?.length);
    if (needsWork) allNeeding.push({ kind: 'series', item: s });
  }

  const remaining = allNeeding.filter((t) => !doneSet.has(`${t.kind}:${t.item.id}`));
  const batchLimit = Math.max(1, params.limitPerRun || 40);
  const queue = remaining.slice(0, batchLimit);

  const progress: BatchEnrichProgress = {
    running: true,
    paused: false,
    totalTargets: allNeeding.length,
    processed: doneSet.size,
    enriched: checkpoint.enriched,
    actorsSynced: checkpoint.actorsSynced,
    failed: checkpoint.failed,
    currentTitle: '',
  };
  params.onProgress?.({ ...progress });

  const saveCheckpoint = () => {
    try {
      const nextCheckpoint: BatchEnrichCheckpoint = {
        processedKeys: Array.from(doneSet),
        enriched: progress.enriched,
        actorsSynced: progress.actorsSynced,
        failed: progress.failed,
        updatedAt: Date.now(),
      };
      localStorage.setItem(ENRICH_CHECKPOINT_KEY, JSON.stringify(nextCheckpoint));
    } catch {
      // ignore storage quota errors
    }
  };

  for (const target of queue) {
    if (params.signal?.aborted) {
      progress.running = false;
      progress.paused = true;
      params.onProgress?.({ ...progress });
      saveCheckpoint();
      return progress;
    }

    const work = target.item;
    const workKey = `${target.kind}:${work.id}`;
    progress.currentTitle = work.titleAr || work.titleEn || work.id;
    params.onProgress?.({ ...progress });

    try {
      const token = await params.getIdToken();
      const resp = await fetch('/api/metadata/enrich-work', {
        method: 'POST',
        signal: params.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          title: work.titleEn || work.titleAr,
          titleAr: work.titleAr || '',
          year: work.releaseYear,
          mediaType: target.kind === 'series' ? 'tv' : 'movie',
          countries: work.countries || [],
          tmdbId: work.tmdbId > 0 ? work.tmdbId : undefined,
        }),
      });

      if (resp.ok) {
        const json = (await resp.json()) as {
          match?: {
            tmdbId?: number;
            imdbId?: string;
            titleAr?: string;
            titleEn?: string;
            overviewAr?: string;
            overviewEn?: string;
            posterPath?: string;
            backdropPath?: string;
            releaseYear?: number;
            runtime?: number;
            originalLanguage?: string;
            countries?: string[];
            productionCountries?: string;
            originRegion?: string;
            genres?: string[];
            cast?: string[];
            castProfiles?: CastMember[];
            crewProfiles?: CastMember[];
            director?: string;
            creator?: string;
            writer?: string;
            productionCompany?: string;
            trailerKey?: string;
            trailers?: Array<Record<string, unknown>>;
            posterFallbackUrls?: string[];
            backdropFallbackUrls?: string[];
          } | null;
        };

        const det = json.match;
        if (det) {
          const locks = new Set(work.lockedFields || []);
          const nextCountries =
            !locks.has('countries') && (!work.countries?.length && det.countries?.length)
              ? parseCountriesToIsoList(det.countries)
              : parseCountriesToIsoList(work.countries?.length ? work.countries : work.productionCountries);

          const mergePeoplePhotos = (existingList: CastMember[] | undefined, fetchedList: CastMember[] | undefined) => {
            if (!existingList?.length) return fetchedList || [];
            const fetchedByKey = new Map<string, CastMember>();
            for (const f of fetchedList || []) {
              const k = f.name.trim().toLowerCase();
              fetchedByKey.set(k, f);
              if (f.nameAr) fetchedByKey.set(f.nameAr.trim().toLowerCase(), f);
              if (f.tmdbPersonId) fetchedByKey.set(`id:${f.tmdbPersonId}`, f);
            }
            const updated = existingList.map((e) => {
              if (e.profilePath) return e;
              const match =
                (e.tmdbPersonId ? fetchedByKey.get(`id:${e.tmdbPersonId}`) : undefined) ||
                fetchedByKey.get(e.name.trim().toLowerCase()) ||
                (e.nameAr ? fetchedByKey.get(e.nameAr.trim().toLowerCase()) : undefined);
              if (match?.profilePath) {
                return {
                  ...e,
                  profilePath: match.profilePath,
                  tmdbPersonId: e.tmdbPersonId || match.tmdbPersonId,
                  nameAr: e.nameAr || match.nameAr,
                };
              }
              return e;
            });
            return updated;
          };

          const nextCastProfiles =
            !locks.has('cast') && det.castProfiles?.length
              ? mergePeoplePhotos(work.castProfiles, det.castProfiles)
              : work.castProfiles || [];
          const nextCrewProfiles =
            !locks.has('cast') && det.crewProfiles?.length
              ? mergePeoplePhotos(work.crewProfiles, det.crewProfiles)
              : work.crewProfiles || [];
          const nextCast =
            !locks.has('cast') && !work.cast?.length && det.cast?.length
              ? det.cast
              : work.cast || nextCastProfiles.map((c) => c.name);
          const mappedTrailers: TrailerItem[] =
            !locks.has('trailers') && !work.trailers?.length && Array.isArray(det.trailers)
              ? det.trailers.map((v, idx) => {
                  const k = String(v.key || '');
                  const u = String(v.url || (k ? `https://www.youtube.com/watch?v=${k}` : ''));
                  return {
                    id: String(v.id || `tr_${idx}_${k}`),
                    title: String(v.title || 'Trailer'),
                    sourceUrl: u,
                    embedUrl: String(v.embedUrl || (k ? `https://www.youtube-nocookie.com/embed/${k}` : '')),
                    site: 'youtube' as const,
                    key: k,
                    language: String(v.language || 'en'),
                    official: Boolean(v.official),
                    isPrimary: idx === 0,
                    isActive: true,
                  };
                })
              : work.trailers || [];

          if (target.kind === 'movie') {
            const m = work as Movie;
            const nextLang = m.originalLanguage || det.originalLanguage || 'en';
            const nextGenres = m.genres?.length ? m.genres : det.genres || [];
            const nextRegion = locks.has('originRegion')
              ? m.originRegion
              : ((nextCountries.length > 0 || nextLang
                  ? deriveOriginRegionFromCountriesAndLang(nextCountries, nextLang, nextGenres)
                  : m.originRegion || 'foreign') as MovieRegion);
            await mergeOrCreateContent(
              'movie',
              {
                ...m,
                tmdbId: m.tmdbId > 0 ? m.tmdbId : Number(det.tmdbId || 0),
                imdbId: m.imdbId || det.imdbId || '',
                overviewAr: m.overviewAr || det.overviewAr || '',
                overviewEn: m.overviewEn || det.overviewEn || '',
                posterPath: m.posterPath || det.posterPath || '',
                backdropPath: m.backdropPath || det.backdropPath || '',
                posterFallbackUrls: m.posterFallbackUrls?.length
                  ? m.posterFallbackUrls
                  : det.posterFallbackUrls || [],
                backdropFallbackUrls: m.backdropFallbackUrls?.length
                  ? m.backdropFallbackUrls
                  : det.backdropFallbackUrls || [],
                originalLanguage: nextLang,
                countries: nextCountries,
                productionCountries: nextCountries.join(', ') || m.productionCountries || '',
                originRegion: nextRegion,
                genres: nextGenres,
                cast: nextCast,
                castProfiles: nextCastProfiles,
                crewProfiles: nextCrewProfiles,
                director: m.director || det.director || '',
                writer: m.writer || det.writer || '',
                productionCompany: m.productionCompany || det.productionCompany || '',
                trailerKey: m.trailerKey || det.trailerKey || '',
                trailers: mappedTrailers,
              },
              [],
              { preserveExistingStatus: true }
            );
          } else {
            const s = work as Series;
            const nextLang = s.originalLanguage || det.originalLanguage || 'en';
            const nextGenres = s.genres?.length ? s.genres : det.genres || [];
            const nextRegion = locks.has('originRegion')
              ? s.originRegion
              : ((nextCountries.length > 0 || nextLang
                  ? deriveSeriesRegionFromCountriesAndLang(nextCountries, nextLang, nextGenres)
                  : s.originRegion || 'foreign') as SeriesRegion);
            await mergeOrCreateContent(
              'series',
              {
                ...s,
                tmdbId: s.tmdbId > 0 ? s.tmdbId : Number(det.tmdbId || 0),
                imdbId: s.imdbId || det.imdbId || '',
                overviewAr: s.overviewAr || det.overviewAr || '',
                overviewEn: s.overviewEn || det.overviewEn || '',
                posterPath: s.posterPath || det.posterPath || '',
                backdropPath: s.backdropPath || det.backdropPath || '',
                posterFallbackUrls: s.posterFallbackUrls?.length
                  ? s.posterFallbackUrls
                  : det.posterFallbackUrls || [],
                backdropFallbackUrls: s.backdropFallbackUrls?.length
                  ? s.backdropFallbackUrls
                  : det.backdropFallbackUrls || [],
                originalLanguage: nextLang,
                countries: nextCountries,
                productionCountries: nextCountries.join(', ') || s.productionCountries || '',
                originRegion: nextRegion,
                genres: nextGenres,
                cast: nextCast,
                castProfiles: nextCastProfiles,
                crewProfiles: nextCrewProfiles,
                creator: s.creator || det.creator || det.director || '',
                writer: s.writer || det.writer || '',
                productionCompany: s.productionCompany || det.productionCompany || '',
                trailerKey: s.trailerKey || det.trailerKey || '',
                trailers: mappedTrailers,
              },
              [],
              { preserveExistingStatus: true }
            );
          }

          if (nextCastProfiles.length > 0 || nextCrewProfiles.length > 0) {
            const actorRes = await syncActorProfilesForWork({
              contentId: work.id,
              contentType: target.kind,
              tmdbId: work.tmdbId > 0 ? work.tmdbId : Number(det.tmdbId || 0),
              titleAr: work.titleAr || det.titleAr || work.titleEn,
              titleEn: work.titleEn || det.titleEn || work.titleAr,
              releaseYear: work.releaseYear,
              posterPath: work.posterPath || det.posterPath || '',
              backdropPath: work.backdropPath || det.backdropPath || '',
              voteAverage: work.voteAverage || 0,
              castProfiles: nextCastProfiles,
              crewProfiles: nextCrewProfiles,
            });
            progress.actorsSynced += actorRes.synced;
          }
          progress.enriched += 1;
        }
      } else {
        progress.failed += 1;
      }
    } catch {
      if (params.signal?.aborted) {
        progress.running = false;
        progress.paused = true;
        params.onProgress?.({ ...progress });
        saveCheckpoint();
        return progress;
      }
      progress.failed += 1;
    }

    doneSet.add(workKey);
    progress.processed = doneSet.size;
    saveCheckpoint();
    params.onProgress?.({ ...progress });
  }

  progress.running = false;
  progress.currentTitle = '';
  saveCheckpoint();
  params.onProgress?.({ ...progress });
  return progress;
}

// =====================================================================
// CINEMAX V8.3 / V8.4 — Server-Side Admin Search, Canonical IDs,
// On-Demand Firestore Inspection & Content Visibility Diagnostics
// =====================================================================

export async function invalidateServerAdminCatalogCache(): Promise<void> {
  try {
    const user = auth.currentUser;
    if (!user) return;
    const token = await user.getIdToken();
    await fetch('/api/admin/catalog/invalidate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Non-fatal: cache TTL expires cleanly
  }
}

export async function searchAdminCatalogOnServer(params: {
  query: string;
  kindFilter?: 'all' | 'movie' | 'series' | 'anime' | 'live' | 'external';
  limit?: number;
  cursor?: number;
  includeRemote?: boolean;
  refresh?: boolean;
  signal?: AbortSignal;
}): Promise<ScaledAdminSearchResult & { indexedLocalTotal?: number; cacheHit?: boolean }> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Admin authentication required');
  }
  const token = await user.getIdToken();
  const qs = new URLSearchParams({
    q: params.query.trim(),
    kind: params.kindFilter || 'all',
    limit: String(Math.max(1, Math.min(50, params.limit || 36))),
    cursor: String(Math.max(0, params.cursor || 0)),
    includeRemote: params.includeRemote === false ? '0' : '1',
    refresh: params.refresh ? '1' : '0',
  });
  const resp = await fetch(`/api/admin/catalog/search?${qs.toString()}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    signal: params.signal,
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(errText || `Admin catalog search HTTP ${resp.status}`);
  }
  return (await resp.json()) as ScaledAdminSearchResult & {
    indexedLocalTotal?: number;
    cacheHit?: boolean;
  };
}

export function resolveCanonicalWorkId(
  kind: 'movie' | 'series' | 'anime',
  ids: { id?: string; tmdbId?: number; anilistId?: number }
): string {
  const cleanId = String(ids.id || '').trim();
  const numTmdb = Number(ids.tmdbId || 0);
  const numAni = Number(ids.anilistId || 0);

  if (kind === 'anime') {
    if (cleanId && (cleanId.startsWith('anilist_') || !/^\d+$/.test(cleanId))) {
      return sanitizeId(cleanId);
    }
    if (numAni > 0) return sanitizeId(`anilist_${numAni}`);
    if (cleanId && /^\d+$/.test(cleanId)) return sanitizeId(`anilist_${cleanId}`);
    return '';
  }

  const prefix = kind === 'movie' ? 'tmdb_movie_' : 'tmdb_series_';
  if (cleanId && cleanId.startsWith(prefix)) {
    return sanitizeId(cleanId);
  }
  if (numTmdb > 0) {
    return sanitizeId(`${prefix}${numTmdb}`);
  }
  if (cleanId && /^\d+$/.test(cleanId)) {
    return sanitizeId(`${prefix}${cleanId}`);
  }
  return cleanId ? sanitizeId(cleanId) : '';
}

export async function getFirestoreDocByCanonicalId(
  kind: 'movie' | 'series' | 'anime',
  id: string,
  fallbackNumericId?: number
): Promise<{ exists: boolean; docId: string; item?: Movie | Series | AnimeItem }> {
  const colName = kind === 'movie' ? 'movies' : kind === 'series' ? 'series' : 'anime';
  const candidates = Array.from(
    new Set(
      [
        id,
        resolveCanonicalWorkId(kind, {
          id,
          tmdbId: kind !== 'anime' ? fallbackNumericId : undefined,
          anilistId: kind === 'anime' ? fallbackNumericId : undefined,
        }),
      ].filter(Boolean)
    )
  );

  for (const cand of candidates) {
    try {
      const snap = await getDoc(doc(db, colName, cand));
      if (snap.exists()) {
        const data = { ...(snap.data() as Record<string, unknown>), id: snap.id };
        return {
          exists: true,
          docId: snap.id,
          item: data as unknown as Movie | Series | AnimeItem,
        };
      }
    } catch {
      // continue checking next candidate
    }
  }

  if (fallbackNumericId && fallbackNumericId > 0) {
    try {
      const field = kind === 'anime' ? 'anilistId' : 'tmdbId';
      const qSnap = await getDocs(
        query(collection(db, colName), where(field, '==', Number(fallbackNumericId)), limit(1))
      );
      if (!qSnap.empty) {
        const d = qSnap.docs[0];
        const data = { ...(d.data() as Record<string, unknown>), id: d.id };
        return {
          exists: true,
          docId: d.id,
          item: data as unknown as Movie | Series | AnimeItem,
        };
      }
    } catch {
      // ignore query error
    }
  }

  return { exists: false, docId: candidates[0] || id };
}

export interface FullAdminCatalogSnapshot {
  fetchedAt: number;
  movies: Movie[];
  series: Series[];
  anime: AnimeItem[];
  liveChannels: LiveChannel[];
}

let cachedFullAdminCatalog: FullAdminCatalogSnapshot | null = null;
const FULL_CATALOG_CACHE_TTL_MS = 60_000;

export function invalidateFullAdminCatalogCache(): void {
  cachedFullAdminCatalog = null;
}

export async function fetchAllFirestoreCatalogForAdmin(
  forceRefresh = false
): Promise<FullAdminCatalogSnapshot> {
  if (
    !forceRefresh &&
    cachedFullAdminCatalog &&
    Date.now() - cachedFullAdminCatalog.fetchedAt < FULL_CATALOG_CACHE_TTL_MS
  ) {
    return cachedFullAdminCatalog;
  }

  const [mSnap, sSnap, aSnap, lSnap] = await Promise.all([
    getDocs(collection(db, 'movies')),
    getDocs(collection(db, 'series')),
    getDocs(collection(db, 'anime')),
    getDocs(collection(db, 'liveChannels')),
  ]);

  const snap: FullAdminCatalogSnapshot = {
    fetchedAt: Date.now(),
    movies: mSnap.docs.map((d) => ({ ...(d.data() as Omit<Movie, 'id'>), id: d.id })),
    series: sSnap.docs.map((d) => ({ ...(d.data() as Omit<Series, 'id'>), id: d.id })),
    anime: aSnap.docs.map((d) => ({ ...(d.data() as Omit<AnimeItem, 'id'>), id: d.id })),
    liveChannels: lSnap.docs.map((d) => ({ ...(d.data() as Omit<LiveChannel, 'id'>), id: d.id })),
  };
  cachedFullAdminCatalog = snap;
  return snap;
}

export type ContentVisibilityIssueType =
  | 'ui_only_external'
  | 'duplicate_tmdb_or_imdb'
  | 'id_format_mismatch'
  | 'orphaned_video_source'
  | 'missing_country_or_hidden';

export interface ContentVisibilityDiagnosticItem {
  id: string;
  type: ContentVisibilityIssueType;
  kind: 'movie' | 'series' | 'anime' | 'source';
  docId: string;
  title: string;
  reasonAr: string;
  reasonEn: string;
  fixSummaryAr: string;
  fixSummaryEn: string;
  canAutoFix: boolean;
  payload?: {
    tmdbId?: number;
    anilistId?: number;
    mediaType?: 'movie' | 'tv';
    sourceId?: string;
    targetDocId?: string;
    canonicalId?: string;
    duplicateIds?: string[];
    inferredCountries?: string[];
    inferredRegion?: string;
  };
}

export interface ContentVisibilityDiagnosticReport {
  scannedAt: number;
  counts: {
    firestoreMovies: number;
    firestoreSeries: number;
    firestoreAnime: number;
    uiDiscoveryWorks: number;
    uiAniListWorks: number;
    videoSources: number;
  };
  issues: ContentVisibilityDiagnosticItem[];
}

export async function runContentVisibilityDiagnostics(params: {
  discoverySections: DiscoverySectionsOverviewResponse | null;
  anilistItems?: AnimeItem[];
  visibleMovieIds?: Set<string>;
  visibleSeriesIds?: Set<string>;
}): Promise<ContentVisibilityDiagnosticReport> {
  const fullCatalog = await fetchAllFirestoreCatalogForAdmin(true);
  const srcSnap = await getDocs(collection(db, 'videoSources'));
  const allSources = srcSnap.docs.map((d) => ({ ...(d.data() as Omit<VideoSource, 'id'>), id: d.id }));

  const movieById = new Map<string, Movie>();
  const movieByTmdb = new Map<number, Movie[]>();
  const movieByImdb = new Map<string, Movie[]>();
  for (const m of fullCatalog.movies) {
    movieById.set(m.id, m);
    if (m.tmdbId > 0) {
      movieByTmdb.set(m.tmdbId, [...(movieByTmdb.get(m.tmdbId) || []), m]);
    }
    if (m.imdbId) {
      const k = m.imdbId.toLowerCase();
      movieByImdb.set(k, [...(movieByImdb.get(k) || []), m]);
    }
  }

  const seriesById = new Map<string, Series>();
  const seriesByTmdb = new Map<number, Series[]>();
  const seriesByImdb = new Map<string, Series[]>();
  for (const s of fullCatalog.series) {
    seriesById.set(s.id, s);
    if (s.tmdbId > 0) {
      seriesByTmdb.set(s.tmdbId, [...(seriesByTmdb.get(s.tmdbId) || []), s]);
    }
    if (s.imdbId) {
      const k = s.imdbId.toLowerCase();
      seriesByImdb.set(k, [...(seriesByImdb.get(k) || []), s]);
    }
  }

  const animeById = new Map<string, AnimeItem>();
  const animeByAniId = new Map<number, AnimeItem[]>();
  for (const a of fullCatalog.anime) {
    animeById.set(a.id, a);
    if (a.anilistId > 0) {
      animeByAniId.set(a.anilistId, [...(animeByAniId.get(a.anilistId) || []), a]);
    }
  }

  const issues: ContentVisibilityDiagnosticItem[] = [];
  const seenIssueKeys = new Set<string>();
  const pushIssue = (it: ContentVisibilityDiagnosticItem) => {
    if (seenIssueKeys.has(it.id)) return;
    seenIssueKeys.add(it.id);
    issues.push(it);
  };

  // 1) UI-visible external discovery items missing from Firestore
  const allDiscoveryItems: DiscoveryMediaItem[] = [];
  if (params.discoverySections?.sections) {
    for (const arr of Object.values(params.discoverySections.sections)) {
      if (Array.isArray(arr)) {
        for (const item of arr) {
          if (item && typeof item === 'object' && 'tmdbId' in item) {
            allDiscoveryItems.push(item as DiscoveryMediaItem);
          }
        }
      }
    }
  }
  const uniqueDiscovery = new Map<string, DiscoveryMediaItem>();
  for (const d of allDiscoveryItems) {
    const key = `${d.mediaType}:${d.tmdbId}`;
    if (!uniqueDiscovery.has(key) && d.tmdbId > 0) uniqueDiscovery.set(key, d);
  }

  for (const d of uniqueDiscovery.values()) {
    const isSeries = d.mediaType === 'tv';
    const canonicalId = resolveCanonicalWorkId(isSeries ? 'series' : 'movie', { tmdbId: d.tmdbId });
    const exists = isSeries
      ? seriesById.has(canonicalId) || (seriesByTmdb.get(d.tmdbId)?.length || 0) > 0
      : movieById.has(canonicalId) || (movieByTmdb.get(d.tmdbId)?.length || 0) > 0;
    if (!exists) {
      pushIssue({
        id: `ui_only_${canonicalId}`,
        type: 'ui_only_external',
        kind: isSeries ? 'series' : 'movie',
        docId: canonicalId,
        title: d.titleAr || d.titleEn || canonicalId,
        reasonAr: 'يظهر في الواجهة العامة من مصدر خارجي (TMDB/Trakt) ولا يملك سجلًا محليًا في Firestore بعد.',
        reasonEn: 'Visible in public UI from external feed (TMDB/Trakt) without a local Firestore document yet.',
        fixSummaryAr: `إنشاء سجل محلي بالمعرف الموحد ${canonicalId} دون تعديل الواجهة.`,
        fixSummaryEn: `Create canonical Firestore document ${canonicalId} safely.`,
        canAutoFix: true,
        payload: {
          tmdbId: d.tmdbId,
          mediaType: d.mediaType,
          canonicalId,
        },
      });
    }
  }

  const aniListFeed = params.anilistItems || [];
  for (const a of aniListFeed) {
    if (!a.anilistId) continue;
    const canonicalId = resolveCanonicalWorkId('anime', { anilistId: a.anilistId });
    const exists = animeById.has(canonicalId) || (animeByAniId.get(a.anilistId)?.length || 0) > 0;
    if (!exists) {
      pushIssue({
        id: `ui_only_${canonicalId}`,
        type: 'ui_only_external',
        kind: 'anime',
        docId: canonicalId,
        title: a.titleAr || a.titleEn || canonicalId,
        reasonAr: 'أنيمي ظاهر من تغذية AniList الخارجية دون سجل محلي في Firestore.',
        reasonEn: 'Anime visible from AniList feed without a local Firestore record.',
        fixSummaryAr: `استيراد وحفظ سجل الأنيمي بالمعرف ${canonicalId}.`,
        fixSummaryEn: `Import and create anime doc ${canonicalId}.`,
        canAutoFix: true,
        payload: {
          anilistId: a.anilistId,
          canonicalId,
        },
      });
    }
  }

  // 2) Duplicate records sharing tmdbId / imdbId / anilistId
  for (const [tid, list] of movieByTmdb.entries()) {
    if (list.length > 1) {
      pushIssue({
        id: `dup_movie_tmdb_${tid}`,
        type: 'duplicate_tmdb_or_imdb',
        kind: 'movie',
        docId: list[0].id,
        title: `${list[0].titleAr || list[0].titleEn} (TMDB ${tid})`,
        reasonAr: `توجد ${list.length} سجلات أفلام تشترك في نفس TMDB ID (${list.map((x) => x.id).join(', ')}).`,
        reasonEn: `${list.length} movie documents share TMDB ID ${tid}: ${list.map((x) => x.id).join(', ')}.`,
        fixSummaryAr: 'توحيد السجل تحت المعرف المعتمد عبر المحرر قبل حذف أي نسخة زائدة.',
        fixSummaryEn: 'Inspect and consolidate records in editor manually to avoid data loss.',
        canAutoFix: false,
        payload: {
          tmdbId: tid,
          duplicateIds: list.map((x) => x.id),
        },
      });
    }
  }
  for (const [tid, list] of seriesByTmdb.entries()) {
    if (list.length > 1) {
      pushIssue({
        id: `dup_series_tmdb_${tid}`,
        type: 'duplicate_tmdb_or_imdb',
        kind: 'series',
        docId: list[0].id,
        title: `${list[0].titleAr || list[0].titleEn} (TMDB ${tid})`,
        reasonAr: `توجد ${list.length} سجلات مسلسلات تشترك في نفس TMDB ID (${list.map((x) => x.id).join(', ')}).`,
        reasonEn: `${list.length} series documents share TMDB ID ${tid}: ${list.map((x) => x.id).join(', ')}.`,
        fixSummaryAr: 'مراجعة ودمج المواسم والحلقات يدويًا دون فقدان بيانات.',
        fixSummaryEn: 'Review and merge seasons manually without data loss.',
        canAutoFix: false,
        payload: {
          tmdbId: tid,
          duplicateIds: list.map((x) => x.id),
        },
      });
    }
  }

  // 3) ID format mismatches or Firestore items missing from top-200 UI listener or country metadata
  for (const m of fullCatalog.movies) {
    if (m.tmdbId > 0) {
      const expected = resolveCanonicalWorkId('movie', { tmdbId: m.tmdbId });
      if (m.id !== expected) {
        pushIssue({
          id: `id_mismatch_movie_${m.id}`,
          type: 'id_format_mismatch',
          kind: 'movie',
          docId: m.id,
          title: m.titleAr || m.titleEn || m.id,
          reasonAr: `المعرف الحالي (${m.id}) لا يطابق المعرف الموحد (${expected}).`,
          reasonEn: `Document ID (${m.id}) differs from canonical (${expected}).`,
          fixSummaryAr: 'يظهر في البحث الإداري الشامل؛ يُنصح بمراجعته قبل أي إعادة ترقيم.',
          fixSummaryEn: 'Indexed in full admin search; review before re-keying sources.',
          canAutoFix: false,
          payload: { tmdbId: m.tmdbId, canonicalId: expected },
        });
      }
    }

    const notInTop200 =
      params.visibleMovieIds &&
      params.visibleMovieIds.size > 0 &&
      !params.visibleMovieIds.has(m.id);
    const missingCountries = !m.countries || m.countries.length === 0;
    const rawLang = (m.originalLanguage || '').toLowerCase();
    const canInferRegion =
      missingCountries &&
      (rawLang === 'ar' || rawLang === 'tr' || rawLang === 'ko' || rawLang === 'hi');

    if (notInTop200 || canInferRegion) {
      const inferredCountries =
        rawLang === 'tr' ? ['TR'] : rawLang === 'ko' ? ['KR'] : rawLang === 'hi' ? ['IN'] : rawLang === 'ar' ? ['EG'] : [];
      const inferredRegion =
        rawLang === 'tr' ? 'turkish' : rawLang === 'ko' ? 'korean' : rawLang === 'hi' ? 'indian' : rawLang === 'ar' ? 'arab' : 'foreign';
      pushIssue({
        id: `hidden_or_country_movie_${m.id}`,
        type: 'missing_country_or_hidden',
        kind: 'movie',
        docId: m.id,
        title: m.titleAr || m.titleEn || m.id,
        reasonAr: [
          notInTop200 ? 'خارج حد الـ 200 الأعلى شعبية في القائمة الأولية.' : '',
          canInferRegion ? 'ينقصه حقل الدول ISO للتصنيف التلقائي في أقسام الدول.' : '',
        ]
          .filter(Boolean)
          .join(' '),
        reasonEn: [
          notInTop200 ? 'Beyond initial storefront top-200 popularity window.' : '',
          canInferRegion ? 'Missing ISO countries array for country sections.' : '',
        ]
          .filter(Boolean)
          .join(' '),
        fixSummaryAr: canInferRegion
          ? `تحديث دول الإنتاج إلى [${inferredCountries.join(', ')}] وقسم (${inferredRegion}) مع حفظ المصادر والصور.`
          : 'متاح الآن عبر البحث الإداري الشامل دون حذف.',
        fixSummaryEn: canInferRegion
          ? `Infer countries [${inferredCountries.join(', ')}] & region (${inferredRegion}) preserving media/sources.`
          : 'Indexed via Global Admin Search.',
        canAutoFix: canInferRegion,
        payload: canInferRegion ? { inferredCountries, inferredRegion } : undefined,
      });
    }
  }

  // 4) Orphaned or mislinked videoSources
  let epsById = new Set<string>();
  if (allSources.some((s) => s.contentType === 'episode')) {
    try {
      const epSnap = await getDocs(collection(db, 'episodes'));
      epsById = new Set(epSnap.docs.map((d) => d.id));
    } catch {
      // ignore if unreadable
    }
  }

  for (const srv of allSources) {
    const cid = String(srv.contentId || '').trim();
    const existsDirect =
      movieById.has(cid) ||
      seriesById.has(cid) ||
      animeById.has(cid) ||
      epsById.has(cid);
    if (!existsDirect) {
      let resolvedTargetId = '';
      if (srv.contentType === 'movie' && Number(srv.tmdbId || 0) > 0) {
        const hit = movieByTmdb.get(Number(srv.tmdbId))?.[0];
        if (hit) resolvedTargetId = hit.id;
      } else if (srv.contentType === 'anime' && Number(srv.tmdbId || 0) > 0) {
        const hit = animeByAniId.get(Number(srv.tmdbId))?.[0];
        if (hit) resolvedTargetId = hit.id;
      } else if (srv.contentType === 'episode' && cid.includes('_s') && cid.includes('_e')) {
        const derivedSeriesId = cid.split('_s')[0];
        if (derivedSeriesId && seriesById.has(derivedSeriesId)) {
          resolvedTargetId = cid;
        }
      }

      pushIssue({
        id: `orphan_src_${srv.id}`,
        type: 'orphaned_video_source',
        kind: 'source',
        docId: srv.id,
        title: `${srv.providerName || 'Server'} -> ${cid}`,
        reasonAr: `سيرفر الفيديو (${srv.id}) مرتبط بمعرف غير موجود (${cid}).`,
        reasonEn: `Video source (${srv.id}) points to missing contentId (${cid}).`,
        fixSummaryAr: resolvedTargetId
          ? `إعادة ربط السيرفر تلقائيًا بالعمل (${resolvedTargetId}).`
          : 'افتح مدير المصادر لإعادة ربط السيرفر بعمل صحيح.',
        fixSummaryEn: resolvedTargetId
          ? `Relink source automatically to ${resolvedTargetId}.`
          : 'Open Sources Manager to relink manually.',
        canAutoFix: Boolean(resolvedTargetId),
        payload: resolvedTargetId ? { sourceId: srv.id, targetDocId: resolvedTargetId } : undefined,
      });
    }
  }

  return {
    scannedAt: Date.now(),
    counts: {
      firestoreMovies: fullCatalog.movies.length,
      firestoreSeries: fullCatalog.series.length,
      firestoreAnime: fullCatalog.anime.length,
      uiDiscoveryWorks: uniqueDiscovery.size,
      uiAniListWorks: aniListFeed.length,
      videoSources: allSources.length,
    },
    issues,
  };
}

export async function applyContentVisibilityDiagnosticFix(
  item: ContentVisibilityDiagnosticItem
): Promise<string> {
  assertAuthenticatedWriteSession(`diagnostic-fix/${item.docId}`);

  if (item.type === 'orphaned_video_source' && item.payload?.sourceId && item.payload?.targetDocId) {
    await updateDoc(doc(db, 'videoSources', item.payload.sourceId), {
      contentId: item.payload.targetDocId,
      lastCheckedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    invalidateFullAdminCatalogCache();
    void invalidateServerAdminCatalogCache();
    return `تم إعادة ربط السيرفر ${item.payload.sourceId} بالمعرف ${item.payload.targetDocId}.`;
  }

  if (item.type === 'missing_country_or_hidden' && item.kind === 'movie' && item.payload?.inferredCountries?.length) {
    await updateDoc(doc(db, 'movies', item.docId), {
      countries: item.payload.inferredCountries,
      productionCountries: item.payload.inferredCountries.join(', '),
      originRegion: (item.payload.inferredRegion || 'foreign') as MovieRegion,
      updatedAt: serverTimestamp(),
    });
    invalidateFullAdminCatalogCache();
    void invalidateServerAdminCatalogCache();
    return `تم تحديث تصنيف ودول ${item.docId} بنجاح.`;
  }

  if (item.type === 'ui_only_external') {
    if (item.kind === 'anime' && item.payload?.anilistId) {
      const resp = await fetch(`/api/anilist/details/${item.payload.anilistId}`);
      if (!resp.ok) throw new Error(`AniList details HTTP ${resp.status}`);
      const det = (await resp.json()) as Partial<AnimeItem>;
      const savedId = await upsertAnimeRecord(
        {
          id: item.payload.canonicalId,
          anilistId: Number(det.anilistId || item.payload.anilistId),
          malId: Number(det.malId || 0),
          titleAr: det.titleAr || det.titleEn || item.title,
          titleEn: det.titleEn || det.titleAr || item.title,
          titleRomaji: det.titleRomaji || '',
          titleNative: det.titleNative || '',
          overviewAr: det.overviewAr || det.overviewEn || '',
          overviewEn: det.overviewEn || det.overviewAr || '',
          posterPath: det.posterPath || '',
          backdropPath: det.backdropPath || '',
          releaseDate: det.releaseDate || '',
          releaseYear: Number(det.releaseYear || 2025),
          season: det.season || '',
          format: det.format || 'TV',
          airingStatus: det.airingStatus || '',
          episodesCount: Number(det.episodesCount || 12),
          seasonsCount: Number(det.seasonsCount || 1),
          runtime: Number(det.runtime || 24),
          voteAverage: Number(det.voteAverage || 0),
          popularity: Number(det.popularity || 0),
          genres: det.genres || [],
          studios: det.studios || [],
          trailerKey: det.trailerKey || '',
          status: 'Pending',
          viewsCount: 0,
          isFeatured: false,
        },
        { preserveExistingStatus: true }
      );
      invalidateFullAdminCatalogCache();
      return `تم إنشاء سجل الأنيمي المحلي (${savedId}).`;
    }

    if (item.payload?.tmdbId && item.payload?.mediaType) {
      const resp = await fetch(`/api/tmdb/details/${item.payload.mediaType}/${item.payload.tmdbId}`);
      if (!resp.ok) throw new Error(`TMDB details HTTP ${resp.status}`);
      const det = await resp.json();
      if (item.payload.mediaType === 'movie') {
        const savedId = await upsertMovieRecord(
          {
            id: item.payload.canonicalId,
            tmdbId: Number(det.tmdbId || item.payload.tmdbId),
            imdbId: det.imdbId || '',
            titleAr: det.titleAr || det.titleEn || item.title,
            titleEn: det.titleEn || det.titleAr || item.title,
            overviewAr: det.overviewAr || '',
            overviewEn: det.overviewEn || '',
            posterPath: det.posterPath || '',
            backdropPath: det.backdropPath || '',
            releaseDate: det.releaseDate || '',
            releaseYear: Number(det.releaseYear || 2025),
            runtime: Number(det.runtime || 100),
            voteAverage: Number(det.voteAverage || 0),
            popularity: Number(det.popularity || 10),
            originalLanguage: det.originalLanguage || 'en',
            countries: det.countries || [],
            productionCountries: (det.countries || []).join(', '),
            originRegion: (det.originRegion || 'foreign') as MovieRegion,
            genres: det.genres || [],
            cast: det.cast || [],
            castProfiles: det.castProfiles || [],
            crewProfiles: det.crewProfiles || [],
            director: det.director || '',
            writer: det.writer || '',
            trailerKey: det.trailerKey || '',
            status: 'Pending',
            viewsCount: 0,
            isFeatured: false,
          },
          { preserveExistingStatus: true }
        );
        invalidateFullAdminCatalogCache();
        return `تم حفظ الفيلم في Firestore بالمعرف الموحد (${savedId}).`;
      }
      const savedId = await upsertSeriesWithSeasons(
        {
          id: item.payload.canonicalId,
          tmdbId: Number(det.tmdbId || item.payload.tmdbId),
          imdbId: det.imdbId || '',
          titleAr: det.titleAr || det.titleEn || item.title,
          titleEn: det.titleEn || det.titleAr || item.title,
          overviewAr: det.overviewAr || '',
          overviewEn: det.overviewEn || '',
          posterPath: det.posterPath || '',
          backdropPath: det.backdropPath || '',
          firstAirDate: det.releaseDate || '',
          releaseYear: Number(det.releaseYear || 2025),
          voteAverage: Number(det.voteAverage || 0),
          popularity: Number(det.popularity || 10),
          originalLanguage: det.originalLanguage || 'en',
          countries: det.countries || [],
          productionCountries: (det.countries || []).join(', '),
          originRegion: (det.originRegion || 'foreign') as SeriesRegion,
          genres: det.genres || [],
          cast: det.cast || [],
          castProfiles: det.castProfiles || [],
          crewProfiles: det.crewProfiles || [],
          creator: det.creator || '',
          writer: det.writer || '',
          seasonsCount: Number(det.seasonsCount || 1),
          episodesCount: Number(det.episodesCount || 0),
          trailerKey: det.trailerKey || '',
          status: 'Pending',
          viewsCount: 0,
          isFeatured: false,
        },
        det.seasons || [],
        { preserveExistingStatus: true }
      );
      invalidateFullAdminCatalogCache();
      return `تم حفظ المسلسل في Firestore بالمعرف الموحد (${savedId}).`;
    }
  }

  throw new Error('هذا النوع من الفحص يتطلب مراجعة يدوية في المحرر الموحد.');
}



