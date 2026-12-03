import React, { useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';

interface MediaRowProps {
  title: string;
  onViewAll?: () => void;
  children: React.ReactNode;
}

export const MediaRow: React.FC<MediaRowProps> = ({ title, onViewAll, children }) => {
  const { lang } = useApp();
  const scrollRef = useRef<HTMLDivElement>(null);

  const scrollByAmount = (direction: 'prev' | 'next') => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = Math.max(320, el.clientWidth * 0.8);
    const delta = direction === 'next' ? distance : -distance;
    el.scrollBy({
      left: lang === 'ar' ? -delta : delta,
      behavior: 'smooth',
    });
  };

  return (
    <section className="relative py-5 max-w-[1440px] mx-auto px-4 sm:px-8 group/row">
      <div className="flex items-center justify-between gap-4 mb-4">
        <h2 className="text-base sm:text-xl font-bold text-white tracking-tight">{title}</h2>
        <div className="flex items-center gap-3">
          {onViewAll && (
            <button
              type="button"
              onClick={onViewAll}
              className="flex items-center gap-1 text-xs font-semibold text-neutral-400 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              <span>{t(lang, 'viewAll')}</span>
              {lang === 'ar' ? <ChevronLeft className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
            </button>
          )}
          <div className="hidden sm:flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => scrollByAmount('prev')}
              aria-label="Previous"
              className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/15 text-neutral-300 hover:text-white flex items-center justify-center transition-colors"
            >
              {lang === 'ar' ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
            </button>
            <button
              type="button"
              onClick={() => scrollByAmount('next')}
              aria-label="Next"
              className="w-8 h-8 rounded-full bg-white/5 hover:bg-white/15 text-neutral-300 hover:text-white flex items-center justify-center transition-colors"
            >
              {lang === 'ar' ? <ChevronLeft className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>

      <div
        ref={scrollRef}
        className="flex items-start gap-3.5 sm:gap-4 lg:gap-5 overflow-x-auto no-scrollbar pb-2 pt-1 scroll-smooth"
      >
        {children}
      </div>
    </section>
  );
};
