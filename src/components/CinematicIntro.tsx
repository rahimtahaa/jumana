import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Volume2, VolumeX } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';

const INTRO_SESSION_KEY = 'cinemax_intro_seen_v3';

export const CinematicIntro: React.FC = () => {
  const { settings, lang } = useApp();
  const videoRef = useRef<HTMLVideoElement>(null);

  const [visible, setVisible] = useState<boolean>(() => {
    try {
      if (typeof window === 'undefined') return false;
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
      if (sessionStorage.getItem(INTRO_SESSION_KEY) === '1') return false;
      return true;
    } catch {
      return false;
    }
  });

  const [isPortrait, setIsPortrait] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return window.innerHeight > window.innerWidth && window.innerWidth < 768;
  });
  const [muted, setMuted] = useState<boolean>(() => settings.introMutedDefault !== false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [fadingOut, setFadingOut] = useState(false);

  const closeIntro = useCallback(() => {
    setFadingOut(true);
    try {
      sessionStorage.setItem(INTRO_SESSION_KEY, '1');
    } catch {
      // ignore storage errors
    }
    window.setTimeout(() => setVisible(false), 320);
  }, []);

  // Respect admin intro toggle if disabled
  useEffect(() => {
    if (settings.introEnabled === false && visible) {
      try {
        sessionStorage.setItem(INTRO_SESSION_KEY, '1');
      } catch {
        // ignore
      }
      setVisible(false);
    }
  }, [settings.introEnabled, visible]);

  // Orientation watcher
  useEffect(() => {
    const updateOrientation = () => {
      setIsPortrait(window.innerHeight > window.innerWidth && window.innerWidth < 768);
    };
    window.addEventListener('resize', updateOrientation);
    return () => window.removeEventListener('resize', updateOrientation);
  }, []);

  // Max failsafe timeout so UI is NEVER blocked
  useEffect(() => {
    if (!visible) return;
    const maxWait = Math.min(15000, Math.max(2500, settings.introMaxWaitMs || 7000));
    const timer = window.setTimeout(() => closeIntro(), maxWait);
    return () => window.clearTimeout(timer);
  }, [visible, settings.introMaxWaitMs, closeIntro]);

  // Keyboard skip (Escape / Enter / Space)
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        if (settings.introSkipEnabled !== false) {
          e.preventDefault();
          closeIntro();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, settings.introSkipEnabled, closeIntro]);

  const videoSrc = useMemo(() => {
    const landscape = settings.introLandscapeUrl || '/assets/aistudio/20261128_180035_UTC_0_65ff2f4d.mp4';
    const portrait = settings.introPortraitUrl || '/assets/aistudio/20261128_173817_UTC_0_6ba34988.mp4';
    return isPortrait ? portrait : landscape;
  }, [isPortrait, settings.introLandscapeUrl, settings.introPortraitUrl]);

  useEffect(() => {
    if (!visible || videoFailed) return;
    const v = videoRef.current;
    if (!v) return;
    v.muted = muted;
    void v.play().catch(() => {
      // If unmuted autoplay blocked, retry muted cleanly
      if (!v.muted) {
        v.muted = true;
        setMuted(true);
        void v.play().catch(() => setVideoFailed(true));
      } else {
        setVideoFailed(true);
      }
    });
  }, [visible, videoSrc, videoFailed, muted]);

  if (!visible || settings.introEnabled === false) return null;

  return (
    <div
      role="dialog"
      aria-label="CineMax Cinematic Intro"
      className={`fixed inset-0 z-[9999] bg-black h-[100dvh] w-full flex items-center justify-center overflow-hidden transition-opacity duration-300 ${
        fadingOut ? 'opacity-0 pointer-events-none' : 'opacity-100'
      }`}
    >
      {!videoFailed ? (
        <video
          ref={videoRef}
          src={videoSrc}
          autoPlay
          muted={muted}
          playsInline
          preload="auto"
          onEnded={closeIntro}
          onError={() => setVideoFailed(true)}
          style={{ objectPosition: settings.introCropPosition || 'center center' }}
          className="w-full h-full object-cover"
        />
      ) : (
        <div className="flex flex-col items-center justify-center gap-4 animate-pulse px-6 text-center">
          <svg viewBox="0 0 64 64" className="w-20 h-20" aria-hidden="true">
            <rect width="64" height="64" rx="16" fill="#E50914" />
            <path d="M23 18L47 32L23 46V18Z" fill="#FFFFFF" />
          </svg>
          <span className="text-3xl sm:text-5xl font-black tracking-tight text-white">
            {settings.platformName || 'CineMax'}
          </span>
        </div>
      )}

      {/* Subtle Ambient Bottom Vignette */}
      <div className="pointer-events-none fixed inset-x-0 bottom-0 h-32 bg-gradient-to-t from-black/80 to-transparent" />

      {/* Controls Overlay */}
      <div className="fixed bottom-6 end-6 z-10 flex items-center gap-2.5">
        {!videoFailed && (
          <button
            type="button"
            onClick={() => {
              const next = !muted;
              setMuted(next);
              if (videoRef.current) videoRef.current.muted = next;
            }}
            aria-label="Toggle Sound"
            className="p-2.5 rounded-xl bg-black/70 hover:bg-black text-white border border-white/15 backdrop-blur-md transition-colors"
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4 text-[#E50914]" />}
          </button>
        )}

        {settings.introSkipEnabled !== false && (
          <button
            type="button"
            onClick={closeIntro}
            className="px-5 py-2.5 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white text-xs sm:text-sm font-bold shadow-[0_0_24px_rgba(229,9,20,0.45)] transition-all"
          >
            {t(lang, 'skipIntro')}
          </button>
        )}
      </div>
    </div>
  );
};
