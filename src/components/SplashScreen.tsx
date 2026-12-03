import { useId } from 'react';
import { EduScrollLogo, EduScrollWordmark } from './EduScrollLogo.js';
import type { Translations } from '../shared/i18n.js';

interface SplashScreenProps {
  t: Translations;
}

/**
 * Brand Splash Screen matching phone #1 of the Light & Dark UI reference sheets:
 * Centered Orange -> Pink -> Purple EduScroll mark & wordmark over a flowing bottom wave.
 */
export function SplashScreen({ t }: SplashScreenProps) {
  const uid = useId().replace(/:/g, '');
  const waveGrad1 = `splash-wave-a-${uid}`;
  const waveGrad2 = `splash-wave-b-${uid}`;

  return (
    <div
      data-testid="splash-screen"
      className="relative flex min-h-screen w-full flex-col items-center justify-between overflow-hidden bg-[var(--bg-canvas)] px-6 py-12 text-center text-[var(--text-primary)]"
    >
      <div aria-hidden="true" className="h-8" />

      {/* Center Brand Identity */}
      <div className="relative z-10 flex flex-col items-center gap-4 animate-fade-subtle">
        <EduScrollLogo size={88} />
        <div className="space-y-2">
          <h1 className="leading-none">
            <EduScrollWordmark size="xl" />
          </h1>
          <p className="max-w-xs text-sm font-medium text-[var(--text-secondary)]">
            {t.brandMotto}
          </p>
        </div>
      </div>

      {/* Indicator Dots above bottom wave */}
      <div aria-hidden="true" className="relative z-10 flex items-center gap-2 pb-2">
        <span className="h-2 w-2 rounded-full bg-white shadow-xs" />
        <span className="h-2 w-2 rounded-full bg-white/55" />
        <span className="h-2 w-2 rounded-full bg-white/55" />
      </div>

      {/* Signature Orange -> Pink -> Purple Flowing Bottom Wave */}
      <svg
        aria-hidden="true"
        viewBox="0 0 1440 360"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-[32vh] min-h-[200px] w-full"
      >
        <defs>
          <linearGradient id={waveGrad1} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#F97316" />
            <stop offset="52%" stopColor="#EC4899" />
            <stop offset="100%" stopColor="#7C3AED" />
          </linearGradient>
          <linearGradient id={waveGrad2} x1="100%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.6" />
            <stop offset="55%" stopColor="#EC4899" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#FB923C" stopOpacity="0.45" />
          </linearGradient>
        </defs>
        <path
          d="M0,190 C280,70 520,275 860,185 C1130,115 1300,45 1440,80 L1440,360 L0,360 Z"
          fill={`url(#${waveGrad2})`}
        />
        <path
          d="M0,120 C260,55 560,245 920,165 C1160,110 1320,145 1440,120 L1440,360 L0,360 Z"
          fill={`url(#${waveGrad1})`}
        />
      </svg>
    </div>
  );
}
