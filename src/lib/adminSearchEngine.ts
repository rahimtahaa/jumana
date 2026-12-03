export type AdminCatalogKind = 'movie' | 'series' | 'anime' | 'live' | 'actor';

export interface AdminSearchLightItem {
  section: 'local' | 'ui_external' | 'remote_external';
  kind: AdminCatalogKind;
  id: string;
  tmdbId?: number;
  anilistId?: number;
  imdbId?: string;
  traktId?: number;
  titleAr: string;
  titleEn: string;
  titleRomaji?: string;
  alternateNames?: string[];
  posterPath?: string;
  backdropPath?: string;
  releaseYear?: number;
  status?: string;
  popularity?: number;
  seasonsCount?: number;
  episodesCount?: number;
  originRegion?: string;
  countries?: string[];
  genres?: string[];
  category?: string;
  country?: string;
  isFeatured?: boolean;
  manualOverride?: boolean;
  sourceLabel?: string;
  subtitle?: string;
  createdAtMs?: number;
}

export interface ScaledAdminSearchResult {
  items: AdminSearchLightItem[];
  totalMatched: number;
  limit: number;
  cursor: number;
  nextCursor: number | null;
  hasMore: boolean;
  countsBySection: {
    local: number;
    ui_external: number;
    remote_external: number;
  };
  durationMs: number;
}

export function normalizeSearchText(input: string): string {
  return String(input || '')
    .normalize('NFKD')
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function buildLightweightSubtitle(item: AdminSearchLightItem): string {
  if (item.subtitle) return item.subtitle;
  if (item.kind === 'live') {
    return `Live TV · ${item.category || 'general'}${item.country ? ` · ${item.country}` : ''}`;
  }
  if (item.kind === 'anime') {
    const srcTag = item.section === 'local' ? 'Firestore Anime' : item.sourceLabel || 'AniList';
    return `${srcTag} · ${item.releaseYear || '—'}${item.episodesCount ? ` · ${item.episodesCount} EP` : ''}`;
  }
  if (item.kind === 'series') {
    const srcTag = item.section === 'local' ? 'Firestore Series' : item.sourceLabel || 'TMDB';
    return `${srcTag} · ${item.releaseYear || '—'}${item.seasonsCount ? ` · S${item.seasonsCount}` : ''}${item.tmdbId ? ` · TMDB #${item.tmdbId}` : ''}`;
  }
  const srcTag = item.section === 'local' ? 'Firestore Movie' : item.sourceLabel || 'TMDB';
  return `${srcTag} · ${item.releaseYear || '—'}${item.status ? ` · ${item.status}` : ''}${item.tmdbId ? ` · TMDB #${item.tmdbId}` : ''}`;
}

export function extractLightCatalogRecord(
  kind: AdminCatalogKind,
  raw: Record<string, unknown>,
  section: AdminSearchLightItem['section'] = 'local',
  sourceLabel?: string
): AdminSearchLightItem {
  const id = String(raw.id || '').trim();
  const toStrArr = (v: unknown, max = 12): string[] | undefined => {
    if (!Array.isArray(v) || v.length === 0) return undefined;
    const cleaned = v.map((x) => String(x || '').trim()).filter(Boolean).slice(0, max);
    return cleaned.length > 0 ? cleaned : undefined;
  };
  const titleAr = String(raw.titleAr || raw.nameAr || raw.titleEn || raw.nameEn || id);
  const titleEn = String(raw.titleEn || raw.nameEn || raw.titleAr || raw.nameAr || id);
  const item: AdminSearchLightItem = {
    section,
    kind,
    id,
    ...(Number(raw.tmdbId || 0) > 0 ? { tmdbId: Number(raw.tmdbId) } : {}),
    ...(Number(raw.anilistId || 0) > 0 ? { anilistId: Number(raw.anilistId) } : {}),
    ...(raw.imdbId ? { imdbId: String(raw.imdbId) } : {}),
    ...(Number(raw.traktId || 0) > 0 ? { traktId: Number(raw.traktId) } : {}),
    titleAr,
    titleEn,
    ...(raw.titleRomaji ? { titleRomaji: String(raw.titleRomaji) } : {}),
    ...(toStrArr(raw.alternateNames || raw.altNames, 12)
      ? { alternateNames: toStrArr(raw.alternateNames || raw.altNames, 12) }
      : {}),
    ...(raw.posterPath || raw.logoUrl ? { posterPath: String(raw.posterPath || raw.logoUrl) } : {}),
    ...(raw.backdropPath || raw.backdropUrl ? { backdropPath: String(raw.backdropPath || raw.backdropUrl) } : {}),
    ...(Number(raw.releaseYear || 0) > 0 ? { releaseYear: Number(raw.releaseYear) } : {}),
    ...(raw.status ? { status: String(raw.status) } : {}),
    ...(typeof raw.popularity === 'number' ? { popularity: raw.popularity } : {}),
    ...(typeof raw.seasonsCount === 'number' ? { seasonsCount: raw.seasonsCount } : {}),
    ...(typeof raw.episodesCount === 'number' ? { episodesCount: raw.episodesCount } : {}),
    ...(raw.originRegion ? { originRegion: String(raw.originRegion) } : {}),
    ...(toStrArr(raw.countries, 10) ? { countries: toStrArr(raw.countries, 10) } : {}),
    ...(toStrArr(raw.genres, 10) ? { genres: toStrArr(raw.genres, 10) } : {}),
    ...(raw.category ? { category: String(raw.category) } : {}),
    ...(raw.country ? { country: String(raw.country) } : {}),
    ...(typeof raw.isFeatured === 'boolean' ? { isFeatured: raw.isFeatured } : {}),
    ...(typeof raw.manualOverride === 'boolean' ? { manualOverride: raw.manualOverride } : {}),
    ...(sourceLabel ? { sourceLabel } : {}),
    ...(typeof raw.createdAtMs === 'number' ? { createdAtMs: raw.createdAtMs } : {}),
  };
  item.subtitle = buildLightweightSubtitle(item);
  return item;
}

export function scoreAdminSearchMatch(item: AdminSearchLightItem, normQuery: string): number {
  if (!normQuery) {
    return 1 + Math.min(50, (item.popularity || 0) / 100);
  }

  const idNorm = normalizeSearchText(item.id);
  const tmdbStr = item.tmdbId ? String(item.tmdbId) : '';
  const aniStr = item.anilistId ? String(item.anilistId) : '';
  const traktStr = item.traktId ? String(item.traktId) : '';
  const imdbNorm = item.imdbId ? item.imdbId.toLowerCase() : '';

  if (
    idNorm === normQuery ||
    tmdbStr === normQuery ||
    aniStr === normQuery ||
    traktStr === normQuery ||
    imdbNorm === normQuery
  ) {
    return 120;
  }

  const arNorm = normalizeSearchText(item.titleAr);
  const enNorm = normalizeSearchText(item.titleEn);
  const romajiNorm = item.titleRomaji ? normalizeSearchText(item.titleRomaji) : '';

  if (arNorm === normQuery || enNorm === normQuery || (romajiNorm && romajiNorm === normQuery)) {
    return 100;
  }
  if (
    arNorm.startsWith(normQuery) ||
    enNorm.startsWith(normQuery) ||
    (romajiNorm && romajiNorm.startsWith(normQuery))
  ) {
    return 85;
  }
  if (
    arNorm.includes(normQuery) ||
    enNorm.includes(normQuery) ||
    (romajiNorm && romajiNorm.includes(normQuery))
  ) {
    return 70;
  }

  if (item.alternateNames?.some((alt) => normalizeSearchText(alt).includes(normQuery))) {
    return 60;
  }

  if (
    idNorm.includes(normQuery) ||
    (tmdbStr && tmdbStr.includes(normQuery)) ||
    (imdbNorm && imdbNorm.includes(normQuery)) ||
    (aniStr && aniStr.includes(normQuery))
  ) {
    return 55;
  }

  const metaFields = [
    ...(item.genres || []),
    ...(item.countries || []),
    item.country || '',
    item.category || '',
    item.releaseYear ? String(item.releaseYear) : '',
    item.originRegion || '',
  ];
  if (metaFields.some((f) => f && normalizeSearchText(f).includes(normQuery))) {
    return 40;
  }

  return 0;
}

export function runScaledCatalogSearch(params: {
  records: AdminSearchLightItem[];
  query: string;
  kindFilter?: 'all' | 'movie' | 'series' | 'anime' | 'live' | 'external';
  limit?: number;
  cursor?: number;
}): ScaledAdminSearchResult {
  const startMs = Date.now();
  const normQ = normalizeSearchText(params.query || '');
  const kindFilter = params.kindFilter || 'all';
  const safeLimit = Math.max(1, Math.min(50, Math.floor(params.limit || 36)));
  const safeCursor = Math.max(0, Math.floor(params.cursor || 0));

  const scored: Array<{ item: AdminSearchLightItem; score: number }> = [];
  let localCount = 0;
  let uiExtCount = 0;
  let remoteExtCount = 0;

  for (const rec of params.records) {
    if (kindFilter === 'external') {
      if (rec.section === 'local') continue;
    } else if (kindFilter !== 'all' && rec.kind !== kindFilter) {
      continue;
    }

    const score = scoreAdminSearchMatch(rec, normQ);
    if (score <= 0) continue;

    if (rec.section === 'local') localCount += 1;
    else if (rec.section === 'ui_external') uiExtCount += 1;
    else remoteExtCount += 1;

    scored.push({ item: rec, score });
  }

  const sectionWeight = (s: AdminSearchLightItem['section']) =>
    s === 'local' ? 3 : s === 'ui_external' ? 2 : 1;

  scored.sort((a, b) => {
    if (normQ) {
      if (b.score !== a.score) return b.score - a.score;
      const swDiff = sectionWeight(b.item.section) - sectionWeight(a.item.section);
      if (swDiff !== 0) return swDiff;
    } else {
      const caDiff = (b.item.createdAtMs || 0) - (a.item.createdAtMs || 0);
      if (caDiff !== 0) return caDiff;
    }
    return (b.item.popularity || 0) - (a.item.popularity || 0);
  });

  const slice = scored.slice(safeCursor, safeCursor + safeLimit).map((x) => x.item);
  const nextCursor = safeCursor + slice.length < scored.length ? safeCursor + slice.length : null;

  return {
    items: slice,
    totalMatched: scored.length,
    limit: safeLimit,
    cursor: safeCursor,
    nextCursor,
    hasMore: nextCursor !== null,
    countsBySection: {
      local: localCount,
      ui_external: uiExtCount,
      remote_external: remoteExtCount,
    },
    durationMs: Date.now() - startMs,
  };
}
