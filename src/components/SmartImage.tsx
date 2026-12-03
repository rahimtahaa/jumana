import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Film } from 'lucide-react';
import {
  isImageKnownFailed,
  isImageKnownLoaded,
  markImageFailed,
  markImageLoaded,
  trackImageRequestStart,
} from '../lib/imageMetrics';

export type TmdbImageSize = 'w185' | 'w300' | 'w342' | 'w500' | 'w780' | 'w1280' | 'original';

interface SmartImageProps {
  src?: string;
  fallbackSrc?: string;
  fallbackUrls?: string[];
  alt: string;
  className?: string;
  imgClassName?: string;
  objectPosition?: string;
  loading?: 'lazy' | 'eager';
  priority?: 'high' | 'normal' | 'low';
  srcSet?: string;
  widths?: TmdbImageSize[];
  sizes?: string;
  fallbackTitle?: string;
}

export function upgradeTmdbImageSize(
  url: string | undefined,
  targetWidth: TmdbImageSize
): string {
  if (!url) return '';
  if (url.includes('image.tmdb.org/t/p/')) {
    return url.replace(/\/t\/p\/(?:w\d+|original)\//, `/t/p/${targetWidth}/`);
  }
  return url;
}

export function buildTmdbSrcSet(
  url: string | undefined,
  widths: TmdbImageSize[] = ['w185', 'w342', 'w500']
): string | undefined {
  if (!url || !url.includes('image.tmdb.org/t/p/')) return undefined;
  const parts: string[] = [];
  for (const w of widths) {
    if (w === 'original') continue;
    const widthPx = w.slice(1);
    if (/^\d+$/.test(widthPx)) {
      parts.push(`${upgradeTmdbImageSize(url, w)} ${widthPx}w`);
    }
  }
  return parts.length > 0 ? parts.join(', ') : undefined;
}

export const SmartImage: React.FC<SmartImageProps> = ({
  src,
  fallbackSrc,
  fallbackUrls,
  alt,
  className = '',
  imgClassName = '',
  objectPosition = 'center center',
  loading = 'lazy',
  priority = 'normal',
  srcSet,
  widths = ['w185', 'w342', 'w500'],
  sizes,
  fallbackTitle,
}) => {
  const candidatesKey = [src || '', fallbackSrc || '', ...(fallbackUrls || [])]
    .map((u) => u.trim())
    .filter(Boolean)
    .join('|');

  const candidates = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of [src, fallbackSrc, ...(fallbackUrls || [])]) {
      const clean = String(raw || '').trim();
      if (clean && !seen.has(clean) && !isImageKnownFailed(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
    return out;
  }, [candidatesKey]);

  const [candidateIdx, setCandidateIdx] = useState(0);
  const firstSrc = candidates[0] || '';
  const [loaded, setLoaded] = useState<boolean>(() => Boolean(firstSrc && isImageKnownLoaded(firstSrc)));
  const [failedAll, setFailedAll] = useState<boolean>(candidates.length === 0);
  const mountTimeRef = useRef<number>(Date.now());
  const requestEpochRef = useRef<number>(0);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    requestEpochRef.current += 1;
    mountTimeRef.current = Date.now();
    const initial = candidates[0] || '';
    setCandidateIdx(0);
    const alreadyKnownLoaded = Boolean(initial && isImageKnownLoaded(initial));
    const domAlreadyComplete = Boolean(
      imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0
    );
    if (domAlreadyComplete && initial) {
      markImageLoaded(initial, 0);
    }
    setLoaded(alreadyKnownLoaded || domAlreadyComplete);
    setFailedAll(candidates.length === 0);
    if (initial && !alreadyKnownLoaded && !domAlreadyComplete) {
      trackImageRequestStart(initial);
    }
    return () => {
      // invalidate stale load/error callbacks on unmount or URL change
      requestEpochRef.current += 1;
    };
  }, [candidatesKey, candidates]);

  const activeSrc = candidates[candidateIdx] || '';
  const activeSrcSet =
    activeSrc
      ? activeSrc === src && srcSet
        ? srcSet
        : buildTmdbSrcSet(activeSrc, widths)
      : undefined;

  const handleLoad = (epoch: number) => {
    if (epoch !== requestEpochRef.current) return;
    markImageLoaded(activeSrc, Date.now() - mountTimeRef.current);
    setLoaded(true);
  };

  const handleError = (epoch: number) => {
    if (epoch !== requestEpochRef.current) return;
    markImageFailed(activeSrc);
    if (candidateIdx + 1 < candidates.length) {
      const nextUrl = candidates[candidateIdx + 1];
      setCandidateIdx((prev) => prev + 1);
      setLoaded(Boolean(nextUrl && isImageKnownLoaded(nextUrl)));
      mountTimeRef.current = Date.now();
      if (nextUrl) trackImageRequestStart(nextUrl);
    } else {
      setFailedAll(true);
    }
  };

  const currentEpoch = requestEpochRef.current;
  const effectiveLoading: 'lazy' | 'eager' = priority === 'high' ? 'eager' : loading;
  const effectiveFetchPriority: 'high' | 'low' | 'auto' =
    priority === 'high' ? 'high' : priority === 'low' ? 'low' : 'auto';

  return (
    <div className={`relative overflow-hidden bg-[#121212] ${className}`}>
      {!loaded && !failedAll && (
        <div className="absolute inset-0 cinemax-shimmer" aria-hidden="true" />
      )}

      {!failedAll && activeSrc ? (
        <img
          ref={imgRef}
          src={activeSrc}
          srcSet={activeSrcSet}
          sizes={activeSrcSet ? sizes || '(max-width: 640px) 160px, 220px' : undefined}
          alt={alt}
          loading={effectiveLoading}
          fetchPriority={effectiveFetchPriority}
          decoding="async"
          referrerPolicy="no-referrer"
          onLoad={() => handleLoad(currentEpoch)}
          onError={() => handleError(currentEpoch)}
          style={{ objectPosition }}
          className={`w-full h-full object-cover transition-opacity duration-200 ${
            loaded ? 'opacity-100' : 'opacity-0'
          } ${imgClassName}`}
        />
      ) : (
        <div className="w-full h-full bg-gradient-to-br from-[#1d1114] via-[#121212] to-[#080808] flex flex-col items-center justify-center p-4 text-center">
          <Film className="w-8 h-8 text-neutral-600 mb-2" />
          <span className="text-xs font-medium text-neutral-400 line-clamp-2">
            {fallbackTitle || alt}
          </span>
        </div>
      )}
    </div>
  );
};
