import { useId } from 'react';

interface ReelsIconProps {
  className?: string;
  filled?: boolean;
  strokeWidth?: number;
}

/**
 * Instagram-style Reels clapperboard + play icon.
 * Renders crisp outline when inactive and bold filled slate-cutout silhouette when active.
 */
export function ReelsIcon({
  className = 'h-5 w-5',
  filled = false,
  strokeWidth = 1.85,
}: ReelsIconProps) {
  const maskId = useId();

  if (filled) {
    return (
      <svg
        viewBox="0 0 24 24"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <defs>
          <mask id={maskId}>
            <rect width="24" height="24" fill="white" />
            {/* Clapperboard divider & angled bars cut out */}
            <path
              d="M2.2 8.7H21.8M8.3 2.3L10.7 8.7M14.3 2.3L16.7 8.7"
              stroke="black"
              strokeWidth="1.9"
              strokeLinecap="round"
            />
            {/* Centered Play triangle cut out */}
            <path
              d="M10.1 12.1C10.1 11.45 10.8 11.05 11.35 11.38L16.15 14.23C16.7 14.56 16.7 15.36 16.15 15.69L11.35 18.54C10.8 18.87 10.1 18.47 10.1 17.82V12.1Z"
              fill="black"
            />
          </mask>
        </defs>
        <rect
          x="2.5"
          y="2.5"
          width="19"
          height="19"
          rx="5.2"
          fill="currentColor"
          mask={`url(#${maskId})`}
        />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="2.75" y="2.75" width="18.5" height="18.5" rx="5" />
      <path d="M3 8.75H21" />
      <path d="M8.4 3L10.7 8.75" />
      <path d="M14.4 3L16.7 8.75" />
      <path
        d="M10.35 12.2C10.35 11.72 10.88 11.43 11.29 11.68L15.65 14.32C16.05 14.56 16.05 15.14 15.65 15.38L11.29 18.02C10.88 18.27 10.35 17.98 10.35 17.5V12.2Z"
        fill="currentColor"
        stroke="none"
      />
    </svg>
  );
}
