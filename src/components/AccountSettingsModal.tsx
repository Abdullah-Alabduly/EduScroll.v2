import { useState } from 'react';
import { X } from 'lucide-react';
import { api, ApiClientError } from '../lib/api.js';
import type { Locale, UserProfile } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';

interface AccountSettingsModalProps {
  user: UserProfile;
  t: Translations;
  onClose: () => void;
  onProfileUpdated: (user: UserProfile) => void;
  onLoggedOutAll: () => void;
}

export function AccountSettingsModal({
  user,
  t,
  onClose,
  onProfileUpdated,
  onLoggedOutAll,
}: AccountSettingsModalProps) {
  const [displayName, setDisplayName] = useState(user.displayName);
  const [preferredLocale, setPreferredLocale] = useState<Locale>(user.preferredLocale);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [pwNotice, setPwNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setProfileNotice(null);
    try {
      const res = await api.updateProfile({ displayName, preferredLocale });
      onProfileUpdated(res.user);
      setProfileNotice(t.accountSavedSuccess);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Update failed.');
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPwNotice(null);
    try {
      await api.changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setPwNotice(t.accountPasswordUpdated);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Password change failed.');
    }
  }

  async function handleLogoutAll() {
    try {
      await api.logoutAll();
      onLoggedOutAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not sign out all devices.');
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t.accountTitle}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
    >
      <div className="w-full max-w-md rounded-xl border border-[#DCE2DA] bg-white p-6 shadow-xl space-y-5">
        <div className="flex items-center justify-between border-b border-[#EEF1EC] pb-3">
          <h2 className="text-lg font-bold text-[#14181F]">{t.accountTitle}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.accountClose}
            className="rounded-lg p-1 text-[#4E5968] hover:bg-[#EEF1EC] hover:text-[#14181F]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleSaveProfile} className="space-y-3">
          <div>
            <label htmlFor="acc-name" className="mb-1 block text-xs font-semibold text-[#14181F]">
              {t.accountDisplayName}
            </label>
            <input
              id="acc-name"
              type="text"
              required
              minLength={2}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full rounded-lg border border-[#DCE2DA] bg-[#F7F8F5] px-3 py-2 text-sm text-[#14181F] focus:border-[#0D7377] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="acc-lang" className="mb-1 block text-xs font-semibold text-[#14181F]">
              {t.accountPreferredLang}
            </label>
            <select
              id="acc-lang"
              value={preferredLocale}
              onChange={(e) => setPreferredLocale(e.target.value as Locale)}
              className="w-full rounded-lg border border-[#DCE2DA] bg-[#F7F8F5] px-3 py-2 text-sm text-[#14181F] focus:border-[#0D7377] focus:bg-white focus:outline-none"
            >
              <option value="en">English (LTR)</option>
              <option value="ar">العربية (RTL)</option>
            </select>
          </div>

          {profileNotice && <p className="text-xs font-medium text-[#1B7A4E]">{profileNotice}</p>}

          <button
            type="submit"
            className="rounded-lg bg-[#0D7377] px-4 py-2 text-xs font-semibold text-white hover:bg-[#09585B]"
          >
            {t.accountSaveProfile}
          </button>
        </form>

        <form onSubmit={handleChangePassword} className="space-y-3 border-t border-[#EEF1EC] pt-4">
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#4E5968]">
            {t.accountPasswordSection}
          </h3>
          <input
            type="password"
            required
            placeholder={t.accountCurrentPassword}
            value={currentPassword}
            onChange={(e) => setCurrentPassword(e.target.value)}
            className="w-full rounded-lg border border-[#DCE2DA] bg-[#F7F8F5] px-3 py-2 text-sm text-[#14181F] focus:border-[#0D7377] focus:bg-white focus:outline-none"
          />
          <input
            type="password"
            required
            minLength={8}
            placeholder={t.accountNewPassword}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            className="w-full rounded-lg border border-[#DCE2DA] bg-[#F7F8F5] px-3 py-2 text-sm text-[#14181F] focus:border-[#0D7377] focus:bg-white focus:outline-none"
          />
          {pwNotice && <p className="text-xs font-medium text-[#1B7A4E]">{pwNotice}</p>}
          <button
            type="submit"
            className="rounded-lg border border-[#DCE2DA] px-4 py-2 text-xs font-semibold text-[#14181F] hover:border-[#0D7377] hover:text-[#0D7377]"
          >
            {t.accountUpdatePassword}
          </button>
        </form>

        {error && <p className="text-xs font-medium text-[#B91C1C]">{error}</p>}

        <div className="flex items-center justify-between border-t border-[#EEF1EC] pt-4">
          <button
            type="button"
            onClick={handleLogoutAll}
            className="text-xs font-semibold text-[#B91C1C] hover:underline"
          >
            {t.accountLogoutAll}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-xs font-semibold text-[#4E5968] hover:text-[#14181F]"
          >
            {t.accountClose}
          </button>
        </div>
      </div>
    </div>
  );
}
