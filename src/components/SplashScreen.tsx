import { EduScrollLogo, EduScrollWordmark } from './EduScrollLogo.js';
import type { Translations } from '../shared/i18n.js';

interface SplashScreenProps {
  t: Translations;
}

/**
 * Screen A — Brand Splash Screen matching the first phone in all 3 reference sheets:
 * Centered gradient EduScroll graduation-cap+play mark, EduScroll wordmark,
 * "Scroll Smarter. Learn Better." tagline, subtle bottom 3-dot indicator,
 * and layered Orange -> Pink -> Purple organic bottom wave artwork.
 */
export function SplashScreen({ t }: SplashScreenProps) {
  return (
    <div
      data-testid="splash-screen"
      className="relative flex min-h-screen w-full flex-col items-center justify-center overflow-hidden bg-[var(--bg-canvas)] px-6 text-center text-[var(--text-primary)]"
    >
      {/* Subtle ambient top-right glow matching Light/Dark splash references */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -end-24 -top-24 h-72 w-72 rounded-full opacity-25 blur-3xl bg-brand-gradient-diag"
      />

      {/* Centered Logo + Wordmark + Tagline */}
      <div className="relative z-10 -mt-12 flex flex-col items-center gap-4 animate-fade-subtle">
        <div className="animate-splash-float drop-shadow-md">
          <EduScrollLogo size={88} />
        </div>
        <div className="space-y-1.5">
          <h1 className="leading-none">
            <EduScrollWordmark size="xl" />
          </h1>
          <p className="text-sm font-medium text-[var(--text-secondary)]">
            {t.brandMotto}
          </p>
        </div>
      </div>

      {/* Bottom Layered Organic Orange -> Pink -> Purple Waves */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-52 w-full overflow-hidden sm:h-64"
      >
        <svg
          viewBox="0 0 430 220"
          preserveAspectRatio="none"
          className="h-full w-full"
          xmlns="http://www.w3.org/2000/svg"
        >
          <defs>
            <linearGradient id="splashWaveBack" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#7C3AED" stopOpacity="0.45" />
              <stop offset="55%" stopColor="#E1306C" stopOpacity="0.55" />
              <stop offset="100%" stopColor="#FF7A2F" stopOpacity="0.4" />
            </linearGradient>
            <linearGradient id="splashWaveFront" x1="0%" y1="30%" x2="100%" y2="85%">
              <stop offset="0%" stopColor="#FF7A2F" />
              <stop offset="50%" stopColor="#E1306C" />
              <stop offset="100%" stopColor="#7C3AED" />
            </linearGradient>
          </defs>
          <path
            d="M0 118 C 95 45, 195 160, 310 92 C 365 60, 405 70, 430 84 L 430 220 L 0 220 Z"
            fill="url(#splashWaveBack)"
          />
          <path
            d="M0 132 C 85 74, 175 88, 255 124 C 330 156, 385 110, 430 96 L 430 220 L 0 220 Z"
            fill="url(#splashWaveFront)"
            opacity="0.92"
          />
        </svg>
      </div>

      {/* Bottom 3-dot subtle progress indicator */}
      <div
        aria-hidden="true"
        className="relative z-10 mt-auto pb-10 pt-24 flex items-center gap-2"
      >
        <span className="h-2 w-2 rounded-full bg-white shadow-sm" />
        <span className="h-2 w-2 rounded-full bg-white/50" />
        <span className="h-2 w-2 rounded-full bg-white/35" />
      </div>
    </div>
  );
}
