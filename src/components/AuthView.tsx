import { type FormEvent, useState } from 'react';
import { Eye, EyeOff, Globe, Lock, Mail, User } from 'lucide-react';
import { api, ApiClientError } from '../lib/api.js';
import type { Locale, UserProfile } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import { EduScrollLogo, EduScrollWordmark } from './EduScrollLogo.js';
import { ErrorAlert, GradientButton, IconInput } from './ui/DesignPrimitives.js';

interface AuthViewProps {
  locale: Locale;
  t: Translations;
  onAuthenticated: (user: UserProfile, meta: { isNewRegistration: boolean }) => void | Promise<void>;
  onToggleLocale: () => void;
  onReplayIntro?: () => void;
}

/**
 * Screen B — Authentication:
 * Centered Orange->Pink->Purple EduScroll brand mark,
 * neutral rounded inputs, full-width Orange->Pink->Purple Sign In CTA, and Sign Up link.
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
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      if (mode === 'login') {
        const res = await api.login({ email: email.trim(), password });
        await onAuthenticated(res.user, { isNewRegistration: false });
      } else {
        const res = await api.register({
          displayName: displayName.trim(),
          email: email.trim(),
          password,
          preferredLocale: locale,
        });
        await onAuthenticated(res.user, { isNewRegistration: true });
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

      {/* Centered Clean Auth Column matching Phone #2 of all Reference Sheets */}
      <main className="mx-auto my-auto w-full max-w-[400px] py-6 animate-fade-subtle">
        <div className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-6 py-8 shadow-xs sm:px-8">
          {/* Centered Brand Mark & Wordmark */}
          <div className="mb-7 flex flex-col items-center text-center">
            <EduScrollLogo size={64} />
            <h1 className="mt-3 leading-none">
              <EduScrollWordmark size="lg" />
            </h1>
            <p className="mt-1.5 text-xs font-medium text-[var(--text-secondary)]">
              {t.brandMotto}
            </p>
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

            <GradientButton type="submit" disabled={submitting} className="mt-1">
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
