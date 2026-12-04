import { type FormEvent, useEffect, useState } from 'react';
import { Check, Loader2, Plus, X } from 'lucide-react';
import { api, ApiClientError } from '../lib/api.js';
import type { DifficultyLevel, Locale } from '../shared/contracts.js';
import type { Translations } from '../shared/i18n.js';
import {
  ACADEMIC_SPECIALIZATIONS,
  INTEREST_TOPIC_CATALOG,
  STRICT_MAX_VIDEO_DURATION_SECONDS,
  type UserPreferenceProfile,
} from '../shared/recommendation/index.js';
import { ErrorAlert, GradientButton } from './ui/DesignPrimitives.js';

interface PreferencesPanelProps {
  locale: Locale;
  t: Translations;
  onSaved?: (preferences: UserPreferenceProfile) => void | Promise<void>;
  requireAtLeastOneInterest?: boolean;
  submitLabel?: string;
}

const DURATION_OPTIONS = [45, 60, 90, 120] as const;

export function PreferencesPanel({
  locale,
  t,
  onSaved,
  requireAtLeastOneInterest = false,
  submitLabel,
}: PreferencesPanelProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const [specialization, setSpecialization] = useState('');
  const [selectedInterests, setSelectedInterests] = useState<string[]>([]);
  const [preferredTopics, setPreferredTopics] = useState<string[]>([]);
  const [excludedTopics, setExcludedTopics] = useState<string[]>([]);
  const [preferredLanguages, setPreferredLanguages] = useState<Array<'en' | 'ar'>>(['en']);
  const [preferredDifficulty, setPreferredDifficulty] = useState<DifficultyLevel | 'ANY'>('ANY');
  const [maxDurationSeconds, setMaxDurationSeconds] = useState<number>(
    STRICT_MAX_VIDEO_DURATION_SECONDS,
  );
  const [adaptiveFallbackEnabled, setAdaptiveFallbackEnabled] = useState(true);
  const [excludeWatchedVideos, setExcludeWatchedVideos] = useState(false);
  const [diversityLevel, setDiversityLevel] = useState<'FOCUSED' | 'BALANCED' | 'HIGH'>('BALANCED');

  const [preferredTopicDraft, setPreferredTopicDraft] = useState('');
  const [excludedTopicDraft, setExcludedTopicDraft] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    api
      .getPreferences()
      .then((res) => {
        if (!active) return;
        const p = res.preferences;
        setSpecialization(p.academicSpecialization);
        setSelectedInterests(p.selectedInterests);
        setPreferredTopics(p.preferredLearningTopics);
        setExcludedTopics(p.excludedTopics);
        setPreferredLanguages(p.contentPreferences.preferredLanguages);
        setPreferredDifficulty(p.contentPreferences.preferredDifficulty);
        setMaxDurationSeconds(
          Math.min(STRICT_MAX_VIDEO_DURATION_SECONDS, p.contentPreferences.maxDurationSeconds),
        );
        setAdaptiveFallbackEnabled(p.recommendationSettings.adaptiveFallbackEnabled);
        setExcludeWatchedVideos(p.recommendationSettings.excludeWatchedVideos);
        setDiversityLevel(p.recommendationSettings.diversityLevel);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof ApiClientError ? err.message : 'Unable to load learning preferences.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  function toggleInterest(id: string) {
    setSelectedInterests((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function toggleLanguage(lang: 'en' | 'ar') {
    setPreferredLanguages((prev) => {
      if (prev.includes(lang)) {
        return prev.length > 1 ? prev.filter((l) => l !== lang) : prev;
      }
      return [...prev, lang];
    });
  }

  function addPreferredTopic() {
    const cleaned = preferredTopicDraft.trim();
    if (cleaned.length < 2) return;
    if (!preferredTopics.some((item) => item.toLowerCase() === cleaned.toLowerCase())) {
      setPreferredTopics((prev) => [...prev, cleaned]);
    }
    setPreferredTopicDraft('');
  }

  function addExcludedTopic() {
    const cleaned = excludedTopicDraft.trim();
    if (cleaned.length < 2) return;
    if (!excludedTopics.some((item) => item.toLowerCase() === cleaned.toLowerCase())) {
      setExcludedTopics((prev) => [...prev, cleaned]);
    }
    setExcludedTopicDraft('');
  }

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSavedNotice(null);

    if (
      requireAtLeastOneInterest &&
      selectedInterests.length === 0 &&
      preferredTopics.length === 0 &&
      !specialization.trim()
    ) {
      setError(t.prefsRequiredError);
      return;
    }

    setSaving(true);
    try {
      const res = await api.updatePreferences({
        academicSpecialization: specialization,
        selectedInterests,
        preferredLearningTopics: preferredTopics,
        excludedTopics,
        contentPreferences: {
          preferredLanguages,
          preferredDifficulty,
          maxDurationSeconds,
        },
        recommendationSettings: {
          adaptiveFallbackEnabled,
          diversityLevel,
          excludeWatchedVideos,
        },
      });
      setSavedNotice(t.prefsSavedSuccess);
      await onSaved?.(res.preferences);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save preferences.');
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--accent-primary)]" />
      </div>
    );
  }

  return (
    <form onSubmit={handleSave} className="space-y-5" data-testid="learning-preferences-form">
      <p className="text-xs leading-relaxed text-[var(--text-secondary)]">{t.prefsSubtitle}</p>

      {/* Academic Specialization */}
      <section className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
        <label
          htmlFor="prefs-specialization"
          className="block text-xs font-semibold text-[var(--text-primary)]"
        >
          {t.prefsSpecializationLabel}
        </label>
        <select
          id="prefs-specialization"
          data-testid="prefs-specialization-select"
          value={specialization}
          onChange={(e) => setSpecialization(e.target.value)}
          className="min-h-[44px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
        >
          <option value="">{t.prefsSpecializationPlaceholder}</option>
          {ACADEMIC_SPECIALIZATIONS.map((spec) => (
            <option key={spec.id} value={spec.id}>
              {locale === 'ar' ? spec.labelAr : spec.labelEn}
            </option>
          ))}
        </select>
      </section>

      {/* Multi-Select Learning Interests */}
      <section className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
        <h2 className="text-xs font-semibold text-[var(--text-primary)]">
          {t.prefsInterestsLabel}
        </h2>
        <div className="flex flex-wrap gap-2">
          {INTEREST_TOPIC_CATALOG.map((item) => {
            const active = selectedInterests.includes(item.id);
            return (
              <button
                key={item.id}
                type="button"
                data-testid={`interest-option-${item.id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`}
                aria-pressed={active}
                onClick={() => toggleInterest(item.id)}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  active
                    ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-white'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]/50 hover:bg-[var(--bg-muted)]'
                }`}
              >
                {active && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                <span>{locale === 'ar' ? item.labelAr : item.labelEn}</span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Preferred Learning Topics & Excluded Topics */}
      <section className="space-y-4 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
        <div className="space-y-2">
          <label
            htmlFor="prefs-preferred-topic"
            className="block text-xs font-semibold text-[var(--text-secondary)]"
          >
            {t.prefsPreferredTopicsLabel}
          </label>
          <div className="flex gap-2">
            <input
              id="prefs-preferred-topic"
              type="text"
              value={preferredTopicDraft}
              onChange={(e) => setPreferredTopicDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addPreferredTopic();
                }
              }}
              placeholder={t.prefsPreferredTopicsPlaceholder}
              className="min-h-[42px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
            />
            <button
              type="button"
              onClick={addPreferredTopic}
              className="inline-flex min-h-[42px] items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.prefsAddTagBtn}</span>
            </button>
          </div>
          {preferredTopics.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {preferredTopics.map((topic) => (
                <span
                  key={topic}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-sage-soft)] px-3 py-1 text-xs font-medium text-[var(--accent-text)]"
                >
                  <span>{topic}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${topic}`}
                    onClick={() => setPreferredTopics((prev) => prev.filter((item) => item !== topic))}
                    className="rounded-full p-0.5 hover:bg-black/10"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
          <label
            htmlFor="prefs-excluded-topic"
            className="block text-xs font-semibold text-[var(--text-primary)]"
          >
            {t.prefsExcludedTopicsLabel}
          </label>
          <div className="flex gap-2">
            <input
              id="prefs-excluded-topic"
              type="text"
              value={excludedTopicDraft}
              onChange={(e) => setExcludedTopicDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addExcludedTopic();
                }
              }}
              placeholder={t.prefsExcludedTopicsPlaceholder}
              className="min-h-[42px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
            />
            <button
              type="button"
              onClick={addExcludedTopic}
              className="inline-flex min-h-[42px] items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] px-3.5 text-xs font-semibold text-[var(--text-primary)] transition-colors hover:border-[var(--border-strong)]"
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.prefsAddTagBtn}</span>
            </button>
          </div>
          {excludedTopics.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {excludedTopics.map((topic) => (
                <span
                  key={topic}
                  className="inline-flex items-center gap-1 rounded-full bg-[var(--danger-bg)] px-3 py-1 text-xs font-medium text-[var(--danger-text)]"
                >
                  <span>{topic}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${topic}`}
                    onClick={() => setExcludedTopics((prev) => prev.filter((item) => item !== topic))}
                    className="rounded-full p-0.5 hover:bg-black/10"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Content & Recommendation Controls */}
      <section className="space-y-4 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 sm:p-5">
        {/* Preferred Video Languages */}
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-[var(--text-secondary)]">
            {t.prefsLanguagesLabel}
          </span>
          <div className="flex gap-2">
            {(['en', 'ar'] as const).map((lang) => {
              const active = preferredLanguages.includes(lang);
              return (
                <button
                  key={lang}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleLanguage(lang)}
                  className={`min-h-[38px] flex-1 rounded-xl border text-xs font-semibold transition-colors ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--bg-sage-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 text-[var(--text-secondary)]'
                  }`}
                >
                  {lang === 'ar' ? 'العربية' : 'English'}
                </button>
              );
            })}
          </div>
        </div>

        {/* Max Short Video Duration (strictly <= 120s) */}
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-[var(--text-secondary)]">
            {t.prefsMaxDurationLabel}
          </span>
          <div className="grid grid-cols-4 gap-2">
            {DURATION_OPTIONS.map((sec) => {
              const active = maxDurationSeconds === sec;
              return (
                <button
                  key={sec}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setMaxDurationSeconds(sec)}
                  className={`min-h-[38px] rounded-xl border font-mono text-xs font-semibold transition-colors ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--bg-sage-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 text-[var(--text-secondary)]'
                  }`}
                >
                  {sec}s
                </button>
              );
            })}
          </div>
        </div>

        {/* Difficulty */}
        <div className="space-y-1.5">
          <label
            htmlFor="prefs-difficulty"
            className="block text-xs font-semibold text-[var(--text-secondary)]"
          >
            {t.prefsDifficultyLabel}
          </label>
          <select
            id="prefs-difficulty"
            value={preferredDifficulty}
            onChange={(e) => setPreferredDifficulty(e.target.value as DifficultyLevel | 'ANY')}
            className="min-h-[42px] w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
          >
            <option value="ANY">{t.prefsDifficultyAny}</option>
            <option value="BEGINNER">{t.difficultyLabels.BEGINNER}</option>
            <option value="INTERMEDIATE">{t.difficultyLabels.INTERMEDIATE}</option>
            <option value="ADVANCED">{t.difficultyLabels.ADVANCED}</option>
          </select>
        </div>

        {/* Diversity Level */}
        <div className="space-y-2">
          <span className="block text-xs font-semibold text-[var(--text-secondary)]">
            {t.prefsDiversityLabel}
          </span>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                { id: 'FOCUSED', label: t.prefsDiversityFocused },
                { id: 'BALANCED', label: t.prefsDiversityBalanced },
                { id: 'HIGH', label: t.prefsDiversityHigh },
              ] as const
            ).map((opt) => {
              const active = diversityLevel === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setDiversityLevel(opt.id)}
                  className={`min-h-[38px] rounded-xl border px-2 text-xs font-semibold transition-colors ${
                    active
                      ? 'border-[var(--accent-primary)] bg-[var(--bg-sage-soft)] text-[var(--accent-primary)]'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-muted)]/60 text-[var(--text-secondary)]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Adaptive Fallback & Exclude Watched Toggles */}
        <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] pt-2">
          <div className="flex items-center justify-between gap-4 py-3">
            <span className="text-xs font-medium text-[var(--text-primary)]">
              {t.prefsAdaptiveFallbackLabel}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={adaptiveFallbackEnabled}
              onClick={() => setAdaptiveFallbackEnabled((v) => !v)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                adaptiveFallbackEnabled ? 'bg-[var(--accent-primary)]' : 'bg-[var(--border-subtle)]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                  adaptiveFallbackEnabled
                    ? 'translate-x-6 rtl:-translate-x-6'
                    : 'translate-x-1 rtl:-translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 py-3">
            <span className="text-xs font-medium text-[var(--text-primary)]">
              {t.prefsExcludeWatchedLabel}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={excludeWatchedVideos}
              onClick={() => setExcludeWatchedVideos((v) => !v)}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                excludeWatchedVideos ? 'bg-[var(--accent-primary)]' : 'bg-[var(--border-subtle)]'
              }`}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                  excludeWatchedVideos
                    ? 'translate-x-6 rtl:-translate-x-6'
                    : 'translate-x-1 rtl:-translate-x-1'
                }`}
              />
            </button>
          </div>
        </div>
      </section>

      {error && <ErrorAlert message={error} />}
      {savedNotice && (
        <p
          role="status"
          data-testid="prefs-saved-notice"
          className="rounded-xl bg-[var(--success-bg)] px-3.5 py-2.5 text-xs font-semibold text-[var(--success-text)]"
        >
          {savedNotice}
        </p>
      )}

      <GradientButton
        type="submit"
        disabled={saving}
        data-testid="prefs-save-btn"
      >
        {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
        <span>{submitLabel ?? t.prefsSaveBtn}</span>
      </GradientButton>
    </form>
  );
}
