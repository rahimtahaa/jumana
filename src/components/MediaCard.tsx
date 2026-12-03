import React from 'react';
import { Edit3, Info, Play, Star } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';
import type { ContentStatus } from '../types/streaming';
import { getEffectiveNetworkTier } from '../lib/imageMetrics';
import { buildTmdbSrcSet, SmartImage, upgradeTmdbImageSize } from './SmartImage';

interface MediaCardProps {
  id: string;
  contentType: 'movie' | 'series' | 'anime' | 'live';
  titleAr: string;
  titleEn: string;
  backdropPath?: string;
  posterPath?: string;
  releaseYear?: number;
  voteAverage?: number;
  status?: ContentStatus;
  progressPercent?: number;
  subtitleLabel?: string;
  rankBadge?: number;
  statusBadge?: string;
  fluid?: boolean;
  priority?: 'high' | 'normal' | 'low';
}

export const MediaCard: React.FC<MediaCardProps> = ({
  id,
  contentType,
  titleAr,
  titleEn,
  backdropPath,
  posterPath,
  releaseYear,
  voteAverage,
  status,
  progressPercent,
  subtitleLabel,
  rankBadge,
  statusBadge,
  fluid = false,
  priority = 'normal',
}) => {
  const { lang, isAdmin, openAdminEditor, navigate } = useApp();
  const title = lang === 'ar' ? titleAr || titleEn : titleEn || titleAr;

  // Network-aware responsive 2:3 poster artwork (w185 on slow connections, w342 default, srcSet w185/w342/w500)
  const netTier = getEffectiveNetworkTier();
  const rawPrimary = posterPath || backdropPath;
  const primaryPoster = upgradeTmdbImageSize(rawPrimary, netTier === 'slow' ? 'w185' : 'w342');
  const posterSrcSet = buildTmdbSrcSet(rawPrimary, ['w185', 'w342', 'w500']);
  const fallbackPoster = upgradeTmdbImageSize(backdropPath || posterPath, 'w342');

  const cardInner = (
    <button
      type="button"
      data-tv-focus="true"
      onClick={() =>
        contentType === 'live'
          ? navigate({ page: 'watchLive', channelId: id })
          : navigate({ page: 'details', contentType, id })
      }
      className={`group flex flex-col text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E50914] rounded-lg ${
        fluid || isAdmin ? 'w-full' : 'flex-shrink-0 w-[148px] sm:w-[175px] lg:w-[198px]'
      }`}
    >
      {/* Clean Vertical 2:3 Poster Frame */}
      <div className="relative w-full aspect-[2/3] rounded-lg overflow-hidden bg-[#121212] cinema-card-shadow transition-transform duration-300 group-hover:scale-[1.04]">
        <SmartImage
          src={primaryPoster}
          srcSet={posterSrcSet}
          widths={['w185', 'w342', 'w500']}
          sizes="(max-width: 640px) 150px, 200px"
          priority={priority}
          fallbackSrc={fallbackPoster}
          alt={title}
          fallbackTitle={title}
          objectPosition="center top"
          className="w-full h-full"
          imgClassName="transition-transform duration-500 group-hover:scale-105"
        />

        {/* Truthful Top Status / Rank Badges (no fabricated 4K/HD claims) */}
        {(typeof rankBadge === 'number' && rankBadge > 0) || statusBadge || status === 'Available' ? (
          <div className="pointer-events-none absolute top-2 inset-x-2 flex items-center justify-between gap-1.5 z-10">
            {typeof rankBadge === 'number' && rankBadge > 0 ? (
              <span className="px-2 py-0.5 rounded bg-[#E50914] text-white text-[11px] font-black tabular-nums shadow">
                #{rankBadge}
              </span>
            ) : (
              <span />
            )}

            {statusBadge ? (
              <span className="px-2 py-0.5 rounded bg-black/75 border border-white/15 text-[10px] font-bold text-[#D4AF37] backdrop-blur-sm">
                {statusBadge}
              </span>
            ) : status === 'Available' ? (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-black/75 border border-emerald-500/35 text-[10px] font-bold text-emerald-300 backdrop-blur-sm">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                <span>{t(lang, 'availableBadge')}</span>
              </span>
            ) : null}
          </div>
        ) : null}

        {/* Subtle Hover Gradient + Action Reveal (does not clutter resting artwork) */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/25 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-250 flex flex-col justify-between p-3">
          <div className="flex items-center justify-end">
            {voteAverage && voteAverage > 0 ? (
              <span className="inline-flex items-center gap-1 text-xs font-bold text-[#D4AF37] bg-black/65 px-2 py-0.5 rounded backdrop-blur-sm tabular-nums">
                <Star className="w-3 h-3 fill-current" />
                {voteAverage.toFixed(1)}
              </span>
            ) : null}
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-white">
              {status === 'Available' ? (
                <>
                  <span className="w-8 h-8 rounded-full bg-[#E50914] flex items-center justify-center shadow-lg">
                    <Play className="w-3.5 h-3.5 fill-current ms-0.5" />
                  </span>
                  <span>{t(lang, 'watchNow')}</span>
                </>
              ) : (
                <>
                  <span className="w-8 h-8 rounded-full bg-white/20 backdrop-blur-sm flex items-center justify-center">
                    <Info className="w-3.5 h-3.5" />
                  </span>
                  <span>{t(lang, 'moreInfo')}</span>
                </>
              )}
            </span>
          </div>
        </div>

        {/* Continue Watching Progress Bar */}
        {typeof progressPercent === 'number' && progressPercent > 0 && (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-white/20">
            <div
              className="h-full bg-[#E50914]"
              style={{ width: `${Math.min(100, Math.max(4, progressPercent))}%` }}
            />
          </div>
        )}
      </div>

      {/* Crisp Metadata Caption Below Poster */}
      <div className="pt-2.5 px-0.5 space-y-0.5 w-full">
        <h3 className="text-xs sm:text-[13px] font-semibold text-neutral-100 group-hover:text-white truncate transition-colors">
          {title}
        </h3>
        <p className="text-[11px] text-neutral-400 truncate tabular-nums">
          {subtitleLabel ? (
            subtitleLabel
          ) : (
            <>
              {releaseYear || ''}
              {voteAverage && voteAverage > 0 ? (
                <>
                  {releaseYear ? ' · ' : ''}
                  <span className="text-[#D4AF37]">★ {voteAverage.toFixed(1)}</span>
                </>
              ) : null}
            </>
          )}
        </p>
      </div>
    </button>
  );

  if (!isAdmin) return cardInner;

  return (
    <div
      className={`relative group/admincard ${
        fluid ? 'w-full' : 'flex-shrink-0 w-[148px] sm:w-[175px] lg:w-[198px]'
      }`}
    >
      {cardInner}
      <button
        type="button"
        title={lang === 'ar' ? 'تعديل مباشر' : 'Quick Edit'}
        aria-label={lang === 'ar' ? `تعديل ${title}` : `Edit ${title}`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          openAdminEditor({
            kind: contentType,
            id,
            titleAr,
            titleEn,
            posterPath,
            backdropPath,
            releaseYear,
            voteAverage,
            status,
          });
        }}
        className="absolute top-2 start-2 z-20 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-black/85 hover:bg-[#E50914] border border-white/25 text-white text-[10px] font-bold shadow-lg opacity-90 sm:opacity-0 sm:group-hover/admincard:opacity-100 focus-visible:opacity-100 transition-all"
      >
        <Edit3 className="w-3 h-3" />
        <span className="hidden sm:inline">{lang === 'ar' ? 'تعديل' : 'Edit'}</span>
      </button>
    </div>
  );
};
