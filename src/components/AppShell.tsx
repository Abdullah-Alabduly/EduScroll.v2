import { type ReactNode, type TouchEvent, useId, useRef } from 'react';
import {
  Bell,
  Globe,
  Plus,
  PlusSquare,
  Search,
  Send,
  Settings,
} from 'lucide-react';
import { getUserInitials } from '../lib/activity.js';
import {
  MOBILE_NAV_ORDER,
  resolveHorizontalSwipeDestination,
  shouldIgnoreSwipeTarget,
} from '../lib/swipe-nav.js';
import type { Locale, UserProfile } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import { EduScrollLogo, EduScrollWordmark } from './EduScrollLogo.js';
import { ReelsIcon } from './ReelsIcon.js';

export type NavDestination = 'home' | 'reels' | 'explore' | 'add' | 'activity' | 'profile';

interface AppShellProps {
  user: UserProfile;
  locale: Locale;
  t: Translations;
  activeDestination: NavDestination;
  activityBadgeCount?: number;
  immersiveReels?: boolean;
  onSelectDestination: (dest: NavDestination) => void;
  onOpenSettings: () => void;
  onToggleLocale: () => void;
  children: ReactNode;
}

/** Crisp Instagram-style Home house icon (2px rounded stroke outline inactive, solid doorway-cutout active). */
function InstagramHomeIcon({ active, className = 'h-[23px] w-[23px]' }: { active: boolean; className?: string }) {
  const maskId = useId();

  if (active) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <defs>
          <mask id={maskId}>
            <rect width="24" height="24" fill="white" />
            <rect x="9.5" y="14" width="5" height="7" rx="1.5" fill="black" />
          </mask>
        </defs>
        <path
          d="M3.5 10.6C3.5 9.8 3.9 9.05 4.55 8.55L10.75 3.85C11.5 3.28 12.5 3.28 13.25 3.85L19.45 8.55C20.1 9.05 20.5 9.8 20.5 10.6V19C20.5 20.38 19.38 21.5 18 21.5H6C4.62 21.5 3.5 20.38 3.5 19V10.6Z"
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
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M3.5 10.6C3.5 9.82 3.88 9.09 4.52 8.6L10.72 3.9C11.48 3.33 12.52 3.33 13.28 3.9L19.48 8.6C20.12 9.09 20.5 9.82 20.5 10.6V18.75C20.5 20.13 19.38 21.25 18 21.25H14.5V15.5C14.5 14.4 13.6 13.5 12.5 13.5H11.5C10.4 13.5 9.5 14.4 9.5 15.5V21.25H6C4.62 21.25 3.5 20.13 3.5 18.75V10.6Z" />
    </svg>
  );
}

export function AppShell({
  user,
  locale,
  t,
  activeDestination,
  activityBadgeCount = 0,
  immersiveReels = false,
  onSelectDestination,
  onOpenSettings,
  onToggleLocale,
  children,
}: AppShellProps) {
  const swipeContainerRef = useRef<HTMLDivElement | null>(null);
  const touchStartRef = useRef<{
    x: number;
    y: number;
    time: number;
    ignored: boolean;
  } | null>(null);

  const handleTouchStart = (e: TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) {
      touchStartRef.current = null;
      return;
    }
    const touch = e.touches[0];
    touchStartRef.current = {
      x: touch.clientX,
      y: touch.clientY,
      time: Date.now(),
      ignored: shouldIgnoreSwipeTarget(e.target, swipeContainerRef.current),
    };
  };

  const handleTouchEnd = (e: TouchEvent<HTMLDivElement>) => {
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (!start || start.ignored || e.changedTouches.length !== 1) {
      return;
    }
    const touch = e.changedTouches[0];
    const nextDest = resolveHorizontalSwipeDestination({
      current: activeDestination,
      dx: touch.clientX - start.x,
      dy: touch.clientY - start.y,
      durationMs: Math.max(1, Date.now() - start.time),
      locale,
      order: MOBILE_NAV_ORDER,
    });
    if (nextDest && nextDest !== activeDestination) {
      onSelectDestination(nextDest);
    }
  };

  const handleTouchCancel = () => {
    touchStartRef.current = null;
  };

  const desktopItems: Array<{ id: NavDestination; label: string; kind: string }> = [
    { id: 'home', label: t.navHome, kind: 'home' },
    { id: 'explore', label: t.navExplore, kind: 'explore' },
    { id: 'reels', label: t.navReels, kind: 'reels' },
    { id: 'activity', label: t.navActivity, kind: 'activity' },
    { id: 'add', label: t.navAddSource, kind: 'add' },
    { id: 'profile', label: t.navProfile, kind: 'profile' },
  ];

  // 5-Tab Floating Pill Bottom Navigation: Home, Reels, Activity (red dot), Explore/Search, Profile (avatar)
  const mobileItems: Array<{ id: NavDestination; label: string; kind: string }> = [
    { id: 'home', label: t.navHome, kind: 'home' },
    { id: 'reels', label: t.navReels, kind: 'reels' },
    { id: 'activity', label: t.navActivity, kind: 'activity' },
    { id: 'explore', label: t.navExplore, kind: 'explore' },
    { id: 'profile', label: t.navProfile, kind: 'profile' },
  ];

  function renderNavIcon(kind: string, active: boolean, darkBar: boolean) {
    if (kind === 'home') {
      return <InstagramHomeIcon active={active} className="h-[23px] w-[23px]" />;
    }
    if (kind === 'reels') {
      return (
        <ReelsIcon
          className="h-[23px] w-[23px]"
          filled={active}
          strokeWidth={2}
        />
      );
    }
    if (kind === 'activity') {
      return (
        <span className="relative flex items-center justify-center">
          <Send
            className="h-[22px] w-[22px]"
            strokeWidth={2}
            fill={active ? 'currentColor' : 'none'}
            aria-hidden="true"
          />
          {activityBadgeCount > 0 && !active && (
            <span
              data-testid="nav-activity-dot"
              aria-hidden="true"
              className={`absolute -bottom-0.5 -end-1.5 h-[7px] w-[7px] rounded-full bg-[#FF3040] ring-[1.5px] ${
                darkBar ? 'ring-[#16181D]' : 'ring-[var(--bg-canvas)]'
              }`}
            />
          )}
        </span>
      );
    }
    if (kind === 'explore') {
      return (
        <Search
          className="h-[22px] w-[22px]"
          strokeWidth={active ? 2.6 : 2}
          aria-hidden="true"
        />
      );
    }
    if (kind === 'add') {
      return (
        <PlusSquare
          className="h-[22px] w-[22px]"
          strokeWidth={active ? 2.2 : 2}
          aria-hidden="true"
        />
      );
    }
    // Profile tab: circular user avatar with crisp active ring
    return (
      <span
        className={`flex h-[26px] w-[26px] items-center justify-center rounded-full text-[10px] font-bold transition-all ${
          darkBar
            ? active
              ? 'bg-[#2B2E35] text-white ring-[1.75px] ring-white'
              : 'bg-[#26292E] text-white/90 ring-1 ring-white/25'
            : active
              ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-[1.75px] ring-[var(--text-primary)]'
              : 'bg-[var(--bg-elevated)] text-[var(--text-primary)] ring-1 ring-[var(--border-subtle)]'
        }`}
        aria-hidden="true"
      >
        {getUserInitials(user.displayName)}
      </span>
    );
  }

  return (
    <div
      className={`min-h-screen transition-colors ${
        immersiveReels
          ? 'bg-black text-white md:bg-[var(--bg-canvas)] md:text-[var(--text-primary)]'
          : 'bg-[var(--bg-canvas)] text-[var(--text-primary)]'
      }`}
    >
      {/* Desktop Left Navigation Rail */}
      <aside className="fixed inset-y-0 start-0 z-30 hidden w-[240px] flex-col justify-between border-e border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-5 md:flex">
        <div className="space-y-6">
          <button
            type="button"
            onClick={() => onSelectDestination('home')}
            className="flex items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-start transition-colors hover:bg-[var(--bg-muted)]"
          >
            <EduScrollLogo size={30} />
            <EduScrollWordmark size="md" />
          </button>

          <nav aria-label="Primary navigation" className="space-y-1">
            {desktopItems.map((item) => {
              const active = activeDestination === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`nav-desktop-${item.id}`}
                  onClick={() => onSelectDestination(item.id)}
                  aria-current={active ? 'page' : undefined}
                  className={`flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm transition-colors ${
                    active
                      ? 'bg-[var(--nav-active-pill)] font-semibold text-[var(--text-primary)]'
                      : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className={active ? 'text-[var(--text-primary)]' : ''}>
                    {item.kind === 'activity' ? (
                      <span className="relative flex">
                        <Bell
                          className="h-[22px] w-[22px]"
                          strokeWidth={2}
                          fill={active ? 'currentColor' : 'none'}
                          aria-hidden="true"
                        />
                        {activityBadgeCount > 0 && !active && (
                          <span
                            aria-hidden="true"
                            className="absolute -end-0.5 -top-0.5 h-2 w-2 rounded-full bg-[#FF3040]"
                          />
                        )}
                      </span>
                    ) : (
                      renderNavIcon(item.kind, active, false)
                    )}
                  </span>
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Bottom Controls */}
        <div className="space-y-1 border-t border-[var(--border-subtle)] pt-3">
          <button
            type="button"
            onClick={onToggleLocale}
            className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
          >
            <Globe className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span>{t.toggleLocaleLabel}</span>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
          >
            <Settings className="h-4 w-4 shrink-0" strokeWidth={2} aria-hidden="true" />
            <span>{t.navSettings}</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectDestination('profile')}
            className="mt-1 flex min-h-[46px] w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-start transition-colors hover:bg-[var(--bg-muted)]"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-bold text-[var(--text-primary)]">
              {getUserInitials(user.displayName)}
            </span>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                {user.displayName}
              </p>
              <p className="truncate text-[11px] text-[var(--text-secondary)]">
                {user.email}
              </p>
            </div>
          </button>
        </div>
      </aside>

      {/* Mobile Top Header (Hidden in Immersive Reels) */}
      {!immersiveReels && (
        <header className="sticky top-0 z-30 flex h-[56px] items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 md:hidden">
          <button
            type="button"
            onClick={() => onSelectDestination('home')}
            className="flex min-h-[44px] items-center gap-2 rounded-lg px-1"
          >
            <EduScrollLogo size={26} />
            <EduScrollWordmark size="md" />
          </button>

          <div className="flex items-center gap-0.5">
            <button
              type="button"
              data-testid="nav-mobile-add"
              onClick={() => onSelectDestination('add')}
              aria-label={t.navAddSource}
              className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
                activeDestination === 'add'
                  ? 'bg-[var(--nav-active-pill)] text-[var(--text-primary)]'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
              }`}
            >
              <Plus className="h-[22px] w-[22px]" strokeWidth={2} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={onOpenSettings}
              aria-label={t.navSettings}
              className="flex h-11 w-11 items-center justify-center rounded-full text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-muted)]"
            >
              <Settings className="h-[20px] w-[20px]" strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
        </header>
      )}

      {/* Main Content Area */}
      <div
        ref={swipeContainerRef}
        data-testid="app-swipe-container"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        className="md:ps-[240px]"
      >
        {immersiveReels ? (
          <main className="h-[100dvh] w-full overflow-hidden bg-black md:flex md:h-[100dvh] md:items-center md:justify-center md:bg-[var(--bg-canvas)] md:px-6 md:py-4">
            {children}
          </main>
        ) : (
          <main className="mx-auto w-full max-w-5xl px-4 pb-24 pt-5 sm:px-6 md:pb-12 md:pt-8">
            {children}
          </main>
        )}
      </div>

      {/* Detached Floating Pill Bottom Navigation Bar */}
      <div
        className="pointer-events-none fixed inset-x-0 z-40 flex justify-center md:hidden"
        style={{ bottom: 'calc(0.75rem + env(safe-area-inset-bottom, 0px))' }}
      >
        <nav
          aria-label="Mobile navigation"
          data-testid="floating-pill-nav"
          className={`pointer-events-auto mx-auto grid h-[58px] w-[92%] max-w-md grid-cols-5 items-center rounded-full px-1.5 transition-colors ${
            immersiveReels
              ? 'floating-nav-pill-reels text-[#F5F6F7]'
              : 'floating-nav-pill text-[var(--nav-icon-color)]'
          }`}
        >
          {mobileItems.map((item) => {
            const active = activeDestination === item.id;
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`nav-mobile-${item.id}`}
                onClick={() => onSelectDestination(item.id)}
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
                className="flex h-full min-h-[44px] w-full items-center justify-center focus-visible:outline-none"
              >
                <span
                  className={`flex h-[42px] w-[58px] items-center justify-center rounded-full transition-colors duration-150 ${
                    active
                      ? immersiveReels
                        ? 'bg-[#2B2E35] text-white'
                        : 'bg-[var(--nav-active-pill)] text-[var(--nav-icon-color)]'
                      : immersiveReels
                        ? 'text-white/85 hover:text-white'
                        : 'text-[var(--nav-icon-color)]/80 hover:text-[var(--nav-icon-color)]'
                  }`}
                >
                  {renderNavIcon(item.kind, active, immersiveReels)}
                </span>
              </button>
            );
          })}
        </nav>
      </div>
    </div>
  );
}
