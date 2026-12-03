import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Calendar, Film, Loader2, MapPin, Star, User } from 'lucide-react';
import { MediaCard } from '../components/MediaCard';
import { SmartImage, upgradeTmdbImageSize } from '../components/SmartImage';
import { useApp } from '../context/AppContext';
import { fetchActorProfile } from '../services/firestoreService';
import type { ActorProfile, ContentStatus } from '../types/streaming';

interface ActorPageProps {
  actorId: string;
  actorName?: string;
}

interface TmdbKnownForWork {
  id?: string;
  tmdbId?: number;
  mediaType: 'movie' | 'tv';
  title?: string;
  titleAr?: string;
  titleEn?: string;
  posterPath?: string;
  backdropPath?: string;
  releaseYear?: number;
  voteAverage?: number;
  character?: string;
}

interface PersonApiPayload extends ActorProfile {
  knownFor?: TmdbKnownForWork[];
}

export const ActorPage: React.FC<ActorPageProps> = ({ actorId, actorName }) => {
  const { lang, movies, series, animeList, navigate } = useApp();
  const [profile, setProfile] = useState<PersonApiPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const decodedName = useMemo(() => {
    if (actorName) return actorName;
    if (!actorId.startsWith('tmdb_person_') && !/^\d+$/.test(actorId)) {
      try {
        return decodeURIComponent(actorId).replace(/[-_]/g, ' ');
      } catch {
        return actorId;
      }
    }
    return '';
  }, [actorId, actorName]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);

    async function load() {
      let cachedDoc: ActorProfile | null = null;
      try {
        cachedDoc = await fetchActorProfile(actorId);
        if (active && cachedDoc) {
          setProfile(cachedDoc);
        }
      } catch {
        // ignore cache error
      }

      try {
        const cleanId = actorId.replace(/^tmdb_person_/, '');
        const isNumericId = /^\d+$/.test(cleanId);
        const searchName = decodedName || cachedDoc?.name || '';
        const query = searchName ? `?name=${encodeURIComponent(searchName)}` : '';
        const target = isNumericId ? cleanId : '0';
        const resp = await fetch(`/api/tmdb/person/${encodeURIComponent(target)}${query}`);
        if (resp.ok) {
          const apiData = (await resp.json()) as PersonApiPayload;
          if (active) {
            setProfile((prev) => ({
              ...(prev || {}),
              ...apiData,
            }));
          }
        } else if (!cachedDoc && !searchName) {
          if (active) setError(lang === 'ar' ? 'تعذر تحميل بيانات الفنان.' : 'Failed to load actor profile.');
        }
      } catch (err) {
        if (!cachedDoc && active) {
          setError(err instanceof Error ? err.message : 'Failed to load actor');
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    void load();
    return () => {
      active = false;
    };
  }, [actorId, decodedName, lang]);

  // Match all works inside our local Firestore catalog
  const catalogWorks = useMemo(() => {
    const cleanNumeric = Number(actorId.replace(/^tmdb_person_/, '')) || profile?.tmdbPersonId || 0;
    const matchNames = new Set(
      [decodedName, profile?.name, profile?.nameAr]
        .map((n) => (n || '').trim().toLowerCase())
        .filter(Boolean)
    );

    const hasPerson = (
      cast?: string[],
      castProfiles?: Array<{ tmdbPersonId?: number; name?: string; nameAr?: string }>,
      crewProfiles?: Array<{ tmdbPersonId?: number; name?: string; nameAr?: string }>,
      director?: string,
      writer?: string
    ) => {
      const profiles = [...(Array.isArray(castProfiles) ? castProfiles : []), ...(Array.isArray(crewProfiles) ? crewProfiles : [])];
      if (cleanNumeric > 0 && profiles.length > 0) {
        if (profiles.some((cp) => Number(cp.tmdbPersonId) === cleanNumeric)) return true;
      }
      if (matchNames.size > 0 && profiles.length > 0) {
        if (
          profiles.some(
            (cp) =>
              (cp.name && matchNames.has(cp.name.toLowerCase())) ||
              (cp.nameAr && matchNames.has(cp.nameAr.toLowerCase()))
          )
        ) {
          return true;
        }
      }
      if (matchNames.size > 0 && Array.isArray(cast)) {
        if (cast.some((c) => matchNames.has(c.trim().toLowerCase()))) return true;
      }
      if (matchNames.size > 0) {
        const crewNames = [director || '', writer || '']
          .flatMap((s) => s.split(/[,،/]/))
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
        if (crewNames.some((n) => matchNames.has(n))) return true;
      }
      return false;
    };

    const matchedMovies = movies
      .filter((m) => !m.isDraft && hasPerson(m.cast, m.castProfiles, m.crewProfiles, m.director, m.writer))
      .map((m) => ({
        id: m.id,
        tmdbId: m.tmdbId,
        contentType: 'movie' as const,
        titleAr: m.titleAr,
        titleEn: m.titleEn,
        backdropPath: m.backdropPath,
        posterPath: m.posterPath,
        releaseYear: m.releaseYear,
        voteAverage: m.voteAverage || 0,
        status: m.status as ContentStatus | undefined,
      }));

    const matchedSeries = series
      .filter((s) => !s.isDraft && hasPerson(s.cast, s.castProfiles, s.crewProfiles, s.creator, s.writer))
      .map((s) => ({
        id: s.id,
        tmdbId: s.tmdbId,
        contentType: 'series' as const,
        titleAr: s.titleAr,
        titleEn: s.titleEn,
        backdropPath: s.backdropPath,
        posterPath: s.posterPath,
        releaseYear: s.releaseYear,
        voteAverage: s.voteAverage || 0,
        status: s.status as ContentStatus | undefined,
      }));

    const matchedAnime = animeList
      .filter((a) => !a.isDraft && hasPerson(undefined, a.castProfiles, a.crewProfiles))
      .map((a) => ({
        id: a.id,
        tmdbId: 0,
        contentType: 'anime' as const,
        titleAr: a.titleAr,
        titleEn: a.titleEn,
        backdropPath: a.backdropPath,
        posterPath: a.posterPath,
        releaseYear: a.releaseYear,
        voteAverage: a.voteAverage || 0,
        status: a.status as ContentStatus | undefined,
      }));

    return [...matchedMovies, ...matchedSeries, ...matchedAnime].sort((a, b) => b.releaseYear - a.releaseYear);
  }, [actorId, decodedName, profile?.tmdbPersonId, profile?.name, profile?.nameAr, movies, series, animeList]);

  const externalKnownFor = useMemo(() => {
    const existingKeys = new Set(
      catalogWorks.filter((w) => w.tmdbId > 0).map((w) => `${w.contentType === 'series' ? 'tv' : 'movie'}:${w.tmdbId}`)
    );
    return (profile?.knownFor || []).filter((w) => !existingKeys.has(`${w.mediaType}:${w.tmdbId}`));
  }, [profile?.knownFor, catalogWorks]);

  const displayName =
    (lang === 'ar' ? profile?.nameAr || profile?.name : profile?.name || profile?.nameAr) ||
    decodedName ||
    actorId;
  const secondaryName = lang === 'ar' ? profile?.name : profile?.nameAr;
  const bio = lang === 'ar' ? profile?.biographyAr || profile?.biography : profile?.biography || profile?.biographyAr;

  return (
    <main className="min-h-screen bg-[#080808] pt-24 pb-24 max-w-[1440px] mx-auto px-4 sm:px-8 space-y-10">
      <div>
        <button
          type="button"
          onClick={() => window.history.back()}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-semibold text-white transition-colors"
        >
          {lang === 'ar' ? <ArrowRight className="w-4 h-4" /> : <ArrowLeft className="w-4 h-4" />}
          <span>{lang === 'ar' ? 'رجوع' : 'Back'}</span>
        </button>
      </div>

      {loading && !profile ? (
        <div className="bg-[#121212] rounded-2xl p-10 flex items-center justify-center gap-3 text-neutral-300">
          <Loader2 className="w-6 h-6 animate-spin text-[#E50914]" />
          <span className="text-sm">{lang === 'ar' ? 'جاري تحميل ملف الفنان...' : 'Loading actor profile...'}</span>
        </div>
      ) : (
        <section className="bg-[#121212] border border-white/10 rounded-2xl p-6 sm:p-8 flex flex-col md:flex-row gap-7 items-start">
          <div className="w-40 sm:w-52 aspect-[3/4] rounded-2xl overflow-hidden bg-[#1a1a1a] border border-white/10 shrink-0 flex items-center justify-center">
            {profile?.profilePath ? (
              <SmartImage
                src={upgradeTmdbImageSize(profile.profilePath, 'w342')}
                priority="high"
                widths={['w185', 'w342', 'w500']}
                sizes="(max-width: 640px) 160px, 210px"
                alt={displayName}
                fallbackTitle={displayName}
                objectPosition="center top"
                className="w-full h-full"
              />
            ) : (
              <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#1f0c10] to-[#0b0b0b] text-neutral-400">
                <User className="w-12 h-12 text-[#E50914]/70" />
                <span className="text-xl font-bold text-white/70">{displayName.slice(0, 2).toUpperCase()}</span>
              </div>
            )}
          </div>

          <div className="flex-1 space-y-4">
            <div>
              <h1 className="text-2xl sm:text-4xl font-extrabold text-white">{displayName}</h1>
              {secondaryName && secondaryName !== displayName && (
                <p className="text-sm text-neutral-400 mt-1">{secondaryName}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-4 text-xs text-neutral-300">
              {profile?.knownForDepartment && (
                <span className="px-2.5 py-1 rounded-lg bg-white/10 font-semibold text-[#D4AF37]">
                  {profile.knownForDepartment}
                </span>
              )}
              {profile?.birthday && (
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Calendar className="w-3.5 h-3.5 text-neutral-400" />
                  <span>{profile.birthday}{profile.deathday ? ` — ${profile.deathday}` : ''}</span>
                </span>
              )}
              {profile?.placeOfBirth && (
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-neutral-400" />
                  <span>{profile.placeOfBirth}</span>
                </span>
              )}
            </div>

            {bio ? (
              <p className="text-sm text-neutral-300 leading-relaxed max-w-3xl whitespace-pre-line">
                {bio}
              </p>
            ) : (
              <p className="text-xs text-neutral-500">
                {error || (lang === 'ar' ? 'السيرة الذاتية غير متوفرة حالياً.' : 'Biography is not currently available.')}
              </p>
            )}
          </div>
        </section>
      )}

      {/* Works Available in CineMax Library */}
      {catalogWorks.length > 0 && (
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-lg sm:text-xl font-bold text-white flex items-center gap-2">
              <Film className="w-5 h-5 text-[#E50914]" />
              <span>
                {lang === 'ar'
                  ? `أعماله المتوفرة في المنصة (${catalogWorks.length})`
                  : `Available in CineMax Library (${catalogWorks.length})`}
              </span>
            </h2>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
            {catalogWorks.map((w) => (
              <MediaCard
                key={`${w.contentType}_${w.id}`}
                fluid
                id={w.id}
                contentType={w.contentType}
                titleAr={w.titleAr}
                titleEn={w.titleEn}
                backdropPath={w.backdropPath}
                posterPath={w.posterPath}
                releaseYear={w.releaseYear}
                voteAverage={w.voteAverage}
                status={w.status}
              />
            ))}
          </div>
        </section>
      )}

      {/* Additional Filmography from TMDB */}
      {externalKnownFor.length > 0 && (
        <section className="space-y-4">
          <h2 className="text-lg sm:text-xl font-bold text-white flex items-center gap-2">
            <Star className="w-5 h-5 text-[#D4AF37]" />
            <span>
              {lang === 'ar' ? 'أبرز الأعمال العالمية (TMDB)' : 'Notable Filmography (TMDB)'}
            </span>
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4">
            {externalKnownFor.map((w) => {
              const targetId = w.mediaType === 'tv' ? `tmdb_series_${w.tmdbId}` : `tmdb_movie_${w.tmdbId}`;
              const targetType = w.mediaType === 'tv' ? 'series' : 'movie';
              return (
                <MediaCard
                  key={`${w.mediaType}_${w.tmdbId}`}
                  fluid
                  id={targetId}
                  contentType={targetType}
                  titleAr={w.titleAr || w.title || ''}
                  titleEn={w.titleEn || w.title || ''}
                  backdropPath={w.backdropPath}
                  posterPath={w.posterPath}
                  releaseYear={w.releaseYear || 0}
                  voteAverage={w.voteAverage || 0}
                  subtitleLabel={w.character ? w.character : undefined}
                />
              );
            })}
          </div>
        </section>
      )}

      {!loading && catalogWorks.length === 0 && externalKnownFor.length === 0 && (
        <div className="bg-[#121212] rounded-2xl p-10 text-center text-sm text-neutral-400">
          {lang === 'ar' ? 'لا توجد أعمال مرتبطة بهذا الفنان حتى الآن.' : 'No linked works found for this actor yet.'}
        </div>
      )}
    </main>
  );
};
