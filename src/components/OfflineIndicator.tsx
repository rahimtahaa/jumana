import React, { useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';

export const OfflineIndicator: React.FC = () => {
  const { lang } = useApp();
  const [offline, setOffline] = useState(() =>
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  useEffect(() => {
    const onOffline = () => setOffline(true);
    const onOnline = () => setOffline(false);
    window.addEventListener('offline', onOffline);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  if (!offline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-16 lg:bottom-4 inset-x-4 sm:inset-x-auto sm:end-6 z-50 flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-[#181818] border border-[#E50914]/60 text-white text-xs font-semibold shadow-2xl"
    >
      <WifiOff className="w-4 h-4 text-[#E50914] shrink-0" />
      <span>{t(lang, 'offlineBanner')}</span>
    </div>
  );
};
