import { BookOpen, Bookmark, Globe, History, LogOut, User } from 'lucide-react';
import type { Locale, UserProfile } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';

export type ActiveTab = 'study' | 'sessions' | 'saved';

interface TopNavProps {
  user: UserProfile | null;
  locale: Locale;
  t: Translations;
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  onToggleLocale: () => void;
  onOpenAccount: () => void;
  onSignOut: () => void;
}

export function TopNav({
  user,
  locale,
  t,
  activeTab,
  onSelectTab,
  onToggleLocale,
  onOpenAccount,
  onSignOut,
}: TopNavProps) {
  const navItems: Array<{ id: ActiveTab; label: string; Icon: typeof BookOpen }> = [
    { id: 'study', label: t.navStudy, Icon: BookOpen },
    { id: 'sessions', label: t.navSessions, Icon: History },
    { id: 'saved', label: t.navSaved, Icon: Bookmark },
  ];

  return (
    <header className="sticky top-0 z-30 border-b border-[#DCE2DA] bg-[#FFFFFF]/95 backdrop-blur-sm">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-2 px-4 sm:h-16 sm:gap-4 sm:px-6">
        {/* Zone 1: Brand Identity */}
        <button
          type="button"
          onClick={() => onSelectTab('study')}
          className="flex shrink-0 items-center gap-2 text-start focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0D7377] rounded-md"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#0D7377] text-white">
            <BookOpen className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="text-base font-bold tracking-tight text-[#14181F] whitespace-nowrap sm:text-[17px]">
            EduScroll
          </span>
        </button>

        {/* Zone 2: Desktop Primary Navigation */}
        {user ? (
          <nav aria-label="Primary" className="hidden md:flex items-center gap-2">
            {navItems.map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => onSelectTab(id)}
                className={`inline-flex items-center gap-1.5 border-b-2 px-3 py-5 text-sm font-semibold whitespace-nowrap transition-colors ${
                  activeTab === id
                    ? 'border-[#0D7377] text-[#0D7377]'
                    : 'border-transparent text-[#4E5968] hover:text-[#14181F]'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        ) : (
          <div className="hidden md:block text-sm text-[#4E5968] truncate">{t.brandTagline}</div>
        )}

        {/* Zone 3: Locale Toggle + Account Action */}
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onToggleLocale}
            aria-label={locale === 'en' ? 'Switch interface to Arabic' : 'Switch interface to English'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] bg-[#F7F8F5] px-2.5 py-1.5 text-xs font-semibold text-[#14181F] whitespace-nowrap transition-colors hover:border-[#0D7377] hover:text-[#0D7377]"
          >
            <Globe className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{t.toggleLocaleLabel}</span>
          </button>

          {user && (
            <>
              <button
                type="button"
                onClick={onOpenAccount}
                aria-label={t.navAccount}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#DCE2DA] bg-white px-2 py-1.5 text-xs font-semibold text-[#14181F] whitespace-nowrap transition-colors hover:border-[#0D7377] hover:text-[#0D7377] sm:px-2.5"
              >
                <User className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline max-w-[110px] truncate">{user.displayName}</span>
              </button>
              <button
                type="button"
                onClick={onSignOut}
                title={t.navSignOut}
                aria-label={t.navSignOut}
                className="inline-flex items-center justify-center rounded-lg p-1.5 text-[#4E5968] transition-colors hover:bg-[#EEF1EC] hover:text-[#14181F]"
              >
                <LogOut className="h-4 w-4" aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Mobile Primary Navigation Bar (< md) — zero horizontal overflow in LTR & RTL */}
      {user && (
        <nav
          aria-label="Mobile Primary"
          className="grid grid-cols-3 border-t border-[#EEF1EC] bg-white md:hidden"
        >
          {navItems.map(({ id, label, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              className={`flex items-center justify-center gap-1.5 border-b-2 py-2.5 text-xs font-semibold transition-colors ${
                activeTab === id
                  ? 'border-[#0D7377] text-[#0D7377]'
                  : 'border-transparent text-[#4E5968]'
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </nav>
      )}
    </header>
  );
}
