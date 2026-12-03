export interface ImageFailureEntry {
  url: string;
  timestamp: number;
}

export interface ImageMetricsSnapshot {
  totalRequests: number;
  loadedCount: number;
  failedCount: number;
  cacheHitEstimate: number;
  knownFailedCacheSize: number;
  knownLoadedCacheSize: number;
  recentFailures: ImageFailureEntry[];
}

export type EffectiveNetworkTier = 'slow' | 'normal' | 'fast';

const MAX_FAILED_CACHE = 600;
const MAX_LOADED_CACHE = 1500;
const MAX_PRELOAD_CACHE = 300;
const MAX_RECENT_FAILURES = 20;
const FAILED_URL_TTL_MS = 10 * 60 * 1000;

const failedImageUrls = new Map<string, number>();
const loadedImageUrls = new Set<string>();
const preloadedImageUrls = new Set<string>();
const recentFailures: ImageFailureEntry[] = [];

let totalRequests = 0;
let loadedCount = 0;
let failedCount = 0;
let cacheHitEstimate = 0;

export function getEffectiveNetworkTier(): EffectiveNetworkTier {
  if (typeof navigator === 'undefined') return 'normal';
  const conn = (
    navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string; downlink?: number };
    }
  ).connection;
  if (!conn) return 'normal';
  if (conn.saveData) return 'slow';
  const eff = String(conn.effectiveType || '').toLowerCase();
  if (eff === 'slow-2g' || eff === '2g' || eff === '3g') return 'slow';
  if (typeof conn.downlink === 'number' && conn.downlink > 0 && conn.downlink < 1.5) return 'slow';
  if (eff === '4g' && (typeof conn.downlink !== 'number' || conn.downlink >= 5)) return 'fast';
  return 'normal';
}

export function isImageKnownFailed(url?: string | null): boolean {
  const clean = String(url || '').trim();
  if (!clean) return true;
  const failedAt = failedImageUrls.get(clean);
  if (typeof failedAt !== 'number') return false;
  if (Date.now() - failedAt > FAILED_URL_TTL_MS) {
    failedImageUrls.delete(clean);
    return false;
  }
  return true;
}

export function isImageKnownLoaded(url?: string | null): boolean {
  const clean = String(url || '').trim();
  if (!clean) return false;
  return loadedImageUrls.has(clean);
}

export function trackImageRequestStart(url?: string | null): void {
  const clean = String(url || '').trim();
  if (!clean) return;
  totalRequests += 1;
  if (loadedImageUrls.has(clean)) {
    cacheHitEstimate += 1;
  }
}

export function markImageLoaded(url?: string | null, durationMs?: number): void {
  const clean = String(url || '').trim();
  if (!clean) return;
  loadedCount += 1;
  if (typeof durationMs === 'number' && durationMs <= 20 && !loadedImageUrls.has(clean)) {
    cacheHitEstimate += 1;
  }
  if (failedImageUrls.has(clean)) {
    failedImageUrls.delete(clean);
  }
  if (!loadedImageUrls.has(clean)) {
    if (loadedImageUrls.size >= MAX_LOADED_CACHE) {
      const oldest = loadedImageUrls.values().next().value;
      if (oldest) loadedImageUrls.delete(oldest);
    }
    loadedImageUrls.add(clean);
  }
}

export function markImageFailed(url?: string | null): void {
  const clean = String(url || '').trim();
  if (!clean) return;
  failedCount += 1;
  if (!failedImageUrls.has(clean) && failedImageUrls.size >= MAX_FAILED_CACHE) {
    const oldest = failedImageUrls.keys().next().value;
    if (oldest) failedImageUrls.delete(oldest);
  }
  failedImageUrls.set(clean, Date.now());
  recentFailures.unshift({ url: clean, timestamp: Date.now() });
  if (recentFailures.length > MAX_RECENT_FAILURES) {
    recentFailures.length = MAX_RECENT_FAILURES;
  }
}

export function preloadImageOnce(url?: string | null): void {
  const clean = String(url || '').trim();
  if (!clean || typeof Image === 'undefined') return;
  if (getEffectiveNetworkTier() === 'slow') return;
  if (isImageKnownFailed(clean) || loadedImageUrls.has(clean) || preloadedImageUrls.has(clean)) {
    return;
  }
  if (preloadedImageUrls.size >= MAX_PRELOAD_CACHE) {
    const oldest = preloadedImageUrls.values().next().value;
    if (oldest) preloadedImageUrls.delete(oldest);
  }
  preloadedImageUrls.add(clean);
  const img = new Image();
  img.referrerPolicy = 'no-referrer';
  img.onload = () => markImageLoaded(clean);
  img.onerror = () => markImageFailed(clean);
  img.src = clean;
}

export function clearImageFailedCache(): void {
  failedImageUrls.clear();
  preloadedImageUrls.clear();
  recentFailures.length = 0;
}

export function getImageMetricsSnapshot(): ImageMetricsSnapshot {
  return {
    totalRequests,
    loadedCount,
    failedCount,
    cacheHitEstimate,
    knownFailedCacheSize: failedImageUrls.size,
    knownLoadedCacheSize: loadedImageUrls.size,
    recentFailures: [...recentFailures],
  };
}
