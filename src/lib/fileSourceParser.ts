import { sanitizeLiveChannelInput } from './sourceSanitizer';
import type { LiveChannelCategory, LiveStreamType } from '../types/streaming';

export interface ParsedChannelCandidate {
  id: string;
  nameAr: string;
  nameEn: string;
  streamUrl: string;
  streamType: LiveStreamType;
  category: LiveChannelCategory;
  country?: string;
  countryNameAr?: string;
  countryNameEn?: string;
  countryFlag?: string;
  logoUrl?: string;
  tvgId?: string;
  epgId?: string;
  network?: string;
  quality?: string;
  language?: string;
  sourceFileName?: string;
  warnings?: string[];
}

export interface FileParseSummary {
  fileName: string;
  detectedFormat: 'm3u' | 'm3u8' | 'hls_abr_manifest' | 'txt' | 'html' | 'json' | 'csv' | 'xml' | 'unknown';
  isAbrSinglePlaylist: boolean;
  abrVariantCount: number;
  channels: ParsedChannelCandidate[];
  warnings: string[];
  errors: string[];
}

const VALID_CATEGORIES = new Set<LiveChannelCategory>([
  'general',
  'qatar',
  'gulf',
  'arabic',
  'sports',
  'news',
  'movies',
  'series',
  'kids',
  'anime',
  'documentary',
  'religious',
  'music',
  'entertainment',
  'educational',
  'business',
  'international',
]);

function inferCategoryFromGroupOrName(groupTitle: string, name: string): LiveChannelCategory {
  const hay = `${groupTitle} ${name}`.toLowerCase();
  if (/qatar|قنوات قطر|قطرية|alkass|الكأس/.test(hay)) return 'qatar';
  if (/sport|رياضة|bein|ssc|ad sports|abu dhabi sports|football|كأس|دوري|mbc pro/.test(hay)) return 'sports';
  if (/news|إخبار|أخبار|jazeera|alarabiya|bbc|cnn|sky news|france 24|dw|rt /.test(hay)) return 'news';
  if (/kids|أطفال|cartoon|spacetoon|cn arabia|mbc3|disney|nickelodeon/.test(hay)) return 'kids';
  if (/anime|أنيمي|أنمي/.test(hay)) return 'anime';
  if (/movie|أفلام|cinema|سينما|mbc2|rotana cinema/.test(hay)) return 'movies';
  if (/series|مسلسلات|drama|دراما/.test(hay)) return 'series';
  if (/doc|وثائق|national geographic|nat geo|discovery/.test(hay)) return 'documentary';
  if (/relig|دين|quran|قرآن|islam|makkah|إسلام/.test(hay)) return 'religious';
  if (/music|موسيق|أغان|rotana music|mazzika/.test(hay)) return 'music';
  if (/educat|تعليم/.test(hay)) return 'educational';
  if (/business|اقتصاد|cnbc|bloomberg/.test(hay)) return 'business';
  if (/gulf|خليج|saudi|ksa|uae|kuwait|oman|bahrain/.test(hay)) return 'gulf';
  if (/arab|عرب/.test(hay)) return 'arabic';
  if (/entertain|ترفيه|mbc 1|mbc1/.test(hay)) return 'entertainment';
  const cleanGroup = groupTitle.toLowerCase().trim() as LiveChannelCategory;
  if (VALID_CATEGORIES.has(cleanGroup)) return cleanGroup;
  return 'general';
}

function inferStreamType(url: string, explicitType?: string): LiveStreamType {
  const ex = String(explicitType || '').toLowerCase().trim();
  if (ex === 'hls' || ex === 'html5' || ex === 'dash' || ex === 'embed' || ex === 'youtube' || ex === 'playlist') {
    return ex;
  }
  const low = url.toLowerCase().split('?')[0].split('#')[0];
  if (low.endsWith('.m3u8') || url.toLowerCase().includes('m3u8')) return 'hls';
  if (low.endsWith('.mpd')) return 'dash';
  if (url.includes('youtube.com/') || url.includes('youtu.be/')) return 'youtube';
  if (/\.(mp4|webm|m4v|ts|aac|mp3)$/i.test(low)) return 'html5';
  if (low.endsWith('.html') || low.endsWith('.php') || url.includes('/embed')) return 'embed';
  return 'hls';
}

function parseExtInfLine(line: string): {
  title: string;
  tvgId: string;
  logoUrl: string;
  groupTitle: string;
  country: string;
  language: string;
} {
  const commaIdx = line.indexOf(',');
  const title = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '';
  const attrPart = commaIdx >= 0 ? line.slice(0, commaIdx) : line;
  const getAttr = (key: string) => {
    const m = attrPart.match(new RegExp(`${key}\\s*=\\s*"([^"]*)"`, 'i')) || attrPart.match(new RegExp(`${key}\\s*=\\s*'([^']*)'`, 'i'));
    return m ? m[1].trim() : '';
  };
  return {
    title,
    tvgId: getAttr('tvg-id'),
    logoUrl: getAttr('tvg-logo'),
    groupTitle: getAttr('group-title'),
    country: getAttr('tvg-country').toUpperCase(),
    language: getAttr('tvg-language'),
  };
}

function resolveMaybeRelativeUrl(rawUrl: string, baseUrl?: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (baseUrl) {
    try {
      return new URL(trimmed, baseUrl).toString();
    } catch {
      return '';
    }
  }
  return '';
}

function splitCsvRow(line: string, delimiter: string): string[] {
  const result: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      result.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  result.push(cur.trim());
  return result;
}

export function inferChannelCountryFromMetadata(
  name: string,
  tvgId?: string,
  url?: string,
  explicitCountry?: string
): { code: string; nameEn: string; nameAr: string; flag: string } {
  const c = (explicitCountry || '').trim().toUpperCase();
  if (c && /^[A-Z]{2}$/.test(c)) {
    const known: Record<string, { nameEn: string; nameAr: string; flag: string }> = {
      DE: { nameEn: 'Germany', nameAr: 'ألمانيا', flag: '🇩🇪' },
      QA: { nameEn: 'Qatar', nameAr: 'قطر', flag: '🇶🇦' },
      SA: { nameEn: 'Saudi Arabia', nameAr: 'السعودية', flag: '🇸🇦' },
      AE: { nameEn: 'United Arab Emirates', nameAr: 'الإمارات', flag: '🇦🇪' },
      EG: { nameEn: 'Egypt', nameAr: 'مصر', flag: '🇪🇬' },
      US: { nameEn: 'United States', nameAr: 'الولايات المتحدة', flag: '🇺🇸' },
      GB: { nameEn: 'United Kingdom', nameAr: 'المملكة المتحدة', flag: '🇬🇧' },
      FR: { nameEn: 'France', nameAr: 'فرنسا', flag: '🇫🇷' },
      TR: { nameEn: 'Turkey', nameAr: 'تركيا', flag: '🇹🇷' },
    };
    const meta = known[c] || { nameEn: c, nameAr: c, flag: '' };
    return { code: c, ...meta };
  }

  const hay = `${name} ${tvgId || ''} ${url || ''}`.toLowerCase();
  if (/das erste|daserste|ard\b|zdf\b|rtl de|_de\/|\.de\b|3sat|arte de/.test(hay)) {
    return { code: 'DE', nameEn: 'Germany', nameAr: 'ألمانيا', flag: '🇩🇪' };
  }
  if (/bein|alkass|qatar|al jazeera|aljazeera/.test(hay)) {
    return { code: 'QA', nameEn: 'Qatar', nameAr: 'قطر', flag: '🇶🇦' };
  }
  if (/alarabiya|mbc\b|ssc\b|rotana|al ekhbariya/.test(hay)) {
    return { code: 'SA', nameEn: 'Saudi Arabia', nameAr: 'السعودية', flag: '🇸🇦' };
  }
  if (/abu dhabi|dubai tv|al aan/.test(hay)) {
    return { code: 'AE', nameEn: 'United Arab Emirates', nameAr: 'الإمارات', flag: '🇦🇪' };
  }
  if (/dmc\b|cbc\b|on tv|al ahly|nile\b/.test(hay)) {
    return { code: 'EG', nameEn: 'Egypt', nameAr: 'مصر', flag: '🇪🇬' };
  }
  if (/bbc|sky news|itv/.test(hay)) {
    return { code: 'GB', nameEn: 'United Kingdom', nameAr: 'المملكة المتحدة', flag: '🇬🇧' };
  }
  if (/france 24|tf1|m6/.test(hay)) {
    return { code: 'FR', nameEn: 'France', nameAr: 'فرنسا', flag: '🇫🇷' };
  }
  if (/trt\b|atv\b|kanal d/.test(hay)) {
    return { code: 'TR', nameEn: 'Turkey', nameAr: 'تركيا', flag: '🇹🇷' };
  }
  return { code: '', nameEn: '', nameAr: '', flag: '' };
}

export function parseUniversalSourceTextClient(
  rawText: string,
  options: {
    fileName?: string;
    baseUrl?: string;
  } = {}
): FileParseSummary {
  const fileName = options.fileName || 'pasted_input';
  const ext = fileName.toLowerCase().split('.').pop() || '';
  const text = String(rawText || '').replace(/^\uFEFF/, '');
  const trimmed = text.trim();
  const warnings: string[] = [];
  const errors: string[] = [];

  if (!trimmed) {
    return {
      fileName,
      detectedFormat: 'unknown',
      isAbrSinglePlaylist: false,
      abrVariantCount: 0,
      channels: [],
      warnings: [],
      errors: ['الملف أو النص فارغ.'],
    };
  }

  // CRITICAL ABR HLS Guard: #EXT-X-STREAM-INF or #EXT-X-TARGETDURATION must NEVER be split into separate channels
  const isAbrMaster = /#EXT-X-STREAM-INF/i.test(text);
  const isMediaPlaylist = /#EXT-X-TARGETDURATION/i.test(text) || /#EXTINF:\d+(?:\.\d+)?,\s*$/im.test(text);
  if (isAbrMaster || isMediaPlaylist) {
    const abrVariantCount = (text.match(/#EXT-X-STREAM-INF/gi) || []).length;
    const base = options.baseUrl || '';
    const guessedTitle =
      base.split('/').filter(Boolean).slice(-2, -1)[0]?.replace(/[_-]+/g, ' ') ||
      fileName.replace(/\.[^.]+$/, '') ||
      'HLS Live Stream';
    const countryMeta = inferChannelCountryFromMetadata(guessedTitle, '', base);

    warnings.push(
      isAbrMaster
        ? `تم اكتشاف قائمة بث تكيفي (HLS Master Playlist) تحتوي على ${abrVariantCount} مستويات جودة — تم الحفاظ عليها كبث واحد لقناة واحدة دون تقسيمها.`
        : 'تم اكتشاف ملف مقاطع HLS (Media Playlist) — تم التعامل معه كمصدر بث واحد.'
    );

    const channels: ParsedChannelCandidate[] = [];
    if (base && /^https?:\/\//i.test(base)) {
      channels.push({
        id: `m3u8_${Date.now()}`,
        nameAr: guessedTitle,
        nameEn: guessedTitle,
        streamUrl: base,
        streamType: 'hls',
        category: inferCategoryFromGroupOrName('', guessedTitle),
        country: countryMeta.code,
        countryNameAr: countryMeta.nameAr,
        countryNameEn: countryMeta.nameEn,
        countryFlag: countryMeta.flag,
        sourceFileName: fileName,
      });
    } else {
      warnings.push('لإضافة هذا البث مباشرة، الصق رابط master.m3u8 في حقل الرابط المباشر.');
    }

    return {
      fileName,
      detectedFormat: 'hls_abr_manifest',
      isAbrSinglePlaylist: true,
      abrVariantCount,
      channels,
      warnings,
      errors,
    };
  }

  const pushCandidate = (
    list: ParsedChannelCandidate[],
    seenUrls: Set<string>,
    item: Partial<ParsedChannelCandidate> & { streamUrl: string; nameEn?: string; nameAr?: string }
  ) => {
    const cleanUrl = resolveMaybeRelativeUrl(item.streamUrl, options.baseUrl);
    if (!cleanUrl || seenUrls.has(cleanUrl)) return;
    try {
      const st = inferStreamType(cleanUrl, item.streamType);
      const sanitized = sanitizeLiveChannelInput(cleanUrl, st);
      const finalUrl = sanitized.embedUrl || sanitized.streamUrl;
      if (!finalUrl || seenUrls.has(finalUrl)) return;
      seenUrls.add(finalUrl);
      seenUrls.add(cleanUrl);
      const rawName = (item.nameEn || item.nameAr || `Channel ${list.length + 1}`).trim();
      const countryMeta = inferChannelCountryFromMetadata(rawName, item.tvgId, finalUrl, item.country);
      list.push({
        id: `imp_${list.length + 1}_${Math.random().toString(36).slice(2, 6)}`,
        nameAr: (item.nameAr || rawName).slice(0, 150),
        nameEn: (item.nameEn || rawName).slice(0, 150),
        streamUrl: finalUrl,
        streamType: st,
        category: item.category || inferCategoryFromGroupOrName('', rawName),
        country: countryMeta.code || item.country || '',
        countryNameAr: countryMeta.nameAr || item.countryNameAr || '',
        countryNameEn: countryMeta.nameEn || item.countryNameEn || '',
        countryFlag: countryMeta.flag || item.countryFlag || '',
        logoUrl: item.logoUrl || '',
        tvgId: item.tvgId || '',
        epgId: item.epgId || item.tvgId || '',
        network: item.network || '',
        quality: item.quality || '',
        language: item.language || '',
        sourceFileName: fileName,
      });
    } catch {
      // Skip invalid or unsafe URLs silently with warning count
    }
  };

  const results: ParsedChannelCandidate[] = [];
  const seenUrls = new Set<string>();
  let detectedFormat: FileParseSummary['detectedFormat'] = 'txt';

  // 1. JSON format
  if (ext === 'json' || trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const arr = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object'
          ? ((parsed as Record<string, unknown>).channels ||
              (parsed as Record<string, unknown>).streams ||
              (parsed as Record<string, unknown>).items ||
              [parsed])
          : [];
      if (Array.isArray(arr)) {
        detectedFormat = 'json';
        for (const row of arr) {
          if (!row || typeof row !== 'object') continue;
          const r = row as Record<string, unknown>;
          const url = String(r.streamUrl || r.url || r.embedUrl || r.sourceUrl || r.src || '').trim();
          if (!url) continue;
          pushCandidate(results, seenUrls, {
            streamUrl: url,
            nameAr: String(r.nameAr || r.name || r.titleAr || r.title || ''),
            nameEn: String(r.nameEn || r.name || r.titleEn || r.title || ''),
            logoUrl: String(r.logoUrl || r.logo || ''),
            country: String(r.country || r.countryCode || ''),
            category: inferCategoryFromGroupOrName(String(r.category || r.group || ''), String(r.name || r.nameEn || '')),
            tvgId: String(r.tvgId || r.epgId || ''),
            network: String(r.network || ''),
            streamType: r.streamType as LiveStreamType | undefined,
            quality: String(r.quality || ''),
            language: String(r.language || ''),
          });
        }
        return {
          fileName,
          detectedFormat,
          isAbrSinglePlaylist: false,
          abrVariantCount: 0,
          channels: results,
          warnings,
          errors,
        };
      }
    } catch {
      // fallback below
    }
  }

  // 2. M3U / M3U8 channel list
  if (ext === 'm3u' || ext === 'm3u8' || /#EXTM3U/i.test(trimmed) || /#EXTINF:/i.test(trimmed)) {
    detectedFormat = ext === 'm3u8' ? 'm3u8' : 'm3u';
    const lines = text.split(/\r?\n/);
    let pendingMeta: ReturnType<typeof parseExtInfLine> | null = null;
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('#EXTINF:')) {
        pendingMeta = parseExtInfLine(line);
        continue;
      }
      if (line.startsWith('#')) continue;
      const meta = pendingMeta;
      pendingMeta = null;
      const guessedTitle =
        meta?.title ||
        line.split('/').filter(Boolean).pop()?.replace(/\.(m3u8|mpd|mp4|ts).*$/i, '') ||
        `Channel ${results.length + 1}`;
      pushCandidate(results, seenUrls, {
        streamUrl: line,
        nameAr: guessedTitle,
        nameEn: guessedTitle,
        logoUrl: meta?.logoUrl || '',
        tvgId: meta?.tvgId || '',
        country: meta?.country || '',
        language: meta?.language || '',
        category: inferCategoryFromGroupOrName(meta?.groupTitle || '', guessedTitle),
      });
    }
    return {
      fileName,
      detectedFormat,
      isAbrSinglePlaylist: false,
      abrVariantCount: 0,
      channels: results,
      warnings,
      errors,
    };
  }

  // 3. HTML / HTM
  if (ext === 'html' || ext === 'htm' || /<(?:iframe|video|source|a)\b/i.test(trimmed)) {
    detectedFormat = 'html';
    const stripped = text
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ');

    const tagPatterns = [
      /<iframe\b[^>]*>/gi,
      /<(?:video|source)\b[^>]*>/gi,
      /<a\b[^>]*>/gi,
    ];
    for (const rx of tagPatterns) {
      let m: RegExpExecArray | null;
      while ((m = rx.exec(stripped)) !== null) {
        const tag = m[0];
        if (/\bon[a-z]+\s*=/i.test(tag)) continue;
        const urlMatch =
          tag.match(/\b(?:src|href)\s*=\s*(["'])([\s\S]*?)\1/i) ||
          tag.match(/\b(?:src|href)\s*=\s*([^\s"'<>`]+)/i);
        const titleMatch = tag.match(/\btitle\s*=\s*(["'])([\s\S]*?)\1/i);
        const rawUrl = (urlMatch?.[2] || urlMatch?.[1] || '').replace(/&amp;/gi, '&').trim();
        if (!rawUrl || /^\s*(javascript|data|mailto|#):/i.test(rawUrl)) continue;
        const isIframe = tag.toLowerCase().startsWith('<iframe');
        if (!isIframe && !/\.(m3u8|mpd|mp4|webm|ts)(\?|$)|youtube\.com|youtu\.be|vimeo\.com/i.test(rawUrl)) {
          continue;
        }
        pushCandidate(results, seenUrls, {
          streamUrl: rawUrl,
          nameAr: titleMatch?.[2]?.trim() || '',
          nameEn: titleMatch?.[2]?.trim() || '',
          streamType: isIframe ? 'embed' : undefined,
        });
      }
    }
  }

  // 4. XML / OPML
  if (ext === 'xml' || trimmed.startsWith('<?xml') || /<(?:channel|outline|stream|item)\b/i.test(trimmed)) {
    detectedFormat = 'xml';
    // Strip DTD/ENTITY declarations against XXE
    const safeXml = text.replace(/<!DOCTYPE[\s\S]*?>/gi, '').replace(/<!ENTITY[\s\S]*?>/gi, '');
    const entryRx = /<(?:channel|outline|stream|item)\b([^>]*)(?:>([\s\S]*?)<\/(?:channel|outline|stream|item)>|\/>)/gi;
    let m: RegExpExecArray | null;
    while ((m = entryRx.exec(safeXml)) !== null) {
      const attrs = m[1] || '';
      const inner = m[2] || '';
      const getAttr = (k: string) => {
        const am = attrs.match(new RegExp(`\\b${k}\\s*=\\s*"([^"]*)"`, 'i')) || attrs.match(new RegExp(`\\b${k}\\s*=\\s*'([^']*)'`, 'i'));
        return am ? am[1].trim() : '';
      };
      const getTag = (k: string) => {
        const tm = inner.match(new RegExp(`<${k}[^>]*>([\\s\\S]*?)</${k}>`, 'i'));
        return tm ? tm[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1').trim() : '';
      };
      const url = getAttr('url') || getAttr('xmlUrl') || getTag('url') || getTag('streamUrl') || getTag('link');
      if (!url) continue;
      const name = getAttr('title') || getAttr('name') || getTag('name') || getTag('title') || '';
      pushCandidate(results, seenUrls, {
        streamUrl: url,
        nameAr: getTag('nameAr') || name,
        nameEn: name,
        logoUrl: getAttr('logo') || getTag('logo') || getTag('logoUrl'),
        country: getAttr('country') || getTag('country'),
        category: inferCategoryFromGroupOrName(getAttr('category') || getTag('category'), name),
        tvgId: getAttr('id') || getAttr('tvg-id') || getTag('tvgId'),
      });
    }
    if (results.length > 0) {
      return {
        fileName,
        detectedFormat,
        isAbrSinglePlaylist: false,
        abrVariantCount: 0,
        channels: results,
        warnings,
        errors,
      };
    }
  }

  // 5. CSV
  if (ext === 'csv') {
    detectedFormat = 'csv';
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length > 0) {
      const delimiter = lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
      const headerCols = splitCsvRow(lines[0], delimiter).map((h) => h.toLowerCase());
      const hasHeader = headerCols.some((h) => ['url', 'streamurl', 'stream_url', 'name', 'title', 'channel'].includes(h));
      const startIdx = hasHeader ? 1 : 0;
      const colIdx = (keys: string[], fallback: number) => {
        if (!hasHeader) return fallback;
        const found = headerCols.findIndex((h) => keys.includes(h));
        return found >= 0 ? found : -1;
      };
      const idxUrl = colIdx(['url', 'streamurl', 'stream_url', 'link', 'src'], 1);
      const idxName = colIdx(['name', 'nameen', 'title', 'channel'], 0);
      const idxNameAr = colIdx(['namear', 'name_ar', 'arabic_name'], -1);
      const idxCat = colIdx(['category', 'group'], 2);
      const idxCountry = colIdx(['country', 'countrycode'], 3);
      const idxLogo = colIdx(['logo', 'logourl', 'logo_url'], 4);
      const idxTvg = colIdx(['tvgid', 'tvg_id', 'epgid'], -1);

      for (let i = startIdx; i < lines.length; i += 1) {
        const cols = splitCsvRow(lines[i], delimiter);
        const url = idxUrl >= 0 ? cols[idxUrl] || '' : cols.find((c) => /^https?:\/\//i.test(c)) || '';
        if (!url) continue;
        const nm = (idxName >= 0 ? cols[idxName] : '') || '';
        const nmAr = (idxNameAr >= 0 ? cols[idxNameAr] : '') || nm;
        pushCandidate(results, seenUrls, {
          streamUrl: url,
          nameAr: nmAr,
          nameEn: nm,
          category: inferCategoryFromGroupOrName(idxCat >= 0 ? cols[idxCat] || '' : '', nm),
          country: idxCountry >= 0 ? cols[idxCountry] || '' : '',
          logoUrl: idxLogo >= 0 ? cols[idxLogo] || '' : '',
          tvgId: idxTvg >= 0 ? cols[idxTvg] || '' : '',
        });
      }
      return {
        fileName,
        detectedFormat,
        isAbrSinglePlaylist: false,
        abrVariantCount: 0,
        channels: results,
        warnings,
        errors,
      };
    }
  }

  // 6. Plain TXT / generic URL lines
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/(https?:\/\/[^\s"'<>`]+)/i);
    if (!match) continue;
    const url = match[1].replace(/[.,;]+$/, '');
    const before = line.slice(0, line.indexOf(match[1])).replace(/[\t|,;:\-–—]+$/g, '').trim();
    const parts = line.includes('|') ? line.split('|').map((s) => s.trim()) : [];
    const guessedName =
      (parts.length >= 2 && !/^https?:\/\//i.test(parts[0]) ? parts[0] : before) ||
      `Channel ${results.length + 1}`;
    pushCandidate(results, seenUrls, {
      streamUrl: url,
      nameAr: guessedName,
      nameEn: guessedName,
    });
  }

  return {
    fileName,
    detectedFormat,
    isAbrSinglePlaylist: false,
    abrVariantCount: 0,
    channels: results,
    warnings,
    errors,
  };
}

export async function parseSourceFilesWithWorker(
  files: Array<{ name: string; content: string }>,
  options: { baseUrl?: string; signal?: AbortSignal; onProgress?: (done: number, total: number) => void } = {}
): Promise<FileParseSummary[]> {
  if (typeof Worker !== 'undefined') {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL('../workers/channelImportWorker.ts', import.meta.url), {
        type: 'module',
      });
      const cleanup = () => {
        options.signal?.removeEventListener('abort', onAbort);
        worker.terminate();
      };
      const onAbort = () => {
        cleanup();
        reject(new DOMException('Parsing aborted', 'AbortError'));
      };
      if (options.signal?.aborted) {
        onAbort();
        return;
      }
      options.signal?.addEventListener('abort', onAbort, { once: true });
      worker.onmessage = (ev: MessageEvent<{ type: string; done?: number; total?: number; summaries?: FileParseSummary[]; error?: string }>) => {
        const msg = ev.data;
        if (msg.type === 'progress') {
          options.onProgress?.(msg.done || 0, msg.total || files.length);
        } else if (msg.type === 'done') {
          cleanup();
          resolve(msg.summaries || []);
        } else if (msg.type === 'error') {
          cleanup();
          reject(new Error(msg.error || 'Worker parse failed'));
        }
      };
      worker.onerror = (err) => {
        cleanup();
        reject(new Error(err.message || 'Worker crashed'));
      };
      worker.postMessage({ files, baseUrl: options.baseUrl || '' });
    });
  }

  const summaries: FileParseSummary[] = [];
  for (let i = 0; i < files.length; i += 1) {
    if (options.signal?.aborted) throw new DOMException('Parsing aborted', 'AbortError');
    summaries.push(
      parseUniversalSourceTextClient(files[i].content, {
        fileName: files[i].name,
        baseUrl: options.baseUrl,
      })
    );
    options.onProgress?.(i + 1, files.length);
  }
  return summaries;
}
