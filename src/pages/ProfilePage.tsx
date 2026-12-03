import React, { useState } from 'react';
import { LogOut, User as UserIcon } from 'lucide-react';
import { MediaCard } from '../components/MediaCard';
import { MediaRow } from '../components/MediaRow';
import { useApp } from '../context/AppContext';
import { t } from '../lib/i18n';
import { updateUserProfileSettings } from '../services/firestoreService';

export const ProfilePage: React.FC = () => {
  const {
    user,
    userProfile,
    lang,
    setLanguage,
    favorites,
    watchHistory,
    openAuthModal,
    logout,
  } = useApp();

  const [displayName, setDisplayName] = useState(userProfile?.displayName || user?.displayName || '');
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');

  if (!user || !user.emailVerified) {
    return (
      <main className="min-h-screen bg-[#080808] pt-28 pb-24 px-4 flex items-center justify-center">
        <div className="max-w-md w-full bg-[#121212] border border-white/10 rounded-2xl p-8 text-center space-y-4">
          <UserIcon className="w-10 h-10 text-[#E50914] mx-auto" />
          <h1 className="text-xl font-bold text-white">{t(lang, 'profile')}</h1>
          <button
            type="button"
            onClick={openAuthModal}
            className="px-6 py-2.5 rounded-xl bg-[#E50914] text-white text-sm font-bold"
          >
            {t(lang, 'signIn')}
          </button>
        </div>
      </main>
    );
  }

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg('');
    try {
      await updateUserProfileSettings(user.uid, { displayName, preferredLang: lang });
      setSavedMsg(lang === 'ar' ? 'تم حفظ التغييرات بنجاح' : 'Profile settings saved');
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#080808] pt-24 pb-24 max-w-[1440px] mx-auto px-4 sm:px-8 space-y-10">
      <section className="bg-[#121212] border border-white/10 rounded-2xl p-6 sm:p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
        <div className="flex items-center gap-4">
          {userProfile?.photoURL || user.photoURL ? (
            <img
              src={userProfile?.photoURL || user.photoURL || ''}
              alt={displayName || 'Profile'}
              referrerPolicy="no-referrer"
              className="w-16 h-16 rounded-full object-cover border border-white/15"
            />
          ) : (
            <div className="w-16 h-16 rounded-full bg-[#E50914] text-white flex items-center justify-center text-2xl font-bold">
              {(displayName || user.email || 'U').charAt(0).toUpperCase()}
            </div>
          )}
          <div>
            <h1 className="text-2xl font-extrabold text-white">{userProfile?.displayName || user.displayName}</h1>
            <p className="text-xs text-neutral-400">{user.email}</p>
          </div>
        </div>

        <button
          type="button"
          onClick={() => void logout()}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 text-red-400 text-xs font-semibold"
        >
          <LogOut className="w-4 h-4" />
          <span>{t(lang, 'signOut')}</span>
        </button>
      </section>

      <form
        onSubmit={handleSave}
        className="max-w-xl bg-[#121212] border border-white/10 rounded-2xl p-6 space-y-4"
      >
        <h2 className="text-lg font-bold text-white">{t(lang, 'profile')}</h2>
        <div>
          <label className="block text-xs text-neutral-400 mb-1.5">
            {lang === 'ar' ? 'الاسم المعروض' : 'Display Name'}
          </label>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            className="w-full px-4 py-2.5 bg-[#080808] border border-white/15 rounded-xl text-sm text-white focus:border-[#E50914] focus:outline-none"
          />
        </div>
        <div>
          <label className="block text-xs text-neutral-400 mb-1.5">{t(lang, 'languageSetting')}</label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void setLanguage('ar')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold border ${
                lang === 'ar'
                  ? 'bg-[#E50914] border-[#E50914] text-white'
                  : 'bg-[#080808] border-white/15 text-neutral-300'
              }`}
            >
              العربية (RTL)
            </button>
            <button
              type="button"
              onClick={() => void setLanguage('en')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold border ${
                lang === 'en'
                  ? 'bg-[#E50914] border-[#E50914] text-white'
                  : 'bg-[#080808] border-white/15 text-neutral-300'
              }`}
            >
              English (LTR)
            </button>
          </div>
        </div>
        {savedMsg && <p className="text-xs text-emerald-400">{savedMsg}</p>}
        <button
          type="submit"
          disabled={saving}
          className="px-5 py-2.5 rounded-lg bg-[#E50914] hover:bg-[#c80812] text-white text-xs font-bold transition-colors"
        >
          {t(lang, 'saveChanges')}
        </button>
      </form>

      {watchHistory.length > 0 && (
        <MediaRow title={t(lang, 'watchHistory')}>
          {watchHistory.map((h) => (
            <MediaCard
              key={h.id}
              id={h.contentId}
              contentType={h.contentType}
              titleAr={h.titleAr || ''}
              titleEn={h.titleEn || ''}
              backdropPath={h.backdropPath}
              posterPath={h.posterPath}
              progressPercent={
                h.durationSeconds > 0 ? Math.round((h.progressSeconds / h.durationSeconds) * 100) : 0
              }
            />
          ))}
        </MediaRow>
      )}

      {favorites.length > 0 && (
        <MediaRow title={t(lang, 'navMyList')}>
          {favorites.map((f) => (
            <MediaCard
              key={f.id}
              id={f.contentId}
              contentType={f.contentType}
              titleAr={f.titleAr || ''}
              titleEn={f.titleEn || ''}
              backdropPath={f.backdropPath}
              posterPath={f.posterPath}
              releaseYear={f.releaseYear}
              voteAverage={f.voteAverage}
            />
          ))}
        </MediaRow>
      )}
    </main>
  );
};
