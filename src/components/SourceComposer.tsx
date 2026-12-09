import { type DragEvent, type FormEvent, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CloudUpload,
  FileText,
  Globe,
  Link2,
  Loader2,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { api, ApiClientError } from '../lib/api.js';
import { saveEncryptedLocalFile } from '../lib/local-file-vault.js';
import { extractPdfPagesInBrowser } from '../lib/pdf-page-extractor.js';
import {
  progressiveDiscoveryService,
  useProgressiveFeed,
} from '../lib/progressive-discovery.js';
import type { Locale, SamplePreset } from '../shared/contracts.js';
import {
  STRICT_MIN_MATCH_SCORE,
  type SupportedTargetLanguage,
} from '../shared/deep-curriculum.js';
import { resolveEmptyFeedDiagnostic } from '../shared/discovery-diagnostics.js';
import type { Translations } from '../shared/i18n.js';
import {
  DEFAULT_MAX_DURATION_SECONDS,
  type SequentialCurationConfig,
} from '../shared/sequential-curation.js';
import { ErrorAlert, GradientButton, IconInput } from './ui/DesignPrimitives.js';

interface SourceComposerProps {
  userId?: string;
  locale: Locale;
  t: Translations;
  compact?: boolean;
  onSessionCreated: (
    sessionId: string,
    options?: { openReelsImmediately?: boolean },
  ) => void;
  onBack?: () => void;
}

const MAX_PDF_BYTES = 10 * 1024 * 1024;

/**
 * Screen E — Upload / Create Educational Content:
 * - Large purple-tinted dashed dropzone ("Upload PDF file · or · Enter webpage URL")
 * - Full-width Orange -> Pink -> Purple gradient "Choose File" button
 * - "or paste link here" divider + neutral rounded URL input ("https://example.com")
 * - Prominent Video & Learning Language selector (العربية / English / Русский)
 * - Full-width Orange -> Pink -> Purple gradient "Continue" submit CTA -> enters Reels immediately
 * - Curated Sample Topics below for instant 1-tap feed creation
 */
export function SourceComposer({ userId, locale, t, compact = false, onSessionCreated, onBack }: SourceComposerProps) {
  const [url, setUrl] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [samples, setSamples] = useState<SamplePreset[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submittingSampleId, setSubmittingSampleId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [userTargetLanguage, setUserTargetLanguage] = useState<SupportedTargetLanguage>(() =>
    locale === 'ar' ? 'ar' : 'en',
  );
  const [maxDurationSeconds, setMaxDurationSeconds] = useState<number>(DEFAULT_MAX_DURATION_SECONDS);
  const [minAccuracyThreshold, setMinAccuracyThreshold] = useState<number>(STRICT_MIN_MATCH_SCORE);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const progressiveFeed = useProgressiveFeed();
  const isStreamWaitingForFirstClips = Boolean(
    progressiveFeed.sessionId &&
      (progressiveFeed.status === 'extracting_context' || progressiveFeed.status === 'streaming') &&
      progressiveFeed.feedItems.length === 0,
  );
  const isAnalyzing = submitting || isStreamWaitingForFirstClips;

  const curationConfig: SequentialCurationConfig = {
    targetLanguages: [userTargetLanguage],
    maxDurationSeconds,
    minAccuracyThreshold: Math.max(STRICT_MIN_MATCH_SCORE, minAccuracyThreshold),
  };

  useEffect(() => {
    api
      .getSamplePresets()
      .then((res) => setSamples(res.samples))
      .catch(() => setSamples([]));
  }, []);

  function validateAndPickFile(file: File | null) {
    setError(null);
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      setError(
        locale === 'ar'
          ? 'يرجى اختيار ملف PDF صالح.'
          : 'Please select a valid PDF document (.pdf).',
      );
      return;
    }
    if (file.size > MAX_PDF_BYTES) {
      setError(
        locale === 'ar'
          ? 'حجم الملف يتجاوز الحد الأقصى المسموح (10 ميجابايت).'
          : 'PDF file exceeds the 10 MB limit.',
      );
      return;
    }
    setSelectedFile(file);
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0] ?? null;
    validateAndPickFile(file);
  }

  async function handlePrimarySubmit(e?: FormEvent) {
    e?.preventDefault();
    setError(null);

    if (!selectedFile && !url.trim()) {
      setError(
        locale === 'ar'
          ? 'اختر ملف PDF أو أدخل رابط صفحة ويب تعليمية للمتابعة.'
          : 'Choose a PDF file or enter an educational webpage URL to continue.',
      );
      return;
    }

    setSubmitting(true);
    try {
      if (selectedFile) {
        const fileToUpload = selectedFile;
        const vaultPromise = saveEncryptedLocalFile({
          uid: userId ?? 'local',
          file: fileToUpload,
          fileName: fileToUpload.name,
          mimeType: fileToUpload.type || 'application/pdf',
        }).catch(() => null);

        const [clientPages, res, vaultMeta] = await Promise.all([
          extractPdfPagesInBrowser(fileToUpload),
          api.submitPdfSource(fileToUpload, undefined, {
            ...curationConfig,
            progressive: true,
          }),
          vaultPromise,
        ]);
        void progressiveDiscoveryService.startProgressiveStream({
          sessionId: res.sessionId,
          sourceTitle: fileToUpload.name.replace(/\.pdf$/i, ''),
          userTargetLanguage,
          maxDurationSeconds: curationConfig.maxDurationSeconds,
          minMatchScore: curationConfig.minAccuracyThreshold,
          clientPages,
          localVaultKeyId: vaultMeta?.localVaultKeyId,
          fileSizeBytes: fileToUpload.size,
          sourceFormat: vaultMeta?.sourceFormat ?? 'pdf',
        });
        const outcome = await progressiveDiscoveryService.waitForInitialClips(res.sessionId, 1);
        if (outcome === 'ready') {
          setSelectedFile(null);
          onSessionCreated(res.sessionId, { openReelsImmediately: true });
        } else if (outcome === 'error') {
          const snap = progressiveDiscoveryService.getSnapshot();
          setError(snap.errorMessage || 'Unable to analyze this source right now. Please try again.');
        } else if (outcome === 'empty') {
          const snap = progressiveDiscoveryService.getSnapshot();
          const diag = resolveEmptyFeedDiagnostic({
            locale,
            selectedConcept: null,
            emptyReason: snap.emptyReason ?? null,
            degradedReason: null,
            rejectedCount: snap.rejectedCount,
            quotaMode: null,
            failoverReason: snap.providerFailoverNotice?.reason ?? null,
          });
          setError(`${diag.title} — ${diag.actionHint}`);
        }
      } else {
        const trimmedUrl = url.trim();
        const res = await api.submitUrlSource({
          url: trimmedUrl,
          ...curationConfig,
          progressive: true,
        });
        void progressiveDiscoveryService.startProgressiveStream({
          sessionId: res.sessionId,
          sourceTitle: trimmedUrl,
          userTargetLanguage,
          maxDurationSeconds: curationConfig.maxDurationSeconds,
          minMatchScore: curationConfig.minAccuracyThreshold,
        });
        const outcome = await progressiveDiscoveryService.waitForInitialClips(res.sessionId, 1);
        if (outcome === 'ready') {
          setUrl('');
          onSessionCreated(res.sessionId, { openReelsImmediately: true });
        } else if (outcome === 'error') {
          const snap = progressiveDiscoveryService.getSnapshot();
          setError(snap.errorMessage || 'Unable to analyze this source right now. Please try again.');
        } else if (outcome === 'empty') {
          const snap = progressiveDiscoveryService.getSnapshot();
          const diag = resolveEmptyFeedDiagnostic({
            locale,
            selectedConcept: null,
            emptyReason: snap.emptyReason ?? null,
            degradedReason: null,
            rejectedCount: snap.rejectedCount,
            quotaMode: null,
            failoverReason: snap.providerFailoverNotice?.reason ?? null,
          });
          setError(`${diag.title} — ${diag.actionHint}`);
        }
      }
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Unable to analyze this source right now. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStartSample(presetId: string) {
    setError(null);
    setSubmittingSampleId(presetId);
    try {
      const preset = samples.find((s) => s.id === presetId);
      const res = await api.submitSampleSource(presetId, {
        ...curationConfig,
        progressive: true,
      });
      void progressiveDiscoveryService.startProgressiveStream({
        sessionId: res.sessionId,
        sourceTitle: preset?.title ?? 'Study Sample',
        userTargetLanguage,
        maxDurationSeconds: curationConfig.maxDurationSeconds,
        minMatchScore: curationConfig.minAccuracyThreshold,
      });
      const outcome = await progressiveDiscoveryService.waitForInitialClips(res.sessionId, 1);
      if (outcome === 'ready' || outcome === 'empty') {
        onSessionCreated(res.sessionId, { openReelsImmediately: true });
      } else if (outcome === 'error') {
        const snap = progressiveDiscoveryService.getSnapshot();
        setError(snap.errorMessage || 'Unable to launch sample topic.');
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to launch sample topic.');
    } finally {
      setSubmittingSampleId(null);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-6 animate-fade-subtle">
      {/* Header matching Upload Source / رفع مصدر */}
      {!compact && (
        <header className="flex items-center gap-3">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label={t.settingsBack}
              className="flex h-10 w-10 items-center justify-center rounded-full text-[var(--text-primary)] hover:bg-[var(--bg-muted)]"
            >
              <ArrowLeft className="h-5 w-5 rtl:rotate-180" aria-hidden="true" />
            </button>
          )}
          <div className="min-w-0 flex-1">
            <h1 className="text-xl font-bold tracking-tight text-[var(--text-primary)]">
              {t.composerTitle}
            </h1>
            <p className="text-xs text-[var(--text-secondary)]">{t.composerSubtitle}</p>
          </div>
        </header>
      )}

      {/* Main Upload Card */}
      <form
        onSubmit={handlePrimarySubmit}
        className="space-y-5 rounded-3xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-xs sm:p-6"
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="application/pdf,.pdf"
          className="hidden"
          onChange={(e) => {
            validateAndPickFile(e.target.files?.[0] ?? null);
            e.target.value = '';
          }}
        />

        {/* Purple-tinted Dashed Dropzone matching the 3 Reference Sheets */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              fileInputRef.current?.click();
            }
          }}
          aria-label={t.composerPdfDropTitle}
          className={`flex min-h-[210px] cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-8 text-center transition-colors ${
            dragging
              ? 'border-[var(--accent-pink)] bg-[var(--accent-pink-soft)]'
              : selectedFile
                ? 'border-[var(--accent-primary)] bg-[var(--bg-sage-soft)]'
                : 'border-[var(--accent-primary)]/45 bg-[var(--bg-sage-soft)]/50 hover:border-[var(--accent-primary)]'
          }`}
        >
          <div className="mb-3 flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--bg-surface)] text-[var(--accent-primary)] shadow-xs">
            {selectedFile ? (
              <FileText className="h-7 w-7 text-[var(--accent-pink)]" strokeWidth={1.8} />
            ) : (
              <CloudUpload className="h-8 w-8 text-[var(--accent-primary)]" strokeWidth={1.75} />
            )}
          </div>

          {selectedFile ? (
            <div className="space-y-2">
              <p className="text-sm font-semibold text-[var(--text-primary)] break-all">
                {selectedFile.name}
              </p>
              <p className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                {(selectedFile.size / (1024 * 1024)).toFixed(2)} MB · PDF
              </p>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedFile(null);
                }}
                className="inline-flex min-h-[34px] items-center gap-1 rounded-full bg-[var(--bg-surface)] px-3 py-1 text-xs font-medium text-[var(--danger-text)] border border-[var(--danger-border)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t.exploreClearSearch}</span>
              </button>
            </div>
          ) : (
            <div className="space-y-1.5">
              <p className="text-base font-bold text-[var(--text-primary)]">
                {t.composerPdfDropTitle}
              </p>
              <p className="text-xs font-medium text-[var(--text-secondary)]">
                {t.authOrDivider}
              </p>
              <p className="text-xs font-medium text-[var(--text-secondary)]">
                {t.composerPdfOrUrl}
              </p>
              <p className="pt-1 text-[11px] text-[var(--text-secondary)]/85">
                {t.composerPdfDropSubtitle}
              </p>
            </div>
          )}
        </div>

        {/* Full-Width Orange -> Pink -> Purple Choose File Button */}
        <GradientButton
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={isAnalyzing || submittingSampleId !== null}
          className="rounded-full"
        >
          <span>{t.composerSelectFileBtn}</span>
        </GradientButton>

        {/* Local-Only Device Encryption Assurance Badge */}
        <div
          data-testid="local-vault-privacy-badge"
          className="flex items-start gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]"
        >
          <ShieldCheck
            className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent-primary)]"
            aria-hidden="true"
          />
          <span>{t.composerLocalVaultBadge}</span>
        </div>

        {/* Divider "or paste link here" */}
        <div className="flex items-center gap-3 pt-1">
          <span className="h-px flex-1 bg-[var(--border-subtle)]" />
          <span className="text-xs font-medium text-[var(--text-secondary)]">
            {t.composerOrPasteLink}
          </span>
          <span className="h-px flex-1 bg-[var(--border-subtle)]" />
        </div>

        {/* Clean Neutral Webpage URL Input */}
        <div className="space-y-1.5">
          <label htmlFor="source-url-input" className="sr-only">
            {t.composerUrlLabel}
          </label>
          <IconInput
            id="source-url-input"
            type="url"
            dir="ltr"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              if (e.target.value.trim()) setSelectedFile(null);
            }}
            placeholder={t.composerUrlPlaceholder}
            leadingIcon={<Link2 className="h-4 w-4" aria-hidden="true" />}
            trailingSlot={
              url ? (
                <button
                  type="button"
                  onClick={() => setUrl('')}
                  aria-label={t.exploreClearSearch}
                  className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              ) : undefined
            }
          />
          <p className="px-1 text-[11px] text-[var(--text-secondary)]">
            {t.composerUrlHelper}
          </p>
        </div>

        {/* Video & Learning Language Selector (ar / en / ru) + Strict Quality Controls */}
        <div
          data-testid="curation-controls-bar"
          className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5"
        >
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                <Globe className="h-3.5 w-3.5 text-[var(--accent-primary)]" aria-hidden="true" />
                <span>{t.curationVideoLanguageLabel}</span>
              </span>
              <span className="font-mono text-[10px] font-semibold uppercase tracking-wide text-[var(--accent-primary)]">
                {userTargetLanguage}
              </span>
            </div>

            <div
              className="grid grid-cols-3 gap-1.5"
              role="radiogroup"
              aria-label={t.curationVideoLanguageLabel}
            >
              {(
                [
                  { code: 'ar', label: t.curationLangAr },
                  { code: 'en', label: t.curationLangEn },
                  { code: 'ru', label: t.curationLangRu },
                ] as const
              ).map(({ code, label }) => {
                const selected = userTargetLanguage === code;
                return (
                  <button
                    key={code}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`curation-lang-${code}`}
                    onClick={() => setUserTargetLanguage(code)}
                    className={`min-h-[38px] rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-colors ${
                      selected
                        ? 'bg-[var(--accent-primary)] text-white shadow-xs'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent-primary)]/60 hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] leading-snug text-[var(--text-secondary)]">
              {t.curationVideoLanguageHint}
            </p>
          </div>

          <div className="grid grid-cols-2 gap-2.5 border-t border-[var(--border-subtle)]/70 pt-2.5">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                {t.curationMaxDuration}
              </span>
              <select
                data-testid="curation-max-duration"
                value={maxDurationSeconds}
                onChange={(e) => setMaxDurationSeconds(Number(e.target.value))}
                className="min-h-[34px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-semibold text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value={60}>{locale === 'ar' ? '1 دقيقة (60 ث)' : '1 min (60s)'}</option>
                <option value={120}>{locale === 'ar' ? '2 دقيقة (120 ث)' : '2 min (120s)'}</option>
                <option value={180}>{locale === 'ar' ? '3 دقائق (180 ث)' : '3 min (180s)'}</option>
                <option value={240}>{locale === 'ar' ? '4 دقائق (240 ث)' : '4 min (240s)'}</option>
                <option value={300}>{locale === 'ar' ? '5 دقائق (300 ث)' : '5 min (300s)'}</option>
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                {t.curationMinAccuracy}
              </span>
              <select
                data-testid="curation-min-accuracy"
                value={minAccuracyThreshold}
                onChange={(e) => setMinAccuracyThreshold(Number(e.target.value))}
                className="min-h-[34px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs font-semibold text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none"
              >
                <option value={80}>80%</option>
                <option value={85}>85%</option>
                <option value={90}>90%</option>
              </select>
            </label>
          </div>
        </div>

        {error && <ErrorAlert message={error} />}

        {/* Full-Width Orange -> Pink -> Purple Continue CTA */}
        <div className="space-y-2">
          <GradientButton
            type="submit"
            data-testid="upload-continue-btn"
            disabled={isAnalyzing || submittingSampleId !== null || (!selectedFile && !url.trim())}
            className="rounded-full"
          >
            {isAnalyzing ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>{t.composerAnalyzingWait}</span>
              </>
            ) : (
              <>
                <span>{t.composerContinueBtn}</span>
                <ArrowRight className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
              </>
            )}
          </GradientButton>

          {isStreamWaitingForFirstClips && (
            <div className="flex justify-center">
              <button
                type="button"
                data-testid="upload-cancel-wait-btn"
                onClick={() => progressiveDiscoveryService.cancelActiveJob()}
                className="min-h-[34px] rounded-full px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
              >
                {t.composerCancelWait}
              </button>
            </div>
          )}
        </div>
      </form>

      {/* Curated Sample Topics Section (1-tap real learning feed creation) */}
      {samples.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-[var(--accent-pink)]" aria-hidden="true" />
            <h2 className="text-sm font-bold text-[var(--text-primary)]">
              {t.composerTabSamples}
            </h2>
          </div>
          <p className="text-xs text-[var(--text-secondary)]">{t.composerSamplesHint}</p>

          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {samples.map((preset) => {
              const title = preset.title;
              const desc = preset.subtitle;
              const busy = submittingSampleId === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  disabled={submittingSampleId !== null || isAnalyzing}
                  onClick={() => void handleStartSample(preset.id)}
                  className="flex flex-col justify-between gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4 text-start transition-colors hover:border-[var(--accent-primary)] disabled:opacity-60"
                >
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--accent-primary)]">
                      <span className="inline-flex items-center gap-1">
                        <Globe className="h-3 w-3" aria-hidden="true" />
                        {t.languageLabels[preset.language]}
                      </span>
                      <span className="text-[var(--text-secondary)]">{t.composerStartSample}</span>
                    </div>
                    <h3
                      dir={preset.language === 'ar' ? 'rtl' : 'ltr'}
                      className="text-sm font-semibold leading-snug text-[var(--text-primary)]"
                    >
                      {title}
                    </h3>
                    <p
                      dir={preset.language === 'ar' ? 'rtl' : 'ltr'}
                      className="line-clamp-2 text-xs leading-relaxed text-[var(--text-secondary)]"
                    >
                      {desc}
                    </p>
                  </div>
                  {busy && (
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-pink)]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>{t.composerAnalyzingWait}</span>
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
