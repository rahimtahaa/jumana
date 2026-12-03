/// <reference lib="webworker" />

interface PrecacheEntry {
  url: string;
  revision: string | null;
}

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST?: Array<PrecacheEntry | string>;
};

const SHELL_CACHE = 'cinemax-shell-v1';
const INTRO_CACHE = 'cinemax-intro-v1';
const IMAGE_CACHE = 'cinemax-images-v1';
const MAX_IMAGE_CACHE_ENTRIES = 250;

const INTRO_ASSETS = [
  '/assets/aistudio/20261128_180035_UTC_0_65ff2f4d.mp4',
  '/assets/aistudio/20261128_173817_UTC_0_6ba34988.mp4',
];

const SAFE_IMAGE_HOSTS = new Set([
  'image.tmdb.org',
  's4.anilist.co',
  'static.tvmaze.com',
]);

function getManifestUrls(): string[] {
  const entries = self.__WB_MANIFEST || [];
  return entries
    .map((entry) => (typeof entry === 'string' ? entry : entry.url))
    .filter((u) => typeof u === 'string' && u.length > 0 && !u.endsWith('.mp4'));
}

async function trimImageCacheIfNeeded(cache: Cache): Promise<void> {
  try {
    const keys = await cache.keys();
    if (keys.length <= MAX_IMAGE_CACHE_ENTRIES) return;
    const excess = keys.length - MAX_IMAGE_CACHE_ENTRIES;
    await Promise.all(keys.slice(0, excess).map((req) => cache.delete(req)));
  } catch {
    // ignore trim errors
  }
}

function isCacheableImageRequest(url: URL, request: Request): boolean {
  if (request.method !== 'GET') return false;
  if (/\.(m3u8|m3u|mpd|ts|mp4|webm)(\?|$)/i.test(url.pathname)) return false;
  if (url.origin === self.location.origin) {
    return (
      url.pathname.startsWith('/uploads/') ||
      /\.(png|jpe?g|webp|avif|svg|gif)(\?|$)/i.test(url.pathname)
    );
  }
  return SAFE_IMAGE_HOSTS.has(url.hostname.toLowerCase());
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const shellCache = await caches.open(SHELL_CACHE);
      const manifestUrls = getManifestUrls();
      if (manifestUrls.length > 0) {
        await Promise.allSettled(manifestUrls.map((url) => shellCache.add(url)));
      }
      const introCache = await caches.open(INTRO_CACHE);
      await Promise.allSettled(
        INTRO_ASSETS.map(async (url) => {
          const existing = await introCache.match(url);
          if (!existing) {
            const resp = await fetch(url, { credentials: 'same-origin' });
            if (resp.ok && resp.status === 200) {
              await introCache.put(url, resp);
            }
          }
        })
      );
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== INTRO_CACHE && k !== IMAGE_CACHE)
          .map((k) => caches.delete(k))
      );
      await self.clients.claim();
    })()
  );
});

async function handleRangeRequest(request: Request, cachedResponse: Response): Promise<Response> {
  const rangeHeader = request.headers.get('range');
  if (!rangeHeader) return cachedResponse;

  const buffer = await cachedResponse.arrayBuffer();
  const total = buffer.byteLength;
  const match = /bytes=(\d*)-(\d*)/i.exec(rangeHeader);
  if (!match) {
    return new Response(buffer, {
      status: 200,
      headers: {
        'Content-Type': cachedResponse.headers.get('Content-Type') || 'video/mp4',
        'Accept-Ranges': 'bytes',
        'Content-Length': String(total),
      },
    });
  }

  const start = match[1] ? Number(match[1]) : 0;
  const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;

  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` },
    });
  }

  const sliced = buffer.slice(start, end + 1);
  return new Response(sliced, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': cachedResponse.headers.get('Content-Type') || 'video/mp4',
      'Accept-Ranges': 'bytes',
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Content-Length': String(sliced.byteLength),
    },
  });
}

function shouldBypassCache(url: URL, request: Request): boolean {
  if (request.method !== 'GET') return true;
  if (url.pathname.startsWith('/api/')) return true;
  if (/\.(m3u8|m3u|mpd|ts)$/i.test(url.pathname)) return true;
  if (url.origin !== self.location.origin && !isCacheableImageRequest(url, request)) {
    return true;
  }
  return false;
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (shouldBypassCache(url, event.request)) return;

  // Serve cached local intro MP4 files with full HTTP 206 Range support
  if (url.pathname.startsWith('/assets/aistudio/') && url.pathname.endsWith('.mp4')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(INTRO_CACHE);
        const cached = await cache.match(url.pathname);
        if (cached) {
          return handleRangeRequest(event.request, cached);
        }
        try {
          const networkResp = await fetch(event.request);
          if (networkResp.status === 200) {
            void cache.put(url.pathname, networkResp.clone());
          }
          return networkResp;
        } catch {
          return new Response('', { status: 503 });
        }
      })()
    );
    return;
  }

  // Bounded Cache-First for immutable CDN artwork (TMDB / AniList / TVmaze), SWR for local /uploads artwork
  if (isCacheableImageRequest(url, event.request)) {
    const isImmutableRemoteCdn = SAFE_IMAGE_HOSTS.has(url.hostname.toLowerCase());
    event.respondWith(
      (async () => {
        const cache = await caches.open(IMAGE_CACHE);
        const cached = await cache.match(event.request);
        if (cached && isImmutableRemoteCdn) {
          return cached;
        }
        const networkPromise = fetch(event.request)
          .then((resp) => {
            if (resp && (resp.ok || resp.type === 'opaque')) {
              void cache.put(event.request, resp.clone()).then(() => trimImageCacheIfNeeded(cache));
            }
            return resp;
          })
          .catch(() => undefined);

        if (cached) {
          void networkPromise;
          return cached;
        }
        return (await networkPromise) || new Response('', { status: 504 });
      })()
    );
    return;
  }

  // Navigation fallback to cached shell index.html when offline
  if (event.request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          return await fetch(event.request);
        } catch {
          const cache = await caches.open(SHELL_CACHE);
          const fallback = (await cache.match('/index.html')) || (await cache.match('/'));
          return fallback || new Response('Offline', { status: 503 });
        }
      })()
    );
    return;
  }

  // Stale-while-revalidate for static assets (JS/CSS/Icons)
  event.respondWith(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      const cached = await cache.match(event.request);
      const networkFetch = fetch(event.request)
        .then((resp) => {
          if (resp.ok && resp.status === 200) {
            void cache.put(event.request, resp.clone());
          }
          return resp;
        })
        .catch(() => undefined);

      return cached || (await networkFetch) || new Response('', { status: 504 });
    })()
  );
});
