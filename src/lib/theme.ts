export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export const THEME_STORAGE_KEY = 'eduscroll_theme';

export const THEME_TOKENS = {
  dark: {
    appBg: '#0C0F14',
    reelsCanvas: '#000000',
    elevatedSurface: '#1E2126',
    elevatedButton: '#26292E',
    floatingNavBg: 'rgba(22, 24, 29, 0.92)',
    floatingNavBorder: 'rgba(255, 255, 255, 0.08)',
    activeNavPill: '#2B2E35',
    textPrimary: '#F5F6F7',
    textSecondary: '#9AA0A6',
    border: '#262A30',
  },
  light: {
    appBg: '#FFFFFF',
    reelsCanvas: '#000000',
    elevatedSurface: '#EFEFEF',
    elevatedButton: '#F3F4F6',
    floatingNavBg: 'rgba(255, 255, 255, 0.92)',
    floatingNavBorder: 'rgba(0, 0, 0, 0.06)',
    activeNavPill: '#EBECEF',
    textPrimary: '#0C0F14',
    textSecondary: '#737373',
    border: '#DBDBDB',
  },
  accents: {
    like: '#FF3040',
    notificationDot: '#FF3040',
    link: '#0095F6',
    verified: '#0095F6',
  },
} as const;

export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  if (raw === 'system' || raw === 'light' || raw === 'dark') {
    return raw;
  }
  return 'light';
}

export function resolveEffectiveTheme(
  preference: ThemePreference,
  systemPrefersDark: boolean,
): ResolvedTheme {
  if (preference === 'dark') return 'dark';
  if (preference === 'light') return 'light';
  return systemPrefersDark ? 'dark' : 'light';
}

export function loadStoredThemePreference(): ThemePreference {
  try {
    return parseThemePreference(window.localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return 'light';
  }
}

export function persistThemePreference(preference: ThemePreference): void {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    // Ignore storage unavailability
  }
}

export function applyThemeClass(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('dark', resolved === 'dark');
}
