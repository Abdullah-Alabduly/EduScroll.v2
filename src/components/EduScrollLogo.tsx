import { useId } from 'react';

interface EduScrollLogoProps {
  size?: number;
  className?: string;
}

/**
 * Official EduScroll mark: Graduation cap combined with a centered play emblem,
 * rendered in the Orange -> Pink -> Purple brand gradient matching the UI references.
 */
export function EduScrollLogo({ size = 36, className = '' }: EduScrollLogoProps) {
  const uid = useId().replace(/:/g, '');
  const gradMain = `edu-grad-${uid}`;
  const gradCap = `edu-cap-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradCap} x1="8" y1="10" x2="56" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FF7A2F" />
          <stop offset="52%" stopColor="#E1306C" />
          <stop offset="100%" stopColor="#7C3AED" />
        </linearGradient>
        <linearGradient id={gradMain} x1="16" y1="24" x2="48" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FF7A2F" />
          <stop offset="50%" stopColor="#E1306C" />
          <stop offset="100%" stopColor="#7C3AED" />
        </linearGradient>
      </defs>

      {/* Mortarboard top diamond */}
      <path
        d="M32 9L56 20.5L32 32L8 20.5L32 9Z"
        fill={`url(#${gradCap})`}
      />

      {/* Tassel cord & drop on left side */}
      <path
        d="M15.5 24.5V39.5"
        stroke="#FF7A2F"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <circle cx="15.5" cy="41.5" r="2.6" fill="#FF7A2F" />

      {/* Right graduation cap tassel accent */}
      <path
        d="M48.5 24.5V35.5"
        stroke="#7C3AED"
        strokeWidth="2.4"
        strokeLinecap="round"
        opacity="0.9"
      />

      {/* Lower cap / play badge shield */}
      <path
        d="M21 28.5L32 34L43 28.5V39.5C43 43.2 38.2 47.4 32 51.5C25.8 47.4 21 43.2 21 39.5V28.5Z"
        fill={`url(#${gradMain})`}
        opacity="0.22"
      />

      {/* Rounded Play triangle centered below cap */}
      <path
        d="M24 31.8C24 29.9 26.1 28.8 27.7 29.8L44.2 39.8C45.7 40.7 45.7 42.9 44.2 43.8L27.7 53.8C26.1 54.8 24 53.7 24 51.8V31.8Z"
        fill={`url(#${gradMain})`}
      />

      {/* Crisp inner play highlight */}
      <path
        d="M28.2 35.8L38.6 41.8L28.2 47.8V35.8Z"
        fill="#FFFFFF"
      />
    </svg>
  );
}

interface EduScrollWordmarkProps {
  className?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  inverted?: boolean;
}

const WORDMARK_SIZES = {
  sm: 'text-[17px]',
  md: 'text-[20px]',
  lg: 'text-[26px]',
  xl: 'text-[32px]',
};

/**
 * EduScroll wordmark: "Edu" in crisp primary ink (or white on dark overlays)
 * paired with "Scroll" in the signature Pink -> Purple gradient.
 */
export function EduScrollWordmark({
  className = '',
  size = 'md',
  inverted = false,
}: EduScrollWordmarkProps) {
  return (
    <span
      dir="ltr"
      className={`inline-flex items-baseline font-bold tracking-tight ${WORDMARK_SIZES[size]} ${className}`}
    >
      <span className={inverted ? 'text-white' : 'text-[var(--text-primary)]'}>Edu</span>
      <span className="text-brand-gradient">Scroll</span>
    </span>
  );
}
