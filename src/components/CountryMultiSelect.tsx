import React, { useMemo, useState } from 'react';
import { Globe, Search, X } from 'lucide-react';
import { getCountryMeta, normalizeCountryTokenToIso, WORLD_COUNTRIES } from '../lib/countries';
import type { Language } from '../types/streaming';

interface CountryMultiSelectProps {
  lang: Language;
  value: string[];
  onChange: (codes: string[]) => void;
  placeholderAr?: string;
  placeholderEn?: string;
}

export const CountryMultiSelect: React.FC<CountryMultiSelectProps> = ({
  lang,
  value,
  onChange,
  placeholderAr = 'ابحث عن الدولة بالاسم العربي أو الإنجليزي أو رمز ISO (مثل: مصر، EG، تركيا، TR)...',
  placeholderEn = 'Search country by name or ISO code (e.g. Egypt, EG, Turkey, TR)...',
}) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return WORLD_COUNTRIES.slice(0, 18);
    return WORLD_COUNTRIES.filter(
      (c) =>
        c.code.toLowerCase().includes(q) ||
        c.nameEn.toLowerCase().includes(q) ||
        c.nameAr.toLowerCase().includes(q) ||
        c.aliases.some((a) => a.toLowerCase().includes(q))
    ).slice(0, 20);
  }, [query]);

  const toggleCode = (code: string) => {
    const iso = normalizeCountryTokenToIso(code) || code.toUpperCase();
    if (!iso) return;
    if (value.includes(iso)) {
      onChange(value.filter((c) => c !== iso));
    } else {
      onChange([...value, iso]);
    }
  };

  return (
    <div className="space-y-2 relative">
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((code) => {
            const meta = getCountryMeta(code);
            return (
              <span
                key={code}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#E50914]/15 border border-[#E50914]/40 text-xs text-white"
              >
                <span>{meta?.flag || '🌍'}</span>
                <span>{meta ? (lang === 'ar' ? meta.nameAr : meta.nameEn) : code}</span>
                <span className="text-[10px] font-mono text-neutral-300">({code})</span>
                <button
                  type="button"
                  onClick={() => toggleCode(code)}
                  className="text-neutral-300 hover:text-white ms-0.5"
                  aria-label={`Remove ${code}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            );
          })}
        </div>
      )}

      <div className="relative">
        <Search className="w-3.5 h-3.5 text-neutral-400 absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          placeholder={lang === 'ar' ? placeholderAr : placeholderEn}
          className="w-full bg-[#080808] border border-white/15 focus:border-[#E50914] rounded-xl ps-9 pe-20 py-2 text-xs text-white outline-none"
        />
        <button
          type="button"
          onClick={() => setOpen((p) => !p)}
          className="absolute end-2 top-1/2 -translate-y-1/2 px-2 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] text-neutral-200 inline-flex items-center gap-1"
        >
          <Globe className="w-3 h-3" />
          <span>{open ? (lang === 'ar' ? 'إغلاق' : 'Close') : (lang === 'ar' ? 'اختر' : 'Select')}</span>
        </button>
      </div>

      {open && (
        <div className="z-30 max-h-56 overflow-y-auto rounded-xl bg-[#101010] border border-white/15 shadow-2xl p-2 grid grid-cols-1 sm:grid-cols-2 gap-1.5">
          {filtered.map((c) => {
            const active = value.includes(c.code);
            return (
              <button
                key={c.code}
                type="button"
                onClick={() => toggleCode(c.code)}
                className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs text-start transition-colors ${
                  active
                    ? 'bg-[#E50914] text-white font-semibold'
                    : 'bg-white/[0.04] hover:bg-white/10 text-neutral-200'
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <span>{c.flag}</span>
                  <span className="truncate">{lang === 'ar' ? c.nameAr : c.nameEn}</span>
                </span>
                <span className="text-[10px] font-mono opacity-80 shrink-0">{c.code}</span>
              </button>
            );
          })}
          {filtered.length === 0 && (
            <div className="col-span-full py-4 text-center text-xs text-neutral-500">
              {lang === 'ar' ? 'لا توجد دولة مطابقة' : 'No matching country'}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
