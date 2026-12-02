import { type FormEvent, useState } from 'react';
import {
  ArrowLeft,
  Bell,
  ChevronRight,
  Database,
  Globe,
  HelpCircle,
  Info,
  Lock,
  LogOut,
  Moon,
  Sparkles,
  Sun,
  User,
} from 'lucide-react';
import { formatUserHandle, getUserInitials } from '../lib/activity.js';
import { api, ApiClientError } from '../lib/api.js';
import type { LocalPreferences, LocalProfileExtras } from '../lib/social-local.js';
import type { ThemePreference } from '../lib/theme.js';
import type { Locale, UserProfile } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import { EduScrollLogo, EduScrollWordmark } from './EduScrollLogo.js';
import { PreferencesPanel } from './PreferencesPanel.js';
import { ErrorAlert, GradientButton, OutlineButton } from './ui/DesignPrimitives.js';

export type SettingsSubPage =
  | 'root'
  | 'profile'
  | 'interests'
  | 'privacy'
  | 'notifications'
  | 'appearance'
  | 'data'
  | 'help'
  | 'about';

interface SettingsViewProps {
  user: UserProfile;
  locale: Locale;
  themePreference: ThemePreference;
  profileExtras: LocalProfileExtras;
  localPrefs: LocalPreferences;
  initialSubPage?: SettingsSubPage;
  t: Translations;
  onBack: () => void;
  onProfileUpdated: (user: UserProfile) => void;
  onProfileExtrasChange: (extras: LocalProfileExtras) => void;
  onLocalPrefsChange: (prefs: LocalPreferences) => void;
  onThemeChange: (pref: ThemePreference) => void;
  onLocaleChange: (locale: Locale) => void;
  onSignOut: () => Promise<void>;
  onSignOutAll: () => Promise<void>;
}

/**
 * Screen I (Settings) & Screen J (Appearance) matching the 4th & 5th bottom phones
 * across all 3 reference sheets. Every single settings item opens a real, functional page.
 */
export function SettingsView({
  user,
  locale,
  themePreference,
  profileExtras,
  localPrefs,
  initialSubPage = 'root',
  t,
  onBack,
  onProfileUpdated,
  onProfileExtrasChange,
  onLocalPrefsChange,
  onThemeChange,
  onLocaleChange,
  onSignOut,
  onSignOutAll,
}: SettingsViewProps) {
  const [subPage, setSubPage] = useState<SettingsSubPage>(initialSubPage);

  // Account Profile form state
  const [displayName, setDisplayName] = useState(user.displayName);
  const [preferredLocale, setPreferredLocale] = useState<Locale>(user.preferredLocale);
  const [bio, setBio] = useState(profileExtras.bio);
  const [location, setLocation] = useState(profileExtras.location);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMsg, setProfileMsg] = useState<string | null>(null);
  const [profileErr, setProfileErr] = useState<string | null>(null);

  // Privacy / Password form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwSaving, setPwSaving] = useState(false);
  const [pwMsg, setPwMsg] = useState<string | null>(null);
  const [pwErr, setPwErr] = useState<string | null>(null);

  // Data cleared notice
  const [dataCleared, setDataCleared] = useState(false);

  async function handleSaveProfile(e: FormEvent) {
    e.preventDefault();
    setProfileMsg(null);
    setProfileErr(null);
    setProfileSaving(true);
    try {
      const res = await api.updateProfile({
        displayName: displayName.trim(),
        preferredLocale,
      });
      onProfileUpdated(res.user);
      onLocaleChange(res.user.preferredLocale);
      onProfileExtrasChange({ bio: bio.trim(), location: location.trim() });
      setProfileMsg(t.accountSavedSuccess);
    } catch (err) {
      setProfileErr(err instanceof ApiClientError ? err.message : 'Could not update profile.');
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleChangePassword(e: FormEvent) {
    e.preventDefault();
    setPwMsg(null);
    setPwErr(null);
    setPwSaving(true);
    try {
      await api.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setPwMsg(t.accountPasswordUpdated);
    } catch (err) {
      setPwErr(err instanceof ApiClientError ? err.message : 'Could not change password.');
    } finally {
      setPwSaving(false);
    }
  }

  function handleClearLocalPrefs() {
    try {
      window.localStorage.removeItem('eduscroll_recent_searches');
      window.localStorage.removeItem('eduscroll_onboarding_done');
    } catch {
      // Ignore storage unavailability
    }
    setDataCleared(true);
  }

  function renderSubHeader(title: string) {
    return (
      <header className="flex items-center gap-3 pb-2">
        <button
          type="button"
          onClick={() => (subPage === 'root' ? onBack() : setSubPage('root'))}
          aria-label={t.settingsBack}
          className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
        >
          <ArrowLeft className="h-5 w-5 rtl:rotate-180" aria-hidden="true" />
        </button>
        <h1 className="text-lg font-bold tracking-tight text-[var(--text-primary)]">{title}</h1>
      </header>
    );
  }

  function renderToggleRow(label: string, checked: boolean, onToggle: () => void) {
    return (
      <div className="flex items-center justify-between gap-4 px-4 py-3.5">
        <span className="text-sm font-medium text-[var(--text-primary)]">{label}</span>
        <button
          type="button"
          role="switch"
          aria-checked={checked}
          onClick={onToggle}
          className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
            checked ? 'bg-[var(--accent-primary)]' : 'bg-[var(--border-subtle)]'
          }`}
        >
          <span
            className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
              checked ? 'translate-x-6 rtl:-translate-x-6' : 'translate-x-1 rtl:-translate-x-1'
            }`}
          />
        </button>
      </div>
    );
  }

  // =========================================================================
  // SCREEN J — APPEARANCE (System / Light / Dark + 3 Miniature Phone Previews)
  // =========================================================================
  if (subPage === 'appearance') {
    const options: Array<{ id: ThemePreference; label: string; icon: typeof Sun }> = [
      { id: 'system', label: t.settingsThemeSystem, icon: Sun },
      { id: 'light', label: t.settingsThemeLight, icon: Sun },
      { id: 'dark', label: t.settingsThemeDark, icon: Moon },
    ];

    return (
      <div className="mx-auto max-w-xl space-y-6 animate-fade-subtle">
        {renderSubHeader(t.settingsAppearanceTitle)}

        {/* Radio List matching Reference Sheet 5th bottom phone */}
        <div
          role="radiogroup"
          aria-label={t.settingsAppearanceTitle}
          className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
        >
          {options.map((opt) => {
            const Icon = opt.icon;
            const selected = themePreference === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={selected}
                data-testid={`theme-option-${opt.id}`}
                onClick={() => onThemeChange(opt.id)}
                className="flex min-h-[58px] w-full items-center justify-between gap-3 px-5 py-3.5 text-start transition-colors hover:bg-[var(--bg-muted)]/60"
              >
                <span className="flex items-center gap-3.5">
                  <Icon className="h-5 w-5 text-[var(--text-primary)]" strokeWidth={1.75} aria-hidden="true" />
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    {opt.label}
                  </span>
                </span>
                {/* Purple Circular Radio Indicator */}
                <span
                  aria-hidden="true"
                  className={`flex h-5 w-5 items-center justify-center rounded-full border-2 transition-colors ${
                    selected
                      ? 'border-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)]'
                  }`}
                >
                  {selected && (
                    <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent-primary)]" />
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {/* 3 Miniature Interactive Phone Preview Cards side-by-side */}
        <div className="grid grid-cols-3 gap-3 px-1">
          {/* Light Phone Preview */}
          <button
            type="button"
            onClick={() => onThemeChange('light')}
            aria-label={t.settingsThemeLight}
            className={`group flex flex-col items-center gap-2 rounded-2xl p-1.5 transition-all ${
              themePreference === 'light'
                ? 'ring-2 ring-[var(--accent-primary)]'
                : 'opacity-85 hover:opacity-100'
            }`}
          >
            <div className="aspect-[9/16] w-full overflow-hidden rounded-2xl border border-[#E5E7EB] bg-white p-2.5 shadow-xs">
              <div className="mb-2 flex items-center justify-between">
                <span className="h-1.5 w-7 rounded-full bg-[#E1306C]/70" />
                <span className="h-2 w-2 rounded-full bg-[#E5E7EB]" />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 rounded-lg bg-[#F3F4F6] p-1.5">
                  <span className="h-3 w-3 shrink-0 rounded-full bg-[#7C3AED]/70" />
                  <span className="h-1.5 flex-1 rounded bg-[#D1D5DB]" />
                </div>
                <div className="flex items-center gap-1.5 rounded-lg bg-[#F3F4F6] p-1.5">
                  <span className="h-3 w-3 shrink-0 rounded-full bg-[#EC4899]/70" />
                  <span className="h-1.5 flex-1 rounded bg-[#D1D5DB]" />
                </div>
                <div className="flex items-center gap-1.5 rounded-lg bg-[#F3F4F6] p-1.5">
                  <span className="h-3 w-3 shrink-0 rounded-full bg-[#FF7A2F]/70" />
                  <span className="h-1.5 flex-1 rounded bg-[#D1D5DB]" />
                </div>
              </div>
            </div>
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              {t.settingsThemeLight}
            </span>
          </button>

          {/* Dark Phone Preview */}
          <button
            type="button"
            onClick={() => onThemeChange('dark')}
            aria-label={t.settingsThemeDark}
            className={`group flex flex-col items-center gap-2 rounded-2xl p-1.5 transition-all ${
              themePreference === 'dark'
                ? 'ring-2 ring-[var(--accent-primary)]'
                : 'opacity-85 hover:opacity-100'
            }`}
          >
            <div className="aspect-[9/16] w-full overflow-hidden rounded-2xl border border-[#262634] bg-[#101016] p-2.5 shadow-xs">
              <div className="mb-2 flex items-center justify-between">
                <span className="h-1.5 w-7 rounded-full bg-[#A855F7]" />
                <span className="h-2 w-2 rounded-full bg-[#262634]" />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 rounded-lg bg-[#1D1D28] p-1.5">
                  <span className="h-3 w-3 shrink-0 rounded-full bg-[#A855F7]" />
                  <span className="h-1.5 flex-1 rounded bg-[#363648]" />
                </div>
                <div className="flex items-center gap-1.5 rounded-lg bg-[#1D1D28] p-1.5">
                  <span className="h-3 w-3 shrink-0 rounded-full bg-[#EC4899]" />
                  <span className="h-1.5 flex-1 rounded bg-[#363648]" />
                </div>
                <div className="flex items-center gap-1.5 rounded-lg bg-[#1D1D28] p-1.5">
                  <span className="h-3 w-3 shrink-0 rounded-full bg-[#FF7A2F]" />
                  <span className="h-1.5 flex-1 rounded bg-[#363648]" />
                </div>
              </div>
            </div>
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              {t.settingsThemeDark}
            </span>
          </button>

          {/* System / EduScroll Gradient Phone Preview */}
          <button
            type="button"
            onClick={() => onThemeChange('system')}
            aria-label={t.settingsThemeSystem}
            className={`group flex flex-col items-center gap-2 rounded-2xl p-1.5 transition-all ${
              themePreference === 'system'
                ? 'ring-2 ring-[var(--accent-primary)]'
                : 'opacity-85 hover:opacity-100'
            }`}
          >
            <div className="relative aspect-[9/16] w-full overflow-hidden rounded-2xl border border-[#7C3AED]/40 bg-brand-gradient-diag p-2.5 shadow-xs">
              <div className="mb-2 flex items-center justify-between">
                <span className="h-1.5 w-7 rounded-full bg-white/80" />
                <span className="h-2 w-2 rounded-full bg-white/40" />
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 rounded-lg bg-black/25 p-1.5 backdrop-blur-xs">
                  <span className="h-3 w-3 shrink-0 rounded-full bg-white/85" />
                  <span className="h-1.5 flex-1 rounded bg-white/50" />
                </div>
                <div className="flex items-center gap-1.5 rounded-lg bg-black/25 p-1.5 backdrop-blur-xs">
                  <span className="h-3 w-3 shrink-0 rounded-full bg-white/75" />
                  <span className="h-1.5 flex-1 rounded bg-white/45" />
                </div>
              </div>
              <div className="absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-black/45 to-transparent" />
            </div>
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              {t.settingsThemeSystem}
            </span>
          </button>
        </div>

        <p className="text-center text-xs text-[var(--text-secondary)]">
          {t.settingsAppearanceSubtitle}
        </p>
      </div>
    );
  }

  // =========================================================================
  // LEARNING INTERESTS & PREFERENCES SUB-PAGE
  // =========================================================================
  if (subPage === 'interests') {
    return (
      <div className="mx-auto max-w-xl space-y-5 animate-fade-subtle">
        {renderSubHeader(t.prefsTitle)}
        <PreferencesPanel locale={locale} t={t} />
      </div>
    );
  }

  // =========================================================================
  // ACCOUNT / EDIT PROFILE SUB-PAGE
  // =========================================================================
  if (subPage === 'profile') {
    return (
      <div className="mx-auto max-w-xl space-y-6 animate-fade-subtle">
        {renderSubHeader(t.accountTitle)}

        <form
          onSubmit={handleSaveProfile}
          className="space-y-4 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6"
        >
          <div className="space-y-1.5">
            <label htmlFor="settings-display-name" className="block text-xs font-semibold text-[var(--text-secondary)]">
              {t.accountDisplayName}
            </label>
            <input
              id="settings-display-name"
              type="text"
              required
              minLength={2}
              maxLength={80}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="min-h-[46px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/70 px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--bg-surface)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="settings-bio" className="block text-xs font-semibold text-[var(--text-secondary)]">
              {t.profileBioLabel}
            </label>
            <input
              id="settings-bio"
              type="text"
              maxLength={120}
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              placeholder={t.profileBioPlaceholder}
              className="min-h-[46px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/70 px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--bg-surface)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="settings-location" className="block text-xs font-semibold text-[var(--text-secondary)]">
              {t.profileLocationLabel}
            </label>
            <input
              id="settings-location"
              type="text"
              maxLength={60}
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder={t.profileLocationPlaceholder}
              className="min-h-[46px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/70 px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--bg-surface)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="settings-locale" className="block text-xs font-semibold text-[var(--text-secondary)]">
              {t.accountPreferredLang}
            </label>
            <select
              id="settings-locale"
              value={preferredLocale}
              onChange={(e) => setPreferredLocale(e.target.value as Locale)}
              className="min-h-[46px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/70 px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--bg-surface)] focus:outline-none"
            >
              <option value="en">English (LTR)</option>
              <option value="ar">العربية (RTL)</option>
            </select>
          </div>

          {profileErr && <ErrorAlert message={profileErr} />}
          {profileMsg && (
            <p className="rounded-xl bg-[var(--success-bg)] px-3.5 py-2.5 text-xs font-semibold text-[var(--success-text)]">
              {profileMsg}
            </p>
          )}

          <GradientButton type="submit" disabled={profileSaving} className="rounded-full">
            {t.accountSaveProfile}
          </GradientButton>
        </form>
      </div>
    );
  }

  // =========================================================================
  // PRIVACY & PASSWORD SUB-PAGE
  // =========================================================================
  if (subPage === 'privacy') {
    return (
      <div className="mx-auto max-w-xl space-y-6 animate-fade-subtle">
        {renderSubHeader(t.settingsSecurityPassword)}

        <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {renderToggleRow(t.settingsPrivacyHistory, localPrefs.privateLearningHistory, () =>
            onLocalPrefsChange({
              ...localPrefs,
              privateLearningHistory: !localPrefs.privateLearningHistory,
            }),
          )}
          {renderToggleRow(t.settingsAutoPlayReels, localPrefs.autoPlayReels, () =>
            onLocalPrefsChange({
              ...localPrefs,
              autoPlayReels: !localPrefs.autoPlayReels,
            }),
          )}
        </div>

        <form
          onSubmit={handleChangePassword}
          className="space-y-4 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6"
        >
          <h2 className="text-sm font-bold text-[var(--text-primary)]">
            {t.accountPasswordSection}
          </h2>
          <div className="space-y-1.5">
            <label htmlFor="settings-cur-pw" className="block text-xs font-semibold text-[var(--text-secondary)]">
              {t.accountCurrentPassword}
            </label>
            <input
              id="settings-cur-pw"
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className="min-h-[46px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/70 px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--bg-surface)] focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="settings-new-pw" className="block text-xs font-semibold text-[var(--text-secondary)]">
              {t.accountNewPassword}
            </label>
            <input
              id="settings-new-pw"
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="min-h-[46px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)]/70 px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:bg-[var(--bg-surface)] focus:outline-none"
            />
          </div>

          {pwErr && <ErrorAlert message={pwErr} />}
          {pwMsg && (
            <p className="rounded-xl bg-[var(--success-bg)] px-3.5 py-2.5 text-xs font-semibold text-[var(--success-text)]">
              {pwMsg}
            </p>
          )}

          <GradientButton type="submit" disabled={pwSaving} className="rounded-full">
            {t.accountUpdatePassword}
          </GradientButton>
        </form>
      </div>
    );
  }

  // =========================================================================
  // NOTIFICATIONS PREFERENCES SUB-PAGE
  // =========================================================================
  if (subPage === 'notifications') {
    return (
      <div className="mx-auto max-w-xl space-y-6 animate-fade-subtle">
        {renderSubHeader(t.settingsNotifications)}

        <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {renderToggleRow(t.settingsNotifFeedReady, localPrefs.notifyFeedReady, () =>
            onLocalPrefsChange({ ...localPrefs, notifyFeedReady: !localPrefs.notifyFeedReady }),
          )}
          {renderToggleRow(t.settingsNotifStudyReminders, localPrefs.notifyStudyReminders, () =>
            onLocalPrefsChange({
              ...localPrefs,
              notifyStudyReminders: !localPrefs.notifyStudyReminders,
            }),
          )}
          {renderToggleRow(t.settingsNotifSavedUpdates, localPrefs.notifySavedUpdates, () =>
            onLocalPrefsChange({
              ...localPrefs,
              notifySavedUpdates: !localPrefs.notifySavedUpdates,
            }),
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // DATA & STORAGE SUB-PAGE
  // =========================================================================
  if (subPage === 'data') {
    return (
      <div className="mx-auto max-w-xl space-y-6 animate-fade-subtle">
        {renderSubHeader(t.settingsDataTitle)}

        <div className="space-y-4 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 sm:p-6">
          <p className="text-sm leading-relaxed text-[var(--text-secondary)]">
            {t.settingsDataDesc}
          </p>

          <OutlineButton type="button" fullWidth onClick={handleClearLocalPrefs}>
            {t.settingsClearLocalPrefs}
          </OutlineButton>

          {dataCleared && (
            <p className="text-xs font-semibold text-[var(--success-text)]">
              {t.settingsClearedNotice}
            </p>
          )}
        </div>
      </div>
    );
  }

  // =========================================================================
  // HELP & SUPPORT SUB-PAGE
  // =========================================================================
  if (subPage === 'help') {
    const tips =
      locale === 'ar'
        ? [
            {
              q: 'كيف أنشئ خلاصة فيديوهات قصيرة من دراستي؟',
              a: 'اضغط على زر (+) في الشريط السفلي لرفع ملف PDF أو لصق رابط صفحة تعليمية، وسيستخرج EduScroll المفاهيم ويجهز مقاطع ريلز مطابقة.',
            },
            {
              q: 'كيف أتنقل بين مقاطع الريلز بسرعة؟',
              a: 'اسحب للأعلى والأسفل على الجوال، أو استخدم أسهم الأعلى والأسفل على لوحة المفاتيح. النقر المزدوج يضيف إعجاباً فورياً.',
            },
            {
              q: 'هل تُحفظ ملفات PDF الخاصة بي على الخادم؟',
              a: 'لا، تُعالج ملفات PDF في الذاكرة مؤقتاً لاستخراج المفاهيم الدراسية فقط.',
            },
          ]
        : [
            {
              q: 'How do I create a short-video study feed?',
              a: 'Tap the (+) Upload Source tab to upload a PDF lecture or paste any educational webpage URL. EduScroll extracts key concepts and curates matching short clips.',
            },
            {
              q: 'What gestures & shortcuts work in Reels?',
              a: 'Swipe vertically on touch devices or press Up/Down arrows on desktop. Double-tap to like, tap once to pause/play, and press M to mute or unmute.',
            },
            {
              q: 'Are my raw PDF files stored permanently?',
              a: 'No. PDF documents are parsed in memory to extract concepts and summaries, and the raw binary is never saved permanently.',
            },
          ];

    return (
      <div className="mx-auto max-w-xl space-y-5 animate-fade-subtle">
        {renderSubHeader(t.settingsHelpTitle)}
        <p className="text-xs text-[var(--text-secondary)]">{t.settingsHelpIntro}</p>
        <div className="space-y-3">
          {tips.map((tip) => (
            <div
              key={tip.q}
              className="space-y-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4"
            >
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">{tip.q}</h2>
              <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{tip.a}</p>
            </div>
          ))}
        </div>
      </div>
    );
  }

  // =========================================================================
  // ABOUT EDUSCROLL SUB-PAGE
  // =========================================================================
  if (subPage === 'about') {
    return (
      <div className="mx-auto max-w-xl space-y-6 animate-fade-subtle">
        {renderSubHeader(t.settingsAboutTitle)}

        <div className="space-y-4 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 text-center">
          <div className="flex flex-col items-center gap-2.5">
            <EduScrollLogo size={58} />
            <EduScrollWordmark size="lg" />
            <p className="text-xs font-medium text-[var(--text-secondary)]">{t.brandMotto}</p>
          </div>
          <p className="mx-auto max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
            {t.settingsAboutDesc}
          </p>
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] pt-3 text-xs text-[var(--text-secondary)]">
            <span>{t.settingsVersionLabel}</span>
            <span className="font-mono font-semibold text-[var(--text-primary)]">
              EduScroll v2.0
            </span>
          </div>
        </div>
      </div>
    );
  }

  // =========================================================================
  // SCREEN I — SETTINGS ROOT MENU (7 Icon Rows + Language + Red Log Out)
  // =========================================================================
  const rows: Array<{
    id: SettingsSubPage | 'language';
    icon: typeof User;
    label: string;
    value?: string;
    onClick: () => void;
    testId?: string;
  }> = [
    {
      id: 'profile',
      icon: User,
      label: t.settingsEditProfile,
      onClick: () => setSubPage('profile'),
    },
    {
      id: 'interests',
      icon: Sparkles,
      label: t.settingsInterests,
      onClick: () => setSubPage('interests'),
      testId: 'settings-open-interests',
    },
    {
      id: 'privacy',
      icon: Lock,
      label: t.settingsPrivacy,
      onClick: () => setSubPage('privacy'),
    },
    {
      id: 'notifications',
      icon: Bell,
      label: t.settingsNotifications,
      onClick: () => setSubPage('notifications'),
    },
    {
      id: 'appearance',
      icon: Moon,
      label: t.settingsAppearance,
      value:
        themePreference === 'dark'
          ? t.settingsThemeDark
          : themePreference === 'system'
            ? t.settingsThemeSystem
            : t.settingsThemeLight,
      onClick: () => setSubPage('appearance'),
      testId: 'settings-open-appearance',
    },
    {
      id: 'language',
      icon: Globe,
      label: t.settingsLanguage,
      value: locale === 'ar' ? 'العربية' : 'English',
      onClick: () => onLocaleChange(locale === 'en' ? 'ar' : 'en'),
    },
    {
      id: 'data',
      icon: Database,
      label: t.settingsDataStorage,
      onClick: () => setSubPage('data'),
    },
    {
      id: 'help',
      icon: HelpCircle,
      label: t.settingsHelpSupport,
      onClick: () => setSubPage('help'),
    },
    {
      id: 'about',
      icon: Info,
      label: t.settingsAbout,
      onClick: () => setSubPage('about'),
    },
  ];

  return (
    <div className="mx-auto max-w-xl space-y-5 animate-fade-subtle">
      {renderSubHeader(t.settingsTitle)}

      {/* User Identity Header matching Reference Sheet Settings Phone */}
      <button
        type="button"
        onClick={() => setSubPage('profile')}
        className="flex w-full items-center gap-3.5 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-start transition-colors hover:bg-[var(--bg-muted)]/60"
      >
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full p-[2px] ring-brand-gradient">
          <span className="flex h-full w-full items-center justify-center rounded-full bg-[var(--bg-surface)] text-base font-bold text-[var(--text-primary)]">
            {getUserInitials(user.displayName)}
          </span>
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-base font-bold text-[var(--text-primary)]">
            {user.displayName}
          </p>
          <p className="truncate text-xs text-[var(--text-secondary)]">
            {formatUserHandle(user.email)}
          </p>
        </div>
        <ChevronRight className="h-4 w-4 text-[var(--text-secondary)] rtl:rotate-180" aria-hidden="true" />
      </button>

      {/* 7+ Functional Settings Rows */}
      <div className="divide-y divide-[var(--border-subtle)] overflow-hidden rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        {rows.map((row) => {
          const Icon = row.icon;
          return (
            <button
              key={row.id}
              type="button"
              data-testid={row.testId}
              onClick={row.onClick}
              className="flex min-h-[54px] w-full items-center justify-between gap-3 px-4 py-3 text-start transition-colors hover:bg-[var(--bg-muted)]/55"
            >
              <span className="flex items-center gap-3.5">
                <Icon className="h-[19px] w-[19px] text-[var(--text-primary)]" strokeWidth={1.75} aria-hidden="true" />
                <span className="text-sm font-medium text-[var(--text-primary)]">
                  {row.label}
                </span>
              </span>
              <span className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                {row.value && <span>{row.value}</span>}
                <ChevronRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              </span>
            </button>
          );
        })}
      </div>

      {/* Red-Outlined Log Out CTA matching Reference Sheets */}
      <div className="space-y-2.5 pt-2">
        <OutlineButton
          type="button"
          fullWidth
          tone="danger"
          onClick={() => void onSignOut()}
          className="rounded-full font-semibold"
        >
          <LogOut className="h-4 w-4" aria-hidden="true" />
          <span>{t.settingsSignOut}</span>
        </OutlineButton>

        <button
          type="button"
          onClick={() => void onSignOutAll()}
          className="w-full py-1 text-center text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--danger-text)]"
        >
          {t.accountLogoutAll}
        </button>
      </div>
    </div>
  );
}
