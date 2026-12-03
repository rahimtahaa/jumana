import React, { useEffect, useMemo, useState } from 'react';
import {
  Bookmark,
  Film,
  Home,
  LayoutDashboard,
  LogOut,
  Radio,
  Search,
  Sparkles,
  Tv,
  User as UserIcon,
} from 'lucide-react';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';
import { PWAInstallButton } from './PWAInstallButton';

export const Navbar: React.FC = () => {
  const {
    user,
    userProfile,
    isAdmin,
    lang,
    setLanguage,
    route,
    navigate,
    openAuthModal,
    settings,
    movies,
    series,
    animeList,
    liveChannels,
    logout,
  } = useApp();

  const [scrolled, setScrolled] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [logoImgFailed, setLogoImgFailed] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 36);
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const suggestions = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    if (!q) return [];
    const matchedMovies = movies
      .filter(
        (m) =>
          m.titleAr.toLowerCase().includes(q) ||
          m.titleEn.toLowerCase().includes(q) ||
          (m.director || '').toLowerCase().includes(q)
      )
      .slice(0, 3)
      .map((m) => ({
        id: m.id,
        kind: 'movie' as const,
        title: lang === 'ar' ? m.titleAr : m.titleEn,
        sub: `${t(lang, 'navMovies')} · ${m.releaseYear}`,
        img: m.posterPath || m.backdropPath,
      }));
    const matchedSeries = series
      .filter(
        (s) =>
          s.titleAr.toLowerCase().includes(q) ||
          s.titleEn.toLowerCase().includes(q) ||
          (s.creator || '').toLowerCase().includes(q)
      )
      .slice(0, 3)
      .map((s) => ({
        id: s.id,
        kind: 'series' as const,
        title: lang === 'ar' ? s.titleAr : s.titleEn,
        sub: `${t(lang, 'navSeries')} · ${s.releaseYear}`,
        img: s.posterPath || s.backdropPath,
      }));
    const matchedAnime = animeList
      .filter(
        (a) =>
          a.titleAr.toLowerCase().includes(q) ||
          a.titleEn.toLowerCase().includes(q) ||
          (a.titleRomaji || '').toLowerCase().includes(q)
      )
      .slice(0, 2)
      .map((a) => ({
        id: a.id,
        kind: 'anime' as const,
        title: lang === 'ar' ? a.titleAr : a.titleEn,
        sub: `${t(lang, 'navAnime')} · ${a.releaseYear}`,
        img: a.posterPath || a.backdropPath,
      }));
    const matchedChannels = liveChannels
      .filter(
        (c) =>
          c.isActive &&
          (c.nameAr.toLowerCase().includes(q) || c.nameEn.toLowerCase().includes(q))
      )
      .slice(0, 2)
      .map((c) => ({
        id: c.id,
        kind: 'live' as const,
        title: lang === 'ar' ? c.nameAr : c.nameEn,
        sub: t(lang, 'navLiveTv'),
        img: c.logoUrl || c.backdropUrl,
      }));

    return [...matchedMovies, ...matchedSeries, ...matchedAnime, ...matchedChannels].slice(0, 7);
  }, [searchText, movies, series, animeList, liveChannels, lang]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setShowSuggestions(false);
    navigate({ page: 'search', query: searchText.trim() });
  };

  if (route.page === 'admin') {
    return null;
  }

  const navItems: Array<{ label: string; active: boolean; onClick: () => void }> = [
    { label: t(lang, 'navHome'), active: route.page === 'home', onClick: () => navigate({ page: 'home' }) },
    { label: t(lang, 'navMovies'), active: route.page === 'movies', onClick: () => navigate({ page: 'movies' }) },
    { label: t(lang, 'navSeries'), active: route.page === 'series', onClick: () => navigate({ page: 'series' }) },
    { label: t(lang, 'navAnime'), active: route.page === 'anime', onClick: () => navigate({ page: 'anime' }) },
    {
      label: t(lang, 'navLiveTv'),
      active: route.page === 'live' || route.page === 'watchLive',
      onClick: () => navigate({ page: 'live' }),
    },
    { label: t(lang, 'navMyList'), active: route.page === 'mylist', onClick: () => navigate({ page: 'mylist' }) },
  ];

  return (
    <>
      <header
        className={`fixed top-0 inset-x-0 z-40 transition-all duration-300 ${
          scrolled || route.page !== 'home'
            ? 'bg-[#050505]/95 backdrop-blur-xl shadow-[0_6px_30px_rgba(0,0,0,0.7)] border-b border-white/[0.06]'
            : 'bg-gradient-to-b from-[#050505]/85 via-[#050505]/35 to-transparent'
        }`}
      >
        <div className="max-w-[1440px] mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-4 lg:gap-6">
          {/* Zone 1: Brand Logo */}
          <button
            type="button"
            data-tv-focus="true"
            onClick={() => navigate({ page: 'home' })}
            className="flex items-center gap-2.5 shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] rounded-md"
          >
            {settings.brandLogoUrl && !logoImgFailed ? (
              <img
                src={settings.brandLogoUrl}
                alt={settings.platformName || 'CineMax'}
                onError={() => setLogoImgFailed(true)}
                className="h-8 w-auto max-w-[140px] object-contain"
              />
            ) : (
              <svg viewBox="0 0 36 36" className="w-8 h-8 shrink-0" aria-hidden="true">
                <defs>
                  <linearGradient id="cinemaxLogoGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                    <stop offset="0%" stopColor="#E50914" />
                    <stop offset="100%" stopColor="#99040C" />
                  </linearGradient>
                </defs>
                <rect width="36" height="36" rx="8" fill="url(#cinemaxLogoGrad)" />
                <path d="M13 10.5L26 18L13 25.5V10.5Z" fill="#FFFFFF" />
              </svg>
            )}
            <span className="text-xl font-extrabold tracking-tight text-white">
              {settings.platformName || 'CineMax'}
            </span>
          </button>

          {/* Zone 2: Single-line Primary Nav Links */}
          <nav className="hidden lg:flex items-center gap-5 xl:gap-6">
            {navItems.map((item) => (
              <button
                key={item.label}
                type="button"
                data-tv-focus="true"
                onClick={item.onClick}
                className={`relative py-1 text-sm font-semibold whitespace-nowrap shrink-0 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] rounded ${
                  item.active ? 'text-white' : 'text-neutral-200 hover:text-white'
                }`}
              >
                {item.label}
                {item.active && (
                  <span className="absolute bottom-0 inset-x-0 h-0.5 bg-[#E50914] rounded-full" />
                )}
              </button>
            ))}
          </nav>

          {/* Zone 3: Unified Search, Language & Account */}
          <div className="flex items-center gap-2.5 sm:gap-3 shrink-0">
            <div className="relative hidden sm:block w-48 md:w-60">
              <form onSubmit={handleSearchSubmit}>
                <input
                  type="search"
                  value={searchText}
                  onFocus={() => setShowSuggestions(true)}
                  onBlur={() => setTimeout(() => setShowSuggestions(false), 180)}
                  onChange={(e) => {
                    setSearchText(e.target.value);
                    setShowSuggestions(true);
                  }}
                  placeholder={t(lang, 'searchPlaceholder')}
                  className="w-full bg-white/10 focus:bg-[#141414] rounded-full py-1.5 ps-9 pe-3 text-xs text-white placeholder:text-neutral-300 focus:outline-none focus:ring-1 focus:ring-white/25 transition-all"
                />
                <Search className="w-3.5 h-3.5 text-neutral-300 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
              </form>

              {showSuggestions && suggestions.length > 0 && (
                <div className="absolute top-full mt-2 inset-x-0 bg-[#141414] rounded-xl overflow-hidden shadow-2xl border border-white/10 z-50">
                  {suggestions.map((item) => (
                    <button
                      key={`${item.kind}-${item.id}`}
                      type="button"
                      onMouseDown={() => {
                        setShowSuggestions(false);
                        if (item.kind === 'live') {
                          navigate({ page: 'watchLive', channelId: item.id });
                        } else {
                          navigate({ page: 'details', contentType: item.kind, id: item.id });
                        }
                      }}
                      className="w-full flex items-center gap-3 px-3 py-2 hover:bg-white/5 text-start transition-colors"
                    >
                      <div className="w-8 h-11 rounded bg-neutral-800 overflow-hidden shrink-0 flex items-center justify-center">
                        {item.img ? (
                          <img
                            src={item.img}
                            alt={item.title}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Radio className="w-4 h-4 text-neutral-500" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-semibold text-white truncate">{item.title}</p>
                        <p className="text-[11px] text-neutral-400 tabular-nums">{item.sub}</p>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => navigate({ page: 'search' })}
              aria-label={t(lang, 'navSearch')}
              className="sm:hidden p-2 text-neutral-200 hover:text-white rounded-lg"
            >
              <Search className="w-5 h-5" />
            </button>

            <PWAInstallButton />

            <button
              type="button"
              onClick={() => void setLanguage(lang === 'ar' ? 'en' : 'ar')}
              className="px-2.5 py-1.5 text-xs font-semibold text-neutral-200 hover:text-white bg-white/10 hover:bg-white/15 rounded-lg whitespace-nowrap shrink-0 transition-colors"
            >
              {lang === 'ar' ? 'EN' : 'العربية'}
            </button>

            {user && user.emailVerified ? (
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setMenuOpen((v) => !v)}
                  className="flex items-center gap-2 p-0.5 rounded-full ring-1 ring-white/20 hover:ring-[#E50914]/75 transition-all"
                >
                  {userProfile?.photoURL || user.photoURL ? (
                    <img
                      src={userProfile?.photoURL || user.photoURL || ''}
                      alt={userProfile?.displayName || 'User'}
                      decoding="async"
                      referrerPolicy="no-referrer"
                      className="w-8 h-8 rounded-full object-cover"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-full bg-[#E50914] text-white flex items-center justify-center text-xs font-bold">
                      {(userProfile?.displayName || user.email || 'U').charAt(0).toUpperCase()}
                    </div>
                  )}
                </button>

                {menuOpen && (
                  <div
                    onMouseLeave={() => setMenuOpen(false)}
                    className="absolute top-full mt-2 end-0 w-56 bg-[#141414] rounded-xl shadow-2xl border border-white/10 overflow-hidden py-1.5 z-50"
                  >
                    <div className="px-4 py-2.5 border-b border-white/10">
                      <p className="text-sm font-semibold text-white truncate">
                        {userProfile?.displayName || user.displayName || 'User'}
                      </p>
                      <p className="text-xs text-neutral-400 truncate">{user.email}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        navigate({ page: 'profile' });
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs text-neutral-200 hover:bg-white/5 text-start"
                    >
                      <UserIcon className="w-4 h-4 text-neutral-400" />
                      {t(lang, 'profile')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        navigate({ page: 'mylist' });
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs text-neutral-200 hover:bg-white/5 text-start"
                    >
                      <Bookmark className="w-4 h-4 text-neutral-400" />
                      {t(lang, 'navMyList')}
                    </button>
                    {isAdmin && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          navigate({ page: 'admin' });
                        }}
                        className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs text-[#E50914] hover:bg-white/5 text-start font-semibold"
                      >
                        <LayoutDashboard className="w-4 h-4" />
                        {t(lang, 'navAdmin')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        void logout();
                      }}
                      className="w-full flex items-center gap-2.5 px-4 py-2.5 text-xs text-red-400 hover:bg-white/5 text-start border-t border-white/10 mt-1"
                    >
                      <LogOut className="w-4 h-4" />
                      {t(lang, 'signOut')}
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={openAuthModal}
                className="px-4 py-2 text-xs font-semibold bg-[#E50914] hover:bg-[#c80812] text-white rounded-lg whitespace-nowrap shrink-0 transition-colors"
              >
                {t(lang, 'signIn')}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile Navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 h-14 bg-[#080808]/95 backdrop-blur-md border-t border-white/10 flex items-center justify-around px-2"
      >
        <button
          type="button"
          onClick={() => navigate({ page: 'home' })}
          className={`flex flex-col items-center justify-center gap-0.5 min-w-[44px] min-h-[44px] text-[10px] ${
            route.page === 'home' ? 'text-[#E50914]' : 'text-neutral-400'
          }`}
        >
          <Home className="w-4 h-4" />
          <span>{t(lang, 'navHome')}</span>
        </button>
        <button
          type="button"
          onClick={() => navigate({ page: 'movies' })}
          className={`flex flex-col items-center justify-center gap-0.5 min-w-[44px] min-h-[44px] text-[10px] ${
            route.page === 'movies' ? 'text-[#E50914]' : 'text-neutral-400'
          }`}
        >
          <Film className="w-4 h-4" />
          <span>{t(lang, 'navMovies')}</span>
        </button>
        <button
          type="button"
          onClick={() => navigate({ page: 'series' })}
          className={`flex flex-col items-center justify-center gap-0.5 min-w-[44px] min-h-[44px] text-[10px] ${
            route.page === 'series' ? 'text-[#E50914]' : 'text-neutral-400'
          }`}
        >
          <Tv className="w-4 h-4" />
          <span>{t(lang, 'navSeries')}</span>
        </button>
        <button
          type="button"
          onClick={() => navigate({ page: 'anime' })}
          className={`flex flex-col items-center justify-center gap-0.5 min-w-[44px] min-h-[44px] text-[10px] ${
            route.page === 'anime' ? 'text-[#E50914]' : 'text-neutral-400'
          }`}
        >
          <Sparkles className="w-4 h-4" />
          <span>{t(lang, 'navAnime')}</span>
        </button>
        <button
          type="button"
          onClick={() => navigate({ page: 'live' })}
          className={`flex flex-col items-center justify-center gap-0.5 min-w-[44px] min-h-[44px] text-[10px] ${
            route.page === 'live' || route.page === 'watchLive' ? 'text-[#E50914]' : 'text-neutral-400'
          }`}
        >
          <Radio className="w-4 h-4" />
          <span>{t(lang, 'navLiveTv')}</span>
        </button>
      </nav>
    </>
  );
};
