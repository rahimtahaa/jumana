import React, { useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  updateProfile,
} from 'firebase/auth';
import { X } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { auth, googleProvider } from '../lib/firebase';
import { t } from '../lib/i18n';

export const AuthModal: React.FC = () => {
  const { authModalOpen, closeAuthModal, lang } = useApp();
  const [mode, setMode] = useState<'login' | 'signup' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');

  if (!authModalOpen) return null;

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    setInfoMsg('');
    setLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
      closeAuthModal();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Google Sign-In failed');
    } finally {
      setLoading(false);
    }
  };

  const handleEmailSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');
    setLoading(true);
    try {
      if (mode === 'reset') {
        await sendPasswordResetEmail(auth, email.trim());
        setInfoMsg(t(lang, 'resetPasswordSent'));
      } else if (mode === 'signup') {
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        if (displayName.trim()) {
          await updateProfile(cred.user, { displayName: displayName.trim() });
        }
        await sendEmailVerification(cred.user);
        setInfoMsg(
          lang === 'ar'
            ? 'تم إنشاء الحساب وإرسال رابط التفعيل إلى بريدك الإلكتروني. يرجى تأكيد البريد ثم تسجيل الدخول.'
            : 'Account created! A verification link has been sent to your email. Verify your email before signing in.'
        );
      } else {
        const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
        if (!cred.user.emailVerified) {
          await sendEmailVerification(cred.user);
          setInfoMsg(
            lang === 'ar'
              ? 'يرجى تأكيد بريدك الإلكتروني أولاً (تم إرسال رابط جديد)، أو استخدم تسجيل الدخول عبر Google.'
              : 'Please verify your email first (a new link was sent), or sign in instantly with Google.'
          );
        } else {
          closeAuthModal();
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication error';
      if (msg.includes('operation-not-allowed')) {
        setErrorMsg(
          lang === 'ar'
            ? 'تسجيل الدخول بالبريد وكلمة المرور غير مفعّل في Firebase Console (Authentication → Sign-in method). يمكنك الدخول فوراً عبر Google أو تفعيله من لوحة Firebase.'
            : 'Email/Password sign-in is not yet enabled in Firebase Console (Authentication → Sign-in method). Use Google Sign-In or enable Email/Password in Firebase.'
        );
      } else {
        setErrorMsg(msg);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="relative w-full max-w-md bg-[#121212] border border-white/15 rounded-2xl p-6 sm:p-8 shadow-2xl">
        <button
          type="button"
          onClick={closeAuthModal}
          aria-label="Close"
          className="absolute top-4 end-4 p-2 text-neutral-400 hover:text-white rounded-lg"
        >
          <X className="w-5 h-5" />
        </button>

        <h2 className="text-2xl font-bold text-white mb-1">
          {mode === 'login' ? t(lang, 'signIn') : mode === 'signup' ? t(lang, 'signUp') : t(lang, 'forgotPassword')}
        </h2>
        <p className="text-xs text-neutral-400 mb-6">
          {lang === 'ar' ? 'استمتع بالمشاهدة وحفظ قائمتك وسجل المشاهدة' : 'Sign in to save your watchlist and resume playback'}
        </p>

        {/* Primary Google Sign-In */}
        <button
          type="button"
          disabled={loading}
          onClick={() => void handleGoogleSignIn()}
          className="w-full py-3 px-4 rounded-xl bg-white hover:bg-neutral-100 text-neutral-900 font-bold text-sm flex items-center justify-center gap-3 transition-colors disabled:opacity-50"
        >
          <svg className="w-5 h-5" viewBox="0 0 24 24" aria-hidden="true">
            <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
            <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
            <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />
            <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
          </svg>
          <span>{t(lang, 'signInWithGoogle')}</span>
        </button>

        <div className="my-5 flex items-center gap-3 text-xs text-neutral-500">
          <div className="h-px flex-1 bg-white/10" />
          <span>{lang === 'ar' ? 'أو بالبريد الإلكتروني' : 'or with email'}</span>
          <div className="h-px flex-1 bg-white/10" />
        </div>

        <form onSubmit={handleEmailSubmit} className="space-y-3.5">
          {mode === 'signup' && (
            <input
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={lang === 'ar' ? 'الاسم الكامل' : 'Full Name'}
              className="w-full px-4 py-2.5 bg-[#080808] border border-white/15 rounded-xl text-sm text-white placeholder:text-neutral-500 focus:border-[#E50914] focus:outline-none"
            />
          )}
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={lang === 'ar' ? 'البريد الإلكتروني' : 'Email address'}
            className="w-full px-4 py-2.5 bg-[#080808] border border-white/15 rounded-xl text-sm text-white placeholder:text-neutral-500 focus:border-[#E50914] focus:outline-none"
          />
          {mode !== 'reset' && (
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={lang === 'ar' ? 'كلمة المرور' : 'Password'}
              className="w-full px-4 py-2.5 bg-[#080808] border border-white/15 rounded-xl text-sm text-white placeholder:text-neutral-500 focus:border-[#E50914] focus:outline-none"
            />
          )}

          {errorMsg && <p className="text-xs text-red-400 leading-relaxed">{errorMsg}</p>}
          {infoMsg && <p className="text-xs text-emerald-400 leading-relaxed">{infoMsg}</p>}

          <button
            type="submit"
            disabled={loading}
            className="w-full py-2.5 px-4 rounded-xl bg-[#E50914] hover:bg-[#c80812] text-white font-semibold text-sm transition-colors disabled:opacity-50"
          >
            {loading
              ? '...'
              : mode === 'login'
              ? t(lang, 'signIn')
              : mode === 'signup'
              ? t(lang, 'signUp')
              : lang === 'ar'
              ? 'إرسال رابط الاستعادة'
              : 'Send Reset Link'}
          </button>
        </form>

        <div className="mt-5 flex items-center justify-between text-xs text-neutral-400">
          {mode === 'login' ? (
            <>
              <button type="button" onClick={() => setMode('signup')} className="hover:text-white">
                {t(lang, 'signUp')}
              </button>
              <button type="button" onClick={() => setMode('reset')} className="hover:text-white">
                {t(lang, 'forgotPassword')}
              </button>
            </>
          ) : (
            <button type="button" onClick={() => setMode('login')} className="hover:text-white">
              {t(lang, 'signIn')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
