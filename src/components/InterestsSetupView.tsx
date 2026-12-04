import { Globe, LogOut, Sparkles } from 'lucide-react';
import type { Locale, UserProfile } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import type { UserPreferenceProfile } from '../shared/recommendation/index.js';
import { EduScrollLogo, EduScrollWordmark } from './EduScrollLogo.js';
import { PreferencesPanel } from './PreferencesPanel.js';

interface InterestsSetupViewProps {
  user: UserProfile;
  locale: Locale;
  t: Translations;
  onComplete: (preferences: UserPreferenceProfile) => Promise<void> | void;
  onToggleLocale: () => void;
  onSignOut: () => Promise<void>;
}

export function InterestsSetupView({
  user,
  locale,
  t,
  onComplete,
  onToggleLocale,
  onSignOut,
}: InterestsSetupViewProps) {
  return (
    <div
      data-testid="interests-setup-view"
      className="min-h-screen bg-[var(--bg-canvas)] px-4 py-6 text-[var(--text-primary)] sm:px-6"
    >
      <header className="mx-auto flex w-full max-w-2xl items-center justify-between pb-6">
        <div className="flex items-center gap-2.5">
          <EduScrollLogo size={32} />
          <EduScrollWordmark size="sm" />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleLocale}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-muted)]"
          >
            <Globe className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>{t.toggleLocaleLabel}</span>
          </button>

          <button
            type="button"
            onClick={() => void onSignOut()}
            data-testid="interests-setup-logout-btn"
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--danger-border)] hover:text-[var(--danger-text)]"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.navSignOut}</span>
          </button>
        </div>
      </header>

      <main className="mx-auto w-full max-w-2xl space-y-5 pb-12 animate-fade-subtle">
        <div className="rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-xs sm:p-7">
          <div className="mb-5 flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-brand-gradient text-white shadow-sm">
              <Sparkles className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-[var(--accent-primary)]">
                {user.displayName}
              </p>
              <h1 className="text-xl font-bold tracking-tight text-[var(--text-primary)] sm:text-2xl">
                {t.prefsSetupTitle}
              </h1>
              <p className="mt-1 text-xs leading-relaxed text-[var(--text-secondary)] sm:text-sm">
                {t.prefsSetupSubtitle}
              </p>
            </div>
          </div>

          <PreferencesPanel
            locale={locale}
            t={t}
            requireAtLeastOneInterest
            submitLabel={t.prefsSetupContinueBtn}
            onSaved={onComplete}
          />
        </div>
      </main>
    </div>
  );
}
