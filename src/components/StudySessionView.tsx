import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { api, ApiClientError } from '../lib/api.js';
import {
  ERROR_CATALOG,
  type FeedbackReaction,
  type Locale,
  type SessionStatus,
  type StudySessionDetailDTO,
} from '../shared/contracts.js';
import { resolveEmptyFeedDiagnostic } from '../shared/discovery-diagnostics.js';
import type { Translations } from '../shared/i18n.js';
import type { ShortVideoItem } from './ShortVideoModal.js';
import { VideoCard } from './VideoCard.js';

interface StudySessionViewProps {
  sessionId: string;
  locale: Locale;
  t: Translations;
  onBack: () => void;
  onDeleted: () => void;
  onOpenShortPlayer?: (items: ShortVideoItem[], initialIndex: number) => void;
  onSessionLoaded?: (session: StudySessionDetailDTO) => void;
  onSavedChanged?: () => void;
}

const PROCESSING_STATUSES = new Set<SessionStatus>([
  'QUEUED',
  'EXTRACTING',
  'ANALYZING',
  'DISCOVERING',
  'RANKING',
]);

function getStepIndex(status: SessionStatus): number {
  switch (status) {
    case 'QUEUED':
    case 'EXTRACTING':
      return 0;
    case 'ANALYZING':
      return 1;
    case 'DISCOVERING':
      return 2;
    case 'RANKING':
      return 3;
    default:
      return 4;
  }
}

export function StudySessionView({
  sessionId,
  locale,
  t,
  onBack,
  onDeleted,
  onOpenShortPlayer,
  onSessionLoaded,
  onSavedChanged,
}: StudySessionViewProps) {
  const [session, setSession] = useState<StudySessionDetailDTO | null>(null);
  const [selectedConcept, setSelectedConcept] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [loadMorePage, setLoadMorePage] = useState(1);
  const [lastBatchAdded, setLastBatchAdded] = useState<number | null>(null);
  const loadMoreInFlightRef = useRef(false);
  const endSentinelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (session) {
      onSessionLoaded?.(session);
    }
  }, [onSessionLoaded, session]);

  const loadSession = useCallback(
    async (concept?: string | null) => {
      try {
        const res = await api.getSessionDetail(sessionId, concept ?? undefined);
        setSession(res.session);
        setActionError(null);
        setLoadMorePage(1);
        setLastBatchAdded(null);
        const canExpand =
          res.session.status === 'READY' &&
          res.session.quotaStatus.mode !== 'PROVIDER_UNCONFIGURED' &&
          res.session.quotaStatus.mode !== 'CACHE_ONLY';
        setHasMore(canExpand);
      } catch (err) {
        setActionError(err instanceof ApiClientError ? err.message : 'Failed to load session.');
      } finally {
        setLoading(false);
      }
    },
    [sessionId],
  );

  useEffect(() => {
    setLoading(true);
    setSelectedConcept(null);
    setLoadingMore(false);
    loadMoreInFlightRef.current = false;
    void loadSession(null);
  }, [sessionId, loadSession]);

  const handleLoadMore = useCallback(async () => {
    if (loadMoreInFlightRef.current || !hasMore || !session) return;
    if (PROCESSING_STATUSES.has(session.status) || session.status === 'FAILED') return;

    loadMoreInFlightRef.current = true;
    setLoadingMore(true);
    try {
      const res = await api.loadMoreRecommendations(sessionId, {
        page: loadMorePage,
        concept: selectedConcept ?? undefined,
      });

      setHasMore(res.hasMore);
      setLoadMorePage(res.nextPage);
      if (res.added.length > 0) {
        setLastBatchAdded(res.added.length);
        setSession((prev) => {
          if (!prev) return prev;
          const existingVideoIds = new Set(prev.recommendations.map((r) => r.video.id));
          const uniqueNew = res.added.filter((r) => !existingVideoIds.has(r.video.id));
          return {
            ...prev,
            recommendationCount: res.totalCount,
            recommendations: [...prev.recommendations, ...uniqueNew],
            quotaStatus: res.quotaStatus ?? prev.quotaStatus,
          };
        });
      } else if (res.quotaStatus) {
        setSession((prev) => (prev ? { ...prev, quotaStatus: res.quotaStatus! } : prev));
      }
    } catch (err) {
      setActionError(err instanceof ApiClientError ? err.message : 'Could not load more clips.');
      setHasMore(false);
    } finally {
      loadMoreInFlightRef.current = false;
      setLoadingMore(false);
    }
  }, [hasMore, loadMorePage, onSessionLoaded, selectedConcept, session, sessionId]);

  useEffect(() => {
    const sentinel = endSentinelRef.current;
    if (!sentinel || !hasMore || loadingMore || !session) return;
    if (PROCESSING_STATUSES.has(session.status) || session.status === 'FAILED') return;
    if (session.recommendations.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          void handleLoadMore();
        }
      },
      { rootMargin: '240px 0px', threshold: 0.05 },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [handleLoadMore, hasMore, loadingMore, session]);

  useEffect(() => {
    if (!session || !PROCESSING_STATUSES.has(session.status)) return;

    const timer = window.setInterval(async () => {
      try {
        const st = await api.getSessionStatus(sessionId);
        if (st.status !== session.status) {
          await loadSession(selectedConcept);
        }
      } catch {
        // Keep polling gracefully on transient error
      }
    }, 2000);

    return () => window.clearInterval(timer);
  }, [session, sessionId, selectedConcept, loadSession]);

  async function handleSelectConcept(concept: string | null) {
    setSelectedConcept(concept);
    await loadSession(concept);
  }

  async function handleRetry() {
    setActionError(null);
    try {
      await api.retrySession(sessionId);
      await loadSession(selectedConcept);
    } catch (err) {
      setActionError(err instanceof ApiClientError ? err.message : 'Retry failed.');
    }
  }

  async function handleRefresh() {
    setActionError(null);
    try {
      await api.refreshSession(sessionId);
      await loadSession(selectedConcept);
    } catch (err) {
      setActionError(err instanceof ApiClientError ? err.message : 'Refresh failed.');
    }
  }

  async function handleDelete() {
    try {
      await api.deleteSession(sessionId);
      onDeleted();
    } catch (err) {
      setActionError(err instanceof ApiClientError ? err.message : 'Delete failed.');
    }
  }

  async function handleVideoFeedback(
    videoId: string,
    payload: { reaction?: FeedbackReaction; isCompleted?: boolean; event?: 'WATCH' | 'SKIP' },
  ) {
    try {
      const res = await api.updateVideoFeedback(videoId, payload);
      setSession((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          recommendations: prev.recommendations.map((rec) =>
            rec.video.id === videoId ? { ...rec, viewerState: res.viewerState } : rec,
          ),
        };
      });
    } catch (err) {
      setActionError(err instanceof ApiClientError ? err.message : 'Could not update feedback.');
    }
  }

  async function handleToggleSave(videoId: string, currentlySaved: boolean) {
    try {
      if (currentlySaved) {
        await api.unsaveVideo(videoId);
      } else if (session) {
        await api.saveVideo(videoId, {
          originSessionId: session.id,
          preservedSourceTitle: session.sourceTitle,
          preservedTopicLabel: session.analysis?.topic ?? session.sourceTitle,
        });
      }
      setSession((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          recommendations: prev.recommendations.map((rec) =>
            rec.video.id === videoId
              ? { ...rec, viewerState: { ...rec.viewerState, isSaved: !currentlySaved } }
              : rec,
          ),
        };
      });
      onSavedChanged?.();
    } catch (err) {
      setActionError(err instanceof ApiClientError ? err.message : 'Could not update saved state.');
    }
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--accent-primary)]" />
      </div>
    );
  }

  if (!session) {
    return (
      <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center">
        <p className="text-sm text-[var(--danger-text)]">{actionError ?? 'Session not found.'}</p>
        <button
          type="button"
          onClick={onBack}
          className="mt-4 text-sm font-medium text-[var(--accent-primary)] hover:underline"
        >
          {t.studyBackToSessions}
        </button>
      </div>
    );
  }

  const isProcessing = PROCESSING_STATUSES.has(session.status);
  const contentDir = session.language === 'ar' ? 'rtl' : 'ltr';
  const degradedLocalized =
    session.degradedReason && ERROR_CATALOG[session.degradedReason]
      ? ERROR_CATALOG[session.degradedReason][locale]
      : null;
  const failedLocalized =
    session.errorCode && ERROR_CATALOG[session.errorCode]
      ? ERROR_CATALOG[session.errorCode][locale]
      : session.errorMessage;

  const shortItems: ShortVideoItem[] = session.recommendations.map((rec) => ({
    video: rec.video,
    viewerState: rec.viewerState,
    matchedConcept: rec.matchedConcept,
    reasonShort: rec.reasonShort,
    sessionId: session.id,
    sourceTitle: session.sourceTitle,
  }));

  return (
    <div className="space-y-6 animate-fade-subtle">
      {/* Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex min-h-[40px] items-center gap-1.5 text-sm font-medium text-[var(--text-secondary)] hover:text-[var(--accent-primary)]"
        >
          <ArrowLeft className="h-4 w-4 rtl:rotate-180" aria-hidden="true" />
          <span>{t.studyBackToSessions}</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {!isProcessing && session.status !== 'FAILED' && (
            <button
              type="button"
              onClick={handleRefresh}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.studyRefreshFeed}</span>
            </button>
          )}
          {!confirmDelete ? (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)] hover:border-[var(--danger-border)] hover:text-[var(--danger-text)]"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t.studyDeleteSession}</span>
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-1.5 text-xs">
              <span className="font-medium text-[var(--danger-text)]">
                {t.sessionsDeleteConfirm}
              </span>
              <button
                type="button"
                onClick={handleDelete}
                className="rounded-lg bg-[var(--danger-text)] px-2.5 py-1 font-medium text-white"
              >
                {t.sessionsConfirmDeleteBtn}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                {t.sessionsCancelBtn}
              </button>
            </div>
          )}
        </div>
      </div>

      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-4 py-3 text-sm text-[var(--danger-text)]"
        >
          {actionError}
        </div>
      )}

      {/* Live 4-Step Processing Experience */}
      {isProcessing && (
        <section className="mx-auto max-w-2xl rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-6 sm:p-8 space-y-6">
          <div className="flex items-start gap-3">
            <Loader2 className="mt-0.5 h-5 w-5 shrink-0 animate-spin text-[var(--accent-primary)]" />
            <div className="space-y-1">
              <h1 className="text-xl font-semibold text-[var(--text-primary)]">
                {t.studyProcessingTitle}
              </h1>
              <p className="text-sm text-[var(--text-secondary)]">{t.studyProcessingSubtitle}</p>
            </div>
          </div>

          <ol className="space-y-2.5">
            {[
              t.studyStepExtract,
              t.studyStepAnalyze,
              t.studyStepDiscover,
              t.studyStepRank,
            ].map((label, idx) => {
              const current = getStepIndex(session.status);
              const done = idx < current;
              const active = idx === current;
              return (
                <li
                  key={label}
                  className={`flex items-center gap-3 rounded-xl border px-4 py-3 text-sm ${
                    done
                      ? 'border-[var(--accent-moss)] bg-[var(--success-bg)] text-[var(--success-text)] font-medium'
                      : active
                        ? 'border-[var(--accent-primary)] bg-[var(--bg-canvas)] text-[var(--accent-primary)] font-medium'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 text-[var(--text-secondary)]'
                  }`}
                >
                  {done ? (
                    <Check className="h-4 w-4 shrink-0" />
                  ) : active ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                  ) : (
                    <span className="font-mono text-xs">{idx + 1}</span>
                  )}
                  <span>{label}</span>
                </li>
              );
            })}
          </ol>
        </section>
      )}

      {/* Failed State */}
      {session.status === 'FAILED' && (
        <section className="mx-auto max-w-2xl rounded-2xl border border-[var(--danger-border)] bg-[var(--bg-surface)] p-6 sm:p-8 space-y-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-[var(--danger-text)]" />
            <div className="space-y-1">
              <h1 className="text-lg font-semibold text-[var(--text-primary)]">
                {t.studyFailedTitle}
              </h1>
              <p className="text-sm text-[var(--text-secondary)]">{failedLocalized}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleRetry}
            className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-[var(--accent-primary)] px-4 py-2 text-sm font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-primary-hover)]"
          >
            <RefreshCw className="h-4 w-4" />
            <span>{t.studyRetryPipeline}</span>
          </button>
        </section>
      )}

      {/* 2-Zone Study Brief + Video Feed */}
      {!isProcessing && session.status !== 'FAILED' && (
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
          {/* Study Brief Column */}
          <aside className="space-y-5 lg:col-span-4">
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 space-y-4">
              <div className="space-y-1.5">
                <div className="text-xs text-[var(--text-secondary)]">
                  {t.languageLabels[session.language]}
                  {session.analysis && (
                    <>
                      {' · '}
                      {t.difficultyLabels[session.analysis.difficulty]}
                    </>
                  )}
                  {session.extractedCharCount > 0 && (
                    <>
                      {' · '}
                      <span className="font-mono tabular-nums">
                        {session.extractedCharCount.toLocaleString()} chars
                      </span>
                    </>
                  )}
                </div>

                <h1
                  dir={contentDir}
                  className="text-xl font-semibold leading-snug text-[var(--text-primary)]"
                >
                  {session.analysis?.topic ?? session.sourceTitle}
                </h1>

                {session.sourceUrl && (
                  <a
                    href={session.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-medium text-[var(--accent-primary)] hover:underline"
                  >
                    <span>{t.studySourceLink}</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>

              {session.analysis && (
                <>
                  <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-4">
                    <h2 className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
                      {t.studySummaryHeading}
                    </h2>
                    <p
                      dir={contentDir}
                      className="text-sm leading-relaxed text-[var(--text-primary)]"
                    >
                      {session.analysis.summary}
                    </p>
                  </div>

                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
                    <h2 className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
                      {t.studyObjectivesHeading}
                    </h2>
                    <ul dir={contentDir} className="space-y-1.5 text-sm text-[var(--text-secondary)]">
                      {session.analysis.learningObjectives.map((obj, idx) => (
                        <li key={`${idx}-${obj}`} className="flex items-start gap-2">
                          <Check className="mt-1 h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                          <span>{obj}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
                    <h2 className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
                      {t.studyConceptsHeading}
                    </h2>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleSelectConcept(null)}
                        className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                          selectedConcept === null
                            ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]'
                        }`}
                      >
                        {t.studyAllConcepts}
                      </button>
                      {session.analysis.concepts.map((concept, idx) => (
                        <button
                          key={`${idx}-${concept}`}
                          type="button"
                          dir={contentDir}
                          onClick={() => void handleSelectConcept(concept)}
                          className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                            selectedConcept === concept
                              ? 'border-[var(--accent-primary)] bg-[var(--accent-primary)] text-[var(--accent-on-primary)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-primary)] hover:border-[var(--accent-primary)]'
                          }`}
                        >
                          {concept}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2 border-t border-[var(--border-subtle)] pt-4">
                    <h2 className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-secondary)]">
                      {t.studySearchQueriesHeading}
                    </h2>
                    <ul className="space-y-1.5">
                      {session.analysis.searchQueries.map((q, idx) => (
                        <li key={`${idx}-${q.language}-${q.query}`}>
                          <a
                            href={`https://www.youtube.com/results?search_query=${encodeURIComponent(q.query)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            dir={q.language === 'ar' ? 'rtl' : 'ltr'}
                            className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-canvas)] px-3 py-2 text-xs text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-muted)]"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <Search className="h-3.5 w-3.5 shrink-0 text-[var(--accent-primary)]" />
                              <span className="truncate">{q.query}</span>
                            </span>
                            <ExternalLink className="h-3 w-3 shrink-0 text-[var(--text-secondary)]" />
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                </>
              )}
            </div>
          </aside>

          {/* Feed Column */}
          <section className="space-y-5 lg:col-span-8">
            <div className="flex items-baseline justify-between">
              <h2 className="text-lg font-semibold text-[var(--text-primary)]">
                {t.studyFeedHeading}
              </h2>
              <span className="font-mono text-xs text-[var(--text-secondary)] tabular-nums">
                {session.recommendations.length} {t.sessionsClipsCount}
              </span>
            </div>

            {session.fallbackTriggered && (
              <div className="rounded-xl border border-[var(--accent-terracotta)]/30 bg-[var(--accent-terracotta-soft)] px-4 py-3 text-sm text-[var(--text-primary)]">
                {t.studyFallbackNotice}
              </div>
            )}

            {degradedLocalized && (
              <div className="rounded-xl border border-[var(--accent-terracotta)]/35 bg-[var(--accent-terracotta-soft)] px-4 py-3.5 text-sm text-[var(--text-primary)] space-y-1">
                <div className="flex items-center gap-2 font-medium text-[var(--accent-terracotta)]">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>{t.studyDegradedBannerTitle}</span>
                </div>
                <p className="text-xs leading-relaxed text-[var(--text-secondary)]">
                  {degradedLocalized}
                </p>
              </div>
            )}

            {session.recommendations.length === 0 ? (() => {
              const emptyDiag = resolveEmptyFeedDiagnostic({
                locale,
                selectedConcept,
                degradedReason: session.degradedReason,
                quotaMode: session.quotaStatus?.mode ?? null,
              });
              return (
                <div
                  data-testid="study-empty-diagnostic"
                  data-diagnostic-code={emptyDiag.code}
                  className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-8 text-center space-y-3"
                >
                  <h3 className="text-base font-semibold text-[var(--text-primary)]">
                    {emptyDiag.title}
                  </h3>
                  <p className="mx-auto max-w-md text-sm leading-relaxed text-[var(--text-secondary)]">
                    {emptyDiag.description}
                  </p>
                  <p className="mx-auto max-w-md rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                    {emptyDiag.actionHint}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    {emptyDiag.canClearConceptFilter && (
                      <button
                        type="button"
                        onClick={() => void handleSelectConcept(null)}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-brand-gradient px-4 py-1.5 text-xs font-semibold text-white"
                      >
                        {t.studyAllConcepts}
                      </button>
                    )}
                    {emptyDiag.canRetry && (
                      <button
                        type="button"
                        onClick={() => void handleRefresh()}
                        disabled={loading}
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-full bg-brand-gradient px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                        <span>{t.studyRetryPipeline}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })() : (
              <div className="space-y-6">
                {session.recommendations.map((rec, idx) => (
                  <VideoCard
                    key={rec.id}
                    video={rec.video}
                    viewerState={rec.viewerState}
                    matchedConcept={rec.matchedConcept}
                    reasonShort={rec.reasonShort}
                    isFallbackLanguage={rec.isFallbackLanguage}
                    t={t}
                    onFeedback={(payload) => handleVideoFeedback(rec.video.id, payload)}
                    onToggleSave={() => handleToggleSave(rec.video.id, rec.viewerState.isSaved)}
                    onOpenImmersive={
                      onOpenShortPlayer ? () => onOpenShortPlayer(shortItems, idx) : undefined
                    }
                  />
                ))}

                <div
                  ref={endSentinelRef}
                  data-testid="feed-end-sentinel"
                  className="flex flex-col items-center justify-center gap-2 border-t border-[var(--border-subtle)] py-6 text-center"
                >
                  {loadingMore ? (
                    <div
                      role="status"
                      aria-live="polite"
                      className="inline-flex items-center gap-2 text-sm font-medium text-[var(--accent-primary)]"
                    >
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>{t.studyLoadingMore}</span>
                    </div>
                  ) : hasMore ? (
                    <>
                      {lastBatchAdded !== null && lastBatchAdded > 0 && (
                        <p className="text-xs font-medium text-[var(--success-text)]">
                          +{lastBatchAdded} {t.studyNewClipsAdded}
                        </p>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleLoadMore()}
                        className="inline-flex min-h-[42px] items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2 text-xs font-medium text-[var(--text-primary)] transition-colors hover:border-[var(--accent-primary)] hover:text-[var(--accent-primary)]"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{t.studyLoadMoreBtn}</span>
                      </button>
                    </>
                  ) : (
                    <p className="text-xs text-[var(--text-secondary)]">{t.studyEndOfFeed}</p>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
