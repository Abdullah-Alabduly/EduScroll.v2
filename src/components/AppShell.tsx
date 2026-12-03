import { type ReactNode, type TouchEvent, useRef } from 'react';
import {
  Bell,
  Globe,
  Home,
  PlusSquare,
  Search,
  Settings,
  User,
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

  const mobileItems: Array<{ id: NavDestination; label: string; ariaLabel?: string; kind: string }> = [
    { id: 'home', label: t.navHome, kind: 'home' },
    { id: 'explore', label: t.navExplore, kind: 'explore' },
    { id: 'add', label: locale === 'ar' ? 'رفع' : 'Upload', ariaLabel: t.navAddSource, kind: 'add' },
    { id: 'reels', label: t.navReels, kind: 'reels' },
    { id: 'profile', label: t.navProfile, kind: 'profile' },
  ];

  function renderNavIcon(kind: string, active: boolean, darkBar: boolean) {
    const strokeWidth = active ? 2.2 : 1.75;
    if (kind === 'reels') {
      return (
        <ReelsIcon
          className="h-[22px] w-[22px]"
          filled={active}
          strokeWidth={strokeWidth}
        />
      );
    }
    if (kind === 'home') {
      return (
        <Home
          className="h-[22px] w-[22px]"
          strokeWidth={strokeWidth}
          fill={active ? 'currentColor' : 'none'}
          aria-hidden="true"
        />
      );
    }
    if (kind === 'explore') {
      return <Search className="h-[22px] w-[22px]" strokeWidth={strokeWidth} aria-hidden="true" />;
    }
    if (kind === 'add') {
      return (
        <PlusSquare
          className="h-[22px] w-[22px]"
          strokeWidth={strokeWidth}
          aria-hidden="true"
        />
      );
    }
    if (kind === 'activity') {
      return (
        <span className="relative flex">
          <Bell
            className="h-[22px] w-[22px]"
            strokeWidth={strokeWidth}
            fill={active ? 'currentColor' : 'none'}
            aria-hidden="true"
          />
          {activityBadgeCount > 0 && !active && (
            <span
              aria-hidden="true"
              className="absolute -end-0.5 -top-0.5 h-2 w-2 rounded-full bg-[var(--accent-pink)]"
            />
          )}
        </span>
      );
    }
    return (
      <User
        className={`h-[22px] w-[22px] ${darkBar && active ? 'text-white' : ''}`}
        strokeWidth={strokeWidth}
        fill={active ? 'currentColor' : 'none'}
        aria-hidden="true"
      />
    );
  }

  return (
    <div
      className={`min-h-screen transition-colors ${
        immersiveReels
          ? 'bg-[#09090D] text-white md:bg-[var(--bg-canvas)] md:text-[var(--text-primary)]'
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
                      ? 'bg-[var(--bg-sage-soft)] font-semibold text-[var(--accent-primary)]'
                      : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <span className={active ? 'text-[var(--accent-pink)]' : ''}>
                    {renderNavIcon(item.kind, active, false)}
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
            <Globe className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t.toggleLocaleLabel}</span>
          </button>

          <button
            type="button"
            onClick={onOpenSettings}
            className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3.5 py-2 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
          >
            <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{t.navSettings}</span>
          </button>

          <button
            type="button"
            onClick={() => onSelectDestination('profile')}
            className="mt-1 flex min-h-[46px] w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-start transition-colors hover:bg-[var(--bg-muted)]"
          >
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full p-[1.5px] ring-brand-gradient">
              <span className="flex h-full w-full items-center justify-center rounded-full bg-[var(--bg-surface)] text-[11px] font-bold text-[var(--text-primary)]">
                {getUserInitials(user.displayName)}
              </span>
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

      {/* Mobile Top Header */}
      {!immersiveReels && (
        <header className="sticky top-0 z-30 flex h-[56px] items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 md:hidden">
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
              data-testid="nav-mobile-activity"
              onClick={() => onSelectDestination('activity')}
              aria-label={t.navActivity}
              className={`relative flex h-11 w-11 items-center justify-center rounded-full transition-colors ${
                activeDestination === 'activity'
                  ? 'bg-[var(--accent-pink-soft)] text-[var(--accent-pink)]'
                  : 'text-[var(--text-primary)] hover:bg-[var(--bg-muted)]'
              }`}
            >
              <Bell
                className="h-[20px] w-[20px]"
                strokeWidth={activeDestination === 'activity' ? 2.2 : 1.8}
                fill={activeDestination === 'activity' ? 'currentColor' : 'none'}
                aria-hidden="true"
              />
              {activityBadgeCount > 0 && activeDestination !== 'activity' && (
                <span
                  aria-hidden="true"
                  className="absolute end-2.5 top-2.5 h-2 w-2 rounded-full bg-[var(--accent-pink)]"
                />
              )}
            </button>

            <button
              type="button"
              onClick={() => onSelectDestination('explore')}
              aria-label={t.navExplore}
              className="flex h-11 w-11 items-center justify-center rounded-xl text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-muted)]"
            >
              <Search className="h-[20px] w-[20px]" strokeWidth={1.85} aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={onOpenSettings}
              aria-label={t.navSettings}
              className="flex h-11 w-11 items-center justify-center rounded-xl text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            >
              <Settings className="h-[19px] w-[19px]" strokeWidth={1.85} aria-hidden="true" />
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
          <main className="h-[calc(100dvh-60px)] w-full overflow-hidden md:flex md:h-[100dvh] md:items-center md:justify-center md:px-6 md:py-4">
            {children}
          </main>
        ) : (
          <main className="mx-auto w-full max-w-5xl px-4 pb-24 pt-5 sm:px-6 md:pb-12 md:pt-8">
            {children}
          </main>
        )}
      </div>

      {/* Mobile Fixed 5-Tab Bottom Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className={`fixed inset-x-0 bottom-0 z-40 grid h-[60px] grid-cols-5 items-center border-t pb-safe md:hidden ${
          immersiveReels
            ? 'border-white/10 bg-[#09090D] text-white'
            : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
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
              aria-label={item.ariaLabel ?? item.label}
              aria-current={active ? 'page' : undefined}
              className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 transition-colors ${
                immersiveReels
                  ? active
                    ? 'text-[#EC4899]'
                    : 'text-white/65 hover:text-white'
                  : active
                    ? 'text-[#EC4899]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {renderNavIcon(item.kind, active, immersiveReels)}
              <span className="max-w-full truncate px-1 text-[10px] font-medium leading-none">
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
