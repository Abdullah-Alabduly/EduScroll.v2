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
    <div className="relative flex min-h-screen flex-col justify-between overflow-hidden bg-[var(--bg-canvas)] px-6 py-8 text-[var(--text-primary)]">
      {/* Subtle decorative wave tint at bottom */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-28 inset-x-0 h-56 opacity-20 blur-3xl bg-brand-gradient"
      />

      {/* Top Bar: Brand + Language + Skip */}
      <header className="relative z-10 mx-auto flex w-full max-w-md items-center justify-between">
        <div className="flex items-center gap-2">
          <EduScrollLogo size={28} />
          <EduScrollWordmark size="sm" />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleLocale}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{t.toggleLocaleLabel}</span>
          </button>

          <button
            type="button"
            onClick={onComplete}
            className="min-h-[38px] rounded-xl px-3 py-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
          >
            {t.onboardingSkip}
          </button>
        </div>
      </header>

      {/* Center Step Card */}
      <main className="relative z-10 mx-auto my-auto flex w-full max-w-md flex-col items-center py-10 text-center">
        <div
          key={step}
          className="w-full rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 shadow-sm animate-fade-subtle"
        >
          <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-2xl bg-brand-gradient text-white shadow-sm">
            <Icon className="h-8 w-8" strokeWidth={1.8} aria-hidden="true" />
          </div>

          <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)]">
            {current.title}
          </h1>
          <p className="mx-auto mt-3 max-w-sm text-sm leading-relaxed text-[var(--text-secondary)]">
            {current.description}
          </p>
        </div>
      </main>

      {/* Bottom Progress Dots + Gradient Primary Action */}
      <footer className="relative z-10 mx-auto w-full max-w-md space-y-5">
        <div className="flex items-center justify-center gap-2" aria-label="Onboarding progress">
          {steps.map((s, idx) => (
            <button
              key={s.title}
              type="button"
              onClick={() => setStep(idx)}
              aria-label={`Step ${idx + 1}`}
              className={`h-2 rounded-full transition-all ${
                idx === step
                  ? 'w-8 bg-brand-gradient'
                  : 'w-2 bg-[var(--border-subtle)] hover:bg-[var(--text-secondary)]'
              }`}
            />
          ))}
        </div>

        <GradientButton
          type="button"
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
