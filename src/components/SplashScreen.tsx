import { EduScrollLogo, EduScrollWordmark } from './EduScrollLogo.js';
import type { Translations } from '../shared/i18n.js';

interface SplashScreenProps {
  t: Translations;
}

export function SplashScreen({ t }: SplashScreenProps) {
  return (
    <div
      data-testid="splash-screen"
      className="flex min-h-screen w-full flex-col items-center justify-between bg-[var(--bg-canvas)] px-6 py-12 text-center text-[var(--text-primary)]"
    >
      <div aria-hidden="true" className="h-6" />

      <div className="flex flex-col items-center gap-4 animate-fade-subtle">
        <EduScrollLogo size={76} />
        <div className="space-y-1.5">
          <h1 className="leading-none">
            <EduScrollWordmark size="xl" />
          </h1>
          <p className="max-w-xs text-sm text-[var(--text-secondary)]">
            {t.brandMotto}
          </p>
        </div>
      </div>

      <div aria-hidden="true" className="flex items-center gap-2">
        <span className="h-2 w-6 rounded-full bg-[var(--accent-primary)]" />
        <span className="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
        <span className="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
      </div>
    </div>
  );
}
