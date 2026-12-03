import React, { useMemo } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Globe,
  Info,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
} from 'lucide-react';
import {
  isTrustedFirstPartyEmbed,
  resolveIframeCompatibilityProfile,
} from '../lib/sourceSanitizer';
import type { UniversalPlayerDiagnostics } from './UniversalPlayer';
import type { IframeCompatibilityMode, Language, SourceTestResult } from '../types/streaming';

interface PlayerCompatibilityPanelProps {
  lang: Language;
  sourceUrl: string;
  detectedType?: string;
  iframeMode: IframeCompatibilityMode;
  onIframeModeChange: (mode: IframeCompatibilityMode) => void;
  sandboxNote?: string;
  onSandboxNoteChange?: (note: string) => void;
  customProfilesJson?: string;
  serverProbeResult?: SourceTestResult | null;
  playerDiagnostics?: UniversalPlayerDiagnostics | null;
  onApproveHost?: (host: string, mode: Exclude<IframeCompatibilityMode, 'auto'>) => void;
  compact?: boolean;
}

export const PlayerCompatibilityPanel: React.FC<PlayerCompatibilityPanelProps> = ({
  lang,
  sourceUrl,
  detectedType,
  iframeMode,
  onIframeModeChange,
  sandboxNote = '',
  onSandboxNoteChange,
  customProfilesJson,
  serverProbeResult,
  playerDiagnostics,
  onApproveHost,
  compact = false,
}) => {
  const isAr = lang === 'ar';

  const resolvedProfile = useMemo(() => {
    const clean = sourceUrl.trim();
    if (!clean) return null;
    return resolveIframeCompatibilityProfile(clean, customProfilesJson, iframeMode, {
      hasExplicitSandboxNote: Boolean(sandboxNote.trim() || (iframeMode && iframeMode !== 'auto')),
    });
  }, [sourceUrl, customProfilesJson, iframeMode, sandboxNote]);

  const providerHost = useMemo(() => {
    if (playerDiagnostics?.providerHost) return playerDiagnostics.providerHost;
    if (serverProbeResult?.providerHost) return serverProbeResult.providerHost;
    if (resolvedProfile?.matchedHost) return resolvedProfile.matchedHost;
    try {
      return new URL(sourceUrl.trim()).hostname.toLowerCase();
    } catch {
      return '';
    }
  }, [playerDiagnostics?.providerHost, serverProbeResult?.providerHost, resolvedProfile?.matchedHost, sourceUrl]);

  const isTrustedOfficial = useMemo(() => {
    if (!sourceUrl.trim()) return false;
    return isTrustedFirstPartyEmbed(sourceUrl.trim()) || Boolean(resolvedProfile?.profileSource === 'admin_host_profile');
  }, [sourceUrl, resolvedProfile?.profileSource]);

  const effectiveMode = playerDiagnostics?.iframeMode || resolvedProfile?.mode || (iframeMode === 'auto' ? 'strict_sandbox' : iframeMode);
  const sandboxActive =
    playerDiagnostics !== undefined && playerDiagnostics !== null
      ? playerDiagnostics.sandboxActive
      : effectiveMode !== 'verified_unsandboxed' &&
        effectiveMode !== 'external_only' &&
        effectiveMode !== 'official_external';

  const probeStatus = serverProbeResult?.serverCheckStatus ||
    (serverProbeResult
      ? serverProbeResult.blocksFrame
        ? 'blocked_xfo_csp'
        : serverProbeResult.statusCode === 403
          ? 'http_403_waf'
          : serverProbeResult.ok
            ? 'reachable'
            : 'unreachable'
      : undefined);

  const showSecurityRiskWarning =
    iframeMode === 'verified_unsandboxed' ||
    effectiveMode === 'verified_unsandboxed' ||
    Boolean(serverProbeResult?.sandboxHintDetected) ||
    Boolean(playerDiagnostics?.sandboxReviewRequired);

  const modeLabels: Record<IframeCompatibilityMode, string> = {
    auto: isAr ? 'auto — الوضع التلقائي الآمن (Safe Default)' : 'auto — Safe Default',
    strict_sandbox: isAr ? 'strict_sandbox — الوضع المقيد الآمن' : 'strict_sandbox — Strict Isolation',
    relaxed_sandbox: isAr ? 'relaxed_sandbox — الوضع المتوافق مع المزود' : 'relaxed_sandbox — Compatible Sandbox',
    verified_unsandboxed: isAr
      ? 'verified_unsandboxed — دون Sandbox (المصادر الموثوقة فقط)'
      : 'verified_unsandboxed — Unsandboxed (Approved Only)',
    official_external: isAr ? 'official_external — فتح المصدر الرسمي خارجيًا' : 'official_external — Official External',
    external_only: isAr ? 'external_only — خارجي فقط (منع التضمين)' : 'external_only — External Only',
  };

  return (
    <div
      className={`rounded-2xl bg-[#101010] border border-white/10 ${compact ? 'p-3 space-y-2.5' : 'p-4 space-y-3'}`}
      dir={isAr ? 'rtl' : 'ltr'}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[#D4AF37] shrink-0" />
          <h4 className="text-xs sm:text-sm font-bold text-white">
            {isAr ? 'إعدادات توافق المشغل – Player Compatibility' : 'Player Compatibility Settings'}
          </h4>
        </div>
        {providerHost && (
          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-white/5 border border-white/10 text-[11px] font-mono text-neutral-300" dir="ltr">
            <Globe className="w-3 h-3 text-[#D4AF37]" />
            {providerHost}
          </span>
        )}
      </div>

      {/* Mode Selector + Note */}
      <div className={`grid grid-cols-1 ${onSandboxNoteChange && !compact ? 'sm:grid-cols-2' : ''} gap-2.5`}>
        <div>
          <label className="block text-[11px] text-neutral-400 mb-1">
            {isAr ? 'وضع التوافق للمصدر (Compatibility Profile)' : 'Compatibility Mode'}
          </label>
          <select
            value={iframeMode}
            onChange={(e) => onIframeModeChange(e.target.value as IframeCompatibilityMode)}
            className="w-full rounded-xl bg-[#181818] border border-white/15 px-3 py-2 text-xs text-white focus:outline-none focus:border-[#E50914]"
          >
            {(Object.keys(modeLabels) as IframeCompatibilityMode[]).map((k) => (
              <option key={k} value={k}>
                {modeLabels[k]}
              </option>
            ))}
          </select>
        </div>

        {onSandboxNoteChange && !compact && (
          <div>
            <label className="block text-[11px] text-neutral-400 mb-1">
              {isAr ? 'ملاحظة الاعتماد / سبب التعديل' : 'Compatibility / Approval Note'}
            </label>
            <input
              type="text"
              value={sandboxNote}
              onChange={(e) => onSandboxNoteChange(e.target.value)}
              placeholder={isAr ? 'مثال: مصدر رسمي يرفض sandbox' : 'e.g. Official provider rejects sandbox'}
              className="w-full rounded-xl bg-[#181818] border border-white/15 px-3 py-2 text-xs text-white focus:outline-none focus:border-[#E50914]"
            />
          </div>
        )}
      </div>

      {/* 4-Stage Separated Telemetry Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-[11px]">
        {/* Stage 1: Parse */}
        <div className="rounded-xl bg-black/40 border border-white/10 p-2.5 space-y-1">
          <div className="text-[10px] text-neutral-400 font-semibold">
            {isAr ? '1. تحليل الرابط' : '1. Source Parse'}
          </div>
          <div className="font-bold text-white flex items-center gap-1.5">
            {sourceUrl.trim() ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <AlertTriangle className="w-3.5 h-3.5 text-neutral-400 shrink-0" />
            )}
            <span className="truncate">{detectedType || (sourceUrl.trim() ? 'embed / url' : isAr ? 'لا يوجد رابط' : 'Empty')}</span>
          </div>
          {sourceUrl.trim() && (
            <p className="text-[10px] text-neutral-500 font-mono truncate" dir="ltr" title={sourceUrl}>
              {sourceUrl}
            </p>
          )}
        </div>

        {/* Stage 2: Server Embed Check */}
        <div className="rounded-xl bg-black/40 border border-white/10 p-2.5 space-y-1">
          <div className="text-[10px] text-neutral-400 font-semibold">
            {isAr ? '2. فحص الخادم' : '2. Server Probe'}
          </div>
          {probeStatus === 'reachable' ? (
            <div className="font-bold text-emerald-400 flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              <span>HTTP {serverProbeResult?.statusCode || 200}</span>
            </div>
          ) : probeStatus === 'http_403_waf' ? (
            <div className="font-bold text-amber-300 flex items-center gap-1">
              <Info className="w-3.5 h-3.5 shrink-0" />
              <span>HTTP 403 WAF ({isAr ? 'مسموح بالحفظ' : 'Save OK'})</span>
            </div>
          ) : probeStatus === 'blocked_xfo_csp' ? (
            <div className="font-bold text-rose-400 flex items-center gap-1">
              <ShieldOff className="w-3.5 h-3.5 shrink-0" />
              <span>{isAr ? 'محجوب (XFO / CSP)' : 'Blocked XFO/CSP'}</span>
            </div>
          ) : probeStatus === 'unreachable' ? (
            <div className="font-bold text-amber-400 flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              <span>{isAr ? 'تعذر فحص الخادم' : 'Unreachable'}</span>
            </div>
          ) : (
            <div className="font-semibold text-neutral-400">
              {isAr ? 'لم يُختبر من الخادم بعد' : 'Not probed yet'}
            </div>
          )}
        </div>

        {/* Stage 3: DOM Sandbox State */}
        <div className="rounded-xl bg-black/40 border border-white/10 p-2.5 space-y-1">
          <div className="text-[10px] text-neutral-400 font-semibold">
            {isAr ? '3. حالة Sandbox في DOM' : '3. DOM Sandbox Status'}
          </div>
          {effectiveMode === 'external_only' || effectiveMode === 'official_external' ? (
            <div className="font-bold text-sky-300 flex items-center gap-1">
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
              <span>{effectiveMode === 'official_external' ? 'Official External' : 'External Only'}</span>
            </div>
          ) : sandboxActive ? (
            <div className="font-bold text-emerald-400 flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
              <span>{isAr ? 'sandbox مفعّل (آمن)' : 'sandbox Active'}</span>
            </div>
          ) : (
            <div className="font-bold text-amber-300 flex items-center gap-1">
              <ShieldOff className="w-3.5 h-3.5 shrink-0" />
              <span>{isAr ? 'دون sandbox (مصرّح)' : 'Unsandboxed (Explicit)'}</span>
            </div>
          )}
        </div>

        {/* Stage 4: Playback Verification */}
        <div className="rounded-xl bg-black/40 border border-white/10 p-2.5 space-y-1">
          <div className="text-[10px] text-neutral-400 font-semibold">
            {isAr ? '4. حالة التشغيل الفعلية' : '4. Playback Verification'}
          </div>
          {playerDiagnostics?.videoPlaybackStatus === 'playing' ? (
            <div className="font-bold text-emerald-400">
              {isAr ? 'يعمل فعليًا داخل المشغل' : 'Playing'}
            </div>
          ) : playerDiagnostics?.videoPlaybackStatus === 'unverified_cross_origin' ? (
            <div className="font-bold text-amber-300">
              {isAr ? 'إطار محمّل (Cross-Origin غير مؤكد)' : 'Loaded (Unverified Cross-Origin)'}
            </div>
          ) : playerDiagnostics?.videoPlaybackStatus === 'error' ? (
            <div className="font-bold text-rose-400">
              {playerDiagnostics.errorCode || (isAr ? 'فشل / مرفوض' : 'Playback Error')}
            </div>
          ) : playerDiagnostics?.videoPlaybackStatus === 'external_redirect' ? (
            <div className="font-bold text-sky-300">
              {isAr ? 'فتح خارجي' : 'External Open'}
            </div>
          ) : (
            <div className="font-semibold text-neutral-400">
              {isAr ? 'جاهز للمعاينة' : 'Ready to preview'}
            </div>
          )}
        </div>
      </div>

      {/* Explicit Admin Security Warning when unsandboxed or host rejects sandbox */}
      {showSecurityRiskWarning && (
        <div
          className={`rounded-xl border p-3 text-[11px] leading-relaxed space-y-1.5 ${
            iframeMode === 'verified_unsandboxed' && !isTrustedOfficial
              ? 'bg-amber-950/35 border-amber-400/40 text-amber-200'
              : 'bg-white/5 border-white/15 text-neutral-200'
          }`}
        >
          <div className="flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1 flex-1">
              <p className="font-bold text-amber-300">
                {serverProbeResult?.sandboxHintDetected || playerDiagnostics?.sandboxReviewRequired
                  ? isAr
                    ? 'تنبيه التوافق: هذا المزود يرفض خاصية sandbox (مثل unsandbox.js).'
                    : 'Compatibility Notice: Provider script rejects sandbox attribute.'
                  : isAr
                    ? 'تحذير أمان: تشغيل iframe دون sandbox يعرض الزوار للنوافذ المنبثقة وإعادة التوجيه.'
                    : 'Security Notice: Omitting iframe sandbox allows provider popups and redirects.'}
              </p>
              <p className="text-neutral-300">
                {!isTrustedOfficial
                  ? isAr
                    ? 'نطاق غير رسمي: يُنصح باختيار "official_external" أو "external_only" أو استبداله برابط بث مباشر (M3U8) أو مزود رسمي، ولا تفعّل "verified_unsandboxed" إلا بعد مراجعتك وموافقتك الصريحة.'
                    : 'Untrusted third-party host: Prefer official_external or a direct M3U8/official embed unless you explicitly approve unsandboxed mode.'
                  : isAr
                    ? 'مزود رسمي موثوق: يمكن تشغيله في وضع "verified_unsandboxed" داخل المنصة بأمان.'
                    : 'Trusted official provider: verified_unsandboxed is safe to embed inside the player.'}
              </p>
              {serverProbeResult?.sandboxWarning && (
                <p className="text-[10px] text-amber-200/90 font-mono" dir="ltr">
                  {serverProbeResult.sandboxWarning}
                </p>
              )}
              {(playerDiagnostics?.errorCode || playerDiagnostics?.sandboxReviewRequired) && playerDiagnostics?.message ? (
                <p className="text-[10px] text-rose-300">
                  {playerDiagnostics.message}
                </p>
              ) : null}
            </div>
          </div>

          {onApproveHost && providerHost && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onApproveHost(providerHost, 'verified_unsandboxed')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#D4AF37] hover:bg-[#c59d28] text-black font-bold text-[11px]"
              >
                <ShieldCheck className="w-3.5 h-3.5" />
                <span>
                  {isAr
                    ? `اعتماد النطاق (${providerHost}) كـ Unsandboxed`
                    : `Approve Host (${providerHost}) Unsandboxed`}
                </span>
              </button>
              <button
                type="button"
                onClick={() => onIframeModeChange('official_external')}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white font-semibold text-[11px]"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>{isAr ? 'استخدام الفتح الرسمي الخارجي' : 'Use Official External'}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
