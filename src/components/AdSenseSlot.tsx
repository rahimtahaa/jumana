import React, { useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';

interface AdSenseSlotProps {
  placement: 'home' | 'category' | 'details';
}

export const AdSenseSlot: React.FC<AdSenseSlotProps> = ({ placement }) => {
  const { settings, lang } = useApp();

  const slotId =
    placement === 'home'
      ? settings.adsenseSlotHome
      : placement === 'category'
      ? settings.adsenseSlotCategory
      : settings.adsenseSlotDetails;

  useEffect(() => {
    if (!settings.adsEnabled || !settings.adsenseClientId || !slotId) return;
    const scriptId = 'cinemax-adsense-script';
    if (!document.getElementById(scriptId)) {
      const s = document.createElement('script');
      s.id = scriptId;
      s.async = true;
      s.crossOrigin = 'anonymous';
      s.src = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${encodeURIComponent(settings.adsenseClientId)}`;
      document.head.appendChild(s);
    }
    try {
      const w = window as unknown as { adsbygoogle?: unknown[] };
      w.adsbygoogle = w.adsbygoogle || [];
      w.adsbygoogle.push({});
    } catch {
      // ignore if adblocker active
    }
  }, [settings.adsEnabled, settings.adsenseClientId, slotId]);

  if (!settings.adsEnabled) return null;

  return (
    <aside
      aria-label={t(lang, 'adNotice')}
      className="my-8 mx-auto max-w-5xl px-4 sm:px-8"
    >
      <div className="bg-[#121212] border border-white/10 rounded-xl p-4 flex flex-col items-center justify-center min-h-[100px] text-center">
        <span className="text-[11px] text-neutral-500 mb-2">{t(lang, 'adNotice')}</span>
        {settings.adsenseClientId && slotId ? (
          <ins
            className="adsbygoogle block w-full"
            style={{ display: 'block' }}
            data-ad-client={settings.adsenseClientId}
            data-ad-slot={slotId}
            data-ad-format="auto"
            data-full-width-responsive="true"
          />
        ) : (
          <p className="text-xs text-neutral-400">
            {lang === 'ar'
              ? 'مساحة Google AdSense مفعّلة — أضف معرّف الناشر ورقم الوحدة الإعلانية من لوحة الإدارة.'
              : 'Google AdSense placement enabled — configure Publisher Client ID and Slot ID in Admin Console.'}
          </p>
        )}
      </div>
    </aside>
  );
};
