import React, { useEffect, useState } from 'react';
import { Filter, Sparkles } from 'lucide-react';
import { MediaCard } from '../components/MediaCard';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';
import type { AnimeItem } from '../types/streaming';

interface AnimeSectionsPayload {
  sections: {
    latest: AnimeItem[];
    season2026: AnimeItem[];
    trending: AnimeItem[];
    airing: AnimeItem[];
    action: AnimeItem[];
    adventure: AnimeItem[];
    fantasy: AnimeItem[];
    romance: AnimeItem[];
    comedy: AnimeItem[];
    movies: AnimeItem[];
    classic: AnimeItem[];
  };
}

const ANIME_GENRES = ['Action', 'Adventure', 'Fantasy', 'Romance', 'Comedy', 'Sci-Fi', 'Drama', 'Mystery'];

export const AnimePage: React.FC<{ initialGenre?: string }> = ({ initialGenre }) => {
  const { lang, animeList } = useApp();
  const [sections, setSections] = useState<AnimeSectionsPayload['sections'] | null>(null);
  const [loading, setLoading] = useState(true);

  const [selectedGenre, setSelectedGenre] = useState(initialGenre || '');
  const [selectedFormat, setSelectedFormat] = useState('');
  const [selectedYear, setSelectedYear] = useState('');
  const [filteredItems, setFilteredItems] = useState<AnimeItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState(false);

  const isFiltered = Boolean(selectedGenre || selectedFormat || selectedYear);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch('/api/anilist/sections')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Failed'))))
      .then((data: AnimeSectionsPayload) => {
        if (!cancelled) setSections(data.sections);
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!isFiltered) return;
    let cancelled = false;
    setLoading(true);
    const params = new URLSearchParams({
      page: String(page),
      perPage: '24',
    });
    if (selectedGenre) params.set('genre', selectedGenre);
    if (selectedFormat) params.set('format', selectedFormat);
    if (selectedYear) params.set('year', selectedYear);

    fetch(`/api/anilist/discover?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('Failed'))))
      .then((data: { results: AnimeItem[]; pageInfo?: { hasNextPage: boolean } }) => {
        if (!cancelled) {
          setFilteredItems(data.results || []);
          setHasNextPage(Boolean(data.pageInfo?.hasNextPage));
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isFiltered, selectedGenre, selectedFormat, selectedYear, page]);

  // Helper to resolve Firestore playable status for matching AniList items
  const resolveStatus = (item: AnimeItem) => {
    const saved = animeList.find((a) => a.anilistId === item.anilistId || a.id === item.id);
    return saved?.status || item.status || 'Unavailable';
  };

  const renderSection = (title: string, items: AnimeItem[]) => {
    if (!items || items.length === 0) return null;
    return (
      <section className="space-y-4">
        <h2 className="text-lg sm:text-xl font-bold text-white">{title}</h2>
        <div className="flex items-start gap-4 overflow-x-auto no-scrollbar pb-2">
          {items.map((a) => (
            <MediaCard
              key={a.id}
              id={a.id}
              contentType="anime"
              titleAr={a.titleAr || a.titleEn}
              titleEn={a.titleEn || a.titleAr}
              posterPath={a.posterPath}
              backdropPath={a.backdropPath}
              releaseYear={a.releaseYear}
              voteAverage={a.voteAverage}
              status={resolveStatus(a)}
            />
          ))}
        </div>
      </section>
    );
  };

  return (
    <main className="min-h-screen bg-[#080808] pt-24 pb-20 px-4 sm:px-8">
      <div className="max-w-[1440px] mx-auto space-y-10">
        {/* Header & Filter Bar */}
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-white/10 pb-6">
          <div className="space-y-1.5">
            <div className="inline-flex items-center gap-2 text-[#D4AF37] text-xs font-bold">
              <Sparkles className="w-4 h-4" />
              <span>AniList Anime Hub</span>
            </div>
            <h1 className="text-2xl sm:text-4xl font-extrabold text-white">{t(lang, 'animePageTitle')}</h1>
            <p className="text-xs sm:text-sm text-neutral-400">{t(lang, 'animePageSubtitle')}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="inline-flex items-center gap-1.5 text-xs text-neutral-400 me-1">
              <Filter className="w-3.5 h-3.5" />
            </div>
            <select
              value={selectedGenre}
              onChange={(e) => {
                setSelectedGenre(e.target.value);
                setPage(1);
              }}
              className="bg-[#141414] border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none"
            >
              <option value="">{t(lang, 'filtersGenre')}: {t(lang, 'filtersAll')}</option>
              {ANIME_GENRES.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>

            <select
              value={selectedFormat}
              onChange={(e) => {
                setSelectedFormat(e.target.value);
                setPage(1);
              }}
              className="bg-[#141414] border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none"
            >
              <option value="">{t(lang, 'filtersType')}: {t(lang, 'filtersAll')}</option>
              <option value="TV">TV Series</option>
              <option value="MOVIE">Anime Movie</option>
              <option value="OVA">OVA</option>
              <option value="ONA">ONA</option>
            </select>

            <select
              value={selectedYear}
              onChange={(e) => {
                setSelectedYear(e.target.value);
                setPage(1);
              }}
              className="bg-[#141414] border border-white/10 rounded-lg px-3 py-2 text-xs text-white focus:outline-none"
            >
              <option value="">{t(lang, 'filtersYear')}: {t(lang, 'filtersAll')}</option>
              {[2026, 2025, 2024, 2023, 2022, 2020, 2015, 2010].map((y) => (
                <option key={y} value={String(y)}>{y}</option>
              ))}
            </select>

            {isFiltered && (
              <button
                type="button"
                onClick={() => {
                  setSelectedGenre('');
                  setSelectedFormat('');
                  setSelectedYear('');
                  setPage(1);
                }}
                className="px-3 py-2 rounded-lg bg-white/10 hover:bg-white/20 text-xs text-white"
              >
                {t(lang, 'filtersAll')}
              </button>
            )}
          </div>
        </div>

        {/* Admin Saved Playable Anime Section */}
        {animeList.filter((a) => a.status === 'Available').length > 0 && !isFiltered && (
          <section className="space-y-4">
            <h2 className="text-lg sm:text-xl font-bold text-white">
              {lang === 'ar' ? 'أنيمي متاح للمشاهدة المباشرة' : 'Available to Stream Now'}
            </h2>
            <div className="flex items-start gap-4 overflow-x-auto no-scrollbar pb-2">
              {animeList
                .filter((a) => a.status === 'Available')
                .map((a) => (
                  <MediaCard
                    key={a.id}
                    id={a.id}
                    contentType="anime"
                    titleAr={a.titleAr || a.titleEn}
                    titleEn={a.titleEn || a.titleAr}
                    posterPath={a.posterPath}
                    backdropPath={a.backdropPath}
                    releaseYear={a.releaseYear}
                    voteAverage={a.voteAverage}
                    status={a.status}
                  />
                ))}
            </div>
          </section>
        )}

        {loading && !sections && (
          <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-4">
            {Array.from({ length: 12 }).map((_, idx) => (
              <div key={idx} className="aspect-[2/3] rounded-lg cinemax-shimmer" />
            ))}
          </div>
        )}

        {isFiltered ? (
          <div className="space-y-6">
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
              {filteredItems.map((a) => (
                <MediaCard
                  key={a.id}
                  id={a.id}
                  contentType="anime"
                  titleAr={a.titleAr || a.titleEn}
                  titleEn={a.titleEn || a.titleAr}
                  posterPath={a.posterPath}
                  backdropPath={a.backdropPath}
                  releaseYear={a.releaseYear}
                  voteAverage={a.voteAverage}
                  status={resolveStatus(a)}
                  fluid
                />
              ))}
            </div>

            <div className="flex items-center justify-center gap-3 pt-4">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="px-4 py-2 rounded-lg bg-[#161616] text-xs font-semibold text-white disabled:opacity-40"
              >
                {t(lang, 'prevPage')}
              </button>
              <span className="text-xs text-neutral-400 tabular-nums">
                {t(lang, 'pageOf')} {page}
              </span>
              <button
                type="button"
                disabled={!hasNextPage}
                onClick={() => setPage((p) => p + 1)}
                className="px-4 py-2 rounded-lg bg-[#161616] text-xs font-semibold text-white disabled:opacity-40"
              >
                {t(lang, 'nextPage')}
              </button>
            </div>
          </div>
        ) : (
          sections && (
            <div className="space-y-10">
              {renderSection(t(lang, 'animeLatest'), sections.latest)}
              {renderSection(t(lang, 'animeSeason2026'), sections.season2026)}
              {renderSection(t(lang, 'animeTrending'), sections.trending)}
              {renderSection(t(lang, 'animeAiring'), sections.airing)}
              {renderSection(t(lang, 'animeAction'), sections.action)}
              {renderSection(t(lang, 'animeAdventure'), sections.adventure)}
              {renderSection(t(lang, 'animeFantasy'), sections.fantasy)}
              {renderSection(t(lang, 'animeRomance'), sections.romance)}
              {renderSection(t(lang, 'animeComedy'), sections.comedy)}
              {renderSection(t(lang, 'animeMovies'), sections.movies)}
              {renderSection(t(lang, 'animeClassic'), sections.classic)}
            </div>
          )
        )}
      </div>
    </main>
  );
};
