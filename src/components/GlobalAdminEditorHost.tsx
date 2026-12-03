import React, { useEffect, useState } from 'react';
import { Loader2, Radio, Sparkles, X } from 'lucide-react';
import { UnifiedContentEditorModal } from './UnifiedContentEditorModal';
import { useApp } from '../context/AppContext';
import {
  getFirestoreDocByCanonicalId,
  invalidateFullAdminCatalogCache,
  resolveCanonicalWorkId,
  saveLiveChannelRecord,
  saveSystemSettings,
  upsertAnimeRecord,
} from '../services/firestoreService';
import type {
  AnimeItem,
  ContentStatus,
  IframeCompatibilityMode,
  LiveChannel,
  LiveChannelCategory,
  LiveStreamType,
  Movie,
  MovieRegion,
  Series,
  SeriesRegion,
} from '../types/streaming';

function inferNumericTmdbId(rawId: string, explicit?: number): number {
  if (explicit && explicit > 0) return Number(explicit);
  const m = String(rawId || '').match(/(\d+)$/);
  return m ? Number(m[1]) : 0;
}

export const GlobalAdminEditorHost: React.FC = () => {
  const {
    user,
    isAdmin,
    lang,
    categories,
    settings,
    movies,
    series,
    animeList,
    liveChannels,
    refreshLiveChannels,
    adminEditorTarget,
    closeAdminEditor,
    navigate,
  } = useApp();

  const [resolving, setResolving] = useState(false);
  const [resolveErr, setResolveErr] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const [msEditor, setMsEditor] = useState<{
    open: boolean;
    kind: 'movie' | 'series';
    work: Movie | Series | null;
    isPersisted: boolean;
  }>({ open: false, kind: 'movie', work: null, isPersisted: true });

  const [animeForm, setAnimeForm] = useState<{
    id: string;
    anilistId: number;
    titleAr: string;
    titleEn: string;
    titleRomaji: string;
    releaseYear: number;
    episodesCount: number;
    genres: string;
    posterPath: string;
    backdropPath: string;
    overviewAr: string;
    overviewEn: string;
    trailerKey: string;
    status: ContentStatus;
    saving: boolean;
  } | null>(null);

  const [liveForm, setLiveForm] = useState<{
    id: string;
    canonicalId?: string;
    nameAr: string;
    nameEn: string;
    logoUrl: string;
    country: string;
    countryNameAr: string;
    category: LiveChannelCategory;
    streamType: LiveStreamType;
    streamUrl: string;
    embedUrl: string;
    isActive: boolean;
    manualLock: boolean;
    saving: boolean;
  } | null>(null);

  useEffect(() => {
    if (!toastMsg) return;
    const tmr = window.setTimeout(() => setToastMsg(null), 4000);
    return () => window.clearTimeout(tmr);
  }, [toastMsg]);

  useEffect(() => {
    if (!isAdmin || !user || !adminEditorTarget) {
      setMsEditor((prev) => ({ ...prev, open: false }));
      setAnimeForm(null);
      setLiveForm(null);
      setResolveErr(null);
      return;
    }

    let cancelled = false;
    const tgt = adminEditorTarget;

    const hydrateTarget = async () => {
      setResolving(true);
      setResolveErr(null);
      try {
        if (tgt.kind === 'live') {
          const ch =
            (tgt.work as LiveChannel | undefined) ||
            liveChannels.find((c) => c.id === tgt.id || c.canonicalId === tgt.id);
          if (!cancelled) {
            setLiveForm({
              id: ch?.id || tgt.id,
              canonicalId: ch?.canonicalId || tgt.id,
              nameAr: ch?.nameAr || tgt.titleAr || '',
              nameEn: ch?.nameEn || tgt.titleEn || '',
              logoUrl: ch?.logoUrl || tgt.posterPath || '',
              country: ch?.country || 'INT',
              countryNameAr: ch?.countryNameAr || '',
              category: ch?.category || 'general',
              streamType: ch?.streamType || 'hls',
              streamUrl: ch?.streamUrl || ch?.servers?.[0]?.url || '',
              embedUrl: ch?.embedUrl || '',
              isActive: ch?.isActive !== false,
              manualLock: ch?.manualLock !== false,
              saving: false,
            });
          }
          return;
        }

        if (tgt.kind === 'anime') {
          const numAni = inferNumericTmdbId(tgt.id, tgt.anilistId);
          const existingLocal = animeList.find((a) => a.id === tgt.id || (numAni > 0 && a.anilistId === numAni));
          let resolved: AnimeItem | undefined = existingLocal;
          if (!resolved) {
            const lookup = await getFirestoreDocByCanonicalId('anime', tgt.id, numAni);
            if (lookup.exists && lookup.item) resolved = lookup.item as AnimeItem;
          }
          if (!resolved && numAni > 0) {
            const detResp = await fetch(`/api/anilist/details/${numAni}`);
            if (detResp.ok) {
              resolved = (await detResp.json()) as AnimeItem;
            }
          }
          if (!cancelled) {
            const canonicalId = resolved?.id || resolveCanonicalWorkId('anime', { id: tgt.id, anilistId: numAni });
            setAnimeForm({
              id: canonicalId || tgt.id,
              anilistId: Number(resolved?.anilistId || numAni || 0),
              titleAr: resolved?.titleAr || tgt.titleAr || '',
              titleEn: resolved?.titleEn || tgt.titleEn || '',
              titleRomaji: resolved?.titleRomaji || '',
              releaseYear: Number(resolved?.releaseYear || tgt.releaseYear || 2025),
              episodesCount: Number(resolved?.episodesCount || 12),
              genres: (resolved?.genres || []).join(', '),
              posterPath: resolved?.posterPath || tgt.posterPath || '',
              backdropPath: resolved?.backdropPath || tgt.backdropPath || '',
              overviewAr: resolved?.overviewAr || '',
              overviewEn: resolved?.overviewEn || '',
              trailerKey: resolved?.trailerKey || '',
              status: resolved?.status || tgt.status || 'Pending',
              saving: false,
            });
          }
          return;
        }

        // Movie or Series
        const numTmdb = inferNumericTmdbId(tgt.id, tgt.tmdbId);
        const existingInContext =
          tgt.kind === 'movie'
            ? movies.find((m) => m.id === tgt.id || (numTmdb > 0 && m.tmdbId === numTmdb))
            : series.find((s) => s.id === tgt.id || (numTmdb > 0 && s.tmdbId === numTmdb));

        if (existingInContext) {
          if (!cancelled) {
            setMsEditor({
              open: true,
              kind: tgt.kind,
              work: existingInContext,
              isPersisted: true,
            });
          }
          return;
        }

        const lookup = await getFirestoreDocByCanonicalId(tgt.kind, tgt.id, numTmdb);
        if (lookup.exists && lookup.item) {
          if (!cancelled) {
            setMsEditor({
              open: true,
              kind: tgt.kind,
              work: lookup.item as Movie | Series,
              isPersisted: true,
            });
          }
          return;
        }

        // Unimported external TMDB/Trakt work
        const canonicalId = resolveCanonicalWorkId(tgt.kind, { id: tgt.id, tmdbId: numTmdb });
        let det: Record<string, unknown> | null = null;
        if (numTmdb > 0) {
          const mediaType = tgt.kind === 'series' ? 'tv' : 'movie';
          const detResp = await fetch(`/api/tmdb/details/${mediaType}/${numTmdb}`).catch(() => null);
          if (detResp?.ok) det = (await detResp.json()) as Record<string, unknown>;
        }
        const provided = (tgt.work as Partial<Movie | Series> | undefined) || {};
        if (!cancelled) {
          if (tgt.kind === 'movie') {
            const hydrated: Movie = {
              id: canonicalId || tgt.id,
              tmdbId: Number(det?.tmdbId || numTmdb || 0),
              imdbId: String(det?.imdbId || provided.imdbId || ''),
              titleAr: String(det?.titleAr || provided.titleAr || tgt.titleAr || tgt.titleEn || ''),
              titleEn: String(det?.titleEn || provided.titleEn || tgt.titleEn || tgt.titleAr || ''),
              overviewAr: String(det?.overviewAr || provided.overviewAr || ''),
              overviewEn: String(det?.overviewEn || provided.overviewEn || ''),
              posterPath: String(det?.posterPath || provided.posterPath || tgt.posterPath || ''),
              backdropPath: String(det?.backdropPath || provided.backdropPath || tgt.backdropPath || ''),
              posterFallbackUrls: Array.isArray(det?.posterFallbackUrls) ? (det.posterFallbackUrls as string[]) : [],
              backdropFallbackUrls: Array.isArray(det?.backdropFallbackUrls) ? (det.backdropFallbackUrls as string[]) : [],
              releaseDate: String(det?.releaseDate || (provided as Movie).releaseDate || ''),
              releaseYear: Number(det?.releaseYear || provided.releaseYear || tgt.releaseYear || 2025),
              runtime: Number(det?.runtime || (provided as Movie).runtime || 105),
              voteAverage: Number(det?.voteAverage ?? provided.voteAverage ?? tgt.voteAverage ?? 0),
              popularity: Number(det?.popularity ?? provided.popularity ?? 10),
              originalLanguage: String(det?.originalLanguage || provided.originalLanguage || 'en'),
              countries: Array.isArray(det?.countries) ? (det.countries as string[]) : provided.countries || [],
              productionCountries: Array.isArray(det?.countries)
                ? (det.countries as string[]).join(', ')
                : provided.productionCountries || '',
              originRegion: ((det?.originRegion || provided.originRegion || 'foreign') as MovieRegion),
              genres: Array.isArray(det?.genres) ? (det.genres as string[]) : provided.genres || [],
              cast: Array.isArray(det?.cast) ? (det.cast as string[]) : provided.cast || [],
              castProfiles: Array.isArray(det?.castProfiles) ? det.castProfiles : provided.castProfiles || [],
              crewProfiles: Array.isArray(det?.crewProfiles) ? det.crewProfiles : provided.crewProfiles || [],
              director: String(det?.director || (provided as Movie).director || ''),
              writer: String(det?.writer || provided.writer || ''),
              productionCompany: String(det?.productionCompany || provided.productionCompany || ''),
              trailerKey: String(det?.trailerKey || provided.trailerKey || ''),
              trailers: Array.isArray(det?.trailers) ? det.trailers : provided.trailers || [],
              status: tgt.status || 'Pending',
              viewsCount: 0,
              isFeatured: false,
            };
            setMsEditor({ open: true, kind: 'movie', work: hydrated, isPersisted: false });
          } else {
            const hydrated: Series = {
              id: canonicalId || tgt.id,
              tmdbId: Number(det?.tmdbId || numTmdb || 0),
              imdbId: String(det?.imdbId || provided.imdbId || ''),
              titleAr: String(det?.titleAr || provided.titleAr || tgt.titleAr || tgt.titleEn || ''),
              titleEn: String(det?.titleEn || provided.titleEn || tgt.titleEn || tgt.titleAr || ''),
              overviewAr: String(det?.overviewAr || provided.overviewAr || ''),
              overviewEn: String(det?.overviewEn || provided.overviewEn || ''),
              posterPath: String(det?.posterPath || provided.posterPath || tgt.posterPath || ''),
              backdropPath: String(det?.backdropPath || provided.backdropPath || tgt.backdropPath || ''),
              posterFallbackUrls: Array.isArray(det?.posterFallbackUrls) ? (det.posterFallbackUrls as string[]) : [],
              backdropFallbackUrls: Array.isArray(det?.backdropFallbackUrls) ? (det.backdropFallbackUrls as string[]) : [],
              firstAirDate: String(det?.releaseDate || (provided as Series).firstAirDate || ''),
              releaseYear: Number(det?.releaseYear || provided.releaseYear || tgt.releaseYear || 2025),
              voteAverage: Number(det?.voteAverage ?? provided.voteAverage ?? tgt.voteAverage ?? 0),
              popularity: Number(det?.popularity ?? provided.popularity ?? 10),
              originalLanguage: String(det?.originalLanguage || provided.originalLanguage || 'en'),
              countries: Array.isArray(det?.countries) ? (det.countries as string[]) : provided.countries || [],
              productionCountries: Array.isArray(det?.countries)
                ? (det.countries as string[]).join(', ')
                : provided.productionCountries || '',
              originRegion: ((det?.originRegion || provided.originRegion || 'foreign') as SeriesRegion),
              genres: Array.isArray(det?.genres) ? (det.genres as string[]) : provided.genres || [],
              cast: Array.isArray(det?.cast) ? (det.cast as string[]) : provided.cast || [],
              castProfiles: Array.isArray(det?.castProfiles) ? det.castProfiles : provided.castProfiles || [],
              crewProfiles: Array.isArray(det?.crewProfiles) ? det.crewProfiles : provided.crewProfiles || [],
              creator: String(det?.creator || det?.director || (provided as Series).creator || ''),
              writer: String(det?.writer || provided.writer || ''),
              productionCompany: String(det?.productionCompany || provided.productionCompany || ''),
              seasonsCount: Number(det?.seasonsCount || (provided as Series).seasonsCount || 1),
              episodesCount: Number(det?.episodesCount || (provided as Series).episodesCount || 0),
              trailerKey: String(det?.trailerKey || provided.trailerKey || ''),
              trailers: Array.isArray(det?.trailers) ? det.trailers : provided.trailers || [],
              status: tgt.status || 'Pending',
              viewsCount: 0,
              isFeatured: false,
            };
            setMsEditor({ open: true, kind: 'series', work: hydrated, isPersisted: false });
          }
        }
      } catch (err) {
        if (!cancelled) {
          setResolveErr(err instanceof Error ? err.message : 'Failed loading editor');
        }
      } finally {
        if (!cancelled) setResolving(false);
      }
    };

    void hydrateTarget();
    return () => {
      cancelled = true;
    };
  }, [adminEditorTarget, isAdmin, user]);

  if (!isAdmin || !user) return null;

  const handleSaveAnime = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!animeForm) return;
    setAnimeForm((prev) => (prev ? { ...prev, saving: true } : prev));
    try {
      const savedId = await upsertAnimeRecord(
        {
          id: animeForm.id,
          anilistId: Number(animeForm.anilistId || 0),
          titleAr: animeForm.titleAr.trim() || animeForm.titleEn.trim(),
          titleEn: animeForm.titleEn.trim() || animeForm.titleAr.trim(),
          titleRomaji: animeForm.titleRomaji.trim(),
          overviewAr: animeForm.overviewAr.trim(),
          overviewEn: animeForm.overviewEn.trim(),
          posterPath: animeForm.posterPath.trim(),
          backdropPath: animeForm.backdropPath.trim(),
          releaseYear: Number(animeForm.releaseYear || 2025),
          episodesCount: Number(animeForm.episodesCount || 12),
          seasonsCount: 1,
          genres: animeForm.genres.split(',').map((g) => g.trim()).filter(Boolean),
          trailerKey: animeForm.trailerKey.trim(),
          status: animeForm.status,
          viewsCount: 0,
          isFeatured: false,
        },
        { isManualEdit: true }
      );
      invalidateFullAdminCatalogCache();
      setToastMsg(lang === 'ar' ? `تم حفظ الأنيمي (${savedId}) بنجاح.` : `Saved anime (${savedId}).`);
      closeAdminEditor();
    } catch (err) {
      setResolveErr(err instanceof Error ? err.message : 'Failed saving anime');
      setAnimeForm((prev) => (prev ? { ...prev, saving: false } : prev));
    }
  };

  const handleSaveLive = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!liveForm) return;
    setLiveForm((prev) => (prev ? { ...prev, saving: true } : prev));
    try {
      const token = await user.getIdToken();
      await saveLiveChannelRecord(
        {
          id: liveForm.id,
          canonicalId: liveForm.canonicalId,
          nameAr: liveForm.nameAr.trim() || liveForm.nameEn.trim(),
          nameEn: liveForm.nameEn.trim() || liveForm.nameAr.trim(),
          logoUrl: liveForm.logoUrl.trim(),
          country: liveForm.country.trim().toUpperCase() || 'INT',
          countryNameAr: liveForm.countryNameAr.trim(),
          category: liveForm.category,
          streamType: liveForm.streamType,
          streamUrl: liveForm.streamUrl.trim(),
          embedUrl: liveForm.embedUrl.trim(),
          isActive: liveForm.isActive,
          manualLock: liveForm.manualLock,
          isManual: true,
        },
        { adminToken: token }
      );
      invalidateFullAdminCatalogCache();
      await refreshLiveChannels();
      setToastMsg(lang === 'ar' ? `تم حفظ القناة المباشرة (${liveForm.nameAr || liveForm.nameEn}).` : 'Live channel updated.');
      closeAdminEditor();
    } catch (err) {
      setResolveErr(err instanceof Error ? err.message : 'Failed saving channel');
      setLiveForm((prev) => (prev ? { ...prev, saving: false } : prev));
    }
  };

  return (
    <>
      {toastMsg && (
        <div className="fixed bottom-20 lg:bottom-6 end-4 z-[60] px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-xs font-bold shadow-2xl">
          {toastMsg}
        </div>
      )}

      {resolving && adminEditorTarget && !msEditor.open && !animeForm && !liveForm && (
        <div className="fixed inset-0 z-[60] bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#121212] border border-white/15 rounded-2xl px-6 py-5 flex items-center gap-3 text-sm text-white">
            <Loader2 className="w-5 h-5 animate-spin text-[#E50914]" />
            <span>{lang === 'ar' ? 'جاري فتح المحرر الموحد...' : 'Opening unified editor...'}</span>
          </div>
        </div>
      )}

      {resolveErr && (
        <div className="fixed bottom-20 lg:bottom-6 start-4 z-[60] max-w-md px-4 py-3 rounded-xl bg-red-950 border border-red-500/40 text-xs text-red-200 flex items-center gap-3 shadow-2xl">
          <span className="flex-1">{resolveErr}</span>
          <button type="button" onClick={() => setResolveErr(null)} className="text-red-300 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <UnifiedContentEditorModal
        open={msEditor.open}
        lang={lang}
        adminUid={user.uid}
        getIdToken={() => user.getIdToken()}
        initialWork={msEditor.work}
        initialKind={msEditor.kind}
        isPersistedInFirestore={msEditor.isPersisted}
        categories={categories}
        customProfilesJson={settings.iframeProfilesJson}
        onApproveIframeHost={async (host, mode: Exclude<IframeCompatibilityMode, 'auto'>) => {
          const parsed = (() => {
            try {
              const arr = settings.iframeProfilesJson ? JSON.parse(settings.iframeProfilesJson) : [];
              return Array.isArray(arr) ? arr : [];
            } catch {
              return [];
            }
          })();
          const next = [
            ...parsed.filter((p: { host?: string }) => p.host !== host),
            { host, mode, updatedAt: new Date().toISOString() },
          ];
          await saveSystemSettings({ ...settings, iframeProfilesJson: JSON.stringify(next) });
        }}
        onClose={() => {
          setMsEditor((prev) => ({ ...prev, open: false }));
          closeAdminEditor();
        }}
        onSaved={(savedId, savedKind, action) => {
          invalidateFullAdminCatalogCache();
          setMsEditor((prev) => ({ ...prev, open: false }));
          closeAdminEditor();
          setToastMsg(
            action === 'publish'
              ? lang === 'ar'
                ? `تم حفظ ونشر العمل (${savedId}) بنجاح.`
                : `Saved & published (${savedId}).`
              : lang === 'ar'
                ? `تم حفظ التعديلات (${savedId}).`
                : `Saved (${savedId}).`
          );
          if (action === 'preview') {
            navigate({ page: 'details', contentType: savedKind, id: savedId });
          }
        }}
      />

      {animeForm && (
        <div className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveAnime}
            className="w-full max-w-2xl bg-[#121212] border border-white/15 rounded-2xl p-5 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#E50914]" />
                <span>{lang === 'ar' ? 'تعديل مباشر للأنيمي' : 'Quick Edit Anime'}</span>
              </h3>
              <button
                type="button"
                onClick={closeAdminEditor}
                className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-neutral-300"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-neutral-400">{lang === 'ar' ? 'العنوان العربي' : 'Arabic Title'}</span>
                <input
                  type="text"
                  value={animeForm.titleAr}
                  onChange={(e) => setAnimeForm({ ...animeForm, titleAr: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">{lang === 'ar' ? 'العنوان الإنجليزي' : 'English Title'}</span>
                <input
                  type="text"
                  value={animeForm.titleEn}
                  onChange={(e) => setAnimeForm({ ...animeForm, titleEn: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">{lang === 'ar' ? 'السنة' : 'Year'}</span>
                <input
                  type="number"
                  value={animeForm.releaseYear}
                  onChange={(e) => setAnimeForm({ ...animeForm, releaseYear: Number(e.target.value) || 2025 })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">{lang === 'ar' ? 'الحالة' : 'Status'}</span>
                <select
                  value={animeForm.status}
                  onChange={(e) => setAnimeForm({ ...animeForm, status: e.target.value as ContentStatus })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white"
                >
                  <option value="Available">Available</option>
                  <option value="Pending">Pending</option>
                  <option value="External">External</option>
                </select>
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className="text-neutral-400">{lang === 'ar' ? 'رابط البوستر' : 'Poster URL'}</span>
                <input
                  type="text"
                  value={animeForm.posterPath}
                  onChange={(e) => setAnimeForm({ ...animeForm, posterPath: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white font-mono"
                />
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className="text-neutral-400">{lang === 'ar' ? 'القصة بالعربية' : 'Arabic Overview'}</span>
                <textarea
                  rows={3}
                  value={animeForm.overviewAr}
                  onChange={(e) => setAnimeForm({ ...animeForm, overviewAr: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white"
                />
              </label>
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={() => {
                  closeAdminEditor();
                  navigate({ page: 'admin' });
                }}
                className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-white"
              >
                {lang === 'ar' ? 'فتح في لوحة الإدارة' : 'Open Admin Console'}
              </button>
              <button
                type="submit"
                disabled={animeForm.saving}
                className="px-5 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-xs font-bold text-white disabled:opacity-50"
              >
                {animeForm.saving ? '...' : lang === 'ar' ? 'حفظ الأنيمي' : 'Save Anime'}
              </button>
            </div>
          </form>
        </div>
      )}

      {liveForm && (
        <div className="fixed inset-0 z-[60] bg-black/85 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveLive}
            className="w-full max-w-2xl bg-[#121212] border border-white/15 rounded-2xl p-5 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Radio className="w-4 h-4 text-[#E50914]" />
                <span>{lang === 'ar' ? 'تعديل مباشر للقناة' : 'Quick Edit Live Channel'}</span>
              </h3>
              <button
                type="button"
                onClick={closeAdminEditor}
                className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-neutral-300"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-neutral-400">{lang === 'ar' ? 'اسم القناة (عربي)' : 'Channel Name (AR)'}</span>
                <input
                  type="text"
                  value={liveForm.nameAr}
                  onChange={(e) => setLiveForm({ ...liveForm, nameAr: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">{lang === 'ar' ? 'اسم القناة (إنجليزي)' : 'Channel Name (EN)'}</span>
                <input
                  type="text"
                  value={liveForm.nameEn}
                  onChange={(e) => setLiveForm({ ...liveForm, nameEn: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white"
                />
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">{lang === 'ar' ? 'نوع المصدر' : 'Stream Type'}</span>
                <select
                  value={liveForm.streamType}
                  onChange={(e) => setLiveForm({ ...liveForm, streamType: e.target.value as LiveStreamType })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white"
                >
                  <option value="hls">HLS (.m3u8)</option>
                  <option value="mp4">MP4 / Video</option>
                  <option value="embed">Iframe Embed</option>
                  <option value="youtube">YouTube Live</option>
                  <option value="dash">DASH (.mpd)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-neutral-400">{lang === 'ar' ? 'التصنيف' : 'Category'}</span>
                <select
                  value={liveForm.category}
                  onChange={(e) => setLiveForm({ ...liveForm, category: e.target.value as LiveChannelCategory })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white"
                >
                  <option value="general">General</option>
                  <option value="news">News</option>
                  <option value="sports">Sports</option>
                  <option value="movies">Movies</option>
                  <option value="kids">Kids</option>
                  <option value="documentary">Documentary</option>
                  <option value="music">Music</option>
                  <option value="religious">Religious</option>
                </select>
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className="text-neutral-400">{lang === 'ar' ? 'رابط البث الأساسي (Stream URL)' : 'Primary Stream URL'}</span>
                <input
                  type="text"
                  dir="ltr"
                  value={liveForm.streamUrl}
                  onChange={(e) => setLiveForm({ ...liveForm, streamUrl: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white font-mono"
                />
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className="text-neutral-400">{lang === 'ar' ? 'رابط التضمين (Embed URL اختياري)' : 'Embed URL (Optional)'}</span>
                <input
                  type="text"
                  dir="ltr"
                  value={liveForm.embedUrl}
                  onChange={(e) => setLiveForm({ ...liveForm, embedUrl: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white font-mono"
                />
              </label>
              <label className="space-y-1 sm:col-span-2">
                <span className="text-neutral-400">{lang === 'ar' ? 'شعار القناة (Logo URL)' : 'Logo URL'}</span>
                <input
                  type="text"
                  dir="ltr"
                  value={liveForm.logoUrl}
                  onChange={(e) => setLiveForm({ ...liveForm, logoUrl: e.target.value })}
                  className="w-full bg-[#080808] border border-white/15 rounded-lg px-3 py-2 text-white font-mono"
                />
              </label>
              <label className="flex items-center gap-2 text-neutral-200">
                <input
                  type="checkbox"
                  checked={liveForm.isActive}
                  onChange={(e) => setLiveForm({ ...liveForm, isActive: e.target.checked })}
                  className="accent-[#E50914]"
                />
                <span>{lang === 'ar' ? 'القناة مفعّلة ومنشورة' : 'Channel Active'}</span>
              </label>
              <label className="flex items-center gap-2 text-neutral-200">
                <input
                  type="checkbox"
                  checked={liveForm.manualLock}
                  onChange={(e) => setLiveForm({ ...liveForm, manualLock: e.target.checked })}
                  className="accent-[#D4AF37]"
                />
                <span>{lang === 'ar' ? 'حماية التعديل اليدوي من الاستبدال' : 'Lock Manual Overrides'}</span>
              </label>
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-white/10">
              <button
                type="button"
                onClick={() => {
                  closeAdminEditor();
                  navigate({ page: 'admin' });
                }}
                className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 text-xs text-white"
              >
                {lang === 'ar' ? 'فتح مركز القنوات الكامل' : 'Open Live TV Center'}
              </button>
              <button
                type="submit"
                disabled={liveForm.saving}
                className="px-5 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-xs font-bold text-white disabled:opacity-50"
              >
                {liveForm.saving ? '...' : lang === 'ar' ? 'حفظ القناة' : 'Save Channel'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
};
