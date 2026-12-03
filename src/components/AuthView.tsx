import { type FormEvent, useState } from 'react';
import { BookOpen, CheckCircle2, Eye, EyeOff, Globe, Lock, Mail, User } from 'lucide-react';
import libraryImg from '../assets/images/explore_library_reading_1796000361367.jpg';
import { api, ApiClientError } from '../lib/api.js';
import type { Locale, UserProfile } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import { EduScrollLogo, EduScrollWordmark } from './EduScrollLogo.js';
import { ErrorAlert, GradientButton, IconInput } from './ui/DesignPrimitives.js';

interface AuthViewProps {
  locale: Locale;
  t: Translations;
  onAuthenticated: (user: UserProfile) => void;
  onToggleLocale: () => void;
  onReplayIntro?: () => void;
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.79-.07-1.54-.19-2.27h-11.3v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"
      />
      <path
        fill="#34A853"
        d="M12.255 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96h-3.98v3.09C3.515 21.3 7.565 24 12.255 24z"
      />
      <path
        fill="#FBBC05"
        d="M5.525 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62h-3.98a11.86 11.86 0 000 10.76l3.98-3.09z"
      />
      <path
        fill="#EA4335"
        d="M12.255 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C18.205 1.19 15.495 0 12.255 0c-4.69 0-8.74 2.7-10.71 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"
      />
    </svg>
  );
}

function AppleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
    </svg>
  );
}

export function AuthView({
  locale,
  t,
  onAuthenticated,
  onToggleLocale,
  onReplayIntro,
}: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showForgotInfo, setShowForgotInfo] = useState(false);
  const [socialNotice, setSocialNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const highlights =
    locale === 'ar'
      ? [
          'ارفع ملفات PDF أو DOCX أو انسخ ملاحظات المحاضرات لاستخراج أهم المفاهيم تلقائياً.',
          'احصل على مقاطع تعليمية قصيرة ومصنّفة بحسب دقة التطابق والمدة واللغة.',
          'تصفح المقاطع بوضع الريلز، واحفظ المهم في مكتبتك، وتابع تقدمك في أي وقت.',
        ]
      : [
          'Upload PDF, DOCX, TXT, or lecture notes to extract the core study concepts.',
          'Get matched short study clips ranked by topic accuracy, duration, and language.',
          'Review clips in full-screen Reels mode, save lessons to your library, and track progress.',
        ];

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSocialNotice(null);
    setSubmitting(true);

    try {
      if (mode === 'login') {
        const res = await api.login({ email: email.trim(), password });
        onAuthenticated(res.user);
      } else {
        const res = await api.register({
          displayName: displayName.trim(),
          email: email.trim(),
          password,
          preferredLocale: locale,
        });
        onAuthenticated(res.user);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Unable to complete authentication. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  function handleSocialAuthPlaceholder() {
    setError(null);
    setSocialNotice(t.authSocialUnavailable);
  }

  return (
    <div className="flex min-h-screen flex-col justify-between bg-[var(--bg-canvas)] px-4 py-5 text-[var(--text-primary)] sm:px-6 lg:px-10">
      {/* Top Bar */}
      <header className="mx-auto flex w-full max-w-5xl items-center justify-between">
        <div className="flex items-center gap-2.5">
          <EduScrollLogo size={30} />
          <EduScrollWordmark size="md" />
        </div>

        <div className="flex items-center gap-2">
          {onReplayIntro && (
            <button
              type="button"
              onClick={onReplayIntro}
              className="min-h-[40px] rounded-xl px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            >
              {t.authShowIntroAgain}
            </button>
          )}
          <button
            type="button"
            onClick={onToggleLocale}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-muted)]"
          >
            <Globe className="h-3.5 w-3.5 text-[var(--text-secondary)]" aria-hidden="true" />
            <span>{t.toggleLocaleLabel}</span>
          </button>
        </div>
      </header>

      {/* Main Content: Balanced 2-Column Editorial Layout on Desktop, Compact Card on Mobile */}
      <main className="mx-auto my-auto w-full max-w-5xl py-6 lg:py-10 animate-fade-subtle">
        <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-12">
          {/* Desktop Editorial Product Overview */}
          <section className="hidden lg:col-span-7 lg:flex lg:flex-col lg:space-y-6">
            <div className="space-y-3">
              <h1 className="text-4xl font-bold leading-[1.15] tracking-tight text-[var(--text-primary)]">
                {locale === 'ar'
                  ? 'حوّل محاضراتك وملاحظاتك إلى تغذية دراسية قصيرة ومرتبطة بالمنهج.'
                  : 'Turn lecture PDFs and notes into focused short-video study feeds.'}
              </h1>
              <p className="max-w-xl text-base leading-relaxed text-[var(--text-secondary)]">
                {t.brandMotto}
              </p>
            </div>

            <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
              <img
                src={libraryImg}
                alt={locale === 'ar' ? 'مساحة قراءة ودراسة مرتبة' : 'Focused library study desk'}
                className="aspect-[16/9] w-full object-cover"
              />
            </div>

            <ul className="space-y-2.5">
              {highlights.map((item) => (
                <li
                  key={item}
                  className="flex items-start gap-2.5 text-sm leading-relaxed text-[var(--text-secondary)]"
                >
                  <CheckCircle2
                    className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-text)]"
                    aria-hidden="true"
                  />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </section>

          {/* Auth Card */}
          <section className="mx-auto w-full max-w-[420px] lg:col-span-5 lg:max-w-none">
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 shadow-xs sm:p-7">
              <div className="mb-6">
                <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-[var(--accent-text)] lg:hidden">
                  <BookOpen className="h-4 w-4" aria-hidden="true" />
                  <span>{t.brandMotto}</span>
                </div>
                <h2 className="text-xl font-bold tracking-tight text-[var(--text-primary)] sm:text-2xl">
                  {mode === 'login' ? t.authSignInTab : t.authRegisterTab}
                </h2>
                <p className="mt-1 text-sm text-[var(--text-secondary)]">
                  {mode === 'login'
                    ? locale === 'ar'
                      ? 'سجّل دخولك للوصول إلى جلساتك ومكتبتك المحفوظة.'
                      : 'Sign in to continue your study sessions and saved videos.'
                    : locale === 'ar'
                      ? 'أنشئ حساباً لحفظ جلساتك وتخصيص تغذيتك الدراسية.'
                      : 'Create an account to save study sessions and tailor your feed.'}
                </p>
              </div>

              {/* Email & Password Form First for Fast Direct Entry */}
              <form onSubmit={handleSubmit} className="space-y-4" noValidate>
                {mode === 'register' && (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="auth-display-name"
                      className="block text-xs font-semibold text-[var(--text-primary)]"
                    >
                      {t.authDisplayName}
                    </label>
                    <IconInput
                      id="auth-display-name"
                      type="text"
                      required
                      minLength={2}
                      maxLength={80}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder={t.authDisplayNamePlaceholder}
                      leadingIcon={<User className="h-4 w-4" aria-hidden="true" />}
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <label
                    htmlFor="auth-email"
                    className="block text-xs font-semibold text-[var(--text-primary)]"
                  >
                    {t.authEmail}
                  </label>
                  <IconInput
                    id="auth-email"
                    type="email"
                    required
                    autoComplete="email"
                    dir="ltr"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t.authEmailPlaceholder}
                    leadingIcon={<Mail className="h-4 w-4" aria-hidden="true" />}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label
                      htmlFor="auth-password"
                      className="block text-xs font-semibold text-[var(--text-primary)]"
                    >
                      {t.authPassword}
                    </label>
                    {mode === 'login' && (
                      <button
                        type="button"
                        onClick={() => setShowForgotInfo((prev) => !prev)}
                        className="rounded px-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-text)]"
                      >
                        {t.authForgotPassword}
                      </button>
                    )}
                  </div>
                  <IconInput
                    id="auth-password"
                    type={showPassword ? 'text' : 'password'}
                    required
                    minLength={8}
                    autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t.authPasswordPlaceholder}
                    leadingIcon={<Lock className="h-4 w-4" aria-hidden="true" />}
                    trailingSlot={
                      <button
                        type="button"
                        onClick={() => setShowPassword((prev) => !prev)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                      >
                        {showPassword ? (
                          <EyeOff className="h-4 w-4" aria-hidden="true" />
                        ) : (
                          <Eye className="h-4 w-4" aria-hidden="true" />
                        )}
                      </button>
                    }
                  />
                  {mode === 'register' && (
                    <p className="text-xs text-[var(--text-secondary)]">
                      {t.authPasswordHint}
                    </p>
                  )}
                </div>

                {showForgotInfo && mode === 'login' && (
                  <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {t.authForgotPasswordNotice}
                  </div>
                )}

                {error && <ErrorAlert message={error} />}

                <GradientButton type="submit" disabled={submitting}>
                  {submitting
                    ? t.authSubmitting
                    : mode === 'login'
                      ? t.authSignInCta
                      : t.authRegisterCta}
                </GradientButton>
              </form>

              {/* Divider */}
              <div className="my-5 flex items-center gap-3">
                <span className="h-px flex-1 bg-[var(--border-subtle)]" />
                <span className="text-xs font-medium text-[var(--text-secondary)]">
                  {t.authOrDivider}
                </span>
                <span className="h-px flex-1 bg-[var(--border-subtle)]" />
              </div>

              {/* Social Sign-In Options */}
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={handleSocialAuthPlaceholder}
                  className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-muted)]"
                >
                  <GoogleIcon />
                  <span className="truncate">Google</span>
                </button>

                <button
                  type="button"
                  onClick={handleSocialAuthPlaceholder}
                  className="flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--bg-muted)]"
                >
                  <AppleIcon />
                  <span className="truncate">Apple</span>
                </button>
              </div>

              {socialNotice && (
                <div
                  role="status"
                  className="mt-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-primary)]"
                >
                  {socialNotice}
                </div>
              )}

              {/* Bottom Account Mode Switch */}
              <div className="mt-6 border-t border-[var(--border-subtle)] pt-4 text-center text-xs text-[var(--text-secondary)]">
                {mode === 'login' ? (
                  <>
                    {t.authNoAccountPrompt}{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setMode('register');
                        setError(null);
                        setShowForgotInfo(false);
                      }}
                      className="rounded px-1 font-semibold text-[var(--accent-text)] hover:underline"
                    >
                      {t.authRegisterTab}
                    </button>
                  </>
                ) : (
                  <>
                    {t.authHasAccountPrompt}{' '}
                    <button
                      type="button"
                      onClick={() => {
                        setMode('login');
                        setError(null);
                      }}
                      className="rounded px-1 font-semibold text-[var(--accent-text)] hover:underline"
                    >
                      {t.authSignInTab}
                    </button>
                  </>
                )}
              </div>
            </div>
          </section>
        </div>
      </main>

      <footer className="mx-auto w-full max-w-5xl py-2 text-center text-xs text-[var(--text-secondary)] lg:text-start">
        EduScroll · {t.brandMotto}
      </footer>
    </div>
  );
}
