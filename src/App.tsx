import React, { Suspense, lazy, useEffect } from 'react';
import { AuthModal } from './components/AuthModal';
import { CinematicIntro } from './components/CinematicIntro';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Navbar } from './components/Navbar';
import { OfflineIndicator } from './components/OfflineIndicator';
import { AppProvider, useApp } from './context/AppContext';
import { useTvSpatialNavigation } from './hooks/useTvSpatialNavigation';
import { HomePage } from './pages/HomePage';

const ActorPage = lazy(() => import('./pages/ActorPage').then((m) => ({ default: m.ActorPage })));
const AdminDashboard = lazy(() => import('./pages/AdminDashboard').then((m) => ({ default: m.AdminDashboard })));
const AnimePage = lazy(() => import('./pages/AnimePage').then((m) => ({ default: m.AnimePage })));
const CatalogPage = lazy(() => import('./pages/CatalogPage').then((m) => ({ default: m.CatalogPage })));
const DetailsPage = lazy(() => import('./pages/DetailsPage').then((m) => ({ default: m.DetailsPage })));
const LiveTvPage = lazy(() => import('./pages/LiveTvPage').then((m) => ({ default: m.LiveTvPage })));
const ProfilePage = lazy(() => import('./pages/ProfilePage').then((m) => ({ default: m.ProfilePage })));
const SearchPage = lazy(() => import('./pages/SearchPage').then((m) => ({ default: m.SearchPage })));
const WatchLivePage = lazy(() => import('./pages/WatchLivePage').then((m) => ({ default: m.WatchLivePage })));
const WatchPage = lazy(() => import('./pages/WatchPage').then((m) => ({ default: m.WatchPage })));
const GlobalAdminEditorHost = lazy(() =>
  import('./components/GlobalAdminEditorHost').then((m) => ({ default: m.GlobalAdminEditorHost }))
);

const RouteFallback: React.FC = () => (
  <main className="min-h-screen bg-[#080808] pt-24 px-4 sm:px-8 max-w-[1440px] mx-auto space-y-6">
    <div className="w-full h-56 rounded-2xl cinemax-shimmer" />
    <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-4">
      {[1, 2, 3, 4, 5, 6].map((n) => (
        <div key={n} className="aspect-[2/3] rounded-xl cinemax-shimmer" />
      ))}
    </div>
  </main>
);

const Footer: React.FC = () => {
  const { settings, lang, route, navigate } = useApp();
  if (route.page === 'admin' || route.page === 'watch' || route.page === 'watchLive') return null;

  return (
    <footer className="border-t border-white/10 bg-[#080808] py-10 px-4 sm:px-8 pb-24 lg:pb-10">
      <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-neutral-500">
        <div className="flex items-center gap-3">
          <span className="font-bold text-neutral-300">{settings.platformName}</span>
          <span>·</span>
          <span>{lang === 'ar' ? settings.platformTaglineAr : settings.platformTaglineEn}</span>
        </div>
        <div className="flex flex-wrap items-center gap-5">
          <button type="button" onClick={() => navigate({ page: 'movies' })} className="hover:text-neutral-300">
            {lang === 'ar' ? 'الأفلام' : 'Movies'}
          </button>
          <button type="button" onClick={() => navigate({ page: 'series' })} className="hover:text-neutral-300">
            {lang === 'ar' ? 'المسلسلات' : 'Series'}
          </button>
          <button type="button" onClick={() => navigate({ page: 'anime' })} className="hover:text-neutral-300">
            {lang === 'ar' ? 'الأنيمي' : 'Anime'}
          </button>
          <button type="button" onClick={() => navigate({ page: 'live' })} className="hover:text-neutral-300">
            {lang === 'ar' ? 'القنوات المباشرة' : 'Live TV'}
          </button>
          <button type="button" onClick={() => navigate({ page: 'categories' })} className="hover:text-neutral-300">
            {lang === 'ar' ? 'التصنيفات' : 'Categories'}
          </button>
          <button type="button" onClick={() => navigate({ page: 'search' })} className="hover:text-neutral-300">
            {lang === 'ar' ? 'البحث' : 'Search'}
          </button>
        </div>
      </div>
    </footer>
  );
};

const AppShell: React.FC = () => {
  const { route, userProfile, isAdmin, lang, logout, settings } = useApp();
  useTvSpatialNavigation(route.page !== 'watch' && route.page !== 'watchLive' && route.page !== 'admin');

  useEffect(() => {
    const ver = encodeURIComponent(settings.cacheVersion || '1');
    const appendVer = (u: string) => (u.includes('?') ? `${u}&v=${ver}` : `${u}?v=${ver}`);
    const fav = settings.faviconUrl?.trim();
    const appIcon = settings.appIconUrl?.trim();
    if (fav) {
      const iconEl = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      if (iconEl) iconEl.href = appendVer(fav);
    }
    if (appIcon) {
      const appleEl = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
      if (appleEl) appleEl.href = appendVer(appIcon);
    }
    if (settings.platformName) {
      document.title = `${settings.platformName} — ${
        lang === 'ar'
          ? settings.platformTaglineAr || 'منصة البث السينمائية'
          : settings.platformTaglineEn || 'Cinematic Streaming Platform'
      }`;
    }
  }, [
    settings.faviconUrl,
    settings.appIconUrl,
    settings.cacheVersion,
    settings.platformName,
    settings.platformTaglineAr,
    settings.platformTaglineEn,
    lang,
  ]);

  if (userProfile?.isBanned) {
    return (
      <div className="min-h-screen bg-[#050505] text-white flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#121212] border border-red-500/30 rounded-2xl p-8 text-center space-y-4">
          <h1 className="text-xl font-bold text-red-400">
            {lang === 'ar' ? 'تم تعليق هذا الحساب' : 'Account Suspended'}
          </h1>
          <p className="text-xs text-neutral-400">
            {lang === 'ar'
              ? 'تم حظر وصول هذا الحساب من قبل إدارة المنصة.'
              : 'Access for this account has been suspended by an administrator.'}
          </p>
          <button
            type="button"
            onClick={() => void logout()}
            className="px-6 py-2.5 rounded-xl bg-white/10 text-white text-xs font-semibold"
          >
            {lang === 'ar' ? 'تسجيل الخروج' : 'Sign Out'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#050505] text-[#F5F5F5]">
      <CinematicIntro />
      <Navbar />
      <AuthModal />
      <OfflineIndicator />

      <Suspense fallback={<RouteFallback />}>
        {route.page === 'home' && <HomePage />}
        {route.page === 'movies' && <CatalogPage mode="movies" initialGenre={route.filterGenre} />}
        {route.page === 'series' && <CatalogPage mode="series" initialGenre={route.filterGenre} />}
        {route.page === 'anime' && <AnimePage initialGenre={route.genre} />}
        {route.page === 'live' && <LiveTvPage initialCategory={route.category} />}
        {route.page === 'watchLive' && <WatchLivePage channelId={route.channelId} />}
        {route.page === 'new' && <CatalogPage mode="new" initialSection={route.section} />}
        {route.page === 'categories' && <CatalogPage mode="categories" initialGenre={route.slug} />}
        {route.page === 'mylist' && <CatalogPage mode="mylist" />}
        {route.page === 'search' && <SearchPage initialQuery={route.query} />}
        {route.page === 'actor' && <ActorPage actorId={route.id} actorName={route.name} />}
        {route.page === 'details' && <DetailsPage contentType={route.contentType} id={route.id} />}
        {route.page === 'watch' && (
          <WatchPage contentType={route.contentType} id={route.id} episodeId={route.episodeId} />
        )}
        {route.page === 'profile' && <ProfilePage />}
        {route.page === 'admin' && <AdminDashboard />}
      </Suspense>

      <Footer />
      {isAdmin && (
        <Suspense fallback={null}>
          <GlobalAdminEditorHost />
        </Suspense>
      )}
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <AppShell />
      </AppProvider>
    </ErrorBoundary>
  );
}
