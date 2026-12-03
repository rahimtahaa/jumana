import type {
  AdminSourceType,
  IframeCompatibilityMode,
  IframeProviderProfile,
  LiveStreamType,
  StreamType,
  TrailerItem,
  VideoSource,
} from '../types/streaming';

const TRUSTED_EMBED_HOST_SUFFIXES = [
  'youtube.com',
  'youtube-nocookie.com',
  'youtu.be',
  'vimeo.com',
  'player.vimeo.com',
  'dailymotion.com',
  'dai.ly',
  'archive.org',
  'cloudflarestream.com',
  'videodelivery.net',
  'mediadelivery.net',
  'bunnycdn.com',
  'jwplayer.com',
  'jwpcdn.com',
  'mux.com',
  'bitmovin.com',
  'streamable.com',
  'twitch.tv',
  'player.twitch.tv',
  'wistia.net',
  'fast.wistia.net',
  'vidyard.com',
  'loom.com',
  'drive.google.com',
  'ok.ru',
  'vk.com',
  'vkvideo.ru',
  'vidsrc.to',
  'vidsrc.me',
  'vidsrc.xyz',
  'vidsrc.cc',
  'vidsrc.in',
  'vidsrc.pm',
  'vidsrc.nl',
  'vidsrc.pro',
  'embed.su',
  '2embed.cc',
  '2embed.to',
  'vidlink.pro',
  'autoembed.cc',
  'multiembed.mov',
  'moviesapi.club',
  'vidfast.pro',
  'sibnet.ru',
  'filemoon.sx',
  'filemoon.to',
  'streamwish.to',
  'mixdrop.co',
  'streamtape.com',
];

export function isTrustedEmbedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().trim();
  return TRUSTED_EMBED_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith(`.${suffix}`)
  );
}

export function isDisallowedLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().trim();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^10\.\d+\.\d+\.\d+$/.test(host) ||
    /^192\.168\.\d+\.\d+$/.test(host) ||
    /^169\.254\.\d+\.\d+$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host)
  );
}

export const STRICT_SANDBOX_ATTRS =
  'allow-scripts allow-same-origin allow-forms allow-presentation';

export const RELAXED_SANDBOX_ATTRS =
  'allow-scripts allow-same-origin allow-forms allow-presentation allow-modals allow-orientation-lock allow-pointer-lock';

export const DEFAULT_IFRAME_PROFILES: IframeProviderProfile[] = [
  { hostPattern: 'youtube.com', mode: 'verified_unsandboxed', note: 'YouTube official embed player' },
  { hostPattern: 'youtube-nocookie.com', mode: 'verified_unsandboxed', note: 'YouTube privacy-enhanced player' },
  { hostPattern: 'youtu.be', mode: 'verified_unsandboxed', note: 'YouTube short embed' },
  { hostPattern: 'vimeo.com', mode: 'verified_unsandboxed', note: 'Vimeo official player' },
  { hostPattern: 'player.vimeo.com', mode: 'verified_unsandboxed', note: 'Vimeo official player' },
  { hostPattern: 'dailymotion.com', mode: 'verified_unsandboxed', note: 'Dailymotion official player' },
  { hostPattern: 'dai.ly', mode: 'verified_unsandboxed', note: 'Dailymotion short embed' },
  { hostPattern: 'archive.org', mode: 'verified_unsandboxed', note: 'Internet Archive official embed' },
  { hostPattern: 'cloudflarestream.com', mode: 'verified_unsandboxed', note: 'Cloudflare Stream' },
  { hostPattern: 'videodelivery.net', mode: 'verified_unsandboxed', note: 'Cloudflare Stream delivery' },
  { hostPattern: 'mediadelivery.net', mode: 'verified_unsandboxed', note: 'Bunny Stream official player' },
  { hostPattern: 'bunnycdn.com', mode: 'verified_unsandboxed', note: 'Bunny CDN player' },
  { hostPattern: 'jwplayer.com', mode: 'verified_unsandboxed', note: 'JW Player' },
  { hostPattern: 'jwpcdn.com', mode: 'verified_unsandboxed', note: 'JW Player CDN' },
  { hostPattern: 'mux.com', mode: 'verified_unsandboxed', note: 'Mux Player' },
  { hostPattern: 'bitmovin.com', mode: 'verified_unsandboxed', note: 'Bitmovin Player' },
  { hostPattern: 'streamable.com', mode: 'verified_unsandboxed', note: 'Streamable official embed' },
  { hostPattern: 'twitch.tv', mode: 'verified_unsandboxed', note: 'Twitch player' },
  { hostPattern: 'player.twitch.tv', mode: 'verified_unsandboxed', note: 'Twitch embed' },
  { hostPattern: 'loom.com', mode: 'verified_unsandboxed', note: 'Loom embed player' },
  { hostPattern: 'drive.google.com', mode: 'verified_unsandboxed', note: 'Google Drive preview' },
  { hostPattern: 'ok.ru', mode: 'verified_unsandboxed', note: 'OK.ru official video embed' },
  { hostPattern: 'vk.com', mode: 'verified_unsandboxed', note: 'VK Video official embed' },
  { hostPattern: 'vkvideo.ru', mode: 'verified_unsandboxed', note: 'VK Video official embed' },
  { hostPattern: 'wistia.net', mode: 'verified_unsandboxed', note: 'Wistia official player' },
  { hostPattern: 'vidyard.com', mode: 'verified_unsandboxed', note: 'Vidyard official player' },
];

export function parseIframeProfilesJson(jsonStr?: string): IframeProviderProfile[] {
  if (!jsonStr || !jsonStr.trim()) return [];
  try {
    const parsed = JSON.parse(jsonStr);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (p): p is IframeProviderProfile =>
          Boolean(p) &&
          typeof p.hostPattern === 'string' &&
          p.hostPattern.trim().length > 0 &&
          ['strict_sandbox', 'relaxed_sandbox', 'verified_unsandboxed', 'official_external', 'external_only'].includes(
            String(p.mode)
          )
      )
      .map((p) => ({
        hostPattern: p.hostPattern.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0],
        mode: p.mode,
        sandboxAttributes: typeof p.sandboxAttributes === 'string' ? p.sandboxAttributes.trim() : undefined,
        note: typeof p.note === 'string' ? p.note.trim() : undefined,
        updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : undefined,
      }));
  } catch {
    return [];
  }
}

export function serializeIframeProfilesJson(profiles: IframeProviderProfile[]): string {
  return JSON.stringify(
    profiles.map((p) => ({
      hostPattern: p.hostPattern.trim().toLowerCase(),
      mode: p.mode,
      ...(p.sandboxAttributes ? { sandboxAttributes: p.sandboxAttributes } : {}),
      ...(p.note ? { note: p.note } : {}),
      updatedAt: p.updatedAt || new Date().toISOString(),
    }))
  );
}

export function isTrustedFirstPartyEmbed(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase().trim();
    const firstPartySuffixes = [
      'youtube.com',
      'youtube-nocookie.com',
      'youtu.be',
      'player.vimeo.com',
      'vimeo.com',
      'dailymotion.com',
      'dai.ly',
      'archive.org',
      'cloudflarestream.com',
      'videodelivery.net',
      'mediadelivery.net',
      'bunnycdn.com',
      'jwplayer.com',
      'jwpcdn.com',
      'mux.com',
      'bitmovin.com',
      'streamable.com',
      'twitch.tv',
      'player.twitch.tv',
      'loom.com',
      'drive.google.com',
      'ok.ru',
      'vk.com',
      'vkvideo.ru',
    ];
    return firstPartySuffixes.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}

export function resolveIframeCompatibilityProfile(
  urlStr: string,
  customProfiles?: IframeProviderProfile[] | string,
  sourceModeOverride?: IframeCompatibilityMode,
  options: { hasExplicitSandboxNote?: boolean } = {}
): {
  mode: Exclude<IframeCompatibilityMode, 'auto'>;
  sandboxAttributes?: string;
  matchedHost?: string;
  reason: string;
  isTrusted: boolean;
  requiresAdminApproval?: boolean;
  profileSource?: 'source_override' | 'admin_host_profile' | 'official_default' | 'auto_safe_sandbox';
} {
  let host = '';
  let protocol = '';
  try {
    const parsed = new URL(urlStr);
    host = parsed.hostname.toLowerCase().trim();
    protocol = parsed.protocol;
  } catch {
    return {
      mode: 'external_only',
      reason: 'Invalid embed URL',
      isTrusted: false,
      profileSource: 'auto_safe_sandbox',
    };
  }

  if (isDisallowedLocalHost(host)) {
    return {
      mode: 'external_only',
      matchedHost: host,
      reason: 'Local or private network URL is blocked',
      isTrusted: false,
      profileSource: 'auto_safe_sandbox',
    };
  }

  const parsedCustom =
    typeof customProfiles === 'string'
      ? parseIframeProfilesJson(customProfiles)
      : Array.isArray(customProfiles)
        ? customProfiles
        : [];

  const matchHost = (profile: IframeProviderProfile) => {
    const pat = profile.hostPattern.toLowerCase().trim().replace(/^\*\./, '');
    return Boolean(pat) && (host === pat || host.endsWith(`.${pat}`));
  };

  const customMatch = parsedCustom.find(matchHost);
  const defaultMatch = DEFAULT_IFRAME_PROFILES.find(matchHost);

  // Explicit per-source override (strictly honors Admin choice for this individual source)
  if (sourceModeOverride && sourceModeOverride !== 'auto') {
    if (sourceModeOverride === 'official_external') {
      return {
        mode: 'official_external',
        matchedHost: host,
        reason: 'Configured for Official External Player playback',
        isTrusted: isTrustedFirstPartyEmbed(urlStr) || Boolean(customMatch),
        profileSource: 'source_override',
      };
    }
    if (sourceModeOverride === 'external_only') {
      return {
        mode: 'external_only',
        matchedHost: host,
        reason: 'Source configured as external-only playback',
        isTrusted: false,
        profileSource: 'source_override',
      };
    }
    if (sourceModeOverride === 'verified_unsandboxed') {
      if (protocol !== 'https:') {
        return {
          mode: 'strict_sandbox',
          sandboxAttributes: STRICT_SANDBOX_ATTRS,
          matchedHost: host,
          reason: 'HTTPS required for unsandboxed playback — falling back to strict sandbox',
          isTrusted: false,
          requiresAdminApproval: true,
          profileSource: 'source_override',
        };
      }
      return {
        mode: 'verified_unsandboxed',
        matchedHost: host,
        reason: options.hasExplicitSandboxNote
          ? 'Admin-configured unsandboxed mode for this source'
          : 'Verified unsandboxed mode enabled for this source',
        isTrusted: true,
        profileSource: 'source_override',
      };
    }
    if (sourceModeOverride === 'relaxed_sandbox') {
      return {
        mode: 'relaxed_sandbox',
        sandboxAttributes: RELAXED_SANDBOX_ATTRS,
        matchedHost: host,
        reason: 'Relaxed sandbox profile for source (no popups/redirects)',
        isTrusted: isTrustedFirstPartyEmbed(urlStr),
        profileSource: 'source_override',
      };
    }
    return {
      mode: 'strict_sandbox',
      sandboxAttributes: STRICT_SANDBOX_ATTRS,
      matchedHost: host,
      reason: 'Strict sandbox profile for source',
      isTrusted: isTrustedFirstPartyEmbed(urlStr),
      profileSource: 'source_override',
    };
  }

  // Admin-approved host compatibility profile (stored in settings.iframeProfilesJson)
  if (customMatch) {
    if (customMatch.mode === 'official_external') {
      return {
        mode: 'official_external',
        matchedHost: customMatch.hostPattern,
        reason: customMatch.note || `Official external player configured for ${customMatch.hostPattern}`,
        isTrusted: true,
        profileSource: 'admin_host_profile',
      };
    }
    if (customMatch.mode === 'external_only') {
      return {
        mode: 'external_only',
        matchedHost: customMatch.hostPattern,
        reason: customMatch.note || `Host ${customMatch.hostPattern} configured as external-only`,
        isTrusted: false,
        profileSource: 'admin_host_profile',
      };
    }
    if (customMatch.mode === 'verified_unsandboxed' && protocol === 'https:') {
      return {
        mode: 'verified_unsandboxed',
        matchedHost: customMatch.hostPattern,
        reason: customMatch.note || `Admin-approved compatible domain (${customMatch.hostPattern})`,
        isTrusted: true,
        profileSource: 'admin_host_profile',
      };
    }
    if (customMatch.mode === 'relaxed_sandbox') {
      return {
        mode: 'relaxed_sandbox',
        sandboxAttributes: customMatch.sandboxAttributes || RELAXED_SANDBOX_ATTRS,
        matchedHost: customMatch.hostPattern,
        reason: customMatch.note || `Relaxed sandbox (${customMatch.hostPattern})`,
        isTrusted: false,
        profileSource: 'admin_host_profile',
      };
    }
    return {
      mode: 'strict_sandbox',
      sandboxAttributes: customMatch.sandboxAttributes || STRICT_SANDBOX_ATTRS,
      matchedHost: customMatch.hostPattern,
      reason: customMatch.note || `Strict sandbox (${customMatch.hostPattern})`,
      isTrusted: false,
      profileSource: 'admin_host_profile',
    };
  }

  // Official first-party player profiles
  if (defaultMatch && defaultMatch.mode === 'verified_unsandboxed' && protocol === 'https:') {
    return {
      mode: 'verified_unsandboxed',
      matchedHost: defaultMatch.hostPattern,
      reason: defaultMatch.note || `Verified official player (${defaultMatch.hostPattern})`,
      isTrusted: true,
      profileSource: 'official_default',
    };
  }

  // Unknown provider in Auto mode: ALWAYS stay protected in safe Strict Sandbox until Admin reviews
  return {
    mode: 'strict_sandbox',
    sandboxAttributes: STRICT_SANDBOX_ATTRS,
    matchedHost: host,
    reason:
      'Safe Strict Sandbox active for unreviewed provider (blocks popups/redirects). Admin review required before approving unsandboxed mode.',
    isTrusted: false,
    requiresAdminApproval: true,
    profileSource: 'auto_safe_sandbox',
  };
}

export function isLikelyWebEmbedUrl(urlStr: string): boolean {
  const low = String(urlStr || '').trim().toLowerCase();
  if (!low) return false;
  const cleanPath = low.split('?')[0].split('#')[0];
  if (/\.(mp4|m4v|mov|webm|mkv|ogg|ogv|flv|m3u8|m3u|mpd|ts|aac|mp3)$/i.test(cleanPath)) {
    return false;
  }
  return (
    low.includes('/embed') ||
    low.includes('embed?') ||
    /\/(?:e|v|f|play|player|watch|stream|video|frame)\/[a-z0-9_-]{3,}/i.test(cleanPath) ||
    /[?&](?:id|v|vid|embed|file|stream)=/i.test(low) ||
    low.includes('youtube.com/') ||
    low.includes('youtube-nocookie.com/') ||
    low.includes('youtu.be/') ||
    low.includes('vimeo.com/') ||
    low.includes('dailymotion.com/') ||
    low.includes('dai.ly/') ||
    low.includes('archive.org/embed') ||
    low.includes('archive.org/details') ||
    low.includes('ok.ru/video') ||
    low.includes('vk.com/video') ||
    low.includes('vkvideo.ru/') ||
    low.includes('drive.google.com/file') ||
    low.includes('player.') ||
    low.includes('vidsrc') ||
    low.includes('2embed') ||
    low.includes('vidlink') ||
    low.includes('vidfast') ||
    low.includes('vidplay') ||
    low.includes('megacloud') ||
    low.includes('dood') ||
    low.includes('streamtape') ||
    low.includes('streamwish') ||
    low.includes('mixdrop') ||
    low.includes('filemoon') ||
    low.includes('iframe') ||
    cleanPath.endsWith('.html') ||
    cleanPath.endsWith('.php') ||
    cleanPath.endsWith('.aspx') ||
    cleanPath.endsWith('.jsp')
  );
}

/**
 * Safely decodes HTML entity &amp; inside extracted iframe URLs without corrupting valid query parameters.
 */
function decodeHtmlEntitiesInUrl(rawUrl: string): string {
  return rawUrl
    .replace(/&amp;/gi, '&')
    .replace(/&#038;/g, '&')
    .replace(/&#x26;/gi, '&')
    .trim();
}

export interface ExtractedSourceDetails {
  extractedUrl: string;
  hadIframeTag: boolean;
  strippedCompanionMarkup: boolean;
}

/**
 * Extracts a clean URL from a direct URL or pasted <iframe> snippet (discarding any surrounding HTML/scripts cleanly)
 * without ever executing untrusted HTML or JavaScript.
 */
export function extractSourceDetails(rawInput: string): ExtractedSourceDetails {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return { extractedUrl: '', hadIframeTag: false, strippedCompanionMarkup: false };
  }

  if (/^\s*(javascript|data|vbscript):/i.test(trimmed)) {
    throw new Error('Unsupported or unsafe URL scheme');
  }

  const iframeOpenMatch = trimmed.match(/<iframe\b[^>]*>/i);
  if (iframeOpenMatch) {
    const iframeOpenTag = iframeOpenMatch[0];
    if (/\bon[a-z]+\s*=/i.test(iframeOpenTag)) {
      throw new Error('Inline event handlers inside iframe attributes are not allowed');
    }
    const quotedMatch = iframeOpenTag.match(/\bsrc\s*=\s*(["'])([\s\S]*?)\1/i);
    const unquotedMatch = !quotedMatch
      ? iframeOpenTag.match(/\bsrc\s*=\s*([^\s"'<>`]+)/i)
      : null;
    const rawSrc = quotedMatch?.[2] || unquotedMatch?.[1] || '';
    const cleaned = decodeHtmlEntitiesInUrl(rawSrc);
    if (!cleaned) {
      throw new Error('Could not find a valid src URL inside the iframe snippet');
    }
    if (/^\s*(javascript|data|vbscript):/i.test(cleaned)) {
      throw new Error('Unsafe iframe src scheme is not allowed');
    }
    const finalUrl = cleaned.startsWith('//') ? `https:${cleaned}` : cleaned;
    const strippedCompanionMarkup =
      trimmed.replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/i, '').trim().length > 0 ||
      /<script/i.test(trimmed);

    return {
      extractedUrl: finalUrl,
      hadIframeTag: true,
      strippedCompanionMarkup,
    };
  }

  if (/<[a-z][\s\S]*>/i.test(trimmed)) {
    throw new Error('Raw HTML tags are not permitted — paste a valid https URL or iframe embed');
  }

  const normalizedProtocol = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  return {
    extractedUrl: decodeHtmlEntitiesInUrl(normalizedProtocol),
    hadIframeTag: false,
    strippedCompanionMarkup: false,
  };
}

export function extractRawSourceUrl(rawInput: string): string {
  return extractSourceDetails(rawInput).extractedUrl;
}

export function normalizeYouTubeEmbedUrl(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (host === 'youtu.be') {
    const id = url.pathname.replace(/^\//, '').split('/')[0];
    if (id && /^[a-zA-Z0-9_-]{6,20}$/.test(id)) {
      return `https://www.youtube.com/embed/${id}?rel=0&modestbranding=1&playsinline=1`;
    }
  }
  if (host.endsWith('youtube.com') || host.endsWith('youtube-nocookie.com')) {
    const vParam = url.searchParams.get('v');
    const pathMatch = url.pathname.match(/^\/(?:embed|shorts|live)\/([a-zA-Z0-9_-]{6,20})/);
    const vid = vParam || pathMatch?.[1];
    if (vid && /^[a-zA-Z0-9_-]{6,20}$/.test(vid)) {
      const embedHost = host.includes('nocookie') ? 'www.youtube-nocookie.com' : 'www.youtube.com';
      return `https://${embedHost}/embed/${vid}?rel=0&modestbranding=1&playsinline=1`;
    }
    if (url.pathname.includes('/embed/live_stream') && url.searchParams.get('channel')) {
      const ch = url.searchParams.get('channel')!;
      return `https://www.youtube.com/embed/live_stream?channel=${encodeURIComponent(ch)}&rel=0&playsinline=1`;
    }
    const channelMatch = url.pathname.match(/^\/channel\/(UC[a-zA-Z0-9_-]{10,40})(?:\/live)?/);
    if (channelMatch?.[1]) {
      return `https://www.youtube.com/embed/live_stream?channel=${channelMatch[1]}&rel=0&playsinline=1`;
    }
  }
  return null;
}

export function extractYouTubeVideoId(rawInput: string): string | null {
  const s = String(rawInput || '').trim();
  if (!s) return null;
  if (/^[a-zA-Z0-9_-]{11}$/.test(s)) return s;
  try {
    const extracted = extractRawSourceUrl(s);
    const u = new URL(extracted);
    const embed = normalizeYouTubeEmbedUrl(u);
    if (!embed) return null;
    const m = embed.match(/\/embed\/([a-zA-Z0-9_-]{6,20})/);
    return m?.[1] || null;
  } catch {
    return null;
  }
}

export function normalizeEmbedProviderUrl(url: URL): string {
  const yt = normalizeYouTubeEmbedUrl(url);
  if (yt) return yt;

  const host = url.hostname.toLowerCase();
  if (host === 'vimeo.com' || host === 'www.vimeo.com') {
    const match = url.pathname.match(/\/(\d+)/);
    if (match?.[1]) {
      return `https://player.vimeo.com/video/${match[1]}`;
    }
  }
  if ((host === 'ok.ru' || host === 'www.ok.ru') && url.pathname.startsWith('/video/')) {
    const id = url.pathname.replace('/video/', '').split('/')[0];
    if (id) return `https://ok.ru/videoembed/${encodeURIComponent(id)}`;
  }
  if (host === 'dai.ly') {
    const id = url.pathname.replace(/^\//, '').split('/')[0];
    if (id) return `https://www.dailymotion.com/embed/video/${encodeURIComponent(id)}`;
  }
  if (host.endsWith('dailymotion.com') && url.pathname.startsWith('/video/')) {
    const id = url.pathname.replace('/video/', '').split('/')[0];
    if (id) return `https://www.dailymotion.com/embed/video/${encodeURIComponent(id)}`;
  }
  if (host.endsWith('archive.org') && url.pathname.startsWith('/details/')) {
    const id = url.pathname.replace('/details/', '').split('/')[0];
    if (id) return `https://archive.org/embed/${encodeURIComponent(id)}`;
  }
  if (host === 'drive.google.com') {
    const fileMatch = url.pathname.match(/\/file\/d\/([^/]+)/);
    if (fileMatch?.[1]) {
      return `https://drive.google.com/file/d/${fileMatch[1]}/preview`;
    }
  }
  return url.toString();
}

export function detectDirectStreamType(urlStr: string): StreamType {
  const lower = urlStr.toLowerCase().split('?')[0].split('#')[0];
  if (lower.endsWith('.m3u8')) return 'hls';
  if (lower.endsWith('.mpd')) return 'dash';
  if (isLikelyWebEmbedUrl(urlStr)) return 'embed';
  return 'html5';
}

export function detectSourceKindFromInput(rawInput: string): {
  extractedUrl: string;
  hadIframeTag: boolean;
  strippedCompanionMarkup: boolean;
  suggestedAdminType: AdminSourceType;
  detectedStreamType: StreamType;
} | null {
  try {
    const details = extractSourceDetails(rawInput);
    if (!details.extractedUrl) return null;
    const parsed = new URL(details.extractedUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const ytMatch = normalizeYouTubeEmbedUrl(parsed);
    if (ytMatch) {
      return {
        ...details,
        suggestedAdminType: 'embed',
        detectedStreamType: 'youtube',
      };
    }
    if (details.hadIframeTag || isLikelyWebEmbedUrl(parsed.toString())) {
      return {
        ...details,
        suggestedAdminType: 'embed',
        detectedStreamType: 'embed',
      };
    }
    const stream = detectDirectStreamType(parsed.toString());
    return {
      ...details,
      suggestedAdminType: stream === 'embed' ? 'embed' : 'direct',
      detectedStreamType: stream,
    };
  } catch {
    return null;
  }
}

export type DetectedMediaKind = 'hls' | 'dash' | 'mp4' | 'webm' | 'embed' | 'external';

export function detectSourceMediaKind(src: VideoSource): DetectedMediaKind {
  const effectiveUrl = (src.playbackUrl || src.embedUrl || src.sourceUrl || '').trim();
  const lowUrl = effectiveUrl.toLowerCase();

  if (src.sourceType === 'external' || src.streamType === 'external') {
    if (src.embedUrl && src.allowEmbed) return 'embed';
    if (isLikelyWebEmbedUrl(effectiveUrl) && src.verificationStatus !== 'external_only') return 'embed';
    return 'external';
  }
  if (
    src.sourceType === 'embed' ||
    src.streamType === 'embed' ||
    src.streamType === 'youtube' ||
    isLikelyWebEmbedUrl(effectiveUrl)
  ) {
    return 'embed';
  }
  if (src.streamType === 'hls' || /\.m3u8(\?|#|$)/i.test(lowUrl) || lowUrl.includes('m3u8')) {
    return 'hls';
  }
  if (src.streamType === 'dash' || /\.mpd(\?|#|$)/i.test(lowUrl) || lowUrl.includes('.mpd')) {
    return 'dash';
  }
  if (/\.webm(\?|#|$)/i.test(lowUrl)) {
    return 'webm';
  }
  return 'mp4';
}

export function isSourcePlayableInApp(
  src: VideoSource,
  customProfiles?: IframeProviderProfile[] | string
): boolean {
  if (src.isActive === false || src.verificationStatus === 'broken') return false;
  const url = (src.embedUrl || src.playbackUrl || src.sourceUrl || '').trim();
  if (!url) return false;
  const kind = detectSourceMediaKind(src);
  if (kind === 'external') return false;
  if (src.verificationStatus === 'external_only' && src.sourceType === 'external') return false;
  if (kind === 'embed') {
    const profile = resolveIframeCompatibilityProfile(url, customProfiles, src.iframeMode, {
      hasExplicitSandboxNote: Boolean(src.sandboxNote),
    });
    if (profile.mode === 'external_only') return false;
  }
  return true;
}

export function redactUrlSecretsForDiagnostics(rawUrl: string): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(s);
    const sensitiveKeys = new Set([
      'token', 'auth', 'key', 'apikey', 'api_key', 'sig', 'signature',
      'secret', 'password', 'pwd', 'pass', 'expires', 'exp', 'hash', 'hdnea',
    ]);
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (sensitiveKeys.has(key.toLowerCase())) {
        parsed.searchParams.set(key, '***');
      }
    }
    return parsed.toString();
  } catch {
    return s;
  }
}

export function normalizeTrailerInput(rawInput: string): Omit<TrailerItem, 'id'> {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) throw new Error('Trailer URL is required');

  // Support bare 11-char YouTube video key
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return {
      sourceUrl: `https://www.youtube.com/watch?v=${trimmed}`,
      embedUrl: `https://www.youtube.com/embed/${trimmed}?rel=0&modestbranding=1&playsinline=1`,
      playbackUrl: '',
      site: 'youtube',
      key: trimmed,
      isActive: true,
    };
  }

  const extracted = extractRawSourceUrl(trimmed);
  const parsed = new URL(extracted);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS trailer URLs are permitted');
  }
  if (isDisallowedLocalHost(parsed.hostname)) {
    throw new Error('Local or private URLs are not allowed');
  }

  const ytEmbed = normalizeYouTubeEmbedUrl(parsed);
  if (ytEmbed) {
    const m = ytEmbed.match(/\/embed\/([a-zA-Z0-9_-]{6,20})/);
    return {
      sourceUrl: extracted,
      embedUrl: ytEmbed,
      playbackUrl: '',
      site: 'youtube',
      key: m?.[1] || '',
      isActive: true,
    };
  }

  const lowerPath = parsed.pathname.toLowerCase();
  if (lowerPath.endsWith('.m3u8')) {
    return { sourceUrl: parsed.toString(), playbackUrl: parsed.toString(), site: 'hls', isActive: true };
  }
  if (lowerPath.endsWith('.webm')) {
    return { sourceUrl: parsed.toString(), playbackUrl: parsed.toString(), site: 'webm', isActive: true };
  }
  if (lowerPath.endsWith('.mp4') || lowerPath.endsWith('.m4v') || lowerPath.endsWith('.mov')) {
    return { sourceUrl: parsed.toString(), playbackUrl: parsed.toString(), site: 'mp4', isActive: true };
  }

  const normalizedEmbed = normalizeEmbedProviderUrl(parsed);
  return {
    sourceUrl: extracted,
    embedUrl: normalizedEmbed,
    site: parsed.hostname.toLowerCase().includes('vimeo.com') ? 'vimeo' : 'embed',
    isActive: true,
  };
}

export function sanitizeAdminSourceInput(
  rawInput: string,
  sourceType: AdminSourceType
): {
  sourceUrl: string;
  streamType: StreamType;
  playbackUrl: string;
  embedUrl: string;
  externalUrl: string;
  allowEmbed: boolean;
  isTrustedHost: boolean;
} {
  const details = extractSourceDetails(rawInput);
  const extracted = details.extractedUrl;
  if (!extracted) {
    throw new Error('Source URL is required');
  }

  let parsed: URL;
  try {
    parsed = new URL(extracted);
  } catch {
    throw new Error('Invalid URL format (must start with https:// or http://)');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS URLs are permitted');
  }

  if (isDisallowedLocalHost(parsed.hostname)) {
    throw new Error('Local or private network URLs are not allowed');
  }

  const trustedHost = isTrustedEmbedHost(parsed.hostname);
  const ytMatch = normalizeYouTubeEmbedUrl(parsed);

  if (sourceType === 'direct') {
    const detected = detectDirectStreamType(parsed.toString());
    if (details.hadIframeTag || detected === 'embed' || ytMatch) {
      const normalizedEmbed = normalizeEmbedProviderUrl(parsed);
      return {
        sourceUrl: normalizedEmbed,
        streamType: ytMatch ? 'youtube' : 'embed',
        playbackUrl: ytMatch || '',
        embedUrl: normalizedEmbed,
        externalUrl: parsed.toString(),
        allowEmbed: true,
        isTrustedHost: trustedHost,
      };
    }
    return {
      sourceUrl: parsed.toString(),
      streamType: detected,
      playbackUrl: parsed.toString(),
      embedUrl: '',
      externalUrl: parsed.toString(),
      allowEmbed: true,
      isTrustedHost: trustedHost,
    };
  }

  if (sourceType === 'embed') {
    if (parsed.protocol !== 'https:') {
      throw new Error('Embed players must use secure HTTPS URLs');
    }
    const normalizedEmbed = normalizeEmbedProviderUrl(parsed);
    return {
      sourceUrl: normalizedEmbed,
      streamType: ytMatch ? 'youtube' : 'embed',
      playbackUrl: ytMatch || '',
      embedUrl: normalizedEmbed,
      externalUrl: parsed.toString(),
      allowEmbed: true,
      isTrustedHost: trustedHost,
    };
  }

  // External Watch URL — preserve canonical external URL and pre-fill embedUrl if compatible
  const embedCandidate =
    details.hadIframeTag || trustedHost || isLikelyWebEmbedUrl(parsed.toString())
      ? normalizeEmbedProviderUrl(parsed)
      : '';
  return {
    sourceUrl: parsed.toString(),
    streamType: 'external',
    playbackUrl: ytMatch || '',
    embedUrl: embedCandidate,
    externalUrl: parsed.toString(),
    allowEmbed: Boolean(embedCandidate),
    isTrustedHost: trustedHost,
  };
}

export function sanitizeLiveChannelInput(
  rawUrl: string,
  streamType: LiveStreamType,
  youtubeChannelId?: string
): {
  streamUrl: string;
  embedUrl: string;
  youtubeChannelId: string;
} {
  const cleanChannelId = String(youtubeChannelId || '').trim();
  const raw = String(rawUrl || '').trim();

  if (streamType === 'youtube' && !raw && cleanChannelId) {
    const embed = cleanChannelId.startsWith('UC')
      ? `https://www.youtube.com/embed/live_stream?channel=${encodeURIComponent(cleanChannelId)}&rel=0&playsinline=1`
      : `https://www.youtube.com/embed/${encodeURIComponent(cleanChannelId)}?rel=0&playsinline=1`;
    return { streamUrl: embed, embedUrl: embed, youtubeChannelId: cleanChannelId };
  }

  const extracted = extractRawSourceUrl(raw);
  if (!extracted) {
    throw new Error('Stream URL is required');
  }

  let parsed: URL;
  try {
    parsed = new URL(extracted);
  } catch {
    throw new Error('Invalid stream URL');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP/HTTPS stream URLs are allowed');
  }
  if (isDisallowedLocalHost(parsed.hostname)) {
    throw new Error('Local or private URLs are not allowed');
  }

  if (streamType === 'embed' || streamType === 'youtube') {
    if (parsed.protocol !== 'https:') {
      throw new Error('Embed and YouTube Live URLs must use HTTPS');
    }
    const normalized = normalizeEmbedProviderUrl(parsed);
    return {
      streamUrl: normalized,
      embedUrl: normalized,
      youtubeChannelId: cleanChannelId,
    };
  }

  return {
    streamUrl: parsed.toString(),
    embedUrl: '',
    youtubeChannelId: cleanChannelId,
  };
}

const HOST_SANDBOX_STORAGE_KEY = 'cinemax_host_iframe_modes_v1';

export function getRememberedHostSandboxMode(
  hostOrUrl: string
): Exclude<IframeCompatibilityMode, 'auto'> | null {
  if (typeof window === 'undefined' || !hostOrUrl) return null;
  try {
    const cleanHost = hostOrUrl.includes('://')
      ? new URL(hostOrUrl).hostname.toLowerCase()
      : hostOrUrl.toLowerCase().trim();
    if (!cleanHost) return null;
    const raw = window.localStorage.getItem(HOST_SANDBOX_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, Exclude<IframeCompatibilityMode, 'auto'>>;
    return map[cleanHost] || null;
  } catch {
    return null;
  }
}

export function rememberHostSandboxMode(
  hostOrUrl: string,
  mode: Exclude<IframeCompatibilityMode, 'auto'>
): void {
  if (typeof window === 'undefined' || !hostOrUrl) return;
  try {
    const cleanHost = hostOrUrl.includes('://')
      ? new URL(hostOrUrl).hostname.toLowerCase()
      : hostOrUrl.toLowerCase().trim();
    if (!cleanHost) return;
    const raw = window.localStorage.getItem(HOST_SANDBOX_STORAGE_KEY);
    const map: Record<string, Exclude<IframeCompatibilityMode, 'auto'>> = raw ? JSON.parse(raw) : {};
    map[cleanHost] = mode;
    window.localStorage.setItem(HOST_SANDBOX_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

export interface MultiSourceExtractionItem {
  url: string;
  normalizedUrl: string;
  label: string;
  suggestedAdminType: AdminSourceType;
  detectedStreamType: StreamType;
  originKind: 'iframe' | 'video_tag' | 'url';
}

export function extractMultipleSourcesFromInput(rawInput: string): MultiSourceExtractionItem[] {
  const raw = String(rawInput || '').trim();
  if (!raw) return [];

  // Strip scripts/ads cleanly before scanning
  const stripped = raw
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');

  const candidates: Array<{ url: string; label: string; originKind: 'iframe' | 'video_tag' | 'url' }> = [];

  // 1. Extract <iframe ... src="...">
  const iframeRegex = /<iframe\b[^>]*>/gi;
  let im: RegExpExecArray | null;
  while ((im = iframeRegex.exec(stripped)) !== null) {
    const tag = im[0];
    if (/\bon[a-z]+\s*=/i.test(tag)) continue;
    const srcMatch =
      tag.match(/\bsrc\s*=\s*(["'])([\s\S]*?)\1/i) ||
      tag.match(/\bsrc\s*=\s*([^\s"'<>`]+)/i);
    const titleMatch = tag.match(/\btitle\s*=\s*(["'])([\s\S]*?)\1/i);
    const rawUrl = decodeHtmlEntitiesInUrl(srcMatch?.[2] || srcMatch?.[1] || '');
    if (rawUrl) {
      candidates.push({
        url: rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl,
        label: (titleMatch?.[2] || '').trim(),
        originKind: 'iframe',
      });
    }
  }

  // 2. Extract <video src="..."> / <source src="...">
  const mediaTagRegex = /<(?:video|source)\b[^>]*>/gi;
  let mm: RegExpExecArray | null;
  while ((mm = mediaTagRegex.exec(stripped)) !== null) {
    const tag = mm[0];
    const srcMatch =
      tag.match(/\bsrc\s*=\s*(["'])([\s\S]*?)\1/i) ||
      tag.match(/\bsrc\s*=\s*([^\s"'<>`]+)/i);
    const rawUrl = decodeHtmlEntitiesInUrl(srcMatch?.[2] || srcMatch?.[1] || '');
    if (rawUrl) {
      candidates.push({
        url: rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl,
        label: '',
        originKind: 'video_tag',
      });
    }
  }

  // 3. Extract any plain http(s):// URLs from text lines
  const plainWithoutTags = stripped.replace(/<[^>]+>/g, '\n');
  const urlRegex = /https?:\/\/[^\s"'<>`\])]+/gi;
  for (const line of plainWithoutTags.split(/\r?\n/)) {
    const cleanLine = line.trim();
    if (!cleanLine || cleanLine.startsWith('#')) continue;
    const matches = cleanLine.match(urlRegex) || [];
    for (const mUrl of matches) {
      const cleaned = decodeHtmlEntitiesInUrl(mUrl.replace(/[.,;]+$/, ''));
      const prefix = cleanLine.slice(0, cleanLine.indexOf(mUrl)).replace(/[:|\-–—]+$/g, '').trim();
      candidates.push({
        url: cleaned,
        label: prefix && prefix.length <= 60 ? prefix : '',
        originKind: 'url',
      });
    }
  }

  // Fallback for single raw URL
  if (candidates.length === 0) {
    try {
      const single = extractRawSourceUrl(raw);
      if (single) {
        candidates.push({ url: single, label: '', originKind: 'url' });
      }
    } catch {
      // ignore
    }
  }

  const out: MultiSourceExtractionItem[] = [];
  const seen = new Set<string>();
  let idx = 1;
  for (const cand of candidates) {
    try {
      const parsed = new URL(cand.url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      if (isDisallowedLocalHost(parsed.hostname)) continue;
      const yt = normalizeYouTubeEmbedUrl(parsed);
      const normalized =
        cand.originKind === 'iframe' || yt || isLikelyWebEmbedUrl(parsed.toString())
          ? normalizeEmbedProviderUrl(parsed)
          : parsed.toString();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      const detectedStreamType: StreamType = yt
        ? 'youtube'
        : cand.originKind === 'iframe'
          ? 'embed'
          : detectDirectStreamType(normalized);
      const suggestedAdminType: AdminSourceType =
        detectedStreamType === 'embed' || detectedStreamType === 'youtube' ? 'embed' : 'direct';
      out.push({
        url: parsed.toString(),
        normalizedUrl: normalized,
        label: cand.label || `Server ${idx}`,
        suggestedAdminType,
        detectedStreamType,
        originKind: cand.originKind,
      });
      idx += 1;
      if (out.length >= 60) break;
    } catch {
      continue;
    }
  }

  return out;
}

