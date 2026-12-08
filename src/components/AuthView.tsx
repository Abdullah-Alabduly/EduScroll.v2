import { type FormEvent, useState } from 'react';
import { Eye, EyeOff, Globe, Loader2, Lock, Mail, User } from 'lucide-react';
import { api, ApiClientError } from '../lib/api.js';
import {
  isFirebaseClientConfigured,
  mapFirebaseAuthError,
  signInWithEmail,
  signInWithGoogle,
  signUpWithEmail,
} from '../lib/firebase/client.js';
import { upsertFirestoreUserProfile } from '../lib/firebase/user-store.js';
import type { Locale, UserProfile } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import { EduScrollLogo, EduScrollWordmark } from './EduScrollLogo.js';
import { ErrorAlert, GradientButton, IconInput } from './ui/DesignPrimitives.js';

interface AuthViewProps {
  locale: Locale;
  t: Translations;
  onAuthenticated: (
    user: UserProfile,
    meta: { isNewRegistration: boolean; onboardingCompleted?: boolean },
  ) => void | Promise<void>;
  onToggleLocale: () => void;
  onReplayIntro?: () => void;
}

function GoogleMark() {
  return (
    <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.9l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.95H1.28v3.1A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.3a7.2 7.2 0 0 1 0-4.6V6.6H1.28a12 12 0 0 0 0 10.8l4-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.94 1.19 15.23 0 12 0A12 12 0 0 0 1.28 6.6l4 3.1c.95-2.84 3.6-4.95 6.72-4.95Z"
      />
    </svg>
  );
}

/**
 * Screen B — Authentication:
 * Centered Orange->Pink->Purple EduScroll brand mark,
 * Continue with Google button, neutral rounded Email/Password inputs,
 * full-width Orange->Pink->Purple Sign In CTA, and Sign Up link.
 */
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
  const [submitting, setSubmitting] = useState(false);
  const [googleSubmitting, setGoogleSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const firebaseEnabled = isFirebaseClientConfigured();

  async function finishFirebaseAuth(outcome: {
    user: { uid: string; email: string | null; displayName: string | null; photoURL: string | null };
    idToken: string;
    isNewUser: boolean;
    provider: 'google' | 'password';
  }, explicitDisplayName?: string) {
    const resolvedName =
      explicitDisplayName?.trim() ||
      outcome.user.displayName?.trim() ||
      outcome.user.email?.split('@')[0] ||
      'Learner';

    const sessionRes = await api.firebaseSession({
      idToken: outcome.idToken,
      displayName: resolvedName,
      preferredLocale: locale,
    });

    // Best-effort client-side Firestore profile mirror only if server Admin SDK did not already sync
    if (!sessionRes.firestoreSynced) {
      void upsertFirestoreUserProfile(
        {
          uid: outcome.user.uid,
          email: outcome.user.email ?? sessionRes.user.email,
          displayName: resolvedName,
          photoURL: outcome.user.photoURL,
          authProvider: outcome.provider,
          locale,
          onboardingCompleted: sessionRes.onboardingCompleted,
          interests: sessionRes.interests,
        },
        { silentOnPermissionDenied: true },
      ).catch(() => {});
    }

    await onAuthenticated(sessionRes.user, {
      isNewRegistration: outcome.isNewUser || !sessionRes.onboardingCompleted,
      onboardingCompleted: sessionRes.onboardingCompleted,
    });
  }

  async function handleGoogleSignIn() {
    setError(null);
    setGoogleSubmitting(true);
    try {
      const outcome = await signInWithGoogle();
      if (!outcome) {
        // Mobile redirect flow initiated; page will reload and resume automatically
        return;
      }
      await finishFirebaseAuth(outcome);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError(mapFirebaseAuthError(err, locale));
      }
    } finally {
      setGoogleSubmitting(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    const trimmedName = displayName.trim();
    if (!trimmedEmail || !password) {
      setError(
        locale === 'ar'
          ? 'يرجى إدخال البريد الإلكتروني وكلمة المرور.'
          : 'Please enter both your email address and password.',
      );
      return;
    }
    if (mode === 'register' && trimmedName.length < 2) {
      setError(
        locale === 'ar'
          ? 'يرجى إدخال الاسم الكامل (حرفان على الأقل).'
          : 'Please enter your full name (at least 2 characters).',
      );
      return;
    }
    if (mode === 'register' && password.length < 8) {
      setError(
        locale === 'ar'
          ? 'يجب أن تتكون كلمة المرور من 8 أحرف على الأقل.'
          : 'Password must be at least 8 characters long.',
      );
      return;
    }

    setSubmitting(true);

    try {
      if (firebaseEnabled) {
        if (mode === 'login') {
          const outcome = await signInWithEmail(trimmedEmail, password);
          await finishFirebaseAuth(outcome);
        } else {
          const outcome = await signUpWithEmail(trimmedEmail, password, trimmedName);
          await finishFirebaseAuth(outcome, trimmedName);
        }
      } else if (mode === 'login') {
        const res = await api.login({ email: trimmedEmail, password });
        await onAuthenticated(res.user, { isNewRegistration: false });
      } else {
        const res = await api.register({
          displayName: trimmedName,
          email: trimmedEmail,
          password,
          preferredLocale: locale,
        });
        await onAuthenticated(res.user, { isNewRegistration: true });
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else if (firebaseEnabled) {
        setError(mapFirebaseAuthError(err, locale));
      } else {
        setError(
          locale === 'ar'
            ? 'تعذّر إكمال تسجيل الدخول. يرجى المحاولة مرة أخرى.'
            : 'Unable to complete authentication. Please try again.',
        );
      }
    } finally {
      setSubmitting(false);
    }
  }

  const busy = submitting || googleSubmitting;

  return (
    <div
      data-testid="auth-view"
      className="flex min-h-screen flex-col justify-between bg-[var(--bg-canvas)] px-4 py-5 text-[var(--text-primary)] sm:px-6"
    >
      {/* Top Bar */}
      <header className="mx-auto flex w-full max-w-md items-center justify-between">
        {onReplayIntro ? (
          <button
            type="button"
            onClick={onReplayIntro}
            className="min-h-[38px] rounded-full px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
          >
            {t.authShowIntroAgain}
          </button>
        ) : (
          <span />
        )}

        <button
          type="button"
          onClick={onToggleLocale}
          className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-muted)]"
        >
          <Globe className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
          <span>{t.toggleLocaleLabel}</span>
        </button>
      </header>

      {/* Centered Clean Auth Column */}
      <main className="mx-auto my-auto w-full max-w-[400px] py-6 animate-fade-subtle">
        <div className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-8 shadow-xs sm:px-8">
          {/* Centered Brand Mark & Wordmark */}
          <div className="mb-6 flex flex-col items-center text-center">
            <EduScrollLogo size={64} />
            <h1 className="mt-3 leading-none">
              <EduScrollWordmark size="lg" />
            </h1>
            <p className="mt-1.5 text-xs font-medium text-[var(--text-secondary)]">
              {t.brandMotto}
            </p>
          </div>

          {/* Primary Google Sign-In CTA */}
          <button
            type="button"
            data-testid="auth-google-btn"
            disabled={busy}
            onClick={() => void handleGoogleSignIn()}
            className="flex min-h-[46px] w-full items-center justify-center gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-2.5 text-sm font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-muted)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {googleSubmitting ? (
              <Loader2 className="h-4 w-4 animate-spin text-[var(--accent-primary)]" aria-hidden="true" />
            ) : (
              <GoogleMark />
            )}
            <span>{t.authContinueWithGoogle}</span>
          </button>

          {/* Divider */}
          <div className="my-4 flex items-center gap-3">
            <span className="h-px flex-1 bg-[var(--border-subtle)]" />
            <span className="text-xs font-medium text-[var(--text-secondary)]">
              {t.authOrDivider}
            </span>
            <span className="h-px flex-1 bg-[var(--border-subtle)]" />
          </div>

          {/* Email & Password Form */}
          <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
            {mode === 'register' && (
              <div className="space-y-1">
                <label htmlFor="auth-display-name" className="sr-only">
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

            <div className="space-y-1">
              <label htmlFor="auth-email" className="sr-only">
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

            <div className="space-y-1">
              <label htmlFor="auth-password" className="sr-only">
                {t.authPassword}
              </label>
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
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                }
              />
              {mode === 'login' ? (
                <div className="flex justify-end pt-0.5">
                  <button
                    type="button"
                    onClick={() => setShowForgotInfo((prev) => !prev)}
                    className="rounded px-1 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
                  >
                    {t.authForgotPassword}
                  </button>
                </div>
              ) : (
                <p className="px-1 pt-0.5 text-xs text-[var(--text-secondary)]">
                  {t.authPasswordHint}
                </p>
              )}
            </div>

            {showForgotInfo && mode === 'login' && (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                {t.authForgotPasswordNotice}
              </div>
            )}

            {error && <ErrorAlert message={error} />}

            <GradientButton type="submit" disabled={busy} className="mt-1">
              {submitting
                ? t.authSubmitting
                : mode === 'login'
                  ? t.authSignInCta
                  : t.authRegisterCta}
            </GradientButton>
          </form>

          {/* Bottom Account Mode Switch */}
          <div className="mt-6 text-center text-xs text-[var(--text-secondary)]">
            {mode === 'login' ? (
              <>
                {t.authNoAccountPrompt}{' '}
                <button
                  type="button"
                  data-testid="auth-toggle-mode-btn"
                  onClick={() => {
                    setMode('register');
                    setError(null);
                    setShowForgotInfo(false);
                  }}
                  className="rounded px-1 font-semibold text-[var(--accent-primary)] hover:underline dark:text-[var(--accent-pink)]"
                >
                  {t.authRegisterTab}
                </button>
              </>
            ) : (
              <>
                {t.authHasAccountPrompt}{' '}
                <button
                  type="button"
                  data-testid="auth-toggle-mode-btn"
                  onClick={() => {
                    setMode('login');
                    setError(null);
                  }}
                  className="rounded px-1 font-semibold text-[var(--accent-primary)] hover:underline dark:text-[var(--accent-pink)]"
                >
                  {t.authSignInTab}
                </button>
              </>
            )}
          </div>
        </div>
      </main>

      <div aria-hidden="true" className="h-4" />
    </div>
  );
}

