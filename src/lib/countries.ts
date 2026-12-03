import type { Language, MovieRegion, SeriesRegion } from '../types/streaming';

export interface CountryMeta {
  code: string; // ISO 3166-1 Alpha-2 uppercase
  nameAr: string;
  nameEn: string;
  flag: string;
  regionGroup: 'arab' | 'gulf' | 'maghreb' | 'levant' | 'turkey' | 'korea' | 'india' | 'japan' | 'europe' | 'americas' | 'africa' | 'asia' | 'international';
  aliases: string[];
}

export const WORLD_COUNTRIES: CountryMeta[] = [
  { code: 'EG', nameAr: 'مصر', nameEn: 'Egypt', flag: '🇪🇬', regionGroup: 'arab', aliases: ['egypt', 'مصر', 'المصرية', 'egyptian', 'misr'] },
  { code: 'SA', nameAr: 'السعودية', nameEn: 'Saudi Arabia', flag: '🇸🇦', regionGroup: 'gulf', aliases: ['saudi', 'saudi arabia', 'السعودية', 'المملكة العربية السعودية', 'ksa'] },
  { code: 'QA', nameAr: 'قطر', nameEn: 'Qatar', flag: '🇶🇦', regionGroup: 'gulf', aliases: ['qatar', 'قطر', 'القطرية'] },
  { code: 'AE', nameAr: 'الإمارات', nameEn: 'United Arab Emirates', flag: '🇦🇪', regionGroup: 'gulf', aliases: ['uae', 'emirates', 'united arab emirates', 'الإمارات', 'الامارات', 'دبي'] },
  { code: 'KW', nameAr: 'الكويت', nameEn: 'Kuwait', flag: '🇰🇼', regionGroup: 'gulf', aliases: ['kuwait', 'الكويت', 'كويت'] },
  { code: 'BH', nameAr: 'البحرين', nameEn: 'Bahrain', flag: '🇧🇭', regionGroup: 'gulf', aliases: ['bahrain', 'البحرين'] },
  { code: 'OM', nameAr: 'عُمان', nameEn: 'Oman', flag: '🇴🇲', regionGroup: 'gulf', aliases: ['oman', 'عمان', 'سلطنة عمان'] },
  { code: 'LB', nameAr: 'لبنان', nameEn: 'Lebanon', flag: '🇱🇧', regionGroup: 'levant', aliases: ['lebanon', 'لبنان', 'اللبنانية'] },
  { code: 'SY', nameAr: 'سوريا', nameEn: 'Syria', flag: '🇸🇾', regionGroup: 'levant', aliases: ['syria', 'سوريا', 'سورية', 'السورية'] },
  { code: 'JO', nameAr: 'الأردن', nameEn: 'Jordan', flag: '🇯🇴', regionGroup: 'levant', aliases: ['jordan', 'الأردن', 'الاردن'] },
  { code: 'PS', nameAr: 'فلسطين', nameEn: 'Palestine', flag: '🇵🇸', regionGroup: 'levant', aliases: ['palestine', 'فلسطين'] },
  { code: 'IQ', nameAr: 'العراق', nameEn: 'Iraq', flag: '🇮🇶', regionGroup: 'arab', aliases: ['iraq', 'العراق'] },
  { code: 'YE', nameAr: 'اليمن', nameEn: 'Yemen', flag: '🇾🇪', regionGroup: 'arab', aliases: ['yemen', 'اليمن'] },
  { code: 'MA', nameAr: 'المغرب', nameEn: 'Morocco', flag: '🇲🇦', regionGroup: 'maghreb', aliases: ['morocco', 'المغرب', 'المغربية'] },
  { code: 'DZ', nameAr: 'الجزائر', nameEn: 'Algeria', flag: '🇩🇿', regionGroup: 'maghreb', aliases: ['algeria', 'الجزائر', 'الجزائرية'] },
  { code: 'TN', nameAr: 'تونس', nameEn: 'Tunisia', flag: '🇹🇳', regionGroup: 'maghreb', aliases: ['tunisia', 'تونس', 'التونسية'] },
  { code: 'LY', nameAr: 'ليبيا', nameEn: 'Libya', flag: '🇱🇾', regionGroup: 'maghreb', aliases: ['libya', 'ليبيا'] },
  { code: 'SD', nameAr: 'السودان', nameEn: 'Sudan', flag: '🇸🇩', regionGroup: 'arab', aliases: ['sudan', 'السودان'] },
  { code: 'TR', nameAr: 'تركيا', nameEn: 'Turkey', flag: '🇹🇷', regionGroup: 'turkey', aliases: ['turkey', 'türkiye', 'turkiye', 'تركيا', 'التركية', 'تركي'] },
  { code: 'KR', nameAr: 'كوريا الجنوبية', nameEn: 'South Korea', flag: '🇰🇷', regionGroup: 'korea', aliases: ['south korea', 'korea', 'republic of korea', 'كوريا', 'كوريا الجنوبية', 'الكورية', 'كوري'] },
  { code: 'JP', nameAr: 'اليابان', nameEn: 'Japan', flag: '🇯🇵', regionGroup: 'japan', aliases: ['japan', 'اليابان', 'اليابانية', 'ياباني'] },
  { code: 'IN', nameAr: 'الهند', nameEn: 'India', flag: '🇮🇳', regionGroup: 'india', aliases: ['india', 'الهند', 'الهندية', 'هندي', 'bollywood'] },
  { code: 'US', nameAr: 'الولايات المتحدة', nameEn: 'United States', flag: '🇺🇸', regionGroup: 'americas', aliases: ['us', 'usa', 'united states', 'united states of america', 'america', 'أمريكا', 'امريكا', 'الولايات المتحدة', 'الأمريكية', 'hollywood'] },
  { code: 'GB', nameAr: 'المملكة المتحدة', nameEn: 'United Kingdom', flag: '🇬🇧', regionGroup: 'europe', aliases: ['uk', 'gb', 'united kingdom', 'britain', 'great britain', 'england', 'بريطانيا', 'المملكة المتحدة', 'إنجلترا'] },
  { code: 'FR', nameAr: 'فرنسا', nameEn: 'France', flag: '🇫🇷', regionGroup: 'europe', aliases: ['france', 'فرنسا', 'الفرنسية'] },
  { code: 'DE', nameAr: 'ألمانيا', nameEn: 'Germany', flag: '🇩🇪', regionGroup: 'europe', aliases: ['germany', 'ألمانيا', 'المانيا'] },
  { code: 'ES', nameAr: 'إسبانيا', nameEn: 'Spain', flag: '🇪🇸', regionGroup: 'europe', aliases: ['spain', 'إسبانيا', 'اسبانيا'] },
  { code: 'IT', nameAr: 'إيطاليا', nameEn: 'Italy', flag: '🇮🇹', regionGroup: 'europe', aliases: ['italy', 'إيطاليا', 'ايطاليا'] },
  { code: 'RU', nameAr: 'روسيا', nameEn: 'Russia', flag: '🇷🇺', regionGroup: 'europe', aliases: ['russia', 'روسيا'] },
  { code: 'SE', nameAr: 'السويد', nameEn: 'Sweden', flag: '🇸🇪', regionGroup: 'europe', aliases: ['sweden', 'السويد'] },
  { code: 'DK', nameAr: 'الدنمارك', nameEn: 'Denmark', flag: '🇩🇰', regionGroup: 'europe', aliases: ['denmark', 'الدنمارك'] },
  { code: 'NO', nameAr: 'النرويج', nameEn: 'Norway', flag: '🇳🇴', regionGroup: 'europe', aliases: ['norway', 'النرويج'] },
  { code: 'NL', nameAr: 'هولندا', nameEn: 'Netherlands', flag: '🇳🇱', regionGroup: 'europe', aliases: ['netherlands', 'holland', 'هولندا'] },
  { code: 'BE', nameAr: 'بلجيكا', nameEn: 'Belgium', flag: '🇧🇪', regionGroup: 'europe', aliases: ['belgium', 'بلجيكا'] },
  { code: 'CH', nameAr: 'سويسرا', nameEn: 'Switzerland', flag: '🇨🇭', regionGroup: 'europe', aliases: ['switzerland', 'سويسرا'] },
  { code: 'PL', nameAr: 'بولندا', nameEn: 'Poland', flag: '🇵🇱', regionGroup: 'europe', aliases: ['poland', 'بولندا'] },
  { code: 'CA', nameAr: 'كندا', nameEn: 'Canada', flag: '🇨🇦', regionGroup: 'americas', aliases: ['canada', 'كندا'] },
  { code: 'MX', nameAr: 'المكسيك', nameEn: 'Mexico', flag: '🇲🇽', regionGroup: 'americas', aliases: ['mexico', 'المكسيك'] },
  { code: 'BR', nameAr: 'البرازيل', nameEn: 'Brazil', flag: '🇧🇷', regionGroup: 'americas', aliases: ['brazil', 'البرازيل'] },
  { code: 'AR', nameAr: 'الأرجنتين', nameEn: 'Argentina', flag: '🇦🇷', regionGroup: 'americas', aliases: ['argentina', 'الأرجنتين', 'الارجنتين'] },
  { code: 'AU', nameAr: 'أستراليا', nameEn: 'Australia', flag: '🇦🇺', regionGroup: 'international', aliases: ['australia', 'أستراليا', 'استراليا'] },
  { code: 'CN', nameAr: 'الصين', nameEn: 'China', flag: '🇨🇳', regionGroup: 'asia', aliases: ['china', 'الصين'] },
  { code: 'HK', nameAr: 'هونغ كونغ', nameEn: 'Hong Kong', flag: '🇭🇰', regionGroup: 'asia', aliases: ['hong kong', 'هونغ كونغ'] },
  { code: 'TW', nameAr: 'تايوان', nameEn: 'Taiwan', flag: '🇹🇼', regionGroup: 'asia', aliases: ['taiwan', 'تايوان'] },
  { code: 'TH', nameAr: 'تايلاند', nameEn: 'Thailand', flag: '🇹🇭', regionGroup: 'asia', aliases: ['thailand', 'تايلاند'] },
  { code: 'ID', nameAr: 'إندونيسيا', nameEn: 'Indonesia', flag: '🇮🇩', regionGroup: 'asia', aliases: ['indonesia', 'إندونيسيا', 'اندونيسيا'] },
  { code: 'PK', nameAr: 'باكستان', nameEn: 'Pakistan', flag: '🇵🇰', regionGroup: 'asia', aliases: ['pakistan', 'باكستان'] },
  { code: 'IR', nameAr: 'إيران', nameEn: 'Iran', flag: '🇮🇷', regionGroup: 'asia', aliases: ['iran', 'إيران', 'ايران'] },
  { code: 'NG', nameAr: 'نيجيريا', nameEn: 'Nigeria', flag: '🇳🇬', regionGroup: 'africa', aliases: ['nigeria', 'نيجيريا'] },
  { code: 'ZA', nameAr: 'جنوب أفريقيا', nameEn: 'South Africa', flag: '🇿🇦', regionGroup: 'africa', aliases: ['south africa', 'جنوب أفريقيا', 'جنوب افريقيا'] },
];

export const ARAB_COUNTRY_CODES = new Set([
  'EG', 'SA', 'QA', 'AE', 'KW', 'BH', 'OM', 'LB', 'SY', 'JO', 'PS', 'IQ', 'YE', 'MA', 'DZ', 'TN', 'LY', 'SD', 'MR', 'SO', 'DJ', 'KM',
]);
export const GULF_COUNTRY_CODES = new Set(['SA', 'QA', 'AE', 'KW', 'BH', 'OM']);
export const MAGHREB_COUNTRY_CODES = new Set(['MA', 'DZ', 'TN', 'LY', 'MR']);
export const LEVANT_COUNTRY_CODES = new Set(['LB', 'SY', 'JO', 'PS']);

const CODE_MAP = new Map<string, CountryMeta>(WORLD_COUNTRIES.map((c) => [c.code, c]));
const ALIAS_MAP = new Map<string, string>();
for (const c of WORLD_COUNTRIES) {
  ALIAS_MAP.set(c.code.toLowerCase(), c.code);
  ALIAS_MAP.set(c.nameEn.toLowerCase(), c.code);
  ALIAS_MAP.set(c.nameAr.toLowerCase(), c.code);
  for (const a of c.aliases) {
    ALIAS_MAP.set(a.toLowerCase(), c.code);
  }
}

export function normalizeCountryTokenToIso(raw?: string): string {
  const clean = String(raw || '')
    .trim()
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\s+/g, ' ');
  if (!clean) return '';
  const upper = clean.toUpperCase();
  if (/^[A-Z]{2}$/.test(upper)) {
    if (upper === 'UK') return 'GB';
    return upper;
  }
  const lower = clean.toLowerCase();
  const direct = ALIAS_MAP.get(lower);
  if (direct) return direct;
  for (const [alias, code] of ALIAS_MAP.entries()) {
    if (alias.length >= 3 && (lower.includes(alias) || alias.includes(lower))) {
      return code;
    }
  }
  return '';
}

export function parseCountriesToIsoList(input?: string | string[] | null): string[] {
  const tokens: string[] = Array.isArray(input)
    ? input.flatMap((x) => String(x || '').split(/[,/|]+/))
    : String(input || '').split(/[,/|]+/);

  const out: string[] = [];
  const seen = new Set<string>();
  for (const tok of tokens) {
    const code = normalizeCountryTokenToIso(tok);
    if (code && !seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

export function resolveItemCountryCodes(item: {
  countries?: string[];
  productionCountries?: string;
  originalLanguage?: string;
  originRegion?: string;
}): string[] {
  const fromArray = parseCountriesToIsoList(item.countries);
  const fromString = parseCountriesToIsoList(item.productionCountries);
  const merged = Array.from(new Set([...fromArray, ...fromString]));
  if (merged.length > 0) return merged;

  const lang = String(item.originalLanguage || '').toLowerCase();
  if (item.originRegion === 'turkish' || lang === 'tr') return ['TR'];
  if (item.originRegion === 'korean' || lang === 'ko') return ['KR'];
  if (item.originRegion === 'indian' || lang === 'hi' || lang === 'ta' || lang === 'te') return ['IN'];
  if (lang === 'ja') return ['JP'];
  return [];
}

export function getCountryMeta(code: string): CountryMeta | undefined {
  return CODE_MAP.get(normalizeCountryTokenToIso(code) || code.toUpperCase());
}

export function formatCountryNames(codes: string[], lang: Language): string {
  return codes
    .map((c) => {
      const m = getCountryMeta(c);
      if (!m) return c;
      return `${m.flag} ${lang === 'ar' ? m.nameAr : m.nameEn}`;
    })
    .join(lang === 'ar' ? '، ' : ', ');
}

const NON_ARAB_EXPLICIT_LANGUAGES = new Set([
  'en', 'fr', 'es', 'de', 'it', 'pt', 'ru', 'ja', 'ko', 'hi', 'ta', 'te', 'tr', 'zh', 'th', 'id', 'pl', 'nl', 'sv', 'no', 'da',
]);

export function deriveOriginRegionFromCountriesAndLang(
  codes: string[],
  originalLanguage = '',
  genres: string[] = []
): MovieRegion {
  const genreStr = genres.join(' ').toLowerCase();
  const lang = originalLanguage.trim().toLowerCase();
  const primaryCode = (codes[0] || '').toUpperCase();
  const hasExplicitNonArabLang = Boolean(lang && NON_ARAB_EXPLICIT_LANGUAGES.has(lang));

  if (genreStr.includes('animation') || genreStr.includes('أنيميشن') || genreStr.includes('رسوم')) {
    return 'animation';
  }
  if (lang === 'ar') return 'arab';
  if (!hasExplicitNonArabLang && codes.some((c) => ARAB_COUNTRY_CODES.has(c))) return 'arab';
  if (lang === 'tr' || (primaryCode === 'TR' && lang !== 'en')) return 'turkish';
  if (lang === 'ko' || (primaryCode === 'KR' && lang !== 'en')) return 'korean';
  if (lang === 'hi' || lang === 'ta' || lang === 'te' || (primaryCode === 'IN' && lang !== 'en')) return 'indian';
  if (genreStr.includes('family') || genreStr.includes('عائلي')) return 'family';
  return 'foreign';
}

export function deriveSeriesRegionFromCountriesAndLang(
  codes: string[],
  originalLanguage = '',
  genres: string[] = []
): SeriesRegion {
  const r = deriveOriginRegionFromCountriesAndLang(codes, originalLanguage, genres);
  if (r === 'indian' || r === 'family') return 'foreign';
  return r;
}

export function matchesCountryOrRegionFilter(
  item: {
    countries?: string[];
    productionCountries?: string;
    originalLanguage?: string;
    originRegion?: string;
    genres?: string[];
  },
  filterKey: string
): boolean {
  if (!filterKey || filterKey === 'all') return true;
  const key = filterKey.trim().toLowerCase();
  const codes = resolveItemCountryCodes(item);
  const lang = String(item.originalLanguage || '').trim().toLowerCase();
  const region = String(item.originRegion || '').trim().toLowerCase();
  const isExplicitNonArab = Boolean(lang && NON_ARAB_EXPLICIT_LANGUAGES.has(lang));

  if (key === 'egypt' || key === 'eg') {
    if (isExplicitNonArab) return false;
    return codes.includes('EG');
  }
  if (key === 'gulf') {
    if (isExplicitNonArab) return false;
    return codes.some((c) => GULF_COUNTRY_CODES.has(c));
  }
  if (key === 'maghreb') {
    if (isExplicitNonArab) return false;
    return codes.some((c) => MAGHREB_COUNTRY_CODES.has(c));
  }
  if (key === 'levant') {
    if (isExplicitNonArab) return false;
    return codes.some((c) => LEVANT_COUNTRY_CODES.has(c));
  }
  if (key === 'arab') {
    if (lang === 'ar') return true;
    if (isExplicitNonArab) return false;
    return region === 'arab' || codes.some((c) => ARAB_COUNTRY_CODES.has(c));
  }
  if (key === 'turkish' || key === 'tr') return lang === 'tr' || (!lang && (region === 'turkish' || codes.includes('TR'))) || (codes[0] === 'TR' && lang !== 'en');
  if (key === 'korean' || key === 'kr') return lang === 'ko' || (!lang && (region === 'korean' || codes.includes('KR'))) || (codes[0] === 'KR' && lang !== 'en');
  if (key === 'indian' || key === 'in') return lang === 'hi' || lang === 'ta' || lang === 'te' || (!lang && (region === 'indian' || codes.includes('IN'))) || (codes[0] === 'IN' && lang !== 'en');
  if (key === 'foreign') {
    if (lang === 'ar' || lang === 'tr' || lang === 'ko' || lang === 'hi') return false;
    if (isExplicitNonArab) return true;
    const isRegional =
      region === 'arab' ||
      region === 'turkish' ||
      region === 'korean' ||
      region === 'indian' ||
      codes.some((c) => ARAB_COUNTRY_CODES.has(c) || c === 'TR' || c === 'KR');
    return !isRegional || region === 'foreign' || codes.some((c) => ['US', 'GB', 'FR', 'DE', 'ES', 'IT', 'CA', 'AU'].includes(c));
  }

  const iso = normalizeCountryTokenToIso(filterKey);
  if (iso) {
    if (ARAB_COUNTRY_CODES.has(iso) && isExplicitNonArab) return false;
    return codes.includes(iso);
  }
  return region === key;
}
