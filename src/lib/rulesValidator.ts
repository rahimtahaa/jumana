export type RulesValidationKind = 'movie' | 'series' | 'videoSource' | 'diagnosticsProbe';

export interface RulesFieldViolation {
  field: string;
  rule: string;
  actualType: string;
  detail: string;
}

export interface RulesValidationResult {
  ok: boolean;
  kind: RulesValidationKind;
  mode: 'create' | 'update';
  documentId: string;
  documentPath: string;
  missingRequired: string[];
  extraKeys: string[];
  violations: RulesFieldViolation[];
  summaryAr: string;
  summaryEn: string;
}

export const MOVIE_REQUIRED_FIELDS = [
  'tmdbId',
  'titleAr',
  'titleEn',
  'releaseYear',
  'status',
  'viewsCount',
  'isFeatured',
  'createdAt',
  'updatedAt',
] as const;

export const MOVIE_ALLOWED_FIELDS = [
  'tmdbId',
  'imdbId',
  'traktId',
  'titleAr',
  'titleEn',
  'alternateNames',
  'overviewAr',
  'overviewEn',
  'posterPath',
  'backdropPath',
  'heroImageUrl',
  'thumbnailUrl',
  'posterFallbackUrls',
  'backdropFallbackUrls',
  'releaseDate',
  'releaseYear',
  'runtime',
  'voteAverage',
  'popularity',
  'originalLanguage',
  'productionCountries',
  'countries',
  'originRegion',
  'genres',
  'cast',
  'castProfiles',
  'crewProfiles',
  'director',
  'writer',
  'productionCompany',
  'trailerKey',
  'trailers',
  'lockedFields',
  'isDraft',
  'firstPublishedAt',
  'status',
  'viewsCount',
  'isFeatured',
  'manualOverride',
  'createdAt',
  'updatedAt',
] as const;

export const SERIES_REQUIRED_FIELDS = [
  'tmdbId',
  'titleAr',
  'titleEn',
  'releaseYear',
  'seasonsCount',
  'episodesCount',
  'status',
  'viewsCount',
  'isFeatured',
  'createdAt',
  'updatedAt',
] as const;

export const SERIES_ALLOWED_FIELDS = [
  'tmdbId',
  'imdbId',
  'traktId',
  'titleAr',
  'titleEn',
  'alternateNames',
  'overviewAr',
  'overviewEn',
  'posterPath',
  'backdropPath',
  'heroImageUrl',
  'thumbnailUrl',
  'posterFallbackUrls',
  'backdropFallbackUrls',
  'firstAirDate',
  'releaseYear',
  'voteAverage',
  'popularity',
  'originalLanguage',
  'productionCountries',
  'countries',
  'originRegion',
  'genres',
  'cast',
  'castProfiles',
  'crewProfiles',
  'creator',
  'writer',
  'productionCompany',
  'seasonsCount',
  'episodesCount',
  'trailerKey',
  'trailers',
  'lockedFields',
  'isDraft',
  'firstPublishedAt',
  'status',
  'viewsCount',
  'isFeatured',
  'isRamadan',
  'manualOverride',
  'createdAt',
  'updatedAt',
] as const;

export const VIDEO_SOURCE_REQUIRED_FIELDS = [
  'contentId',
  'contentType',
  'providerId',
  'providerName',
  'streamType',
  'allowEmbed',
  'isVerified',
  'verificationStatus',
  'lastCheckedAt',
  'createdAt',
  'updatedAt',
] as const;

export const VIDEO_SOURCE_ALLOWED_FIELDS = [
  'contentId',
  'contentType',
  'seasonId',
  'episodeId',
  'tmdbId',
  'imdbId',
  'providerId',
  'providerName',
  'sourceType',
  'sourceUrl',
  'streamType',
  'playbackUrl',
  'embedUrl',
  'externalUrl',
  'quality',
  'language',
  'subtitle',
  'allowEmbed',
  'isActive',
  'isDefault',
  'isPinned',
  'sortOrder',
  'adminNotes',
  'createdBy',
  'isVerified',
  'verificationStatus',
  'iframeMode',
  'sandboxNote',
  'matchedTitle',
  'matchedYear',
  'lastCheckedAt',
  'createdAt',
  'updatedAt',
] as const;

export const DIAGNOSTICS_PROBE_REQUIRED_FIELDS = ['uid', 'phase', 'createdAt', 'updatedAt'] as const;
export const DIAGNOSTICS_PROBE_ALLOWED_FIELDS = ['uid', 'phase', 'note', 'createdAt', 'updatedAt'] as const;

const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;
const VALID_STATUS_SET = new Set(['Available', 'External', 'Pending', 'Unavailable']);
const VALID_MOVIE_ORIGIN_SET = new Set(['arab', 'foreign', 'turkish', 'korean', 'indian', 'animation', 'family']);
const VALID_SERIES_ORIGIN_SET = new Set(['arab', 'turkish', 'korean', 'foreign', 'animation']);
const VALID_SOURCE_TYPE_SET = new Set(['direct', 'embed', 'external']);
const VALID_STREAM_TYPE_SET = new Set(['html5', 'hls', 'dash', 'youtube', 'embed', 'external']);
const VALID_VERIF_STATUS_SET = new Set(['valid', 'broken', 'external_only', 'unverified']);
const VALID_IFRAME_MODE_SET = new Set([
  'auto',
  'strict_sandbox',
  'relaxed_sandbox',
  'verified_unsandboxed',
  'official_external',
  'external_only',
]);

export function isValidFirestoreId(id: unknown): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 128 && VALID_ID_RE.test(id);
}

export function isTimestampLike(val: unknown): boolean {
  if (!val) return false;
  if (val instanceof Date) return Number.isFinite(val.getTime());
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms);
  }
  if (typeof val === 'object') {
    const o = val as Record<string, unknown>;
    // Firestore Web SDK serverTimestamp() FieldValue or Timestamp instance
    if (typeof o.toMillis === 'function') return true;
    if (typeof o.seconds === 'number' || typeof o._seconds === 'number') return true;
    if (typeof o._methodName === 'string' && o._methodName === 'serverTimestamp') return true;
    if (o.__serverTimestamp === true) return true;
  }
  return false;
}

function describeType(val: unknown): string {
  if (val === null) return 'null';
  if (Array.isArray(val)) return `array(${val.length})`;
  if (isTimestampLike(val)) return 'timestamp';
  return typeof val;
}

function checkNonEmptyString(
  data: Record<string, unknown>,
  field: string,
  maxLen: number,
  violations: RulesFieldViolation[]
): void {
  const v = data[field];
  if (typeof v !== 'string' || v.length < 1 || v.length > maxLen) {
    violations.push({
      field,
      rule: `isNonEmptyString(${maxLen})`,
      actualType: describeType(v),
      detail:
        typeof v !== 'string'
          ? `Expected string, got ${describeType(v)}`
          : `String length ${v.length} must be 1..${maxLen}`,
    });
  }
}

function checkOptionalString(
  data: Record<string, unknown>,
  field: string,
  maxLen: number,
  violations: RulesFieldViolation[]
): void {
  if (!(field in data)) return;
  const v = data[field];
  if (typeof v !== 'string' || v.length > maxLen) {
    violations.push({
      field,
      rule: `isOptionalString(${maxLen})`,
      actualType: describeType(v),
      detail:
        typeof v !== 'string'
          ? `Expected string, got ${describeType(v)}`
          : `String length ${v.length} exceeds max ${maxLen}`,
    });
  }
}

function checkBoundedStringList(
  data: Record<string, unknown>,
  field: string,
  maxItems: number,
  violations: RulesFieldViolation[]
): void {
  if (!(field in data)) return;
  const v = data[field];
  if (!Array.isArray(v) || v.length > maxItems || v.some((item) => typeof item !== 'string')) {
    violations.push({
      field,
      rule: `isBoundedStringList(${maxItems})`,
      actualType: describeType(v),
      detail: !Array.isArray(v)
        ? `Expected list of strings, got ${describeType(v)}`
        : v.length > maxItems
          ? `List size ${v.length} exceeds max ${maxItems}`
          : 'List contains non-string entry',
    });
  }
}

function checkBoundedList(
  data: Record<string, unknown>,
  field: string,
  maxItems: number,
  violations: RulesFieldViolation[]
): void {
  if (!(field in data)) return;
  const v = data[field];
  if (!Array.isArray(v) || v.length > maxItems) {
    violations.push({
      field,
      rule: `isBoundedList(${maxItems})`,
      actualType: describeType(v),
      detail: !Array.isArray(v)
        ? `Expected list, got ${describeType(v)}`
        : `List size ${v.length} exceeds max ${maxItems}`,
    });
  }
}

function checkNumberRange(
  data: Record<string, unknown>,
  field: string,
  required: boolean,
  min: number,
  max: number | undefined,
  violations: RulesFieldViolation[]
): void {
  if (!(field in data)) {
    if (required) {
      violations.push({ field, rule: `number >= ${min}`, actualType: 'missing', detail: 'Missing required number' });
    }
    return;
  }
  const v = data[field];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || (max !== undefined && v > max)) {
    violations.push({
      field,
      rule: max !== undefined ? `number[${min}..${max}]` : `number >= ${min}`,
      actualType: describeType(v),
      detail: `Value ${String(v)} violates range ${min}..${max ?? '∞'}`,
    });
  }
}

function checkBool(
  data: Record<string, unknown>,
  field: string,
  required: boolean,
  violations: RulesFieldViolation[]
): void {
  if (!(field in data)) {
    if (required) {
      violations.push({ field, rule: 'bool', actualType: 'missing', detail: 'Missing required boolean' });
    }
    return;
  }
  const v = data[field];
  if (typeof v !== 'boolean') {
    violations.push({
      field,
      rule: 'bool',
      actualType: describeType(v),
      detail: `Expected boolean, got ${describeType(v)}`,
    });
  }
}

function formatSummary(
  kind: RulesValidationKind,
  path: string,
  missingRequired: string[],
  extraKeys: string[],
  violations: RulesFieldViolation[]
): { summaryAr: string; summaryEn: string } {
  if (missingRequired.length === 0 && extraKeys.length === 0 && violations.length === 0) {
    return {
      summaryAr: `مطابق لقواعد Firestore (${path})`,
      summaryEn: `Valid against Firestore rules (${path})`,
    };
  }
  const partsAr: string[] = [];
  const partsEn: string[] = [];
  if (missingRequired.length > 0) {
    partsAr.push(`حقول مطلوبة ناقصة: ${missingRequired.join(', ')}`);
    partsEn.push(`Missing required: ${missingRequired.join(', ')}`);
  }
  if (extraKeys.length > 0) {
    partsAr.push(`حقول غير مسموحة في hasOnly: ${extraKeys.join(', ')}`);
    partsEn.push(`Disallowed extra keys: ${extraKeys.join(', ')}`);
  }
  if (violations.length > 0) {
    const vText = violations.slice(0, 5).map((v) => `${v.field} (${v.detail})`).join(' | ');
    partsAr.push(`أخطاء نوع/حدود (${kind}): ${vText}`);
    partsEn.push(`Field rule violations (${kind}): ${vText}`);
  }
  return {
    summaryAr: partsAr.join(' — '),
    summaryEn: partsEn.join(' — '),
  };
}

export function validatePayloadAgainstFirestoreRules(
  kind: RulesValidationKind,
  mode: 'create' | 'update',
  documentId: string,
  payload: Record<string, unknown>,
  existingDoc?: Record<string, unknown> | null
): RulesValidationResult {
  const col =
    kind === 'movie'
      ? 'movies'
      : kind === 'series'
        ? 'series'
        : kind === 'videoSource'
          ? 'videoSources'
          : 'diagnosticsProbes';
  const documentPath = `${col}/${documentId}`;
  const violations: RulesFieldViolation[] = [];

  if (!isValidFirestoreId(documentId)) {
    violations.push({
      field: '__id__',
      rule: 'isValidId(^[a-zA-Z0-9_-]{1,128}$)',
      actualType: describeType(documentId),
      detail: `Invalid Firestore document ID "${documentId}"`,
    });
  }

  for (const [k, v] of Object.entries(payload)) {
    if (v === undefined) {
      violations.push({
        field: k,
        rule: 'noUndefined',
        actualType: 'undefined',
        detail: 'Field value is undefined (rejected by Firestore SDK)',
      });
    }
  }

  const requiredSet =
    kind === 'movie'
      ? MOVIE_REQUIRED_FIELDS
      : kind === 'series'
        ? SERIES_REQUIRED_FIELDS
        : kind === 'videoSource'
          ? VIDEO_SOURCE_REQUIRED_FIELDS
          : DIAGNOSTICS_PROBE_REQUIRED_FIELDS;

  const allowedArr =
    kind === 'movie'
      ? MOVIE_ALLOWED_FIELDS
      : kind === 'series'
        ? SERIES_ALLOWED_FIELDS
        : kind === 'videoSource'
          ? VIDEO_SOURCE_ALLOWED_FIELDS
          : DIAGNOSTICS_PROBE_ALLOWED_FIELDS;
  const allowedSet = new Set<string>(allowedArr as readonly string[]);

  const keys = Object.keys(payload);
  const missingRequired = requiredSet.filter((k) => !(k in payload));
  const extraKeys = keys.filter((k) => !allowedSet.has(k));

  if (kind === 'movie' || kind === 'series') {
    checkNumberRange(payload, 'tmdbId', true, 0, undefined, violations);
    checkOptionalString(payload, 'imdbId', 32, violations);
    checkNumberRange(payload, 'traktId', false, 0, undefined, violations);
    checkNonEmptyString(payload, 'titleAr', 300, violations);
    checkNonEmptyString(payload, 'titleEn', 300, violations);
    checkBoundedStringList(payload, 'alternateNames', 20, violations);
    checkOptionalString(payload, 'overviewAr', 4000, violations);
    checkOptionalString(payload, 'overviewEn', 4000, violations);
    checkOptionalString(payload, 'posterPath', 1000, violations);
    checkOptionalString(payload, 'backdropPath', 1000, violations);
    checkOptionalString(payload, 'heroImageUrl', 1000, violations);
    checkOptionalString(payload, 'thumbnailUrl', 1000, violations);
    checkBoundedStringList(payload, 'posterFallbackUrls', 10, violations);
    checkBoundedStringList(payload, 'backdropFallbackUrls', 10, violations);
    checkNumberRange(payload, 'releaseYear', true, 1880, 2100, violations);
    checkNumberRange(payload, 'voteAverage', false, 0, 10, violations);
    checkNumberRange(payload, 'popularity', false, 0, undefined, violations);
    checkOptionalString(payload, 'originalLanguage', 16, violations);
    checkOptionalString(payload, 'productionCountries', 200, violations);
    checkBoundedStringList(payload, 'countries', 15, violations);
    checkBoundedStringList(payload, 'genres', 15, violations);
    checkBoundedStringList(payload, 'cast', 30, violations);
    checkBoundedList(payload, 'castProfiles', 40, violations);
    checkBoundedList(payload, 'crewProfiles', 25, violations);
    checkOptionalString(payload, 'writer', 200, violations);
    checkOptionalString(payload, 'productionCompany', 250, violations);
    checkOptionalString(payload, 'trailerKey', 120, violations);
    checkBoundedList(payload, 'trailers', 15, violations);
    checkBoundedStringList(payload, 'lockedFields', 30, violations);
    checkBool(payload, 'isDraft', false, violations);
    if ('firstPublishedAt' in payload) {
      const fp = payload.firstPublishedAt;
      if (!isTimestampLike(fp) && (typeof fp !== 'number' || !Number.isFinite(fp))) {
        violations.push({
          field: 'firstPublishedAt',
          rule: 'timestamp | number',
          actualType: describeType(fp),
          detail: 'firstPublishedAt must be Firestore timestamp or finite number',
        });
      }
    }
    if ('status' in payload && !VALID_STATUS_SET.has(String(payload.status))) {
      violations.push({
        field: 'status',
        rule: "in ['Available','External','Pending','Unavailable']",
        actualType: String(payload.status),
        detail: `Invalid status "${String(payload.status)}"`,
      });
    }
    checkNumberRange(payload, 'viewsCount', true, 0, undefined, violations);
    checkBool(payload, 'isFeatured', true, violations);
    checkBool(payload, 'manualOverride', false, violations);

    if (kind === 'movie') {
      checkOptionalString(payload, 'releaseDate', 32, violations);
      checkNumberRange(payload, 'runtime', false, 0, 2000, violations);
      checkOptionalString(payload, 'director', 200, violations);
      if ('originRegion' in payload && !VALID_MOVIE_ORIGIN_SET.has(String(payload.originRegion))) {
        violations.push({
          field: 'originRegion',
          rule: 'valid movie originRegion',
          actualType: String(payload.originRegion),
          detail: `Invalid movie originRegion "${String(payload.originRegion)}"`,
        });
      }
    } else {
      checkOptionalString(payload, 'firstAirDate', 32, violations);
      checkOptionalString(payload, 'creator', 200, violations);
      checkNumberRange(payload, 'seasonsCount', true, 0, 200, violations);
      checkNumberRange(payload, 'episodesCount', true, 0, 10000, violations);
      checkBool(payload, 'isRamadan', false, violations);
      if ('originRegion' in payload && !VALID_SERIES_ORIGIN_SET.has(String(payload.originRegion))) {
        violations.push({
          field: 'originRegion',
          rule: 'valid series originRegion',
          actualType: String(payload.originRegion),
          detail: `Invalid series originRegion "${String(payload.originRegion)}"`,
        });
      }
    }

    if ('createdAt' in payload && !isTimestampLike(payload.createdAt)) {
      violations.push({
        field: 'createdAt',
        rule: 'is timestamp',
        actualType: describeType(payload.createdAt),
        detail: 'createdAt must be Firestore timestamp/serverTimestamp()',
      });
    }
    if ('updatedAt' in payload && !isTimestampLike(payload.updatedAt)) {
      violations.push({
        field: 'updatedAt',
        rule: 'is timestamp',
        actualType: describeType(payload.updatedAt),
        detail: 'updatedAt must be Firestore timestamp/serverTimestamp()',
      });
    }

    if (mode === 'update' && existingDoc && 'createdAt' in existingDoc && existingDoc.createdAt !== undefined) {
      if (!isTimestampLike(existingDoc.createdAt)) {
        violations.push({
          field: 'existing.createdAt',
          rule: 'incoming().createdAt == existing().createdAt',
          actualType: describeType(existingDoc.createdAt),
          detail: 'Existing document createdAt is not a valid timestamp; update rule requires matching timestamp',
        });
      }
    }
  } else if (kind === 'videoSource') {
    if (!isValidFirestoreId(payload.contentId)) {
      violations.push({
        field: 'contentId',
        rule: 'isValidId',
        actualType: describeType(payload.contentId),
        detail: 'contentId must match ^[a-zA-Z0-9_-]{1,128}$',
      });
    }
    if (!['movie', 'episode', 'anime'].includes(String(payload.contentType))) {
      violations.push({
        field: 'contentType',
        rule: "in ['movie','episode','anime']",
        actualType: String(payload.contentType),
        detail: `Invalid contentType "${String(payload.contentType)}"`,
      });
    }
    checkOptionalString(payload, 'seasonId', 128, violations);
    checkOptionalString(payload, 'episodeId', 128, violations);
    checkNumberRange(payload, 'tmdbId', false, 0, undefined, violations);
    checkOptionalString(payload, 'imdbId', 32, violations);
    if (!isValidFirestoreId(payload.providerId)) {
      violations.push({
        field: 'providerId',
        rule: 'isValidId',
        actualType: describeType(payload.providerId),
        detail: 'providerId must be valid ID',
      });
    }
    checkNonEmptyString(payload, 'providerName', 120, violations);
    if ('sourceType' in payload && !VALID_SOURCE_TYPE_SET.has(String(payload.sourceType))) {
      violations.push({
        field: 'sourceType',
        rule: "in ['direct','embed','external']",
        actualType: String(payload.sourceType),
        detail: `Invalid sourceType "${String(payload.sourceType)}"`,
      });
    }
    checkOptionalString(payload, 'sourceUrl', 1500, violations);
    if (!VALID_STREAM_TYPE_SET.has(String(payload.streamType))) {
      violations.push({
        field: 'streamType',
        rule: "in ['html5','hls','dash','youtube','embed','external']",
        actualType: String(payload.streamType),
        detail: `Invalid streamType "${String(payload.streamType)}"`,
      });
    }
    checkOptionalString(payload, 'playbackUrl', 1500, violations);
    checkOptionalString(payload, 'embedUrl', 1500, violations);
    checkOptionalString(payload, 'externalUrl', 1500, violations);
    checkOptionalString(payload, 'quality', 32, violations);
    checkOptionalString(payload, 'language', 32, violations);
    checkOptionalString(payload, 'subtitle', 1500, violations);
    checkBool(payload, 'allowEmbed', true, violations);
    checkBool(payload, 'isActive', false, violations);
    checkBool(payload, 'isDefault', false, violations);
    checkBool(payload, 'isPinned', false, violations);
    checkNumberRange(payload, 'sortOrder', false, 0, 1000, violations);
    checkOptionalString(payload, 'adminNotes', 500, violations);
    checkOptionalString(payload, 'createdBy', 128, violations);
    checkBool(payload, 'isVerified', true, violations);
    if (!VALID_VERIF_STATUS_SET.has(String(payload.verificationStatus))) {
      violations.push({
        field: 'verificationStatus',
        rule: "in ['valid','broken','external_only','unverified']",
        actualType: String(payload.verificationStatus),
        detail: `Invalid verificationStatus "${String(payload.verificationStatus)}"`,
      });
    }
    if ('iframeMode' in payload && !VALID_IFRAME_MODE_SET.has(String(payload.iframeMode))) {
      violations.push({
        field: 'iframeMode',
        rule: 'valid iframeMode',
        actualType: String(payload.iframeMode),
        detail: `Invalid iframeMode "${String(payload.iframeMode)}"`,
      });
    }
    checkOptionalString(payload, 'sandboxNote', 300, violations);
    checkOptionalString(payload, 'matchedTitle', 300, violations);
    checkNumberRange(payload, 'matchedYear', false, 1880, 2100, violations);
    if ('lastCheckedAt' in payload && !isTimestampLike(payload.lastCheckedAt)) {
      violations.push({
        field: 'lastCheckedAt',
        rule: 'is timestamp',
        actualType: describeType(payload.lastCheckedAt),
        detail: 'lastCheckedAt must be Firestore timestamp/serverTimestamp()',
      });
    }
    if ('createdAt' in payload && !isTimestampLike(payload.createdAt)) {
      violations.push({
        field: 'createdAt',
        rule: 'is timestamp',
        actualType: describeType(payload.createdAt),
        detail: 'createdAt must be Firestore timestamp/serverTimestamp()',
      });
    }
    if ('updatedAt' in payload && !isTimestampLike(payload.updatedAt)) {
      violations.push({
        field: 'updatedAt',
        rule: 'is timestamp',
        actualType: describeType(payload.updatedAt),
        detail: 'updatedAt must be Firestore timestamp/serverTimestamp()',
      });
    }
  } else {
    if (payload.uid !== documentId || !isValidFirestoreId(payload.uid)) {
      violations.push({
        field: 'uid',
        rule: 'data.uid == probeId && isValidId',
        actualType: describeType(payload.uid),
        detail: `uid (${String(payload.uid)}) must equal documentId (${documentId})`,
      });
    }
    checkNonEmptyString(payload, 'phase', 64, violations);
    checkOptionalString(payload, 'note', 300, violations);
    if ('createdAt' in payload && !isTimestampLike(payload.createdAt)) {
      violations.push({
        field: 'createdAt',
        rule: 'is timestamp',
        actualType: describeType(payload.createdAt),
        detail: 'createdAt must be timestamp',
      });
    }
    if ('updatedAt' in payload && !isTimestampLike(payload.updatedAt)) {
      violations.push({
        field: 'updatedAt',
        rule: 'is timestamp',
        actualType: describeType(payload.updatedAt),
        detail: 'updatedAt must be timestamp',
      });
    }
  }

  const ok = missingRequired.length === 0 && extraKeys.length === 0 && violations.length === 0;
  const { summaryAr, summaryEn } = formatSummary(kind, documentPath, missingRequired, extraKeys, violations);
  return {
    ok,
    kind,
    mode,
    documentId,
    documentPath,
    missingRequired,
    extraKeys,
    violations,
    summaryAr,
    summaryEn,
  };
}
