import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import * as dashjs from 'dashjs';
import {
  AlertCircle,
  ExternalLink,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  Server,
  ShieldAlert,
  ShieldCheck,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { t } from '../lib/i18n';
import {
  detectSourceMediaKind,
  normalizeEmbedProviderUrl,
  resolveIframeCompatibilityProfile,
  type DetectedMediaKind,
} from '../lib/sourceSanitizer';
import type { IframeCompatibilityMode, Language, VideoSource } from '../types/streaming';

export type UniversalPlayerStatus =
  | 'connecting'
  | 'loading'
  | 'buffering'
  | 'ready'
  | 'external_unknown'
  | 'error'
  | 'external_only';

export type UniversalPlayerErrorCode =
  | 'INVALID_SOURCE_URL'
  | 'INCORRECT_PLAYER_TYPE'
  | 'SANDBOX_INCOMPATIBILITY'
  | 'EMBEDDING_RESTRICTED'
  | 'NETWORK_ERROR'
  | 'HLS_MANIFEST_ERROR'
  | 'PLAYBACK_TIMEOUT'
  | 'DECODE_ERROR'
  | 'UNSUPPORTED_FORMAT';

export interface UniversalPlayerDiagnostics {
  status: UniversalPlayerStatus;
  errorCode?: UniversalPlayerErrorCode;
  message: string;
  activeKind: DetectedMediaKind;
  iframeMode: Exclude<IframeCompatibilityMode, 'auto'>;
  playerInputUrl: string;
  actualDomSrc: string;
  isCrossOriginOpaque: boolean;
  providerHost?: string;
  sandboxActive: boolean;
  sandboxAttributesApplied?: string;
  iframeLoadStatus: 'pending' | 'loaded' | 'restricted' | 'not_applicable';
  videoPlaybackStatus:
    | 'connecting'
    | 'playing'
    | 'paused'
    | 'unverified_cross_origin'
    | 'error'
    | 'external_redirect';
  sandboxReviewRequired?: boolean;
}

interface UniversalPlayerProps {
  contentId: string;
  contentType?: 'movie' | 'series' | 'anime' | 'live' | 'trailer';
  title: string;
  lang?: Language;
  source?: VideoSource | null;
  customProfilesJson?: string;
  resumeSeconds?: number;
  retryTrigger?: number;
  isAdminTestMode?: boolean;
  autoSwitchNotice?: string | null;
  onDismissNotice?: () => void;
  nextEpisodeLabel?: string;
  autoplayNext?: boolean;
  nextCountdown?: number;
  showNextPrompt?: boolean;
  onNextEpisode?: () => void;
  onToggleAutoplayNext?: (next: boolean) => void;
  onDismissNextPrompt?: () => void;
  onProgress?: (currentTime: number, duration: number, eventKind?: 'tick' | 'pause' | 'ended') => void;
  onPlayStateChange?: (isPlaying: boolean) => void;
  onPlaybackStateChange?: (diag: UniversalPlayerDiagnostics) => void;
  onFatalFailure?: (code: UniversalPlayerErrorCode, message: string) => void;
  onServerSwitchFallback?: () => void;
  allServersForRetry?: VideoSource[];
  onSelectServer?: (server: VideoSource) => void;
  onSaveDomainCompatible?: (hostPattern: string, mode: Exclude<IframeCompatibilityMode, 'auto'>) => void;
  className?: string;
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const mm = String(m).padStart(h > 0 ? 2 : 1, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

function getBrowserWebmSupport(): boolean {
  if (typeof document === 'undefined') return true;
  const probe = document.createElement('video');
  return Boolean(
    probe.canPlayType('video/webm; codecs="vp8, vorbis"') ||
      probe.canPlayType('video/webm; codecs="vp9"') ||
      probe.canPlayType('video/webm')
  );
}

function describeMediaError(
  code: number | undefined,
  lang: Language,
  isLive = false
): { errCode: UniversalPlayerErrorCode; text: string } {
  if (code === 2) {
    return {
      errCode: 'NETWORK_ERROR',
      text: lang === 'ar'
        ? 'حدث خطأ في الشبكة أثناء الاتصال بالمصدر.'
        : 'A network error occurred while fetching the stream.',
    };
  }
  if (code === 3) {
    return {
      errCode: 'DECODE_ERROR',
      text: lang === 'ar'
        ? 'تعذر فك ترميز هذا الفيديو في المتصفح.'
        : 'This video stream could not be decoded by your browser.',
    };
  }
  if (code === 4) {
    return {
      errCode: 'UNSUPPORTED_FORMAT',
      text: isLive
        ? lang === 'ar'
          ? 'رابط البث المباشر غير متاح حاليًا أو صيغته غير مدعومة.'
          : 'Live broadcast URL is offline or unsupported.'
        : lang === 'ar'
          ? 'رابط الفيديو غير متاح أو صيغته غير مدعومة مباشرة في المتصفح.'
          : 'The video source is unavailable or uses an unsupported format.',
    };
  }
  return {
    errCode: 'NETWORK_ERROR',
    text: t(lang, 'allServersFailedDesc'),
  };
}

export const UniversalPlayer: React.FC<UniversalPlayerProps> = ({
  contentId,
  contentType = 'movie',
  title,
  lang = 'ar',
  source,
  customProfilesJson,
  resumeSeconds = 0,
  retryTrigger = 0,
  isAdminTestMode = false,
  autoSwitchNotice,
  onDismissNotice,
  nextEpisodeLabel,
  autoplayNext = true,
  nextCountdown = 5,
  showNextPrompt = false,
  onNextEpisode,
  onToggleAutoplayNext,
  onDismissNextPrompt,
  onProgress,
  onPlayStateChange,
  onPlaybackStateChange,
  onFatalFailure,
  onServerSwitchFallback,
  allServersForRetry = [],
  onSelectServer,
  onSaveDomainCompatible,
  className = '',
}) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const dashRef = useRef<dashjs.MediaPlayerClass | null>(null);
  const epochRef = useRef(0);
  const ignoringCleanupErrRef = useRef(false);
  const resumedOnceRef = useRef<string>('');
  const latestProgressRef = useRef(resumeSeconds);
  latestProgressRef.current = resumeSeconds;

  const [localRetry, setLocalRetry] = useState(0);
  const [useEmbedFallback, setUseEmbedFallback] = useState(false);
  const [sessionModeOverride, setSessionModeOverride] =
    useState<Exclude<IframeCompatibilityMode, 'auto'> | null>(null);

  const [status, setStatus] = useState<UniversalPlayerStatus>('connecting');
  const [errorCode, setErrorCode] = useState<UniversalPlayerErrorCode | undefined>(undefined);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [sandboxWarning, setSandboxWarning] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(false);
  const [embedLoading, setEmbedLoading] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [qualityLevels, setQualityLevels] = useState<Array<{ index: number; label: string }>>([]);
  const [activeQuality, setActiveQuality] = useState(-1);
  const [actualDomSrc, setActualDomSrc] = useState('');

  // Reset per-source runtime overrides whenever active server or target changes
  useEffect(() => {
    epochRef.current += 1;
    setUseEmbedFallback(false);
    setSessionModeOverride(null);
    setErrorCode(undefined);
    setErrorMessage(null);
    setSandboxWarning(false);
    setIsPlaying(false);
    setIsBuffering(false);
    setEmbedLoading(false);
    setCurrentTime(0);
    setDuration(0);
    setQualityLevels([]);
    setActiveQuality(-1);
    setActualDomSrc('');
    resumedOnceRef.current = '';
  }, [contentId, source?.id]);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const detectedKind: DetectedMediaKind = useMemo(() => {
    if (!source) return 'external';
    return detectSourceMediaKind(source);
  }, [source]);

  const effectiveKind: DetectedMediaKind = useMemo(() => {
    if (!source) return 'external';
    if (useEmbedFallback && source.allowEmbed && source.embedUrl) return 'embed';
    return detectedKind;
  }, [source, useEmbedFallback, detectedKind]);

  const rawDirectUrl = (source?.playbackUrl || source?.sourceUrl || '').trim();
  const rawEmbedCandidate =
    (source?.embedUrl || source?.playbackUrl || source?.sourceUrl || '').trim();

  const resolvedEmbedSrc = useMemo(() => {
    if (!rawEmbedCandidate) return '';
    try {
      return normalizeEmbedProviderUrl(new URL(rawEmbedCandidate));
    } catch {
      return rawEmbedCandidate;
    }
  }, [rawEmbedCandidate]);

  const iframeProfile = useMemo(() => {
    if (!resolvedEmbedSrc) {
      return {
        mode: 'external_only' as const,
        sandboxAttributes: undefined,
        matchedHost: '',
        reason: 'Invalid embed URL',
        isTrusted: false,
        requiresAdminApproval: false,
      };
    }
    return resolveIframeCompatibilityProfile(
      resolvedEmbedSrc,
      customProfilesJson,
      sessionModeOverride || source?.iframeMode,
      {
        hasExplicitSandboxNote: Boolean(
          sessionModeOverride ||
            (source?.sandboxNote && source.sandboxNote.trim()) ||
            (source?.iframeMode && source.iframeMode !== 'auto')
        ),
      }
    );
  }, [resolvedEmbedSrc, customProfilesJson, sessionModeOverride, source?.iframeMode, source?.sandboxNote]);

  const externalUrl =
    source?.externalUrl ||
    (source?.sourceType === 'external' ? source.sourceUrl : '') ||
    resolvedEmbedSrc ||
    rawDirectUrl;

  const isLiveMode = contentType === 'live';
  const subtitleIsVtt = Boolean(source?.subtitle && /^https?:\/\//i.test(source.subtitle));
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;

  const emitDiagnostics = useCallback(
    (
      nextStatus: UniversalPlayerStatus,
      nextMsg: string,
      domSrcOverride?: string,
      nextErrCode?: UniversalPlayerErrorCode,
      extra?: Partial<UniversalPlayerDiagnostics>
    ) => {
      const isEmbed = effectiveKind === 'embed';
      const domEl = iframeRef.current;
      const domHasSandbox = isEmbed && domEl
        ? domEl.hasAttribute('sandbox')
        : isEmbed && iframeProfile.mode !== 'verified_unsandboxed' && Boolean(iframeProfile.sandboxAttributes);
      const domSandboxVal = isEmbed && domEl
        ? domEl.getAttribute('sandbox') || undefined
        : domHasSandbox
          ? iframeProfile.sandboxAttributes
          : undefined;

      const fallbackIframeLoad: UniversalPlayerDiagnostics['iframeLoadStatus'] = !isEmbed
        ? 'not_applicable'
        : nextStatus === 'external_only' || iframeProfile.mode === 'external_only' || iframeProfile.mode === 'official_external'
          ? 'restricted'
          : nextStatus === 'external_unknown'
            ? 'loaded'
            : 'pending';

      const fallbackPlaybackStatus: UniversalPlayerDiagnostics['videoPlaybackStatus'] =
        nextStatus === 'external_only' || iframeProfile.mode === 'external_only' || iframeProfile.mode === 'official_external'
          ? 'external_redirect'
          : nextStatus === 'error'
            ? 'error'
            : isEmbed
              ? nextStatus === 'external_unknown'
                ? 'unverified_cross_origin'
                : 'connecting'
              : nextStatus === 'ready'
                ? isPlaying
                  ? 'playing'
                  : 'paused'
                : 'connecting';

      onPlaybackStateChange?.({
        status: nextStatus,
        errorCode: nextErrCode,
        message: nextMsg,
        actualDomSrc: domSrcOverride ?? actualDomSrc,
        activeKind: effectiveKind,
        iframeMode: iframeProfile.mode,
        playerInputUrl: isEmbed ? resolvedEmbedSrc : rawDirectUrl,
        isCrossOriginOpaque: isEmbed,
        providerHost: iframeProfile.matchedHost || (() => {
          try {
            return new URL(isEmbed ? resolvedEmbedSrc : rawDirectUrl).hostname.toLowerCase();
          } catch {
            return undefined;
          }
        })(),
        sandboxActive: domHasSandbox,
        sandboxAttributesApplied: domSandboxVal,
        iframeLoadStatus: extra?.iframeLoadStatus || fallbackIframeLoad,
        videoPlaybackStatus: extra?.videoPlaybackStatus || fallbackPlaybackStatus,
        sandboxReviewRequired: extra?.sandboxReviewRequired ?? sandboxWarning,
      });
    },
    [
      onPlaybackStateChange,
      actualDomSrc,
      effectiveKind,
      iframeProfile.mode,
      iframeProfile.sandboxAttributes,
      iframeProfile.matchedHost,
      resolvedEmbedSrc,
      rawDirectUrl,
      isPlaying,
      sandboxWarning,
    ]
  );

  const handleInternalFailure = useCallback(
    (code: UniversalPlayerErrorCode, msg: string) => {
      if (
        source &&
        !useEmbedFallback &&
        effectiveKind !== 'embed' &&
        source.allowEmbed &&
        source.embedUrl &&
        source.embedUrl !== rawDirectUrl
      ) {
        setErrorCode(undefined);
        setErrorMessage(null);
        setIsBuffering(false);
        setEmbedLoading(true);
        setStatus('loading');
        setUseEmbedFallback(true);
        return;
      }

      setStatus('error');
      setErrorCode(code);
      setErrorMessage(msg);
      setIsBuffering(false);
      setEmbedLoading(false);
      setIsPlaying(false);
      onPlayStateChange?.(false);
      emitDiagnostics('error', msg, '', code);
      onFatalFailure?.(code, msg);
    },
    [
      source,
      useEmbedFallback,
      effectiveKind,
      rawDirectUrl,
      onPlayStateChange,
      emitDiagnostics,
      onFatalFailure,
    ]
  );

  // Manage Native Video / HLS / DASH lifecycle cleanly
  useEffect(() => {
    const video = videoRef.current;
    if (!source) return;
    if (effectiveKind === 'embed' || effectiveKind === 'external') {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (dashRef.current) {
        try {
          dashRef.current.reset();
        } catch {
          // ignore
        }
        dashRef.current = null;
      }
      if (effectiveKind === 'external') {
        setStatus('external_only');
        emitDiagnostics('external_only', t(lang, 'embedRestrictedNote'), '');
      }
      return;
    }

    if (!video) return;

    if (!rawDirectUrl) {
      handleInternalFailure(
        'INVALID_SOURCE_URL',
        lang === 'ar' ? 'رابط المصدر غير صالح أو مفقود.' : 'Source URL is missing or invalid.'
      );
      return;
    }

    if (effectiveKind === 'webm' && !getBrowserWebmSupport()) {
      handleInternalFailure(
        'UNSUPPORTED_FORMAT',
        lang === 'ar' ? 'صيغة WebM غير مدعومة في هذا المتصفح.' : 'WebM playback is not supported in this browser.'
      );
      return;
    }

    let cancelled = false;
    const epoch = ++epochRef.current;
    ignoringCleanupErrRef.current = false;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (dashRef.current) {
      try {
        dashRef.current.reset();
      } catch {
        // ignore
      }
      dashRef.current = null;
    }

    setErrorCode(undefined);
    setErrorMessage(null);
    setStatus('connecting');
    setIsBuffering(true);
    emitDiagnostics('connecting', lang === 'ar' ? 'جاري الاتصال بالمصدر...' : 'Connecting to source...', rawDirectUrl);

    const markReady = () => {
      if (cancelled || epoch !== epochRef.current) return;
      const resumeSec = latestProgressRef.current;
      const targetKey = `${contentId}_${source.id}`;
      if (
        !isLiveMode &&
        resumeSec > 3 &&
        resumedOnceRef.current !== targetKey &&
        video.duration &&
        Number.isFinite(video.duration) &&
        resumeSec < video.duration - 10
      ) {
        video.currentTime = resumeSec;
        setCurrentTime(resumeSec);
        resumedOnceRef.current = targetKey;
      }
      const domSrc = video.currentSrc || video.getAttribute('src') || rawDirectUrl;
      setActualDomSrc(domSrc);
      setStatus('ready');
      setIsBuffering(false);
      emitDiagnostics('ready', lang === 'ar' ? 'الفيديو جاهز' : 'Video ready', domSrc);
    };

    const loadTimeout = setTimeout(() => {
      if (!cancelled && epoch === epochRef.current && video.readyState === 0 && !video.error) {
        handleInternalFailure(
          'PLAYBACK_TIMEOUT',
          lang === 'ar'
            ? 'انتهى وقت انتظار تحميل الفيديو من السيرفر.'
            : 'Timed out waiting for stream response.'
        );
      }
    }, 12000);

    if (effectiveKind === 'hls') {
      if (Hls.isSupported()) {
        const hls = new Hls({ enableWorker: true });
        let recNet = false;
        let recMedia = false;

        hls.loadSource(rawDirectUrl);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
          if (cancelled || epoch !== epochRef.current) return;
          clearTimeout(loadTimeout);
          setStatus('loading');
          const levels = data.levels.map((l, idx) => ({
            index: idx,
            label: l.height ? `${l.height}p` : `${Math.round(l.bitrate / 1000)}k`,
          }));
          setQualityLevels(levels);
          markReady();
          if (isLiveMode) {
            video.play().catch(() => {});
          }
        });
        hls.on(Hls.Events.ERROR, (_ev, data) => {
          if (cancelled || epoch !== epochRef.current || !data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !recNet) {
            recNet = true;
            hls.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recMedia) {
            recMedia = true;
            hls.recoverMediaError();
            return;
          }
          clearTimeout(loadTimeout);
          handleInternalFailure(
            'HLS_MANIFEST_ERROR',
            lang === 'ar'
              ? 'تعذر تحميل ملف البث M3U8 (تحقق من CORS أو صلاحية الرابط).'
              : 'Failed to load HLS M3U8 manifest (check CORS or URL validity).'
          );
        });
        hlsRef.current = hls;
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = rawDirectUrl;
        video.load();
        video.addEventListener(
          'loadedmetadata',
          () => {
            clearTimeout(loadTimeout);
            markReady();
          },
          { once: true }
        );
      } else {
        clearTimeout(loadTimeout);
        handleInternalFailure(
          'UNSUPPORTED_FORMAT',
          lang === 'ar' ? 'المتصفح لا يدعم HLS.' : 'HLS is not supported by this browser.'
        );
      }
    } else if (effectiveKind === 'dash') {
      const dashMod = dashjs as unknown as {
        MediaPlayer?: typeof dashjs.MediaPlayer;
        default?: { MediaPlayer?: typeof dashjs.MediaPlayer };
      };
      const DashPlayer = dashMod.MediaPlayer || dashMod.default?.MediaPlayer;
      if (!DashPlayer) {
        clearTimeout(loadTimeout);
        handleInternalFailure('INCORRECT_PLAYER_TYPE', 'DASH runtime unavailable');
      } else {
        const dp = DashPlayer().create();
        dp.initialize(video, rawDirectUrl, isLiveMode);
        dp.on(DashPlayer.events.STREAM_INITIALIZED, () => {
          clearTimeout(loadTimeout);
          markReady();
        });
        dp.on(DashPlayer.events.ERROR, () => {
          if (cancelled || epoch !== epochRef.current) return;
          clearTimeout(loadTimeout);
          handleInternalFailure(
            'NETWORK_ERROR',
            lang === 'ar' ? 'تعذر تشغيل بث MPEG-DASH.' : 'MPEG-DASH playback failed.'
          );
        });
        dashRef.current = dp;
      }
    } else {
      video.src = rawDirectUrl;
      video.load();
      video.addEventListener(
        'loadedmetadata',
        () => {
          clearTimeout(loadTimeout);
          markReady();
        },
        { once: true }
      );
    }

    return () => {
      cancelled = true;
      ignoringCleanupErrRef.current = true;
      clearTimeout(loadTimeout);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (dashRef.current) {
        try {
          dashRef.current.reset();
        } catch {
          // ignore
        }
        dashRef.current = null;
      }
      video.pause();
      video.removeAttribute('src');
      video.load();
      setTimeout(() => {
        ignoringCleanupErrRef.current = false;
      }, 0);
    };
  }, [
    contentId,
    source?.id,
    effectiveKind,
    rawDirectUrl,
    retryTrigger,
    localRetry,
    lang,
    isLiveMode,
  ]);

  // Manage Iframe embed lifecycle + inspect real DOM src + strict sandbox warning detection (no automatic bypass)
  useEffect(() => {
    if (!source || effectiveKind !== 'embed') return;
    if (!resolvedEmbedSrc) {
      handleInternalFailure(
        'INVALID_SOURCE_URL',
        lang === 'ar' ? 'رابط التضمين غير صالح.' : 'Invalid embed URL.'
      );
      return;
    }
    if (iframeProfile.mode === 'external_only' || iframeProfile.mode === 'official_external') {
      setStatus('external_only');
      setEmbedLoading(false);
      emitDiagnostics(
        'external_only',
        iframeProfile.reason || t(lang, 'embedRestrictedNote'),
        '',
        undefined,
        { iframeLoadStatus: 'restricted', videoPlaybackStatus: 'external_redirect' }
      );
      return;
    }

    setErrorCode(undefined);
    setErrorMessage(null);
    setSandboxWarning(false);
    setStatus('connecting');
    setEmbedLoading(true);
    emitDiagnostics(
      'connecting',
      lang === 'ar' ? 'جاري تحميل مشغل التضمين...' : 'Connecting to embed player...',
      resolvedEmbedSrc,
      undefined,
      { iframeLoadStatus: 'pending', videoPlaybackStatus: 'connecting' }
    );

    const spinnerFailsafe = setTimeout(() => {
      setEmbedLoading(false);
      const domEl = iframeRef.current;
      const domSrc = domEl?.getAttribute('src') || resolvedEmbedSrc;
      const domHasSandbox = Boolean(domEl?.hasAttribute('sandbox'));
      setActualDomSrc(domSrc);
      setStatus('external_unknown');
      emitDiagnostics(
        'external_unknown',
        lang === 'ar'
          ? 'تم تحميل الإطار — حالة الفيديو الفعلية عبر Cross-Origin غير مؤكدة من المتصفح'
          : 'Embed frame mounted (cross-origin playback state is unverified by browser)',
        domSrc,
        undefined,
        {
          iframeLoadStatus: 'loaded',
          videoPlaybackStatus: 'unverified_cross_origin',
          sandboxActive: domHasSandbox,
          sandboxAttributesApplied: domEl?.getAttribute('sandbox') || undefined,
        }
      );
    }, 2600);

    const onWindowMessage = (event: MessageEvent) => {
      try {
        const text = typeof event.data === 'string' ? event.data : JSON.stringify(event.data || '');
        if (/disable sandbox|sandbox attribute is not allowed/i.test(text)) {
          // Strict security policy: NEVER auto-strip sandbox or save to localStorage automatically.
          setSandboxWarning(true);
          setEmbedLoading(false);
          const domSrc = iframeRef.current?.getAttribute('src') || resolvedEmbedSrc;
          setErrorCode('SANDBOX_INCOMPATIBILITY');
          emitDiagnostics(
            'error',
            lang === 'ar'
              ? 'هذا المزود يرفض بيئة Sandbox المعزولة — يلزم مراجعة الإدارة لاختيار وضع التوافق أو الفتح الرسمي.'
              : 'Provider rejects sandboxed iframe — Admin compatibility review required.',
            domSrc,
            'SANDBOX_INCOMPATIBILITY',
            {
              iframeLoadStatus: 'restricted',
              videoPlaybackStatus: 'error',
              sandboxReviewRequired: true,
            }
          );
          return;
        }
        const payload =
          typeof event.data === 'string' && event.data.startsWith('{')
            ? (JSON.parse(event.data) as { event?: string })
            : (event.data as { event?: string } | null);
        if (payload && typeof payload === 'object' && (payload.event === 'onError' || payload.event === 'error')) {
          handleInternalFailure('EMBEDDING_RESTRICTED', t(lang, 'allServersFailedDesc'));
        }
      } catch {
        // ignore cross-origin non-JSON payloads
      }
    };

    window.addEventListener('message', onWindowMessage);
    return () => {
      clearTimeout(spinnerFailsafe);
      window.removeEventListener('message', onWindowMessage);
    };
  }, [
    contentId,
    source?.id,
    effectiveKind,
    resolvedEmbedSrc,
    iframeProfile.mode,
    retryTrigger,
    localRetry,
    lang,
  ]);

  const togglePlay = async () => {
    const video = videoRef.current;
    if (!video || errorMessage) return;
    if (video.paused) {
      try {
        setIsBuffering(video.readyState < 2);
        await video.play();
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        if (name === 'AbortError') return;
        if (name === 'NotAllowedError') {
          try {
            video.muted = true;
            setMuted(true);
            await video.play();
            return;
          } catch {
            // fall through
          }
        }
        const desc = describeMediaError(video.error?.code, lang, isLiveMode);
        handleInternalFailure(desc.errCode, desc.text);
      }
    } else {
      video.pause();
    }
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
  };

  const handleVolumeChange = (val: number) => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = val;
    video.muted = val === 0;
    setVolume(val);
    setMuted(val === 0);
  };

  const handleQualityChange = (levelIndex: number) => {
    setActiveQuality(levelIndex);
    if (hlsRef.current) {
      hlsRef.current.currentLevel = levelIndex;
    }
  };

  const toggleFullscreen = async () => {
    const el = wrapperRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // ignore
    }
  };

  const togglePiP = async () => {
    const video = videoRef.current;
    if (!video || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else {
        await video.requestPictureInPicture();
      }
    } catch {
      // ignore
    }
  };

  const isBlockedFrameMode =
    iframeProfile.mode === 'external_only' || iframeProfile.mode === 'official_external';
  const isNativePlayer =
    Boolean(source) &&
    effectiveKind !== 'embed' &&
    effectiveKind !== 'external' &&
    Boolean(rawDirectUrl);
  const isEmbedPlayer =
    Boolean(source) &&
    effectiveKind === 'embed' &&
    Boolean(resolvedEmbedSrc) &&
    !isBlockedFrameMode;
  const isExternalFallback =
    Boolean(source) &&
    (effectiveKind === 'external' || (effectiveKind === 'embed' && isBlockedFrameMode));

  const iframeReactKey = `${contentId}-${source?.id || 'none'}-${effectiveKind}-${resolvedEmbedSrc}-${iframeProfile.mode}-${retryTrigger}-${localRetry}`;

  return (
    <div
      ref={wrapperRef}
      tabIndex={0}
      onKeyDown={(e) => {
        if (!isNativePlayer || errorMessage) return;
        const video = videoRef.current;
        if (!video) return;
        if (e.key === ' ' || e.key.toLowerCase() === 'k') {
          e.preventDefault();
          void togglePlay();
        } else if (e.key.toLowerCase() === 'm') {
          e.preventDefault();
          toggleMute();
        } else if (e.key.toLowerCase() === 'f') {
          e.preventDefault();
          void toggleFullscreen();
        } else if (!isLiveMode && e.key === 'ArrowRight' && safeDuration > 0) {
          e.preventDefault();
          video.currentTime = Math.min(safeDuration, video.currentTime + 10);
        } else if (!isLiveMode && e.key === 'ArrowLeft' && safeDuration > 0) {
          e.preventDefault();
          video.currentTime = Math.max(0, video.currentTime - 10);
        }
      }}
      className={`relative w-full aspect-video bg-black rounded-2xl overflow-hidden shadow-2xl border border-white/10 focus:outline-none ${className}`}
    >
      {autoSwitchNotice && (
        <div className="absolute top-3 inset-x-3 z-30 rounded-xl bg-[#E50914]/90 backdrop-blur-md px-3.5 py-2 text-xs text-white font-semibold flex items-center justify-between gap-2 shadow-lg">
          <span>{autoSwitchNotice}</span>
          {onDismissNotice && (
            <button type="button" onClick={onDismissNotice} className="text-white/80 hover:text-white px-1">
              ×
            </button>
          )}
        </div>
      )}

      {!source ? (
        <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center space-y-2 bg-[#0D0D0D]">
          <AlertCircle className="w-9 h-9 text-neutral-500" />
          <p className="text-sm font-bold text-white">{t(lang, 'statusUnavailable')}</p>
          <p className="text-xs text-neutral-400 max-w-md">{t(lang, 'noSourceFoundNote')}</p>
        </div>
      ) : isNativePlayer ? (
        <>
          <video
            ref={videoRef}
            playsInline
            preload="metadata"
            crossOrigin={subtitleIsVtt ? 'anonymous' : undefined}
            onClick={() => void togglePlay()}
            onLoadStart={() => {
              setIsBuffering(true);
              setStatus('loading');
              setErrorMessage(null);
            }}
            onWaiting={() => {
              setIsBuffering(true);
              setStatus('buffering');
            }}
            onCanPlay={() => {
              setIsBuffering(false);
              setStatus('ready');
            }}
            onPlaying={() => {
              setIsBuffering(false);
              setIsPlaying(true);
              setStatus('ready');
              onPlayStateChange?.(true);
              const domSrc = videoRef.current?.currentSrc || rawDirectUrl;
              setActualDomSrc(domSrc);
              emitDiagnostics('ready', lang === 'ar' ? 'جاري التشغيل' : 'Playing', domSrc);
            }}
            onPlay={() => {
              setIsPlaying(true);
              onPlayStateChange?.(true);
            }}
            onPause={() => {
              setIsPlaying(false);
              setIsBuffering(false);
              onPlayStateChange?.(false);
              if (videoRef.current) {
                onProgress?.(videoRef.current.currentTime, videoRef.current.duration || duration, 'pause');
              }
            }}
            onTimeUpdate={(e) => {
              const ct = e.currentTarget.currentTime;
              const d = e.currentTarget.duration || duration;
              setCurrentTime(ct);
              onProgress?.(ct, Number.isFinite(d) ? d : 0, 'tick');
            }}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              setDuration(Number.isFinite(d) ? d : 0);
              setIsBuffering(false);
              setStatus('ready');
            }}
            onEnded={() => {
              setIsPlaying(false);
              setIsBuffering(false);
              onPlayStateChange?.(false);
              const d = videoRef.current?.duration || duration;
              onProgress?.(d, d, 'ended');
            }}
            onError={(e) => {
              if (ignoringCleanupErrRef.current) return;
              if (!e.currentTarget.currentSrc && !e.currentTarget.getAttribute('src')) return;
              const desc = describeMediaError(e.currentTarget.error?.code, lang, isLiveMode);
              handleInternalFailure(desc.errCode, desc.text);
            }}
            className="w-full h-full object-contain bg-black cursor-pointer block"
          >
            {subtitleIsVtt && source.subtitle && (
              <track
                kind="subtitles"
                src={source.subtitle}
                srcLang={source.language || 'ar'}
                label={source.language === 'ar' ? 'العربية' : 'Subtitles'}
                default
              />
            )}
          </video>

          {isBuffering && !errorMessage && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/50">
              <Loader2 className="w-10 h-10 animate-spin text-[#E50914]" />
              <span className="text-xs text-neutral-200 font-medium">
                {status === 'connecting'
                  ? lang === 'ar'
                    ? 'جاري الاتصال بالمصدر...'
                    : 'Connecting...'
                  : safeDuration > 0
                    ? t(lang, 'playerBuffering')
                    : t(lang, 'playerLoadingStream')}
              </span>
            </div>
          )}

          {!isPlaying && !isBuffering && !errorMessage && (
            <button
              type="button"
              onClick={() => void togglePlay()}
              aria-label="Play"
              className="absolute inset-0 m-auto w-16 h-16 rounded-full bg-[#E50914]/90 hover:bg-[#E50914] text-white flex items-center justify-center shadow-2xl transition-transform hover:scale-105"
            >
              <Play className="w-7 h-7 fill-current ms-1" />
            </button>
          )}

          {errorMessage && (
            <div className="absolute inset-0 bg-black/92 backdrop-blur-sm flex flex-col items-center justify-center p-6 text-center space-y-4 z-20">
              <AlertCircle className="w-11 h-11 text-[#E50914]" />
              <div className="space-y-1.5 max-w-md">
                {errorCode && (
                  <p className="text-[10px] font-mono uppercase tracking-wider text-amber-400">
                    {errorCode}
                  </p>
                )}
                <h2 className="text-base sm:text-lg font-bold text-white">{t(lang, 'allServersFailedTitle')}</h2>
                <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">{errorMessage}</p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {onSelectServer &&
                  allServersForRetry.map((srv) => (
                    <button
                      key={srv.id}
                      type="button"
                      onClick={() => onSelectServer(srv)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white/10 hover:bg-[#E50914] text-white text-xs font-semibold transition-colors"
                    >
                      <Server className="w-3.5 h-3.5" />
                      <span>{srv.providerName}</span>
                    </button>
                  ))}
                <button
                  type="button"
                  onClick={() => {
                    setErrorMessage(null);
                    setErrorCode(undefined);
                    setLocalRetry((n) => n + 1);
                  }}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#E50914] hover:bg-[#B20710] text-white text-xs font-bold transition-colors"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{t(lang, 'retry')}</span>
                </button>
              </div>
            </div>
          )}

          {showNextPrompt && onNextEpisode && (
            <div className="absolute inset-0 bg-black/88 backdrop-blur-sm flex flex-col items-center justify-center gap-4 p-6 text-center z-20">
              <p className="text-xs text-[#E50914] font-bold">
                {autoplayNext
                  ? `${t(lang, 'nextEpisodeCountdown')} ${nextCountdown}s`
                  : t(lang, 'nextEpisode')}
              </p>
              {nextEpisodeLabel && (
                <h3 className="text-lg sm:text-xl font-bold text-white">{nextEpisodeLabel}</h3>
              )}
              <div className="flex flex-wrap items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={onNextEpisode}
                  className="px-6 py-3 rounded-xl bg-[#E50914] hover:bg-[#B20710] text-white text-sm font-bold"
                >
                  {t(lang, 'watchNow')}
                </button>
                {onDismissNextPrompt && (
                  <button
                    type="button"
                    onClick={onDismissNextPrompt}
                    className="px-4 py-3 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-semibold"
                  >
                    {lang === 'ar' ? 'إغلاق' : 'Dismiss'}
                  </button>
                )}
              </div>
              {onToggleAutoplayNext && (
                <label className="flex items-center gap-2 text-xs text-neutral-300 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={autoplayNext}
                    onChange={(e) => onToggleAutoplayNext(e.target.checked)}
                    className="accent-[#E50914]"
                  />
                  <span>{t(lang, 'autoplayNext')}</span>
                </label>
              )}
            </div>
          )}

          {!errorMessage && (
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/95 via-black/60 to-transparent px-4 pt-8 pb-3 space-y-2 z-10">
              {!isLiveMode && (
                <input
                  type="range"
                  dir="ltr"
                  min={0}
                  max={safeDuration || 100}
                  value={Math.min(currentTime, safeDuration || 100)}
                  disabled={safeDuration <= 0}
                  onChange={(e) => {
                    const tVal = Number(e.target.value);
                    if (videoRef.current && Number.isFinite(tVal)) {
                      videoRef.current.currentTime = tVal;
                    }
                    setCurrentTime(tVal);
                  }}
                  aria-label="Seek timeline"
                  className="w-full h-1.5 accent-[#E50914] cursor-pointer disabled:opacity-40"
                />
              )}

              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => void togglePlay()}
                    aria-label={isPlaying ? 'Pause' : 'Play'}
                    className="p-1.5 text-white hover:text-[#E50914] transition-colors"
                  >
                    {isPlaying ? <Pause className="w-5 h-5" /> : <Play className="w-5 h-5 fill-current" />}
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={toggleMute}
                      aria-label="Toggle mute"
                      className="p-1.5 text-white hover:text-neutral-300"
                    >
                      {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                    </button>
                    <input
                      type="range"
                      dir="ltr"
                      min={0}
                      max={1}
                      step={0.05}
                      value={muted ? 0 : volume}
                      onChange={(e) => handleVolumeChange(Number(e.target.value))}
                      aria-label="Volume"
                      className="w-20 hidden sm:block accent-[#E50914] cursor-pointer"
                    />
                  </div>

                  {isLiveMode ? (
                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded bg-[#E50914] text-white text-[10px] font-bold">
                      <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" />
                      LIVE
                    </span>
                  ) : (
                    <span className="text-xs font-mono text-neutral-300 tabular-nums" dir="ltr">
                      {formatTime(currentTime)} / {formatTime(safeDuration)}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2.5">
                  {qualityLevels.length > 0 && (
                    <select
                      value={activeQuality}
                      onChange={(e) => handleQualityChange(Number(e.target.value))}
                      className="bg-black/75 rounded px-2 py-1 text-xs text-white focus:outline-none border border-white/10"
                    >
                      <option value={-1}>Auto</option>
                      {qualityLevels.map((lvl) => (
                        <option key={lvl.index} value={lvl.index}>
                          {lvl.label}
                        </option>
                      ))}
                    </select>
                  )}

                  {typeof document !== 'undefined' && document.pictureInPictureEnabled && (
                    <button
                      type="button"
                      onClick={() => void togglePiP()}
                      aria-label="Picture in Picture"
                      className="p-1.5 text-white hover:text-neutral-300 hidden sm:inline-flex"
                    >
                      <PictureInPicture2 className="w-4 h-4" />
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => void toggleFullscreen()}
                    aria-label="Fullscreen"
                    className="p-1.5 text-white hover:text-neutral-300"
                  >
                    {isFullscreen ? <Minimize className="w-5 h-5" /> : <Maximize className="w-5 h-5" />}
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      ) : isEmbedPlayer ? (
        <div className="relative w-full h-full bg-black">
          {embedLoading && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 z-10">
              <Loader2 className="w-9 h-9 animate-spin text-[#E50914]" />
              <span className="text-xs text-neutral-200 font-medium">
                {lang === 'ar' ? 'جاري الاتصال بمشغل السيرفر...' : 'Connecting to embed server...'}
              </span>
            </div>
          )}

          <iframe
            ref={iframeRef}
            key={iframeReactKey}
            src={resolvedEmbedSrc}
            title={title}
            referrerPolicy="strict-origin-when-cross-origin"
            allowFullScreen
            {...(iframeProfile.mode === 'verified_unsandboxed' || !iframeProfile.sandboxAttributes
              ? {}
              : { sandbox: iframeProfile.sandboxAttributes })}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            onLoad={() => {
              setEmbedLoading(false);
              const domEl = iframeRef.current;
              const domSrc = domEl?.getAttribute('src') || resolvedEmbedSrc;
              const domHasSandbox = Boolean(domEl?.hasAttribute('sandbox'));
              setActualDomSrc(domSrc);
              setStatus('external_unknown');
              emitDiagnostics(
                'external_unknown',
                lang === 'ar'
                  ? 'تم تحميل الإطار — تشغيل الفيديو الفعلي داخل الإطار الخارجي غير مؤكد عبر المتصفح (Cross-Origin)'
                  : 'Embed frame loaded (actual playback inside cross-origin iframe is unverified)',
                domSrc,
                undefined,
                {
                  iframeLoadStatus: 'loaded',
                  videoPlaybackStatus: 'unverified_cross_origin',
                  sandboxActive: domHasSandbox,
                  sandboxAttributesApplied: domEl?.getAttribute('sandbox') || undefined,
                }
              );
            }}
            onError={() => {
              handleInternalFailure('EMBEDDING_RESTRICTED', t(lang, 'allServersFailedDesc'));
            }}
            className="absolute inset-0 w-full h-full border-0 block"
          />

          {/* Sandbox rejection warning / Admin compatibility actions (never auto-bypasses for public viewers) */}
          {sandboxWarning && (
            <div className="absolute bottom-3 inset-x-3 z-20 rounded-xl bg-black/90 border border-amber-400/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 backdrop-blur-md shadow-xl">
              <div className="flex items-center gap-2 text-xs text-amber-200">
                <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                <span>
                  {lang === 'ar'
                    ? 'رفض هذا المزود التشغيل داخل Sandbox. يرجى تجربة سيرفر آخر أو مراجعة إعدادات التوافق في لوحة الإدارة.'
                    : 'Provider rejected sandbox isolation. Try another server or review compatibility in Admin.'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                {onServerSwitchFallback && (
                  <button
                    type="button"
                    onClick={onServerSwitchFallback}
                    className="px-2.5 py-1 rounded-lg bg-[#E50914] hover:bg-[#B20710] text-white text-[11px] font-bold"
                  >
                    {t(lang, 'playerTryNextSource')}
                  </button>
                )}
                {externalUrl && (
                  <a
                    href={externalUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-white text-[11px] font-semibold inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>{t(lang, 'watchOnOfficialSource')}</span>
                  </a>
                )}
              </div>
            </div>
          )}

          {/* Admin-only compatibility bar + fullscreen */}
          <div className="absolute top-2.5 end-2.5 z-20 flex flex-wrap items-center gap-1.5 max-w-[92%]">
            {isAdminTestMode &&
              iframeProfile.matchedHost &&
              iframeProfile.mode !== 'verified_unsandboxed' &&
              onSaveDomainCompatible && (
                <button
                  type="button"
                  onClick={() => {
                    setSessionModeOverride('verified_unsandboxed');
                    onSaveDomainCompatible(iframeProfile.matchedHost!, 'verified_unsandboxed');
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#D4AF37] hover:bg-[#c59d28] text-black text-[11px] font-bold shadow-md"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>
                    {lang === 'ar'
                      ? `اعتماد النطاق (${iframeProfile.matchedHost})`
                      : `Approve Host (${iframeProfile.matchedHost})`}
                  </span>
                </button>
              )}

            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              aria-label="Fullscreen"
              className="p-1.5 rounded-lg bg-black/75 hover:bg-black text-white border border-white/15"
            >
              {isFullscreen ? <Minimize className="w-3.5 h-3.5" /> : <Maximize className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      ) : (
        <div className="w-full h-full flex flex-col items-center justify-center p-6 sm:p-8 text-center space-y-4 bg-[#0D0D0D]">
          <AlertCircle className="w-10 h-10 text-[#E50914]" />
          <div className="space-y-1.5 max-w-md">
            <h2 className="text-base sm:text-lg font-bold text-white">{source.providerName}</h2>
            <p className="text-xs sm:text-sm text-neutral-300 leading-relaxed">
              {iframeProfile.mode === 'official_external'
                ? lang === 'ar'
                  ? 'هذا المصدر مضبوط على الفتح الرسمي الخارجي (Official External Player) للمحافظة على التوافق والأمان.'
                  : 'Configured to open in the official external player for full compatibility and security.'
                : iframeProfile.mode === 'external_only' && iframeProfile.reason
                  ? iframeProfile.reason
                  : t(lang, 'embedRestrictedNote')}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {onServerSwitchFallback && (
              <button
                type="button"
                onClick={onServerSwitchFallback}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#E50914] hover:bg-[#B20710] text-white font-bold text-xs transition-colors"
              >
                <Server className="w-4 h-4" />
                <span>{t(lang, 'playerTryNextSource')}</span>
              </button>
            )}
            {externalUrl && (
              <a
                href={externalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#181818] hover:bg-[#222222] border border-white/15 text-neutral-200 font-semibold text-xs transition-colors"
              >
                <ExternalLink className="w-4 h-4 text-[#E50914]" />
                <span>{t(lang, 'watchOnOfficialSource')}</span>
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
