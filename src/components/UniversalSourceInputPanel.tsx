import React, { useRef, useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  FileCode2,
  Link2,
  Loader2,
  Play,
  Plus,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { parseSourceFilesWithWorker, type ParsedChannelCandidate } from '../lib/fileSourceParser';
import {
  detectSourceKindFromInput,
  extractMultipleSourcesFromInput,
} from '../lib/sourceSanitizer';
import { UniversalPlayer } from './UniversalPlayer';
import type {
  AdminSourceType,
  IframeCompatibilityMode,
  Language,
  LiveStreamType,
  SourceTestResult,
  VideoSource,
} from '../types/streaming';

export interface ImportedSourceRow {
  id: string;
  label: string;
  url: string;
  normalizedUrl: string;
  suggestedAdminType: AdminSourceType;
  streamType: LiveStreamType;
  iframeMode?: IframeCompatibilityMode;
  quality: string;
  language: string;
  country?: string;
  countryNameAr?: string;
  countryNameEn?: string;
  countryFlag?: string;
  category?: string;
  logoUrl?: string;
  tvgId?: string;
  network?: string;
  selected: boolean;
  testStatus?: 'idle' | 'testing' | 'ok' | 'error';
  testMessage?: string;
}

interface UniversalSourceInputPanelProps {
  lang: Language;
  getIdToken?: () => Promise<string>;
  mode?: 'vod_servers' | 'channel_servers' | 'channels';
  onImportRows: (rows: ImportedSourceRow[]) => void | Promise<void>;
  compact?: boolean;
}

type InputTabMode = 'direct' | 'paste' | 'files';

function toLiveStreamType(st: string): LiveStreamType {
  if (st === 'hls' || st === 'html5' || st === 'dash' || st === 'embed' || st === 'youtube' || st === 'playlist') {
    return st;
  }
  return 'hls';
}

export const UniversalSourceInputPanel: React.FC<UniversalSourceInputPanelProps> = ({
  lang,
  getIdToken,
  mode = 'vod_servers',
  onImportRows,
  compact = false,
}) => {
  const [tab, setTab] = useState<InputTabMode>('paste');
  const [directUrl, setDirectUrl] = useState('');
  const [directLabel, setDirectLabel] = useState('');
  const [directQuality, setDirectQuality] = useState('1080p');
  const [directLang, setDirectLang] = useState('ar');
  const [pasteText, setPasteText] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [parsing, setParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rows, setRows] = useState<ImportedSourceRow[]>([]);
  const [previewRow, setPreviewRow] = useState<ImportedSourceRow | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const convertChannelCandidates = (list: ParsedChannelCandidate[]): ImportedSourceRow[] =>
    list.map((c, idx) => ({
      id: `${c.id}_${idx}`,
      label: c.nameAr || c.nameEn || `Source ${idx + 1}`,
      url: c.streamUrl,
      normalizedUrl: c.streamUrl,
      suggestedAdminType: c.streamType === 'embed' || c.streamType === 'youtube' ? 'embed' : 'direct',
      streamType: c.streamType,
      quality: c.quality || 'HD',
      language: c.language || 'ar',
      country: c.country,
      countryNameAr: c.countryNameAr,
      countryNameEn: c.countryNameEn,
      countryFlag: c.countryFlag,
      category: c.category,
      logoUrl: c.logoUrl,
      tvgId: c.tvgId,
      network: c.network,
      selected: true,
      testStatus: 'idle',
    }));

  const handleAnalyzeDirect = async () => {
    const raw = directUrl.trim();
    if (!raw) return;
    setErrorMsg(null);
    setWarnings([]);
    const detected = detectSourceKindFromInput(raw);
    if (!detected) {
      setErrorMsg(lang === 'ar' ? 'الرابط غير صالح. تأكد من البدء بـ https://' : 'Invalid URL format.');
      return;
    }

    const row: ImportedSourceRow = {
      id: `dir_${Date.now()}`,
      label: directLabel.trim() || 'Server',
      url: detected.extractedUrl,
      normalizedUrl: detected.extractedUrl,
      suggestedAdminType: detected.suggestedAdminType,
      streamType: toLiveStreamType(detected.detectedStreamType),
      quality: directQuality,
      language: directLang,
      selected: true,
      testStatus: 'testing',
    };

    try {
      const resp = await fetch('/api/sources/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceUrl: row.url,
          sourceType: row.streamType,
        }),
      });
      const testRes = (await resp.json().catch(() => ({}))) as Partial<SourceTestResult> & {
        abrVariantCount?: number;
        detectedKind?: string;
      };
      row.testStatus = testRes.ok || testRes.serverCheckStatus === 'http_403_waf' ? 'ok' : 'error';
      row.testMessage = testRes.message || (testRes.ok ? 'OK' : `HTTP ${testRes.statusCode || 0}`);
      if (testRes.normalizedUrl) row.normalizedUrl = testRes.normalizedUrl;
      if (testRes.detectedStreamType) row.streamType = toLiveStreamType(testRes.detectedStreamType);
      if (testRes.recommendedIframeMode) row.iframeMode = testRes.recommendedIframeMode;
      if (testRes.detectedKind === 'hls_master_playlist' && testRes.abrVariantCount) {
        setWarnings([
          lang === 'ar'
            ? `تم اكتشاف HLS Master Playlist (${testRes.abrVariantCount} جودات تكيّفية) كرابط واحد سليم.`
            : `Detected HLS Master Playlist (${testRes.abrVariantCount} ABR variants) as single playable stream.`,
        ]);
      }
    } catch {
      row.testStatus = 'idle';
    }
    setRows([row]);
  };

  const handleParsePaste = async () => {
    const text = pasteText.trim();
    if (!text) return;
    setParsing(true);
    setErrorMsg(null);
    setWarnings([]);
    try {
      // Try structured playlist/file parser first if multi-format markup or #EXTM3U detected
      if (
        /#EXTM3U|#EXTINF|#EXT-X-STREAM-INF|<(?:channel|outline|item)|^[\[{]/im.test(text)
      ) {
        const summaries = await parseSourceFilesWithWorker(
          [{ name: 'pasted_input.txt', content: text }],
          { baseUrl: baseUrl.trim() || undefined }
        );
        const s0 = summaries[0];
        if (s0) {
          setWarnings(s0.warnings);
          if (s0.channels.length > 0) {
            setRows(convertChannelCandidates(s0.channels));
            return;
          }
        }
      }

      // Extract embedded iframes / video tags / multiple URLs
      const extracted = extractMultipleSourcesFromInput(text);
      if (extracted.length > 0) {
        setRows(
          extracted.map((item, idx) => ({
            id: `ext_${Date.now()}_${idx}`,
            label: item.label || `Server ${idx + 1}`,
            url: item.url,
            normalizedUrl: item.normalizedUrl,
            suggestedAdminType: item.suggestedAdminType,
            streamType: toLiveStreamType(item.detectedStreamType),
            quality: '1080p',
            language: 'ar',
            selected: true,
            testStatus: 'idle',
          }))
        );
        return;
      }

      // If single webpage URL and admin token available, inspect remotely
      if (/^https?:\/\/[^\s]+$/i.test(text) && getIdToken) {
        const token = await getIdToken();
        const resp = await fetch('/api/sources/inspect', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ input: text, baseUrl: baseUrl.trim() || undefined }),
        });
        if (resp.ok) {
          const data = (await resp.json()) as {
            warnings?: string[];
            candidates?: Array<{
              url: string;
              normalizedUrl: string;
              label: string;
              suggestedAdminType: AdminSourceType;
              detectedStreamType: string;
            }>;
          };
          if (data.warnings?.length) setWarnings(data.warnings);
          if (data.candidates?.length) {
            setRows(
              data.candidates.map((c, idx) => ({
                id: `rem_${Date.now()}_${idx}`,
                label: c.label || `Server ${idx + 1}`,
                url: c.url,
                normalizedUrl: c.normalizedUrl,
                suggestedAdminType: c.suggestedAdminType,
                streamType: toLiveStreamType(c.detectedStreamType),
                quality: '1080p',
                language: 'ar',
                selected: true,
                testStatus: 'idle',
              }))
            );
            return;
          }
        }
      }

      setErrorMsg(
        lang === 'ar'
          ? 'لم يتم العثور على روابط بث أو أكواد iframe صالحة داخل النص.'
          : 'No valid stream URLs or embed frames were detected.'
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Parse failed');
    } finally {
      setParsing(false);
    }
  };

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList).slice(0, 20);
    if (!files.length) return;
    setParsing(true);
    setErrorMsg(null);
    setWarnings([]);
    setParseProgress(
      lang === 'ar' ? `جاري قراءة وتحليل ${files.length} ملف...` : `Parsing ${files.length} file(s)...`
    );

    try {
      const payloads = await Promise.all(
        files.map(async (f) => ({ name: f.name, content: await f.text() }))
      );
      const summaries = await parseSourceFilesWithWorker(payloads, {
        baseUrl: baseUrl.trim() || undefined,
        onProgress: (done, total) => {
          setParseProgress(
            lang === 'ar' ? `تم تحليل ${done} / ${total} ملف` : `Parsed ${done} / ${total}`
          );
        },
      });
      const allWarn = summaries.flatMap((s) => s.warnings);
      const allChannels = summaries.flatMap((s) => s.channels);
      setWarnings(allWarn);
      if (allChannels.length === 0 && summaries.every((s) => s.errors.length > 0)) {
        setErrorMsg(summaries.flatMap((s) => s.errors).join(' | '));
      } else {
        setRows(convertChannelCandidates(allChannels));
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'File parsing failed');
    } finally {
      setParsing(false);
      setParseProgress('');
    }
  };

  const handleTestRow = async (rowId: string) => {
    const target = rows.find((r) => r.id === rowId);
    if (!target) return;
    setRows((prev) => prev.map((r) => (r.id === rowId ? { ...r, testStatus: 'testing' } : r)));
    try {
      const resp = await fetch('/api/sources/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceUrl: target.normalizedUrl || target.url,
          sourceType: target.streamType,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as Partial<SourceTestResult>;
      setRows((prev) =>
        prev.map((r) =>
          r.id === rowId
            ? {
                ...r,
                testStatus: data.ok ? 'ok' : 'error',
                testMessage: data.message || `HTTP ${data.statusCode || 0}`,
              }
            : r
        )
      );
    } catch (err) {
      setRows((prev) =>
        prev.map((r) =>
          r.id === rowId
            ? {
                ...r,
                testStatus: 'error',
                testMessage: err instanceof Error ? err.message : 'Failed',
              }
            : r
        )
      );
    }
  };

  const selectedRows = rows.filter((r) => r.selected);

  const handleCommitImport = async () => {
    if (selectedRows.length === 0) return;
    setSubmitting(true);
    try {
      await onImportRows(selectedRows);
      setRows([]);
      setPasteText('');
      setDirectUrl('');
      setPreviewRow(null);
    } finally {
      setSubmitting(false);
    }
  };

  const previewSourceObj: VideoSource | null = previewRow
    ? {
        id: previewRow.id,
        contentId: 'admin_source_preview',
        contentType: 'movie',
        providerId: 'preview',
        providerName: previewRow.label,
        sourceType: previewRow.suggestedAdminType,
        sourceUrl: previewRow.normalizedUrl || previewRow.url,
        streamType: previewRow.streamType === 'playlist' ? 'hls' : previewRow.streamType,
        playbackUrl: previewRow.suggestedAdminType === 'direct' ? previewRow.normalizedUrl || previewRow.url : '',
        embedUrl: previewRow.suggestedAdminType === 'embed' ? previewRow.normalizedUrl || previewRow.url : '',
        iframeMode: previewRow.iframeMode,
        allowEmbed: true,
        isVerified: true,
        verificationStatus: 'valid',
      }
    : null;

  return (
    <div className="bg-[#080808] border border-white/10 rounded-xl p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-[#D4AF37]" />
          <span className="text-xs font-bold text-white">
            {mode === 'vod_servers'
              ? lang === 'ar'
                ? 'محرك استيراد السيرفرات الموحد (روابط / Embed / ملفات)'
                : 'Universal Server Importer (URL / Embed / Files)'
              : lang === 'ar'
                ? 'استيراد المصادر الذكي (رابط / كود دمج / ملفات متعددة)'
                : 'Universal Source Input (URL / Embed / Multi-File)'}
          </span>
        </div>

        <div className="flex items-center gap-1 bg-[#121212] p-1 rounded-lg border border-white/10">
          <button
            type="button"
            onClick={() => setTab('direct')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold transition-colors ${
              tab === 'direct' ? 'bg-[#E50914] text-white' : 'text-neutral-300 hover:text-white'
            }`}
          >
            <Link2 className="w-3 h-3" />
            <span>{lang === 'ar' ? 'رابط مباشر' : 'Direct URL'}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('paste')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold transition-colors ${
              tab === 'paste' ? 'bg-[#E50914] text-white' : 'text-neutral-300 hover:text-white'
            }`}
          >
            <ClipboardPaste className="w-3 h-3" />
            <span>{lang === 'ar' ? 'لصق كود دمج / روابط' : 'Paste Code / URLs'}</span>
          </button>
          <button
            type="button"
            onClick={() => setTab('files')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-bold transition-colors ${
              tab === 'files' ? 'bg-[#E50914] text-white' : 'text-neutral-300 hover:text-white'
            }`}
          >
            <FileCode2 className="w-3 h-3" />
            <span>{lang === 'ar' ? 'رفع ملفات' : 'Upload Files'}</span>
          </button>
        </div>
      </div>

      {tab === 'direct' && (
        <div className="space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <input
              type="text"
              value={directLabel}
              onChange={(e) => setDirectLabel(e.target.value)}
              placeholder={lang === 'ar' ? 'اسم السيرفر / المصدر' : 'Server Name'}
              className="bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs text-white"
            />
            <input
              type="text"
              dir="ltr"
              value={directUrl}
              onChange={(e) => setDirectUrl(e.target.value)}
              placeholder="https://.../master.m3u8 | .mp4 | youtube | embed"
              className="sm:col-span-2 bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
            />
            <div className="flex gap-1.5">
              <select
                value={directQuality}
                onChange={(e) => setDirectQuality(e.target.value)}
                className="bg-[#121212] border border-white/15 rounded-lg px-2 py-2 text-xs text-white"
              >
                <option value="4K">4K</option>
                <option value="1080p">1080p</option>
                <option value="720p">720p</option>
                <option value="HD">HD</option>
              </select>
              <select
                value={directLang}
                onChange={(e) => setDirectLang(e.target.value)}
                className="bg-[#121212] border border-white/15 rounded-lg px-2 py-2 text-xs text-white"
              >
                <option value="ar">AR</option>
                <option value="en">EN</option>
              </select>
              <button
                type="button"
                disabled={!directUrl.trim()}
                onClick={() => void handleAnalyzeDirect()}
                className="px-3 py-2 rounded-lg bg-[#E50914] text-white text-xs font-bold disabled:opacity-40 shrink-0"
              >
                {lang === 'ar' ? 'فحص' : 'Parse'}
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'paste' && (
        <div className="space-y-2.5">
          <textarea
            rows={compact ? 3 : 4}
            dir="ltr"
            value={pasteText}
            onChange={(e) => setPasteText(e.target.value)}
            placeholder={
              lang === 'ar'
                ? 'الصق كود <iframe ...> أو عدة روابط مباشرة (سطر لكل رابط) أو محتوى M3U / JSON / XML / CSV...'
                : 'Paste <iframe> snippet, multiple URLs (one per line), or M3U / JSON / XML / CSV...'
            }
            className="w-full bg-[#121212] border border-white/15 rounded-lg px-3 py-2 text-xs font-mono text-white"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <input
              type="text"
              dir="ltr"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={lang === 'ar' ? 'Base URL اختياري للروابط النسبية' : 'Optional Base URL for relative paths'}
              className="flex-1 min-w-[200px] bg-[#121212] border border-white/10 rounded-lg px-3 py-1.5 text-xs font-mono text-neutral-300"
            />
            <button
              type="button"
              disabled={parsing || !pasteText.trim()}
              onClick={() => void handleParsePaste()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold disabled:opacity-40"
            >
              {parsing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
              <span>{lang === 'ar' ? 'تحليل واستخراج المصادر' : 'Analyze & Extract'}</span>
            </button>
          </div>
        </div>
      )}

      {tab === 'files' && (
        <div className="space-y-2.5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files?.length) {
                void handleFilesSelected(e.dataTransfer.files);
              }
            }}
            onClick={() => fileInputRef.current?.click()}
            className={`cursor-pointer rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
              dragOver
                ? 'border-[#E50914] bg-[#E50914]/10'
                : 'border-white/15 bg-[#121212] hover:border-white/30'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".m3u,.m3u8,.txt,.html,.htm,.json,.csv,.xml"
              className="hidden"
              onChange={(e) => {
                if (e.target.files?.length) void handleFilesSelected(e.target.files);
                e.target.value = '';
              }}
            />
            <Upload className="w-6 h-6 text-[#D4AF37] mx-auto mb-2" />
            <p className="text-xs font-bold text-white">
              {lang === 'ar'
                ? 'اسحب وأفلت الملفات هنا أو اضغط للاختيار (ملف واحد أو عدة ملفات)'
                : 'Drag & Drop source files here or click to select'}
            </p>
            <p className="text-[11px] text-neutral-400 mt-1" dir="ltr">
              .m3u · .m3u8 · .txt · .html · .json · .csv · .xml
            </p>
            {parseProgress && <p className="text-xs text-amber-300 mt-2">{parseProgress}</p>}
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="px-3 py-2 rounded-lg bg-red-500/15 border border-red-500/30 text-xs text-red-200">
          {errorMsg}
        </div>
      )}
      {warnings.map((w, i) => (
        <div key={i} className="px-3 py-2 rounded-lg bg-amber-500/15 border border-amber-500/30 text-xs text-amber-200">
          {w}
        </div>
      ))}

      {rows.length > 0 && (
        <div className="space-y-2 pt-2 border-t border-white/10">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-white">
              {lang === 'ar'
                ? `المصادر المستخرجة (${selectedRows.length} / ${rows.length} محدد)`
                : `Extracted Sources (${selectedRows.length} / ${rows.length} selected)`}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setRows((prev) => prev.map((r) => ({ ...r, selected: !r.selected })))}
                className="px-2.5 py-1 rounded bg-white/10 text-[11px] text-neutral-200"
              >
                {lang === 'ar' ? 'عكس التحديد' : 'Toggle Selection'}
              </button>
              <button
                type="button"
                disabled={submitting || selectedRows.length === 0}
                onClick={() => void handleCommitImport()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold disabled:opacity-40"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>
                  {submitting
                    ? '...'
                    : lang === 'ar'
                      ? `إضافة المحدد (${selectedRows.length})`
                      : `Add Selected (${selectedRows.length})`}
                </span>
              </button>
            </div>
          </div>

          <div className="max-h-64 overflow-y-auto space-y-1.5 pe-1">
            {rows.map((r) => (
              <div
                key={r.id}
                className="flex flex-wrap items-center justify-between gap-2 bg-[#121212] border border-white/10 rounded-lg p-2.5"
              >
                <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={r.selected}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((x) => (x.id === r.id ? { ...x, selected: e.target.checked } : x))
                      )
                    }
                    className="accent-[#E50914] shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-white truncate">{r.label}</span>
                      <span className="px-1.5 py-0.5 rounded bg-white/10 text-[10px] font-mono text-neutral-300">
                        {r.streamType}
                      </span>
                      {r.country && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-[10px] text-amber-300">
                          {r.country}
                        </span>
                      )}
                      {r.testStatus === 'ok' && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] text-emerald-400">
                          <CheckCircle2 className="w-3 h-3" /> OK
                        </span>
                      )}
                      {r.testStatus === 'error' && (
                        <span className="text-[10px] text-red-400">{r.testMessage || 'Error'}</span>
                      )}
                    </div>
                    <p className="text-[11px] font-mono text-neutral-400 truncate" dir="ltr">
                      {r.normalizedUrl || r.url}
                    </p>
                  </div>
                </label>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleTestRow(r.id)}
                    className="px-2 py-1 rounded bg-white/10 hover:bg-white/20 text-[11px] text-white"
                  >
                    {r.testStatus === 'testing' ? '...' : lang === 'ar' ? 'فحص' : 'Test'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewRow(previewRow?.id === r.id ? null : r)}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#D4AF37]/15 text-[#D4AF37] text-[11px] font-semibold"
                  >
                    <Play className="w-3 h-3" />
                    <span>{lang === 'ar' ? 'معاينة' : 'Preview'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRows((prev) => prev.filter((x) => x.id !== r.id))}
                    className="p-1 rounded bg-red-500/15 text-red-300"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {previewSourceObj && (
        <div className="space-y-1.5 pt-2 border-t border-white/10">
          <div className="flex items-center justify-between text-xs text-neutral-300">
            <span>{previewSourceObj.providerName}</span>
            <button
              type="button"
              onClick={() => setPreviewRow(null)}
              className="text-neutral-400 hover:text-white"
            >
              ×
            </button>
          </div>
          <UniversalPlayer
            key={previewSourceObj.id}
            contentId={previewSourceObj.id}
            title={previewSourceObj.providerName}
            lang={lang}
            source={previewSourceObj}
            isAdminTestMode
          />
        </div>
      )}
    </div>
  );
};
