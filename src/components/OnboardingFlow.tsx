import { useState } from 'react';
import { ArrowRight, BookOpen, Compass, FileUp, Globe } from 'lucide-react';
import type { Locale } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import { EduScrollLogo, EduScrollWordmark } from './EduScrollLogo.js';
import { GradientButton } from './ui/DesignPrimitives.js';

interface OnboardingFlowProps {
  locale: Locale;
  t: Translations;
  onComplete: () => void;
  onToggleLocale: () => void;
}

export function OnboardingFlow({
  t,
  onComplete,
  onToggleLocale,
}: OnboardingFlowProps) {
  const [step, setStep] = useState(0);

  const steps = [
    {
      title: t.onboardingStep1Title,
      description: t.onboardingStep1Desc,
      icon: BookOpen,
    },
    {
      title: t.onboardingStep2Title,
      description: t.onboardingStep2Desc,
      icon: Compass,
    },
    {
      title: t.onboardingStep3Title,
      description: t.onboardingStep3Desc,
      icon: FileUp,
    },
  ];

  const current = steps[step] ?? steps[0];
  const Icon = current.icon;
  const isLast = step === steps.length - 1;

  return (
    <div
      data-testid="onboarding-flow"
      className="relative flex min-h-screen flex-col justify-between overflow-hidden bg-[var(--bg-canvas)] px-5 py-7 text-[var(--text-primary)] sm:px-6"
    >
      {/* Subtle Brand Ambient Glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 start-1/2 h-64 w-[420px] -translate-x-1/2 rounded-full bg-brand-gradient opacity-[0.09] blur-3xl"
      />

      {/* Top Bar: Brand + Language + Skip */}
      <header className="relative z-10 mx-auto flex w-full max-w-lg items-center justify-between">
        <div className="flex items-center gap-2">
          <EduScrollLogo size={28} />
          <EduScrollWordmark size="sm" />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleLocale}
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-muted)]"
          >
            <Globe className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
            <span>{t.toggleLocaleLabel}</span>
          </button>

          <button
            type="button"
            data-testid="onboarding-skip-btn"
            onClick={onComplete}
            className="min-h-[40px] rounded-full px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
          >
            {t.onboardingSkip}
          </button>
        </div>
      </header>

      {/* Center Step Card */}
      <main className="relative z-10 mx-auto my-auto flex w-full max-w-lg flex-col items-center py-8 text-center">
        <div
          key={step}
          className="w-full rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-7 shadow-xs sm:p-9 animate-fade-subtle"
        >
          <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-gradient text-white shadow-md shadow-[#EC4899]/25">
            <Icon className="h-7 w-7" strokeWidth={1.9} aria-hidden="true" />
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
            {current.title}
          </h1>
          <p className="mx-auto mt-3 max-w-md text-sm leading-relaxed text-[var(--text-secondary)] sm:text-[15px]">
            {current.description}
          </p>
        </div>
      </main>

      {/* Bottom Progress Indicators + Primary Action */}
      <footer className="relative z-10 mx-auto w-full max-w-lg space-y-5">
        <div className="flex items-center justify-center gap-2" aria-label="Onboarding progress">
          {steps.map((s, idx) => (
            <button
              key={s.title}
              type="button"
              onClick={() => setStep(idx)}
              aria-label={`Step ${idx + 1} of ${steps.length}`}
              aria-current={idx === step ? 'step' : undefined}
              className={`h-2.5 rounded-full transition-all ${
                idx === step
                  ? 'w-8 bg-brand-gradient'
                  : 'w-2.5 bg-[var(--border-strong)] hover:bg-[var(--text-secondary)]'
              }`}
            />
          ))}
        </div>

        <GradientButton
          type="button"
          data-testid="onboarding-next-btn"
          onClick={() => {
            if (isLast) {
              onComplete();
            } else {
              setStep((prev) => prev + 1);
            }
          }}
        >
          <span>{isLast ? t.onboardingGetStarted : t.onboardingContinue}</span>
          <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
        </GradientButton>
      </footer>
    </div>
  );
}
