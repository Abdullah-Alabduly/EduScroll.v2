import { type RequestHandler, Router } from 'express';
import { z } from 'zod';
import {
  ERROR_CATALOG,
  type FeedRecommendationDTO,
  rankCandidates,
  type StudySessionDetailDTO,
  type StudySessionSummaryDTO,
} from '../../src/shared/contracts.ts';
import {
  assembleSequentialFeed,
  buildBroadenedSubTopicQueries,
  buildEnglishFallbackSubTopicQueries,
  buildTargetedSubTopicQueries,
  calculateRelevanceScore,
  computeNormalizedConceptKey,
  DEFAULT_MAX_DURATION_SECONDS,
  DEFAULT_MIN_ACCURACY_THRESHOLD,
  deriveLegacySourceAnalysisFromPages,
  evaluateHardGates,
  evaluateSubTopicCandidates,
  EXPANDED_MAX_DURATION_SECONDS,
  type PageExtractionDiagnostic,
  type PageUnit,
  passesLanguageGate,
  resolveSubTopicDisplayState,
  sanitizeConceptTitle,
  segmentDocumentPages,
  type SequentialCurationConfig,
  type SequentialSessionPlan,
  type SubTopicUnit,
  type TargetLanguage,
  type UnitRetrievalStatus,
  type VideoCandidateForScoring,
} from '../../src/shared/sequential-curation.ts';
import {
  buildContextAnchoredQueries,
  buildDeepRetryQueries,
  buildEnglishFallbackQueries,
  detectDocumentLanguage,
  FALLBACK_MIN_MATCH_SCORE,
  groupPagesForPass1Batches,
  type PageCurriculum,
  type ProgressiveReelItem,
  type RawPageText,
  STRICT_MIN_MATCH_SCORE,
  type SubConceptNode,
  type SupportedTargetLanguage,
  SupportedTargetLanguageSchema,
} from '../../src/shared/deep-curriculum.ts';
import {
  type CandidateTranscriptFetcher,
  runContextLockPass,
  runPageCurriculumBatchPass,
  verifyCandidatesWithStrictGate,
} from '../../src/services/ai/deepCurriculumAgents.ts';
import { type EduScrollStore, store, type StoredSession, type StoredSource } from '../store.ts';
import { type AiAnalysisProvider, aiAnalysisProvider } from './ai-analysis.ts';
import { requireAuthMiddleware } from './identity.ts';
import {
  type AppRequest,
  createRateLimiter,
  isValidRouteId,
  logPipelineEvent,
  logStructured,
  type PipelineStageName,
  redactSensitiveText,
  sendError,
  sendSuccess,
  sha256Hex,
} from './shared.ts';
import { extractTextFromPublicUrl, SourceExtractionError } from './sources.ts';
import {
  ensureDocumentProfile,
  notifyDocumentPipelineStatus,
} from './recommendation-service.ts';
import {
  buildVideoDedupKey,
  defaultMultiProviderOrchestrator,
  type MultiProviderOrchestrator,
} from '../../src/services/videoProviders/index.ts';
import {
  extractKeywordsFromAnalysis,
  flattenPageCurriculaToConcepts,
  inferSourceFormat,
} from '../../src/shared/firestore-sanitizer.ts';
import { firestoreAdmin } from './firebase/admin.ts';
import { videoDiscoveryProvider, type YouTubeDataApiAdapter } from './video-discovery.ts';
import { fetchBoundedYouTubeTranscriptExcerpt } from './zero-cost-youtube/index.ts';

const REFRESH_COOLDOWN_MS = 15 * 60 * 1000; // DEC-047: 15-minute cooldown
const runningPipelines = new Set<string>();
const inFlightLoadMore = new Set<string>();

const MAX_CONCURRENT_SSE_PER_USER = 3;
const activeSseClosers = new Set<() => void>();
const activeSseCountByUser = new Map<string, number>();

/**
 * Cleanly aborts and terminates all open progressive SSE streams (used during SIGTERM/SIGINT graceful shutdown).
 */
export function closeAllActiveSseStreams(): void {
  for (const closer of Array.from(activeSseClosers)) {
    try {
      closer();
    } catch {
      // Ignore socket close races during shutdown
    }
  }
  activeSseClosers.clear();
  activeSseCountByUser.clear();
}

export function getActiveSseStreamCount(): number {
  return activeSseClosers.size;
}

export interface SessionPipelineDeps {
  dbStore: EduScrollStore;
  aiProvider: Pick<AiAnalysisProvider, 'analyzePagesSequentially'>;
  discoveryProvider: Pick<
    YouTubeDataApiAdapter,
    | 'discoverForSubTopicLanguage'
    | 'invalidateSubTopicDurationCache'
    | 'getAggregateQuotaStatus'
    | 'discoverMoreForAnalysis'
  > &
    Partial<
      Pick<
        YouTubeDataApiAdapter,
        'discoverForContextAnchoredQueries' | 'getConfiguredKeysSignature'
      >
    >;
  extractUrl?: (
    rawUrl: string,
    options?: { signal?: AbortSignal },
  ) => ReturnType<typeof extractTextFromPublicUrl>;
  multiProviderOrchestrator?: MultiProviderOrchestrator;
  transcriptFetcher?: CandidateTranscriptFetcher;
}

const DEFAULT_PIPELINE_DEPS: SessionPipelineDeps = {
  dbStore: store,
  aiProvider: aiAnalysisProvider,
  discoveryProvider: videoDiscoveryProvider,
  extractUrl: extractTextFromPublicUrl,
  multiProviderOrchestrator: defaultMultiProviderOrchestrator,
  transcriptFetcher: fetchBoundedYouTubeTranscriptExcerpt,
};

function hasQualifyingCandidateForSubTopic(
  candidates: VideoCandidateForScoring[],
  subTopic: SubTopicUnit,
  language: TargetLanguage,
  maxDurationSeconds: number,
  minRelevanceThreshold: number,
  allowEnglishFallback: boolean = false,
): boolean {
  return candidates.some((cand) => {
    const gate = evaluateHardGates(cand, language, maxDurationSeconds, {
      subTopic,
      allowEnglishFallback: allowEnglishFallback || Boolean(cand.isFallbackLanguage),
    });
    if (!gate.passed) return false;
    return (
      calculateRelevanceScore(subTopic, cand, maxDurationSeconds).relevanceScore >=
      minRelevanceThreshold
    );
  });
}

async function runFallbackProvidersForSubTopic(params: {
  orchestrator: MultiProviderOrchestrator;
  dbStore: EduScrollStore;
  subTopic: SubTopicUnit;
  parentTopic?: string;
  language: TargetLanguage;
  maxDurationSeconds: number;
  minRelevanceThreshold: number;
  youtubeFailureStatus?: UnitRetrievalStatus;
  seenVideoKeys?: Set<string>;
  signal?: AbortSignal;
}): Promise<VideoCandidateForScoring[]> {
  const {
    orchestrator,
    dbStore,
    subTopic,
    parentTopic,
    language,
    maxDurationSeconds,
    minRelevanceThreshold,
    youtubeFailureStatus,
    seenVideoKeys,
    signal,
  } = params;

  if (
    youtubeFailureStatus === 'QUOTA_EXHAUSTED' ||
    youtubeFailureStatus === 'PROVIDER_UNCONFIGURED' ||
    youtubeFailureStatus === 'BUDGET_EXHAUSTED'
  ) {
    orchestrator.openYouTubeQuotaCircuit(youtubeFailureStatus);
  }

  const targetedQueries = buildTargetedSubTopicQueries(subTopic, language, parentTopic);
  const englishQueries = buildEnglishFallbackSubTopicQueries(subTopic, parentTopic);
  const query = targetedQueries[0]?.trim() || englishQueries[0]?.trim() || sanitizeConceptTitle(subTopic.title);
  if (!query) return [];

  const seen = seenVideoKeys ?? new Set<string>();
  const fallbackThreshold = Math.min(minRelevanceThreshold, FALLBACK_MIN_MATCH_SCORE);
  const fallbackMaxDuration = Math.max(maxDurationSeconds, 600);
  // Stage 4: Query alternative providers directly via MultiProviderOrchestrator
  // (Invidious -> Dailymotion -> PeerTube -> Wikimedia)
  const result = await orchestrator.discover<VideoCandidateForScoring>({
    skipYouTube: true,
    seenKeys: seen,
    request: {
      query,
      queries: targetedQueries,
      subConceptTitle: sanitizeConceptTitle(subTopic.title),
      searchableConceptEn: englishQueries[0] ?? sanitizeConceptTitle(subTopic.title),
      fallbackEnglishQueries: language !== 'en' ? englishQueries : undefined,
      technicalTerms: subTopic.keywordsEnglish,
      requiredContextAnchors: [
        ...(parentTopic ? [sanitizeConceptTitle(parentTopic, 48)] : []),
        ...subTopic.keywordsEnglish.slice(0, 3),
      ],
      userTargetLanguage: language,
      minDurationSeconds: 10,
      maxDurationSeconds: fallbackMaxDuration,
      limit: 12,
      signal,
    },
    qualifyCandidates: (rawCandidates) => {
      const localSeen = new Set<string>(seen);
      const accepted: VideoCandidateForScoring[] = [];
      const droppedReasons: Record<string, number> = {};
      for (const raw of rawCandidates) {
        const audioLang = raw.defaultAudioLanguage ?? raw.language;
        const isCrossLangFallback =
          language !== 'en' && !passesLanguageGate(raw, language, audioLang);
        const cand: VideoCandidateForScoring = {
          video: raw,
          likeCount: raw.likeCount ?? 0,
          defaultAudioLanguage: audioLang,
          ...(isCrossLangFallback
            ? {
                isFallbackLanguage: true,
                fallbackNote:
                  language === 'ar'
                    ? 'بديل تعليمي بالإنجليزية لعدم توفر شرح عربي مطابق'
                    : 'English educational fallback',
              }
            : {}),
        };
        const gate = evaluateHardGates(cand, language, fallbackMaxDuration, {
          seenVideoIds: localSeen,
          subTopic,
          allowEnglishFallback: true,
        });
        if (!gate.passed) {
          const reason = gate.reason ?? 'HARD_GATE_FAILED';
          droppedReasons[reason] = (droppedReasons[reason] ?? 0) + 1;
          continue;
        }
        const score = calculateRelevanceScore(subTopic, cand, fallbackMaxDuration).relevanceScore;
        if (score < fallbackThreshold) {
          droppedReasons.BELOW_THRESHOLD = (droppedReasons.BELOW_THRESHOLD ?? 0) + 1;
          continue;
        }
        const persisted = dbStore.upsertVideo(raw);
        const key = buildVideoDedupKey(persisted.provider, persisted.externalVideoId);
        localSeen.add(key);
        accepted.push({
          ...cand,
          video: persisted,
        });
      }
      return {
        accepted,
        rejectedCount: rawCandidates.length - accepted.length,
        droppedReasons,
      };
    },
  });

  return result.accepted;
}

/**
 * Smart 5-Stage DOCUMENT_MODE Fallback Ladder (minimizes Concept Cards):
 * - Stage 1: Preferred language hybrid queries on YouTube (2-3 smart queries)
 * - Stage 2: Broadened / parent-concept query in preferred language on YouTube
 * - Stage 3: Cross-language fallback — English YouTube (tagged `isFallbackLanguage: true`)
 * - Stage 4: Alternative providers via MultiProviderOrchestrator (Invidious, Dailymotion, PeerTube, Wikimedia)
 * - Stage 5: Only fall back to Concept Card (`بطاقة مفهوم`) if ALL 4 stages fail
 */
async function discoverSubTopicWithFallbackLadder(params: {
  discoveryProvider: SessionPipelineDeps['discoveryProvider'];
  orchestrator?: MultiProviderOrchestrator;
  dbStore: EduScrollStore;
  subTopic: SubTopicUnit;
  parentTopic?: string;
  language: TargetLanguage;
  maxDurationSeconds: number;
  minRelevanceThreshold: number;
  topicHash: string;
  allowNetwork: boolean;
  seenVideoKeys?: Set<string>;
  observability?: {
    jobId?: string;
    documentId?: string;
    pageNumber?: number;
    unitId?: string;
    stage?: PipelineStageName;
  };
}): Promise<{
  providerConfigured: boolean;
  candidates: VideoCandidateForScoring[];
  fromCache: boolean;
  earlyStopped: boolean;
  retrievalStatus: UnitRetrievalStatus;
  errorKind?: 'API_NOT_ENABLED' | 'KEY_INVALID' | 'KEY_RESTRICTED' | 'QUOTA_EXHAUSTED' | 'NETWORK_ERROR' | 'API_ERROR' | 'PROVIDER_UNCONFIGURED';
  errorDetail?: string;
  networkCallsMade: number;
  quotaMode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY' | 'PROVIDER_UNCONFIGURED';
  usedUnits: number;
  dailyLimit: number;
}> {
  const {
    discoveryProvider,
    orchestrator,
    dbStore,
    subTopic,
    parentTopic,
    language,
    maxDurationSeconds,
    minRelevanceThreshold,
    topicHash,
    allowNetwork,
    seenVideoKeys,
    observability,
  } = params;

  const skipYouTubeViaCircuit = Boolean(orchestrator?.isYouTubeQuotaCircuitOpen());

  // STAGE 1: Preferred language — smart hybrid queries on YouTube (2-3 queries)
  let discovery: Awaited<ReturnType<SessionPipelineDeps['discoveryProvider']['discoverForSubTopicLanguage']>> =
    skipYouTubeViaCircuit
      ? {
          providerConfigured: true,
          candidates: [],
          fromCache: false,
          earlyStopped: false,
          retrievalStatus: 'QUOTA_EXHAUSTED',
          errorKind: undefined,
          errorDetail: undefined,
          networkCallsMade: 0,
          quotaMode: 'CACHE_ONLY',
          usedUnits: 0,
          dailyLimit: 10000,
        }
      : await discoveryProvider.discoverForSubTopicLanguage({
          subTopic,
          language,
          parentTopic,
          maxDurationSeconds,
          minRelevanceThreshold,
          topicHash,
          maxQueries: 3,
          allowNetwork,
          observability,
        });

  let totalNetworkCallsMade = discovery.networkCallsMade;
  let hasQualifying = hasQualifyingCandidateForSubTopic(
    discovery.candidates,
    subTopic,
    language,
    maxDurationSeconds,
    minRelevanceThreshold,
  );

  const youtubeBlocked =
    skipYouTubeViaCircuit ||
    !discovery.providerConfigured ||
    discovery.retrievalStatus === 'QUOTA_EXHAUSTED' ||
    discovery.retrievalStatus === 'PROVIDER_UNCONFIGURED' ||
    discovery.errorKind === 'API_NOT_ENABLED' ||
    discovery.errorKind === 'KEY_INVALID' ||
    discovery.errorKind === 'KEY_RESTRICTED';

  // STAGE 2: Broadened / Parent Concept query in preferred language on YouTube
  if (!hasQualifying && !youtubeBlocked && allowNetwork) {
    const stage1QueriesLower = new Set(
      buildTargetedSubTopicQueries(subTopic, language, parentTopic).map((q) => q.toLowerCase()),
    );
    const broadenedQueries = buildBroadenedSubTopicQueries(subTopic, language, parentTopic).filter(
      (q) => !stage1QueriesLower.has(q.toLowerCase()),
    );
    if (broadenedQueries.length > 0) {
      const stage2 = await discoveryProvider.discoverForSubTopicLanguage({
        subTopic,
        language,
        parentTopic,
        overrideQueries: broadenedQueries,
        bypassTopicCache: true,
        maxDurationSeconds: Math.min(300, Math.max(maxDurationSeconds, 240)),
        minRelevanceThreshold,
        topicHash,
        maxQueries: 2,
        allowNetwork: true,
        observability,
      });
      totalNetworkCallsMade += stage2.networkCallsMade;
      if (
        hasQualifyingCandidateForSubTopic(
          stage2.candidates,
          subTopic,
          language,
          Math.min(300, Math.max(maxDurationSeconds, 240)),
          minRelevanceThreshold,
        )
      ) {
        discovery = {
          ...stage2,
          candidates: [...discovery.candidates, ...stage2.candidates],
          networkCallsMade: totalNetworkCallsMade,
          retrievalStatus: 'OK',
        };
        hasQualifying = true;
      }
    }
  }

  // STAGE 3: Cross-Language Fallback — English YouTube (when preferred language is non-English, e.g. `ar`)
  if (!hasQualifying && language !== 'en' && !youtubeBlocked && allowNetwork) {
    const englishQueries = buildEnglishFallbackSubTopicQueries(subTopic, parentTopic);
    if (englishQueries.length > 0) {
      const stage3Duration = Math.min(300, Math.max(maxDurationSeconds, 240));
      const stage3 = await discoveryProvider.discoverForSubTopicLanguage({
        subTopic,
        language: 'en',
        parentTopic,
        overrideQueries: englishQueries,
        bypassTopicCache: true,
        allowEnglishFallback: true,
        maxDurationSeconds: stage3Duration,
        minRelevanceThreshold,
        topicHash: `${topicHash}_en_fb`,
        maxQueries: 3,
        allowNetwork: true,
        observability,
      });
      totalNetworkCallsMade += stage3.networkCallsMade;

      const taggedEnglishCandidates: VideoCandidateForScoring[] = stage3.candidates.map((cand) => ({
        ...cand,
        isFallbackLanguage: true,
        fallbackNote:
          language === 'ar'
            ? 'بديل تعليمي بالإنجليزية لعدم توفر شرح عربي مطابق'
            : 'English educational fallback',
      }));

      if (
        hasQualifyingCandidateForSubTopic(
          taggedEnglishCandidates,
          subTopic,
          language,
          stage3Duration,
          minRelevanceThreshold,
          true,
        )
      ) {
        discovery = {
          ...stage3,
          providerConfigured: true,
          candidates: taggedEnglishCandidates,
          networkCallsMade: totalNetworkCallsMade,
          retrievalStatus: 'OK',
        };
        hasQualifying = true;
      }
    }
  }

  // STAGE 4: Alternative Providers via MultiProviderOrchestrator (Invidious -> Dailymotion -> PeerTube -> Wikimedia)
  if (!hasQualifying && orchestrator) {
    const fallbackAccepted = await runFallbackProvidersForSubTopic({
      orchestrator,
      dbStore,
      subTopic,
      parentTopic,
      language,
      maxDurationSeconds,
      minRelevanceThreshold,
      youtubeFailureStatus: discovery.retrievalStatus,
      seenVideoKeys,
    });
    if (fallbackAccepted.length > 0) {
      discovery = {
        ...discovery,
        providerConfigured: true,
        candidates: fallbackAccepted,
        networkCallsMade: totalNetworkCallsMade,
        retrievalStatus: 'OK',
      };
      hasQualifying = true;
    }
  }

  // STAGE 5: Return whatever was discovered (0 qualifying -> assembleSequentialFeed renders Concept Card last resort)
  return {
    ...discovery,
    networkCallsMade: totalNetworkCallsMade,
  };
}

function computeSubTopicHash(subTopic: SubTopicUnit): string {
  return sha256Hex(computeNormalizedConceptKey(subTopic)).slice(0, 16);
}

function resolveSessionCurationConfig(
  dbStore: EduScrollStore,
  session: StoredSession,
  userId: string,
  detectedLanguage: 'en' | 'ar' | 'mixed',
): SequentialCurationConfig {
  if (session.curationConfig && session.curationConfig.targetLanguages.length > 0) {
    return {
      targetLanguages: session.curationConfig.targetLanguages,
      maxDurationSeconds: session.curationConfig.maxDurationSeconds ?? DEFAULT_MAX_DURATION_SECONDS,
      minAccuracyThreshold:
        session.curationConfig.minAccuracyThreshold ?? DEFAULT_MIN_ACCURACY_THRESHOLD,
    };
  }
  const userPrefs = dbStore.getUserPreferences(userId);
  const prefLangs = (userPrefs.contentPreferences.preferredLanguages as string[]).filter(
    (l): l is TargetLanguage => l === 'ar' || l === 'en' || l === 'ru',
  );
  const fallbackLangs: TargetLanguage[] =
    prefLangs.length > 0
      ? Array.from(new Set(prefLangs))
      : detectedLanguage === 'ar'
        ? ['ar']
        : detectedLanguage === 'en'
          ? ['en']
          : ['ar', 'en'];
  return {
    targetLanguages: fallbackLangs,
    maxDurationSeconds: DEFAULT_MAX_DURATION_SECONDS,
    minAccuracyThreshold: DEFAULT_MIN_ACCURACY_THRESHOLD,
  };
}

function syncRecommendationsFromPlan(
  dbStore: EduScrollStore,
  sessionId: string,
  plan: SequentialSessionPlan,
): void {
  const seenVideoIds = new Set<string>();
  const rows: Array<{
    videoId: string;
    rankPosition: number;
    scoreBase: number;
    feedbackDelta: number;
    scoreFinal: number;
    relevanceScore: number;
    matchedConcept: string;
    reasonShort: string;
    isFallbackLanguage: boolean;
  }> = [];

  for (const item of plan.items) {
    if (item.kind !== 'VIDEO_REEL') continue;
    const primary = item.primaryVideo;
    if (seenVideoIds.has(primary.video.id)) continue;
    seenVideoIds.add(primary.video.id);

    const relevance = primary.relevanceScore ?? primary.accuracyScore;
    const scoreNorm = Number((relevance / 100).toFixed(4));
    const isFallbackLang =
      Boolean(primary.isFallbackLanguage) ||
      !plan.config.targetLanguages.includes(primary.language);
    const fallbackTag = isFallbackLang
      ? ` • ${primary.fallbackNote ?? 'بديل تعليمي بالإنجليزية'}`
      : '';
    rows.push({
      videoId: primary.video.id,
      rankPosition: rows.length + 1,
      scoreBase: scoreNorm,
      feedbackDelta: 0,
      scoreFinal: scoreNorm,
      relevanceScore: scoreNorm,
      matchedConcept: item.subTopic.title,
      reasonShort: `صفحة ${item.pageNumber} • ${item.subTopic.title} (${relevance}%)${fallbackTag}`,
      isFallbackLanguage: isFallbackLang,
    });
  }

  dbStore.replaceSessionRecommendations(sessionId, rows);
}

function buildSessionSummary(
  session: StoredSession,
  source: StoredSource,
  recommendationCount: number,
): StudySessionSummaryDTO {
  return {
    id: session.id,
    sourceId: source.id,
    sourceType: source.sourceType,
    sourceTitle: source.title,
    sourceUrl: source.originalUrl,
    status: session.status,
    language: session.language,
    topic: session.analysis?.topic ?? null,
    recommendationCount,
    degradedReason: session.degradedReason,
    errorCode: session.errorCode,
    errorMessage: session.errorMessage,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    lastRefreshedAt: session.lastRefreshedAt,
  };
}

function buildRecommendationsDTO(
  dbStore: EduScrollStore,
  userId: string,
  sessionId: string,
  conceptFilter?: string,
): FeedRecommendationDTO[] {
  const recs = dbStore.listRecommendationsForSession(sessionId);
  const items: FeedRecommendationDTO[] = [];

  for (const rec of recs) {
    if (conceptFilter && rec.matchedConcept.toLowerCase() !== conceptFilter.toLowerCase()) {
      continue;
    }
    const video = dbStore.getVideoById(rec.videoId);
    if (!video) continue;
    items.push({
      id: rec.id,
      sessionId: rec.sessionId,
      rankPosition: rec.rankPosition,
      scoreFinal: rec.scoreFinal,
      scoreBase: rec.scoreBase,
      feedbackDelta: rec.feedbackDelta,
      relevanceScore: rec.relevanceScore,
      matchedConcept: rec.matchedConcept,
      reasonShort: rec.reasonShort,
      isFallbackLanguage: rec.isFallbackLanguage,
      video,
      viewerState: dbStore.getViewerState(userId, video.id),
    });
  }

  return items;
}

/**
 * Executes the sequential educational discovery pipeline synchronously (or via setImmediate in queue).
 * Performs progressive plan persistence right after Stage 2 AI concept extraction and updates
 * sequentialPlan incrementally during Stage 3 so the UI renders ready reels without blocking.
 */
export async function executeSessionPipeline(
  sessionId: string,
  options: { skipToDiscovery?: boolean; onProgress?: (plan: SequentialSessionPlan) => void } = {},
  deps: SessionPipelineDeps = DEFAULT_PIPELINE_DEPS,
): Promise<void> {
  const { dbStore, aiProvider, discoveryProvider } = deps;
  const extractUrlFn = deps.extractUrl ?? extractTextFromPublicUrl;
  let currentStage: PipelineStageName = 'EXTRACTING';
  let documentId: string | undefined;

  try {
    const session = dbStore.getSessionById(sessionId);
    if (!session) return;
    const source = dbStore.getSourceById(session.sourceId);
    if (!source) return;
    documentId = source.id;

    // Phase 1-3: Extraction (skipped if PDF already extracted or retrying after AI/discovery failure)
    if (!source.extractedText) {
      currentStage = 'EXTRACTING';
      dbStore.updateSession(sessionId, {
        status: 'EXTRACTING',
        errorCode: null,
        errorMessage: null,
        degradedReason: null,
      });

      if (!source.originalUrl) {
        throw new SourceExtractionError('SOURCE_TEXT_TOO_SHORT');
      }
      const extracted = await extractUrlFn(source.originalUrl);
      dbStore.updateSource(source.id, {
        title: extracted.title || source.title,
        extractedText: extracted.text,
        pages: extracted.pages,
        pageCount: extracted.pages.length,
        extractedCharCount: extracted.text.length,
        contentHash: extracted.contentHash,
        detectedLanguage: extracted.language,
      });
      dbStore.updateSession(sessionId, { language: extracted.language });
    }

    const freshSource = dbStore.getSourceById(source.id)!;
    const freshSession = dbStore.getSessionById(sessionId)!;
    const curationConfig = resolveSessionCurationConfig(
      dbStore,
      freshSession,
      session.userId,
      freshSource.detectedLanguage,
    );

    // Stage 1 & 2: Page-by-Page Segmentation & Granular Sub-Topic Extraction (Gemini)
    let pages: PageUnit[] = freshSession.sequentialPlan?.pages ?? [];
    let pageDiagnostics: PageExtractionDiagnostic[] =
      freshSession.sequentialPlan?.pageDiagnostics ?? [];
    let analysis = freshSession.analysis ?? null;

    if (pages.length === 0 || !analysis || !options.skipToDiscovery) {
      if (pages.length === 0 || !options.skipToDiscovery) {
        currentStage = 'SEGMENTATION';
        if (dbStore === store) {
          notifyDocumentPipelineStatus(session.userId, sessionId, 'ANALYZING');
        }
        dbStore.updateSession(sessionId, {
          status: 'ANALYZING',
          curationConfig,
          errorCode: null,
          errorMessage: null,
        });

        const segmentation = segmentDocumentPages(
          freshSource.extractedText!,
          freshSource.pages,
          { maxPages: 50 },
        );
        if (!freshSource.pages || freshSource.pages.length === 0) {
          dbStore.updateSource(freshSource.id, {
            pages: segmentation.pages.map((p) => p.text),
            pageCount: freshSource.pageCount ?? segmentation.totalInputPages,
          });
        }

        if (segmentation.pages.length === 0) {
          throw new SourceExtractionError('SOURCE_TEXT_TOO_SHORT');
        }

        currentStage = 'ANALYZING';
        const sequentialAnalysis = await aiProvider.analyzePagesSequentially({
          title: freshSource.title,
          pages: segmentation.pages,
          targetLanguages: curationConfig.targetLanguages,
          detectedLanguage: freshSource.detectedLanguage,
          observability: {
            jobId: sessionId,
            documentId: freshSource.id,
          },
        });

        pages = sequentialAnalysis.pages;
        const mergedDiag = new Map<number, PageExtractionDiagnostic>();
        for (const d of segmentation.diagnostics) mergedDiag.set(d.pageNumber, d);
        for (const d of sequentialAnalysis.pageDiagnostics) mergedDiag.set(d.pageNumber, d);
        pageDiagnostics = Array.from(mergedDiag.values()).sort(
          (a, b) => a.pageNumber - b.pageNumber,
        );

        analysis = deriveLegacySourceAnalysisFromPages({
          title: freshSource.title,
          pages,
          language: freshSource.detectedLanguage,
          summary: sequentialAnalysis.summary,
          difficulty: sequentialAnalysis.difficulty,
        });

        dbStore.updateSession(sessionId, {
          analysis,
          curationConfig,
          language: analysis.language,
        });
      }
    }

    if (!analysis) {
      analysis = deriveLegacySourceAnalysisFromPages({
        title: freshSource.title,
        pages,
        language: freshSource.detectedLanguage,
      });
      dbStore.updateSession(sessionId, {
        analysis,
        curationConfig,
        language: analysis.language,
      });
    }

    // Persist/enrich reusable DocumentProfile when running on main store
    if (dbStore === store) {
      await ensureDocumentProfile(freshSource.contentHash, freshSource.title, analysis);
      if (firestoreAdmin.isAvailable()) {
        const docId = freshSource.contentHash || sha256Hex(`${freshSource.title}:${freshSource.id}`);
        const compactConcepts = pages.flatMap((p) =>
          p.subTopics.map((st) => ({
            id: st.unitId,
            pageNumber: st.pageNumber,
            orderInPage: st.orderIndex,
            title: st.title,
            searchableConceptEn: st.keywordsEnglish[0] ?? st.title,
            searchableConceptAr: st.keywordsPrimary[0] ?? '',
            keyFactsFromPdf: [st.conceptSummary].filter(Boolean),
            technicalTerms: st.keywordsEnglish,
            searchQueries: Object.values(st.searchQueries).flat(),
          })),
        );
        void firestoreAdmin.saveAnalyzedDocument(session.userId, {
          docId,
          title: freshSource.title,
          sourceFormat: inferSourceFormat(freshSource.title),
          fileSizeBytes: 0,
          pageCount: freshSource.pageCount ?? Math.max(1, pages.length),
          language: freshSource.detectedLanguage,
          localVaultKeyId: `${session.userId}::${docId}`,
          contextProfile: {
            sourceDocumentLanguage:
              freshSource.detectedLanguage === 'ar' ? 'ar' : 'en',
            userTargetLanguage: curationConfig.targetLanguages[0] ?? 'en',
            primaryDomain: analysis.topic,
            techStackOrFramework: analysis.subtopics,
            requiredContextAnchors: analysis.concepts,
            forbiddenDriftTerms: [],
            documentSummary: analysis.summary,
          },
          keywords: analysis.keywords,
          concepts: compactConcepts,
        });
      }
    }

    // Progressive Stage 3 Assembly: Publish initial sequentialPlan with all sub-topics marked Searching
    currentStage = 'DISCOVERING';
    const orderedUnits: SubTopicUnit[] = [...pages]
      .sort((a, b) => a.pageNumber - b.pageNumber)
      .flatMap((p) => [...p.subTopics].sort((a, b) => a.orderIndex - b.orderIndex));

    const candidatesByUnitAndLang: Record<string, Record<string, VideoCandidateForScoring[]>> = {};
    const retrievalStatusByUnitAndLang: Record<string, Record<string, UnitRetrievalStatus>> = {};
    const pendingUnitIds = new Set<string>();

    for (const unit of orderedUnits) {
      pendingUnitIds.add(unit.unitId);
      candidatesByUnitAndLang[unit.unitId] = {};
      retrievalStatusByUnitAndLang[unit.unitId] = {};
      for (const lang of curationConfig.targetLanguages) {
        retrievalStatusByUnitAndLang[unit.unitId]![lang] = 'SEARCHING';
      }
    }

    const initialProgressivePlan = assembleSequentialFeed({
      pages,
      candidatesByUnitAndLang,
      config: curationConfig,
      pageDiagnostics: pageDiagnostics.length > 0 ? pageDiagnostics : undefined,
      retrievalStatusByUnitAndLang,
      pendingUnitIds,
    });

    dbStore.updateSession(sessionId, {
      status: 'DISCOVERING',
      curationConfig,
      sequentialPlan: initialProgressivePlan,
      errorCode: null,
      errorMessage: null,
    });
    options.onProgress?.(initialProgressivePlan);

    const resolvedByConceptAndLang = new Map<
      string,
      { candidates: VideoCandidateForScoring[]; status: UnitRetrievalStatus }
    >();
    let providerConfigured = true;
    let latestQuotaMode: 'NORMAL' | 'CONSERVATION' | 'CACHE_ONLY' | 'PROVIDER_UNCONFIGURED' = 'NORMAL';
    let hadQuotaExhausted = false;
    let hadNetworkError = false;
    let hadNetworkOrApiFailure = false;
    let specificKeyError: 'VIDEO_API_NOT_ENABLED' | 'VIDEO_KEY_INVALID' | 'VIDEO_KEY_RESTRICTED' | null =
      null;
    let totalNetworkCalls = 0;
    let cacheHits = 0;
    let earlyStops = 0;
    let inSessionDedups = 0;
    const MAX_PIPELINE_NETWORK_CALLS = 48;

    const pipelineKeySig = discoveryProvider.getConfiguredKeysSignature?.() ?? '';
    if (pipelineKeySig) {
      deps.multiProviderOrchestrator?.syncYouTubeKeySignature(pipelineKeySig);
    }

    const pageMainTopicByNumber = new Map<number, string>();
    for (const p of pages) {
      const topMain = p.mainTopics.find((t) => sanitizeConceptTitle(t).length >= 2);
      if (topMain) {
        pageMainTopicByNumber.set(p.pageNumber, sanitizeConceptTitle(topMain, 64));
      }
    }
    const documentParentTopic = sanitizeConceptTitle(freshSource.title, 64);

    for (const subTopic of orderedUnits) {
      const topicHash = computeSubTopicHash(subTopic);
      const parentTopic =
        pageMainTopicByNumber.get(subTopic.pageNumber) || documentParentTopic || undefined;

      for (const lang of curationConfig.targetLanguages) {
        const memoKey = `${topicHash}:${lang}:${curationConfig.maxDurationSeconds}`;
        const memoized = resolvedByConceptAndLang.get(memoKey);
        if (memoized) {
          candidatesByUnitAndLang[subTopic.unitId]![lang] = memoized.candidates;
          retrievalStatusByUnitAndLang[subTopic.unitId]![lang] = memoized.status;
          inSessionDedups += 1;
          continue;
        }

        const allowNetwork = totalNetworkCalls < MAX_PIPELINE_NETWORK_CALLS;
        const orchestratorForPipeline = deps.multiProviderOrchestrator;

        const discovery = await discoverSubTopicWithFallbackLadder({
          discoveryProvider,
          orchestrator: orchestratorForPipeline,
          dbStore,
          subTopic,
          parentTopic,
          language: lang,
          maxDurationSeconds: curationConfig.maxDurationSeconds,
          minRelevanceThreshold: curationConfig.minAccuracyThreshold,
          topicHash,
          allowNetwork,
          observability: {
            jobId: sessionId,
            documentId: freshSource.id,
            pageNumber: subTopic.pageNumber,
            unitId: subTopic.unitId,
            stage: 'DISCOVERING',
          },
        });

        latestQuotaMode = discovery.quotaMode;
        totalNetworkCalls += discovery.networkCallsMade;
        if (discovery.fromCache) cacheHits += 1;
        if (discovery.earlyStopped) earlyStops += 1;
        if (discovery.retrievalStatus === 'QUOTA_EXHAUSTED') hadQuotaExhausted = true;
        if (discovery.retrievalStatus === 'NETWORK_ERROR') {
          hadNetworkError = true;
          hadNetworkOrApiFailure = true;
        } else if (discovery.retrievalStatus === 'API_ERROR') {
          hadNetworkOrApiFailure = true;
        }
        if ('errorKind' in discovery && discovery.errorKind) {
          if (discovery.errorKind === 'API_NOT_ENABLED') specificKeyError = 'VIDEO_API_NOT_ENABLED';
          else if (discovery.errorKind === 'KEY_INVALID') specificKeyError = 'VIDEO_KEY_INVALID';
          else if (discovery.errorKind === 'KEY_RESTRICTED') specificKeyError = 'VIDEO_KEY_RESTRICTED';
        }

        retrievalStatusByUnitAndLang[subTopic.unitId]![lang] = discovery.retrievalStatus;

        if (!discovery.providerConfigured && !orchestratorForPipeline) {
          providerConfigured = false;
          for (const remLang of curationConfig.targetLanguages) {
            if (retrievalStatusByUnitAndLang[subTopic.unitId]![remLang] === 'SEARCHING') {
              retrievalStatusByUnitAndLang[subTopic.unitId]![remLang] = 'PROVIDER_UNCONFIGURED';
            }
          }
          break;
        }

        candidatesByUnitAndLang[subTopic.unitId]![lang] = discovery.candidates;
        if (
          discovery.retrievalStatus === 'OK' ||
          discovery.retrievalStatus === 'CACHE_HIT' ||
          discovery.retrievalStatus === 'EMPTY_RESULTS'
        ) {
          resolvedByConceptAndLang.set(memoKey, {
            candidates: discovery.candidates,
            status: discovery.retrievalStatus,
          });
        }
      }

      pendingUnitIds.delete(subTopic.unitId);

      if (!providerConfigured) {
        for (const remUnit of orderedUnits) {
          if (pendingUnitIds.has(remUnit.unitId)) {
            pendingUnitIds.delete(remUnit.unitId);
            for (const remLang of curationConfig.targetLanguages) {
              if (retrievalStatusByUnitAndLang[remUnit.unitId]![remLang] === 'SEARCHING') {
                retrievalStatusByUnitAndLang[remUnit.unitId]![remLang] = 'PROVIDER_UNCONFIGURED';
              }
            }
          }
        }
        break;
      }

      const incrementalPlan = assembleSequentialFeed({
        pages,
        candidatesByUnitAndLang,
        config: curationConfig,
        pageDiagnostics: pageDiagnostics.length > 0 ? pageDiagnostics : undefined,
        retrievalStatusByUnitAndLang,
        pendingUnitIds,
      });
      dbStore.updateSession(sessionId, { sequentialPlan: incrementalPlan });
      options.onProgress?.(incrementalPlan);
    }

    // Stage 5 & 6: Final 100-Point Relevance Scoring Rubric (>= minAccuracyThreshold) & Smart Concept Fallback Cards
    currentStage = 'RANKING';
    pendingUnitIds.clear();

    const sequentialPlan = assembleSequentialFeed({
      pages,
      candidatesByUnitAndLang,
      config: curationConfig,
      pageDiagnostics: pageDiagnostics.length > 0 ? pageDiagnostics : undefined,
      retrievalStatusByUnitAndLang,
    });

    syncRecommendationsFromPlan(dbStore, sessionId, sequentialPlan);

    const matchedReelCount = sequentialPlan.items.filter((i) => i.kind === 'VIDEO_REEL').length;
    const fallbackCardCount = sequentialPlan.items.filter(
      (i) => i.kind === 'CONCEPT_FALLBACK_CARD',
    ).length;

    currentStage = 'COMPLETED';

    if (!providerConfigured) {
      dbStore.updateSession(sessionId, {
        status: 'PARTIAL_DEGRADED',
        curationConfig,
        sequentialPlan,
        fallbackTriggered: false,
        degradedReason: 'VIDEO_PROVIDER_NOT_CONFIGURED',
        lastRefreshedAt: options.skipToDiscovery ? new Date().toISOString() : session.lastRefreshedAt,
      });
      if (dbStore === store) {
        notifyDocumentPipelineStatus(session.userId, sessionId, 'READY');
      }
      logPipelineEvent(
        'info',
        'session.completed_partial_no_youtube_key',
        {
          stage: 'COMPLETED',
          jobId: sessionId,
          documentId: freshSource.id,
          failureCategory: 'PROVIDER_UNCONFIGURED',
        },
        {
          pages: pages.length,
          fallbackCards: fallbackCardCount,
        },
      );
      return;
    }

    const degradedReason =
      matchedReelCount > 0
        ? null
        : specificKeyError
          ? specificKeyError
          : latestQuotaMode === 'CACHE_ONLY' || hadQuotaExhausted
            ? 'VIDEO_QUOTA_EXCEEDED'
            : hadNetworkError
              ? 'VIDEO_NETWORK_ERROR'
              : hadNetworkOrApiFailure
                ? 'VIDEO_SEARCH_INTERRUPTED'
                : null;

    dbStore.updateSession(sessionId, {
      status: degradedReason ? 'PARTIAL_DEGRADED' : 'READY',
      curationConfig,
      sequentialPlan,
      fallbackTriggered: false,
      degradedReason,
      lastRefreshedAt: options.skipToDiscovery ? new Date().toISOString() : session.lastRefreshedAt,
    });

    if (dbStore === store) {
      notifyDocumentPipelineStatus(session.userId, sessionId, 'READY');
    }

    logPipelineEvent(
      'info',
      'session.sequential_completed',
      {
        stage: 'COMPLETED',
        jobId: sessionId,
        documentId: freshSource.id,
      },
      {
        pages: pages.length,
        totalUnits: sequentialPlan.items.length,
        matchedReels: matchedReelCount,
        fallbackCards: fallbackCardCount,
        networkCalls: totalNetworkCalls,
        cacheHits,
        earlyStops,
        inSessionDedups,
      },
    );
  } catch (err) {
    const code =
      err instanceof SourceExtractionError
        ? err.code
        : err instanceof Error &&
            (err.name === 'AiQuotaError' || err.message === 'AI_QUOTA_EXCEEDED')
          ? 'AI_QUOTA_EXCEEDED'
          : err instanceof Error &&
              (err.name === 'AiAnalysisError' ||
                err.message.startsWith('AI_ANALYSIS_FAILED') ||
                err.message === 'GEMINI_API_KEY_MISSING')
            ? 'AI_ANALYSIS_FAILED'
            : 'INTERNAL_ERROR';

    const catalog = ERROR_CATALOG[code] ?? ERROR_CATALOG.INTERNAL_ERROR;
    const failedSession = dbStore.getSessionById(sessionId);
    dbStore.updateSession(sessionId, {
      status: 'FAILED',
      errorCode: code,
      errorMessage: catalog.en,
    });
    if (failedSession && dbStore === store) {
      notifyDocumentPipelineStatus(failedSession.userId, sessionId, 'FAILED');
    }
    logPipelineEvent(
      'error',
      'session.pipeline_failed',
      {
        stage: currentStage,
        jobId: sessionId,
        documentId: documentId ?? failedSession?.sourceId,
        failureCategory: code,
      },
      {
        error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 180),
      },
    );
  }
}

/**
 * Asynchronous pipeline enqueue wrapper with single-flight protection (DEC-046).
 */
export function enqueueSessionPipeline(
  sessionId: string,
  options: { skipToDiscovery?: boolean } = {},
): void {
  if (runningPipelines.has(sessionId)) return;
  runningPipelines.add(sessionId);

  setImmediate(async () => {
    try {
      await executeSessionPipeline(sessionId, options, DEFAULT_PIPELINE_DEPS);
    } finally {
      runningPipelines.delete(sessionId);
    }
  });
}

export function createSessionsRouter(
  customDeps?: Partial<SessionPipelineDeps> & { authMiddleware?: RequestHandler },
): Router {
  const router = Router();
  const dbStore = customDeps?.dbStore ?? store;
  const discoveryProvider = customDeps?.discoveryProvider ?? videoDiscoveryProvider;
  const authGuard: RequestHandler = customDeps?.authMiddleware ?? requireAuthMiddleware;
  const transcriptFetcher = customDeps?.transcriptFetcher ?? fetchBoundedYouTubeTranscriptExcerpt;

  // API-020: List study sessions with opaque cursor pagination (DEC-031)
  router.get('/sessions', authGuard, (req: AppRequest, res) => {
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : null;

    const all = dbStore.listSessionsForUser(req.userId!);
    let startIdx = 0;
    if (cursor) {
      const idx = all.findIndex((item) => item.session.id === cursor);
      if (idx >= 0) startIdx = idx + 1;
    }

    const slice = all.slice(startIdx, startIdx + limit);
    const hasMore = startIdx + limit < all.length;
    const nextCursor = hasMore ? slice[slice.length - 1]?.session.id ?? null : null;

    const sessions = slice.map((item) => buildSessionSummary(item.session, item.source, item.recCount));
    sendSuccess(req, res, { sessions }, 200, { nextCursor, hasMore });
  });

  // API-021: Get full study session detail
  router.get('/sessions/:sessionId', authGuard, (req: AppRequest, res) => {
    const sessionId = String(req.params.sessionId);
    if (!isValidRouteId(sessionId)) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const session = dbStore.getSessionForUser(req.userId!, sessionId);
    if (!session) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }
    const source = dbStore.getSourceById(session.sourceId);
    if (!source) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }

    const quota = discoveryProvider.getAggregateQuotaStatus();
    let activeSession = session;
    if (
      dbStore === store &&
      activeSession.status === 'PARTIAL_DEGRADED' &&
      activeSession.degradedReason === 'VIDEO_QUOTA_EXCEEDED' &&
      quota.providerConfigured &&
      quota.mode !== 'CACHE_ONLY' &&
      !runningPipelines.has(activeSession.id)
    ) {
      dbStore.updateSession(activeSession.id, {
        status: 'DISCOVERING',
        degradedReason: null,
        errorCode: null,
        errorMessage: null,
      });
      enqueueSessionPipeline(activeSession.id, { skipToDiscovery: true });
      activeSession = dbStore.getSessionForUser(req.userId!, activeSession.id) ?? activeSession;
    }

    const conceptFilter =
      typeof req.query.concept === 'string' && req.query.concept.trim()
        ? req.query.concept.trim()
        : undefined;
    const recommendations = buildRecommendationsDTO(dbStore, req.userId!, activeSession.id, conceptFilter);

    const detail: StudySessionDetailDTO = {
      ...buildSessionSummary(
        activeSession,
        source,
        dbStore.listRecommendationsForSession(activeSession.id).length,
      ),
      extractedCharCount: source.extractedCharCount,
      pageCount: source.pageCount,
      analysis: activeSession.analysis,
      curationConfig:
        activeSession.curationConfig ??
        activeSession.sequentialPlan?.config ??
        resolveSessionCurationConfig(dbStore, activeSession, req.userId!, source.detectedLanguage),
      sequentialPlan: activeSession.sequentialPlan ?? null,
      recommendations,
      fallbackTriggered: activeSession.fallbackTriggered,
      quotaStatus: {
        mode: quota.mode,
        usedUnits: quota.usedUnits,
        dailyLimit: quota.dailyLimit,
      },
    };

    sendSuccess(req, res, { session: detail });
  });

  // API-022: Lightweight polling status endpoint (DEC-033)
  router.get('/sessions/:sessionId/status', authGuard, (req: AppRequest, res) => {
    const sessionId = String(req.params.sessionId ?? '');
    if (!isValidRouteId(sessionId)) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const session = dbStore.getSessionForUser(req.userId!, sessionId);
    if (!session) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }
    sendSuccess(req, res, {
      id: session.id,
      status: session.status,
      degradedReason: session.degradedReason,
      errorCode: session.errorCode,
      errorMessage: session.errorMessage,
      updatedAt: session.updatedAt,
    });
  });

  // API-023: Filterable session recommendations
  router.get('/sessions/:sessionId/recommendations', authGuard, (req: AppRequest, res) => {
    const sessionId = String(req.params.sessionId ?? '');
    if (!isValidRouteId(sessionId)) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const session = dbStore.getSessionForUser(req.userId!, sessionId);
    if (!session) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }
    const concept =
      typeof req.query.concept === 'string' && req.query.concept.trim()
        ? req.query.concept.trim().slice(0, 120)
        : undefined;
    const recommendations = buildRecommendationsDTO(dbStore, req.userId!, session.id, concept);
    sendSuccess(req, res, { recommendations });
  });

  const LoadMoreBodySchema = z.object({
    page: z.coerce.number().int().min(1).max(10).optional().default(1),
    concept: z.string().trim().min(1).max(120).optional(),
  });

  // Infinite-scroll / load-more discovery: fetches fresh unseen clips when learner reaches the end of the feed
  router.post(
    '/sessions/:sessionId/recommendations/load-more',
    authGuard,
    async (req: AppRequest, res) => {
      const sessionId = String(req.params.sessionId ?? '');
      if (!isValidRouteId(sessionId)) {
        sendError(req, res, 'VALIDATION_ERROR');
        return;
      }
      const session = dbStore.getSessionForUser(req.userId!, sessionId);
      if (!session) {
        sendError(req, res, 'NOT_FOUND');
        return;
      }
      if (!session.analysis || (session.status !== 'READY' && session.status !== 'PARTIAL_DEGRADED')) {
        sendSuccess(req, res, {
          added: [],
          totalCount: dbStore.listRecommendationsForSession(sessionId).length,
          hasMore: false,
          nextPage: 1,
        });
        return;
      }

      const parsedBody = LoadMoreBodySchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        sendError(req, res, 'VALIDATION_ERROR', { issues: parsedBody.error.issues });
        return;
      }
      const page = parsedBody.data.page;
      const conceptFilter = parsedBody.data.concept;

      if (inFlightLoadMore.has(sessionId)) {
        sendSuccess(req, res, {
          added: [],
          totalCount: dbStore.listRecommendationsForSession(sessionId).length,
          hasMore: true,
          nextPage: page,
        });
        return;
      }

      inFlightLoadMore.add(sessionId);
      try {
        const existingRecs = dbStore.listRecommendationsForSession(sessionId);
        const existingExternalIds = new Set<string>();
        for (const rec of existingRecs) {
          const video = dbStore.getVideoById(rec.videoId);
          if (video) existingExternalIds.add(video.externalVideoId);
        }

        const discovery = await discoveryProvider.discoverMoreForAnalysis({
          analysis: session.analysis,
          existingExternalVideoIds: existingExternalIds,
          page,
          conceptFilter,
        });

        if (!discovery.providerConfigured || discovery.candidates.length === 0) {
          sendSuccess(req, res, {
            added: [],
            totalCount: existingRecs.length,
            hasMore: false,
            nextPage: page + 1,
            quotaStatus: {
              mode: discovery.quotaMode,
              usedUnits: discovery.usedUnits,
              dailyLimit: discovery.dailyLimit,
            },
          });
          return;
        }

        // Infinite-scroll expansion uses deterministic lexical + concept + duration + feedback ranking (DEC-005 / DEC-042)
        // directly so scrolling never consumes Gemini API request quota.
        const enriched = discovery.candidates.map((c) => ({
          ...c,
          matchedConcept: conceptFilter || c.matchedConcept,
        }));

        const userFeedback = dbStore.getUserFeedbackHistory(req.userId!);
        const ranked = rankCandidates(enriched, session.analysis, userFeedback);

        const appended = dbStore.appendSessionRecommendations(
          sessionId,
          ranked.map((item) => ({
            videoId: item.video.id,
            scoreBase: item.scoreBase,
            feedbackDelta: item.feedbackDelta,
            scoreFinal: item.scoreFinal,
            relevanceScore: item.relevanceScore,
            matchedConcept: item.matchedConcept,
            reasonShort: item.reasonShort,
            isFallbackLanguage: item.isFallbackLanguage,
          })),
        );

        const addedDTOs: FeedRecommendationDTO[] = [];
        for (const rec of appended) {
          if (conceptFilter && rec.matchedConcept.toLowerCase() !== conceptFilter.toLowerCase()) {
            continue;
          }
          const video = dbStore.getVideoById(rec.videoId);
          if (!video) continue;
          addedDTOs.push({
            id: rec.id,
            sessionId: rec.sessionId,
            rankPosition: rec.rankPosition,
            scoreFinal: rec.scoreFinal,
            scoreBase: rec.scoreBase,
            feedbackDelta: rec.feedbackDelta,
            relevanceScore: rec.relevanceScore,
            matchedConcept: rec.matchedConcept,
            reasonShort: rec.reasonShort,
            isFallbackLanguage: rec.isFallbackLanguage,
            video,
            viewerState: dbStore.getViewerState(req.userId!, video.id),
          });
        }

        const totalCount = dbStore.listRecommendationsForSession(sessionId).length;
        const hasMore = discovery.hasMore && appended.length > 0;

        logStructured('info', 'session.load_more_completed', {
          sessionId,
          page,
          added: addedDTOs.length,
          totalCount,
          hasMore,
        });

        sendSuccess(req, res, {
          added: addedDTOs,
          totalCount,
          hasMore,
          nextPage: discovery.nextPage,
          quotaStatus: {
            mode: discovery.quotaMode,
            usedUnits: discovery.usedUnits,
            dailyLimit: discovery.dailyLimit,
          },
        });
      } catch (err) {
        logStructured('error', 'session.load_more_failed', {
          sessionId,
          page,
          error: redactSensitiveText(err instanceof Error ? err.message : 'unknown', 160),
        });
        sendError(req, res, 'INTERNAL_ERROR');
      } finally {
        inFlightLoadMore.delete(sessionId);
      }
    },
  );

  // API-024: Stage-aware retry (DEC-046)
  router.post('/sessions/:sessionId/retry', authGuard, (req: AppRequest, res) => {
    const sessionId = String(req.params.sessionId ?? '');
    if (!isValidRouteId(sessionId)) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const session = dbStore.getSessionForUser(req.userId!, sessionId);
    if (!session) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }
    dbStore.updateSession(session.id, { status: 'QUEUED', errorCode: null, errorMessage: null });
    enqueueSessionPipeline(session.id, { skipToDiscovery: Boolean(session.analysis) });
    sendSuccess(req, res, { sessionId: session.id, status: 'QUEUED' }, 202);
  });

  // API-025: Cooldown-gated discovery refresh (DEC-047)
  router.post('/sessions/:sessionId/refresh', authGuard, (req: AppRequest, res) => {
    const sessionId = String(req.params.sessionId ?? '');
    if (!isValidRouteId(sessionId)) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const session = dbStore.getSessionForUser(req.userId!, sessionId);
    if (!session) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }
    if (session.lastRefreshedAt) {
      const elapsed = Date.now() - Date.parse(session.lastRefreshedAt);
      if (elapsed < REFRESH_COOLDOWN_MS) {
        sendError(req, res, 'REFRESH_COOLDOWN_ACTIVE', {
          retryAfterSeconds: Math.ceil((REFRESH_COOLDOWN_MS - elapsed) / 1000),
        });
        return;
      }
    }
    dbStore.updateSession(session.id, { status: 'DISCOVERING', degradedReason: null });
    enqueueSessionPipeline(session.id, { skipToDiscovery: true });
    sendSuccess(req, res, { sessionId: session.id, status: 'DISCOVERING' }, 202);
  });

  // Stage 6 Interactive Single-Card Fallback & Targeted Retry (reuses extracted sub-topic, never reprocesses document)
  const FallbackActionSchema = z.object({
    action: z.enum(['ADD_ENGLISH', 'EXPAND_DURATION_300', 'RETRY_SEARCH', 'RETRY_LANGUAGE']),
    language: z.enum(['ar', 'en', 'ru']).optional(),
  });

  router.post(
    '/sessions/:sessionId/units/:unitId/fallback-search',
    authGuard,
    async (req: AppRequest, res) => {
      const sessionId = String(req.params.sessionId ?? '');
      const unitId = String(req.params.unitId ?? '');
      if (!isValidRouteId(sessionId) || !isValidRouteId(unitId)) {
        sendError(req, res, 'VALIDATION_ERROR');
        return;
      }
      const session = dbStore.getSessionForUser(req.userId!, sessionId);
      if (!session || !session.sequentialPlan) {
        sendError(req, res, 'NOT_FOUND');
        return;
      }

      const parsed = FallbackActionSchema.safeParse(req.body);
      if (!parsed.success) {
        sendError(req, res, 'VALIDATION_ERROR');
        return;
      }

      const plan = session.sequentialPlan;
      const targetIdx = plan.items.findIndex((item) => item.unitId === unitId);
      if (targetIdx < 0) {
        sendError(req, res, 'NOT_FOUND');
        return;
      }

      const currentItem = plan.items[targetIdx]!;
      const subTopic = currentItem.subTopic;
      const topicHash = computeSubTopicHash(subTopic);
      const baseMaxDuration =
        currentItem.kind === 'CONCEPT_FALLBACK_CARD'
          ? currentItem.attemptedMaxDurationSeconds
          : plan.config.maxDurationSeconds;
      const existingAttemptedLangs: TargetLanguage[] = Array.from(
        new Set(
          currentItem.kind === 'CONCEPT_FALLBACK_CARD'
            ? currentItem.attemptedLanguages
            : plan.config.targetLanguages,
        ),
      );

      const action = parsed.data.action;
      const searchLangs: TargetLanguage[] =
        action === 'ADD_ENGLISH'
          ? ['en']
          : action === 'RETRY_LANGUAGE'
            ? [parsed.data.language ?? existingAttemptedLangs[0] ?? 'en']
            : existingAttemptedLangs;

      const maxDuration =
        action === 'EXPAND_DURATION_300' ? EXPANDED_MAX_DURATION_SECONDS : baseMaxDuration;

      // Invalidate ONLY the cache entries affected by this targeted action (duration extension or retry)
      let cacheInvalidatedCount = 0;
      if (
        action === 'EXPAND_DURATION_300' ||
        action === 'RETRY_SEARCH' ||
        action === 'RETRY_LANGUAGE'
      ) {
        cacheInvalidatedCount = discoveryProvider.invalidateSubTopicDurationCache({
          subTopic,
          topicHash,
          languages: searchLangs,
          maxDurationSeconds: maxDuration,
        });
      }

      // Preserve cross-unit deduplication across existing VIDEO_REEL items without touching other positions
      const excludedVideoIdsByLang: Record<string, Set<string>> = {};
      for (const item of plan.items) {
        if (item.unitId === unitId || item.kind !== 'VIDEO_REEL') continue;
        for (const [lang, scored] of Object.entries(item.matchedVideosByLang)) {
          if (!excludedVideoIdsByLang[lang]) excludedVideoIdsByLang[lang] = new Set<string>();
          excludedVideoIdsByLang[lang]!.add(scored.video.externalVideoId);
        }
      }

      const mergedStatusesByLang: Record<string, UnitRetrievalStatus> = {
        ...(currentItem.kind === 'CONCEPT_FALLBACK_CARD'
          ? currentItem.retrievalStatusesByLang ?? {}
          : {}),
      };

      const fallbackOrchestrator = customDeps
        ? customDeps.multiProviderOrchestrator
        : defaultMultiProviderOrchestrator;

      const sourceForFallback = dbStore.getSourceById(session.sourceId);
      const pageForFallback = plan.pages.find((p) => p.pageNumber === subTopic.pageNumber);
      const parentTopicForFallback =
        sanitizeConceptTitle(pageForFallback?.mainTopics?.[0] ?? sourceForFallback?.title ?? '', 64) ||
        undefined;

      const candidatesByLanguage: Record<string, VideoCandidateForScoring[]> = {};
      for (const lang of searchLangs) {
        const discovery = await discoverSubTopicWithFallbackLadder({
          discoveryProvider,
          orchestrator: fallbackOrchestrator,
          dbStore,
          subTopic,
          parentTopic: parentTopicForFallback,
          language: lang,
          maxDurationSeconds: maxDuration,
          minRelevanceThreshold: plan.config.minAccuracyThreshold,
          topicHash,
          allowNetwork: true,
          seenVideoKeys: excludedVideoIdsByLang[lang],
          observability: {
            jobId: sessionId,
            documentId: session.sourceId,
            pageNumber: subTopic.pageNumber,
            unitId,
            stage: 'FALLBACK_SEARCH',
          },
        });

        candidatesByLanguage[lang] = discovery.candidates;
        mergedStatusesByLang[lang] = discovery.retrievalStatus;
      }

      const evalConfig: SequentialCurationConfig = {
        targetLanguages: Array.from(new Set([...plan.config.targetLanguages, ...searchLangs])),
        maxDurationSeconds: maxDuration,
        minAccuracyThreshold: plan.config.minAccuracyThreshold,
      };

      const updatedItem = evaluateSubTopicCandidates({
        subTopic,
        candidatesByLanguage,
        config: evalConfig,
        existingMatchedByLang:
          currentItem.kind === 'VIDEO_REEL' ? currentItem.matchedVideosByLang : undefined,
        excludedVideoIdsByLang,
        retrievalStatusByLang: mergedStatusesByLang,
      });

      const nextItems = [...plan.items];
      nextItems[targetIdx] = updatedItem;
      const nextPlan: SequentialSessionPlan = {
        ...plan,
        items: nextItems,
      };

      dbStore.updateSession(sessionId, { sequentialPlan: nextPlan });
      if (updatedItem.kind === 'VIDEO_REEL') {
        syncRecommendationsFromPlan(dbStore, sessionId, nextPlan);
      }

      logPipelineEvent(
        'info',
        'session.unit_fallback_search',
        {
          stage: 'FALLBACK_SEARCH',
          jobId: sessionId,
          documentId: session.sourceId,
          pageNumber: subTopic.pageNumber,
          unitId,
          language: searchLangs.join(','),
        },
        {
          action,
          maxDuration,
          cacheInvalidatedCount,
          upgraded: updatedItem.kind === 'VIDEO_REEL',
          resolutionState: resolveSubTopicDisplayState(updatedItem),
        },
      );

      sendSuccess(req, res, {
        upgraded: updatedItem.kind === 'VIDEO_REEL',
        updatedItem,
        sequentialPlan: nextPlan,
      });
    },
  );

  // Deep Feature Upgrade: Abortable Progressive Streaming Pipeline (Pass 0 -> Pass 1 -> Context-Anchored Discovery + Strict >=80 Quality Gate)
  const ProgressiveStreamBodySchema = z.object({
    userTargetLanguage: SupportedTargetLanguageSchema.optional(),
    maxDurationSeconds: z.number().int().min(30).max(300).optional(),
    minMatchScore: z.number().int().min(80).max(100).optional(),
    clientPages: z
      .array(
        z.object({
          pageNumber: z.number().int().positive(),
          text: z.string(),
        }),
      )
      .max(60)
      .optional(),
    localVaultKeyId: z.string().trim().max(200).optional(),
    fileSizeBytes: z.number().int().min(0).max(50_000_000).optional(),
    sourceFormat: z.enum(['pdf', 'docx', 'txt', 'md']).optional(),
  });

  const progressiveStreamLimiter = createRateLimiter('progressive_stream', 20, 60_000, {
    keyBy: 'userOrIp',
  });

  router.post(
    '/sessions/:sessionId/progressive-stream',
    authGuard,
    progressiveStreamLimiter,
    async (req: AppRequest, res) => {
      const sessionId = String(req.params.sessionId);
      if (!isValidRouteId(sessionId)) {
        sendError(req, res, 'VALIDATION_ERROR');
        return;
      }
      const session = dbStore.getSessionForUser(req.userId!, sessionId);
      if (!session) {
        sendError(req, res, 'NOT_FOUND');
        return;
      }
      const source = dbStore.getSourceById(session.sourceId);
      if (!source) {
        sendError(req, res, 'NOT_FOUND');
        return;
      }

      const parsedBody = ProgressiveStreamBodySchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        sendError(req, res, 'VALIDATION_ERROR');
        return;
      }

      const userKey = req.userId!;
      const currentStreams = activeSseCountByUser.get(userKey) ?? 0;
      if (currentStreams >= MAX_CONCURRENT_SSE_PER_USER) {
        res.setHeader('Retry-After', '5');
        sendError(req, res, 'RATE_LIMITED', { retryAfterSeconds: 5 });
        return;
      }
      activeSseCountByUser.set(userKey, currentStreams + 1);

      const abortController = new AbortController();
      const { signal } = abortController;
      let streamClosed = false;

      const safeEnd = () => {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.end();
          } catch {
            // Ignore write-after-end / socket destroy races
          }
        }
      };

      const handleDisconnect = () => {
        if (!streamClosed) {
          streamClosed = true;
          if (!abortController.signal.aborted) {
            abortController.abort();
          }
        }
      };

      const forceCloseForShutdown = () => {
        handleDisconnect();
        safeEnd();
      };
      activeSseClosers.add(forceCloseForShutdown);

      const safeWrite = (chunk: string): boolean => {
        if (streamClosed || res.writableEnded || res.destroyed || signal.aborted) {
          return false;
        }
        try {
          res.write(chunk);
          return true;
        } catch {
          handleDisconnect();
          return false;
        }
      };

      // IMPORTANT: On Express POST routes where express.json() has already read the body,
      // `req.on('close')` fires immediately when request parsing finishes. Use `res.on('close')`
      // (checking `!res.writableEnded`) and `req.on('aborted')` to detect true client disconnects.
      const onResClose = () => {
        if (!res.writableEnded) {
          handleDisconnect();
        }
      };
      res.on('close', onResClose);
      req.on('aborted', handleDisconnect);

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
      safeWrite(': connected\n\n');

      const heartbeat = setInterval(() => {
        safeWrite(': keepalive\n\n');
      }, 15_000);

      const emitEvent = (eventName: string, payload: unknown): void => {
        safeWrite(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
      };

      const extractUrlFn = customDeps?.extractUrl ?? extractTextFromPublicUrl;

      let cleanupAbortListener: (() => void) | null = null;

      try {
        // Ensure source text/pages exist (extract URL/sample if needed)
        let rawPages: RawPageText[] = [];
        let workingTitle = source.title;

        if (parsedBody.data.clientPages && parsedBody.data.clientPages.length > 0) {
          rawPages = parsedBody.data.clientPages.map((p) => ({
            pageNumber: p.pageNumber,
            text: p.text,
          }));
        } else if (source.pages && source.pages.length > 0) {
          rawPages = source.pages.map((text, idx) => ({
            pageNumber: idx + 1,
            text,
          }));
        } else if (source.extractedText) {
          const segmented = segmentDocumentPages(source.extractedText, null, { maxPages: 50 });
          rawPages = segmented.pages.map((p) => ({
            pageNumber: p.pageNumber,
            text: p.text,
          }));
        } else if (source.originalUrl) {
          dbStore.updateSession(sessionId, {
            status: 'EXTRACTING',
            errorCode: null,
            errorMessage: null,
          });
          const extracted = await extractUrlFn(source.originalUrl, { signal });
          if (signal.aborted) return;
          workingTitle = extracted.title || source.title;
          dbStore.updateSource(source.id, {
            title: workingTitle,
            extractedText: extracted.text,
            pages: extracted.pages,
            pageCount: extracted.pages.length,
            extractedCharCount: extracted.text.length,
            contentHash: extracted.contentHash,
            detectedLanguage: extracted.language,
          });
          rawPages = extracted.pages.map((text, idx) => ({
            pageNumber: idx + 1,
            text,
          }));
        }

        if (rawPages.length === 0) {
          emitEvent('error', { message: 'No readable pages could be extracted from this source.' });
          safeEnd();
          return;
        }

        const requestedLang: SupportedTargetLanguage =
          parsedBody.data.userTargetLanguage ??
          (session.curationConfig?.targetLanguages?.[0] as SupportedTargetLanguage | undefined) ??
          detectDocumentLanguage(rawPages.map((p) => p.text).join(' '));

        const maxDurationSeconds =
          parsedBody.data.maxDurationSeconds ??
          session.curationConfig?.maxDurationSeconds ??
          DEFAULT_MAX_DURATION_SECONDS;
        const minMatchScore = Math.max(
          STRICT_MIN_MATCH_SCORE,
          parsedBody.data.minMatchScore ??
            session.curationConfig?.minAccuracyThreshold ??
            STRICT_MIN_MATCH_SCORE,
        );

        dbStore.updateSession(sessionId, {
          status: 'ANALYZING',
          curationConfig: {
            targetLanguages: [requestedLang],
            maxDurationSeconds,
            minAccuracyThreshold: minMatchScore,
          },
          errorCode: null,
          errorMessage: null,
        });

        // Pass 0 — Global Context Lock (< 3,000 tokens)
        const contextProfile = await runContextLockPass({
          title: workingTitle,
          pages: rawPages,
          userTargetLanguage: requestedLang,
          signal,
        });
        if (signal.aborted) return;

        const { batches, skippedPages } = groupPagesForPass1Batches(rawPages, 2800);
        const totalMeaningfulPages = new Set(
          batches.flatMap((b) => b.pages.map((p) => p.pageNumber)),
        ).size;

        emitEvent('context_lock', {
          contextProfile,
          totalPages: totalMeaningfulPages,
          skippedPages,
        });

        dbStore.updateSession(sessionId, { status: 'DISCOVERING' });

        // Concurrency-capped background discovery queue (max 3 concurrent workers, deep multi-page coverage)
        const MAX_DISCOVERY_CONCURRENCY = 3;
        const MAX_DISCOVERY_TASKS = 64;
        const discoveredVideoKeys = new Set<string>();
        const discoveredItems: ProgressiveReelItem[] = [];
        const extractedPages: PageCurriculum[] = [];
        let processedPages = 0;
        let totalSubConcepts = 0;
        let rejectedCount = 0;
        let enqueuedTasks = 0;
        let sawProviderUnconfigured = false;
        let sawQuotaExhausted = false;
        let sawApiNotEnabled = false;
        let sawKeyInvalid = false;
        let sawKeyRestricted = false;
        let sawNetworkError = false;
        let sawApiError = false;
        let lastDiagnosticDetail: string | null = null;

        const streamOrchestrator =
          customDeps?.multiProviderOrchestrator ?? defaultMultiProviderOrchestrator;

        // Sync configured YouTube API keys with SQLite quota ledger & reset in-memory circuit on key rotation
        const streamKeySignature = discoveryProvider.getConfiguredKeysSignature?.() ?? '';
        if (streamKeySignature) {
          streamOrchestrator.syncYouTubeKeySignature(streamKeySignature);
        }
        const initialQuotaStatus = discoveryProvider.getAggregateQuotaStatus();
        if (!initialQuotaStatus.providerConfigured) {
          sawProviderUnconfigured = true;
        }

        let youtubeFailoverNotified = false;
        const notifyFailoverEvent = (
          event: Parameters<NonNullable<Parameters<MultiProviderOrchestrator['discover']>[0]['onFailoverEvent']>>[0],
        ) => {
          if (event.type === 'youtube_circuit_opened') {
            youtubeFailoverNotified = true;
          }
          emitEvent('provider_failover', event);
        };

        // If YouTube circuit breaker is already open from an earlier quota exhaustion, inform UI immediately
        if (streamOrchestrator.isYouTubeQuotaCircuitOpen()) {
          youtubeFailoverNotified = true;
          const prevCircuitReason = streamOrchestrator.getLastYouTubeCircuitReason() ?? 'QUOTA_CIRCUIT_OPEN';
          if (/api_not_enabled|accessnotconfigured/i.test(prevCircuitReason)) {
            sawApiNotEnabled = true;
          } else if (/key_invalid|keyinvalid/i.test(prevCircuitReason)) {
            sawKeyInvalid = true;
          } else if (/key_restricted|iprefererblocked/i.test(prevCircuitReason)) {
            sawKeyRestricted = true;
          } else if (/provider_unconfigured/i.test(prevCircuitReason)) {
            sawProviderUnconfigured = true;
          } else {
            sawQuotaExhausted = true;
          }
          emitEvent('provider_failover', {
            type: 'youtube_circuit_opened',
            fromProvider: 'youtube',
            toProvider: 'dailymotion',
            reason: 'QUOTA_CIRCUIT_OPEN',
            detail: prevCircuitReason,
            timestamp: new Date().toISOString(),
          });
        }

        interface DiscoveryTask {
          pageNumber: number;
          mainConceptTitle: string;
          subConcept: SubConceptNode;
        }

        const pendingTasks: DiscoveryTask[] = [];
        let activeWorkers = 0;
        let pass1Finished = false;
        let resolveAllDone: (() => void) | null = null;
        const allDonePromise = new Promise<void>((resolve) => {
          resolveAllDone = resolve;
        });

        const checkAllDone = () => {
          if ((pass1Finished && pendingTasks.length === 0 && activeWorkers === 0) || signal.aborted) {
            resolveAllDone?.();
          }
        };

        const onSignalAbort = () => {
          pendingTasks.length = 0;
          resolveAllDone?.();
        };
        signal.addEventListener('abort', onSignalAbort, { once: true });
        cleanupAbortListener = () => signal.removeEventListener('abort', onSignalAbort);

        const persistProgressiveRecommendations = () => {
          if (discoveredItems.length === 0) return;
          const ordered = [...discoveredItems].sort((a, b) =>
            a.pageNumber !== b.pageNumber
              ? a.pageNumber - b.pageNumber
              : a.orderInPage - b.orderInPage,
          );
          const rows = ordered.map((item, idx) => {
            const scoreNorm = Number((item.matchScore / 100).toFixed(4));
            return {
              videoId: item.video.id,
              rankPosition: idx + 1,
              scoreBase: scoreNorm,
              feedbackDelta: 0,
              scoreFinal: scoreNorm,
              relevanceScore: scoreNorm,
              matchedConcept: item.subConceptTitle,
              reasonShort: `Page ${item.pageNumber} • ${item.mainConceptTitle} • ${item.subConceptTitle} (${item.matchScore}%)`,
              isFallbackLanguage: Boolean(item.isFallbackLanguage),
            };
          });
          dbStore.replaceSessionRecommendations(sessionId, rows);
        };

        const sortPendingTasks = () => {
          pendingTasks.sort((a, b) => {
            if (a.pageNumber !== b.pageNumber) return a.pageNumber - b.pageNumber;
            if (a.subConcept.isMainConcept !== b.subConcept.isMainConcept) {
              return a.subConcept.isMainConcept ? -1 : 1;
            }
            return a.subConcept.orderInPage - b.subConcept.orderInPage;
          });
        };

        const processTask = async (task: DiscoveryTask): Promise<void> => {
          if (signal.aborted) return;
          const primaryQueries = buildContextAnchoredQueries(
            task.subConcept,
            task.mainConceptTitle,
            contextProfile,
          );
          if (primaryQueries.length === 0) return;

          const englishFallbackQueries = buildEnglishFallbackQueries(
            task.subConcept,
            task.mainConceptTitle,
            contextProfile,
          );

          const discoverFn = discoveryProvider.discoverForContextAnchoredQueries?.bind(discoveryProvider);
          const taskAttemptedKeys = new Set<string>();

          const qualifyTaskCandidates = async (
            rawCandidates: import('../../src/shared/contracts.ts').CanonicalVideo[],
            waveMaxDuration: number,
            allowEnglishFallback: boolean,
          ) => {
            const freshCandidates = rawCandidates.filter((cand) => {
              const k = buildVideoDedupKey(cand.provider, cand.externalVideoId);
              if (taskAttemptedKeys.has(k)) return false;
              taskAttemptedKeys.add(k);
              return true;
            });
            if (freshCandidates.length === 0) {
              return {
                accepted: [] as Array<{
                  video: import('../../src/shared/contracts.ts').CanonicalVideo;
                  evaluation: import('../../src/shared/deep-curriculum.ts').StrictQualityEvaluation;
                }>,
                rejectedCount: 0,
                droppedReasons: { DUPLICATE_IN_TASK: rawCandidates.length },
              };
            }

            const verification = await verifyCandidatesWithStrictGate({
              candidates: freshCandidates,
              subConcept: task.subConcept,
              mainConceptTitle: task.mainConceptTitle,
              contextProfile,
              minMatchScore,
              maxDurationSeconds: waveMaxDuration,
              allowEnglishFallback,
              transcriptFetcher,
              signal,
            });

            const droppedReasons: Record<string, number> = {};
            for (const rej of verification.rejected) {
              rejectedCount += 1;
              const reasonKey = rej.evaluation.rejectionReason ?? 'BELOW_THRESHOLD';
              droppedReasons[reasonKey] = (droppedReasons[reasonKey] ?? 0) + 1;
              emitEvent('candidate_rejected', {
                pageNumber: task.pageNumber,
                subConceptId: task.subConcept.id,
                subConceptTitle: task.subConcept.title,
                videoId: rej.video.externalVideoId,
                videoTitle: rej.video.title,
                score: rej.evaluation.score,
                rejectionReason: reasonKey,
                reasonShort: rej.evaluation.reasonShort,
              });
            }

            return {
              accepted: verification.accepted,
              rejectedCount: verification.rejected.length,
              droppedReasons,
            };
          };

          const runYouTubeStage = async (
            stageQueries: string[],
            stageLanguage: SupportedTargetLanguage,
            stageMaxDuration: number,
            allowEnglishFallback: boolean,
          ) => {
            if (!discoverFn || streamOrchestrator.isYouTubeQuotaCircuitOpen() || stageQueries.length === 0) {
              return {
                accepted: [] as Array<{
                  video: import('../../src/shared/contracts.ts').CanonicalVideo;
                  evaluation: import('../../src/shared/deep-curriculum.ts').StrictQualityEvaluation;
                }>,
                youtubeCircuitOpen: streamOrchestrator.isYouTubeQuotaCircuitOpen(),
                winningProvider: null as string | null,
                aborted: Boolean(signal.aborted),
              };
            }

            const found = await discoverFn({
              queries: stageQueries,
              language: stageLanguage,
              conceptTarget: task.subConcept.title,
              subConceptTitle: task.subConcept.title,
              searchableConceptEn: task.subConcept.searchableConceptEn,
              technicalTerms: task.subConcept.technicalTerms,
              requiredContextAnchors: contextProfile.requiredContextAnchors,
              maxDurationSeconds: stageMaxDuration,
              maxQueries: Math.min(3, stageQueries.length),
              allowNetwork: true,
              observability: {
                jobId: sessionId,
                documentId: source.id,
                pageNumber: task.pageNumber,
                unitId: task.subConcept.id,
                stage: 'DISCOVERING',
              },
            });

            if (signal.aborted) {
              return { accepted: [], youtubeCircuitOpen: false, winningProvider: null, aborted: true };
            }

            if (!found.providerConfigured || found.retrievalStatus === 'PROVIDER_UNCONFIGURED') {
              sawProviderUnconfigured = true;
            } else if (found.errorKind === 'API_NOT_ENABLED') {
              sawApiNotEnabled = true;
            } else if (found.errorKind === 'KEY_INVALID') {
              sawKeyInvalid = true;
            } else if (found.errorKind === 'KEY_RESTRICTED') {
              sawKeyRestricted = true;
            } else if (found.retrievalStatus === 'QUOTA_EXHAUSTED' || found.errorKind === 'QUOTA_EXHAUSTED') {
              sawQuotaExhausted = true;
              streamOrchestrator.openYouTubeQuotaCircuit(
                found.errorDetail ?? 'QUOTA_EXHAUSTED',
                notifyFailoverEvent,
              );
            } else if (found.retrievalStatus === 'NETWORK_ERROR' || found.errorKind === 'NETWORK_ERROR') {
              sawNetworkError = true;
            } else if (found.retrievalStatus === 'API_ERROR' || found.errorKind === 'API_ERROR') {
              sawApiError = true;
            }
            if (found.errorDetail) {
              lastDiagnosticDetail = found.errorDetail;
            }

            if (found.videos.length === 0) {
              return {
                accepted: [],
                youtubeCircuitOpen: streamOrchestrator.isYouTubeQuotaCircuitOpen(),
                winningProvider: null,
                aborted: false,
              };
            }

            const qualified = await qualifyTaskCandidates(
              found.videos,
              stageMaxDuration,
              allowEnglishFallback,
            );
            return {
              accepted: qualified.accepted,
              youtubeCircuitOpen: streamOrchestrator.isYouTubeQuotaCircuitOpen(),
              winningProvider: qualified.accepted.length > 0 ? 'youtube' : null,
              aborted: Boolean(signal.aborted),
            };
          };

          // STAGE 1: Preferred Language — Hybrid Queries on YouTube (2-3 smart queries)
          let accepted = (
            await runYouTubeStage(
              primaryQueries,
              contextProfile.userTargetLanguage,
              maxDurationSeconds,
              false,
            )
          ).accepted;
          let winningProvider: string | null = accepted.length > 0 ? 'youtube' : null;
          let youtubeCircuitOpen = streamOrchestrator.isYouTubeQuotaCircuitOpen();
          if (signal.aborted) return;

          const expandedDuration = Math.min(300, Math.max(maxDurationSeconds + 90, 240));

          // STAGE 2: Broadened / Parent Concept Query in Preferred Language on YouTube
          if (accepted.length === 0 && !youtubeCircuitOpen && !signal.aborted) {
            const seenStage1 = new Set(primaryQueries.map((q) => q.toLowerCase()));
            const stage2Queries = buildDeepRetryQueries(
              task.subConcept,
              task.mainConceptTitle,
              contextProfile,
            ).filter((q) => !seenStage1.has(q.toLowerCase()));

            if (stage2Queries.length > 0) {
              const stage2 = await runYouTubeStage(
                stage2Queries,
                contextProfile.userTargetLanguage,
                expandedDuration,
                false,
              );
              if (signal.aborted || stage2.aborted) return;
              youtubeCircuitOpen = stage2.youtubeCircuitOpen;
              if (stage2.accepted.length > 0) {
                accepted = stage2.accepted;
                winningProvider = 'youtube';
              }
            }
          }

          // STAGE 3: Cross-Language Fallback — English YouTube (when userTargetLanguage !== 'en')
          if (
            accepted.length === 0 &&
            contextProfile.userTargetLanguage !== 'en' &&
            !youtubeCircuitOpen &&
            !signal.aborted &&
            englishFallbackQueries.length > 0
          ) {
            const stage3 = await runYouTubeStage(
              englishFallbackQueries,
              'en',
              expandedDuration,
              true,
            );
            if (signal.aborted || stage3.aborted) return;
            youtubeCircuitOpen = stage3.youtubeCircuitOpen;
            if (stage3.accepted.length > 0) {
              accepted = stage3.accepted;
              winningProvider = 'youtube';
            }
          }

          // STAGE 4: Alternative Providers via MultiProviderOrchestrator (Invidious -> Dailymotion -> PeerTube -> Wikimedia)
          if (accepted.length === 0 && !signal.aborted) {
            const altResult = await streamOrchestrator.discover({
              skipYouTube: true,
              seenKeys: discoveredVideoKeys,
              request: {
                query: primaryQueries[0]!,
                queries: primaryQueries,
                subConceptTitle: task.subConcept.title,
                searchableConceptEn: task.subConcept.searchableConceptEn ?? englishFallbackQueries[0],
                fallbackEnglishQueries:
                  contextProfile.userTargetLanguage !== 'en'
                    ? englishFallbackQueries
                    : undefined,
                technicalTerms: task.subConcept.technicalTerms,
                userTargetLanguage: contextProfile.userTargetLanguage,
                requiredContextAnchors: contextProfile.requiredContextAnchors,
                forbiddenDriftTerms: contextProfile.forbiddenDriftTerms,
                minDurationSeconds: 10,
                maxDurationSeconds: expandedDuration,
                limit: 12,
                signal,
              },
              onFailoverEvent: notifyFailoverEvent,
              qualifyCandidates: (rawCandidates) =>
                qualifyTaskCandidates(rawCandidates, expandedDuration, true),
            });
            if (signal.aborted || altResult.aborted) return;
            youtubeCircuitOpen = youtubeCircuitOpen || altResult.youtubeCircuitOpen;
            if (altResult.accepted.length > 0) {
              accepted = altResult.accepted;
              winningProvider = altResult.winningProvider;
            }
          }

          const orchestrated = {
            accepted,
            winningProvider,
            youtubeCircuitOpen,
          };

          if (orchestrated.youtubeCircuitOpen && !youtubeFailoverNotified) {
            youtubeFailoverNotified = true;
            emitEvent('provider_failover', {
              type: 'youtube_circuit_opened',
              fromProvider: 'youtube',
              toProvider: orchestrated.winningProvider ?? 'invidious',
              reason: 'QUOTA_EXHAUSTED',
              timestamp: new Date().toISOString(),
            });
          }

          const newReels: ProgressiveReelItem[] = [];
          for (const acc of orchestrated.accepted.slice(0, 2)) {
            const compositeKey = buildVideoDedupKey(acc.video.provider, acc.video.externalVideoId);
            if (discoveredVideoKeys.has(compositeKey)) continue;
            discoveredVideoKeys.add(compositeKey);

            // Persist canonical video (YouTube, Dailymotion, PeerTube, or Wikimedia) so DB FKs & Saved library work
            const persistedVideo = dbStore.upsertVideo(acc.video);

            const reelItem: ProgressiveReelItem = {
              id: `${task.subConcept.id}_${persistedVideo.provider}_${persistedVideo.externalVideoId}`,
              youtubeVideoId: persistedVideo.externalVideoId,
              video: persistedVideo,
              pageNumber: task.pageNumber,
              orderInPage: task.subConcept.orderInPage,
              mainConceptTitle: task.mainConceptTitle,
              subConceptTitle: task.subConcept.title,
              subConceptId: task.subConcept.id,
              isMainConcept: task.subConcept.isMainConcept,
              matchScore: acc.evaluation.score,
              targetLanguage: contextProfile.userTargetLanguage,
              reasonShort: acc.evaluation.reasonShort,
              keyFactsFromPdf: task.subConcept.keyFactsFromPdf,
              isFallbackLanguage: Boolean(acc.evaluation.isFallbackLanguage),
            };
            discoveredItems.push(reelItem);
            newReels.push(reelItem);
          }

          if (newReels.length > 0 && !signal.aborted) {
            persistProgressiveRecommendations();
            emitEvent('videos_discovered', {
              pageNumber: task.pageNumber,
              subConceptId: task.subConcept.id,
              items: newReels,
            });
          }
        };

        const pumpWorkers = () => {
          while (
            !signal.aborted &&
            activeWorkers < MAX_DISCOVERY_CONCURRENCY &&
            pendingTasks.length > 0
          ) {
            sortPendingTasks();
            const nextTask = pendingTasks.shift()!;
            activeWorkers += 1;
            void processTask(nextTask)
              .catch(() => {
                // Keep remaining discovery tasks resilient
              })
              .finally(() => {
                activeWorkers -= 1;
                pumpWorkers();
                checkAllDone();
              });
          }
          checkAllDone();
        };

        // Pass 1 — Sequential 1-2 page batches (< 3,200 tokens each), emitting Page 1 first immediately
        const previouslyExtractedConcepts: string[] = [];
        const seenExtractedConceptKeys = new Set<string>();
        const recordExtractedConcept = (label: string | undefined) => {
          const trimmed = (label ?? '').replace(/\s+/g, ' ').trim();
          if (trimmed.length < 2) return;
          const key = trimmed.toLowerCase();
          if (seenExtractedConceptKeys.has(key)) return;
          seenExtractedConceptKeys.add(key);
          previouslyExtractedConcepts.push(trimmed);
        };

        for (const batch of batches) {
          if (signal.aborted) break;

          const pageCurricula = await runPageCurriculumBatchPass({
            pages: batch.pages,
            contextProfile,
            previouslyExtractedConcepts,
            signal,
          });
          if (signal.aborted) break;

          for (const pageCurr of pageCurricula) {
            extractedPages.push(pageCurr);
            processedPages += 1;
            totalSubConcepts += pageCurr.subConcepts.length;

            for (const sub of pageCurr.subConcepts) {
              recordExtractedConcept(sub.title);
              if (sub.searchableConceptEn) {
                recordExtractedConcept(sub.searchableConceptEn);
              }
            }

            emitEvent('page_extracted', {
              pageCurriculum: pageCurr,
              processedPages,
              totalPages: totalMeaningfulPages,
            });

            // Enqueue BOTH main concept and every distinct sub-concept immediately in page priority order
            for (const sub of pageCurr.subConcepts) {
              if (enqueuedTasks >= MAX_DISCOVERY_TASKS) break;
              enqueuedTasks += 1;
              pendingTasks.push({
                pageNumber: pageCurr.pageNumber,
                mainConceptTitle: pageCurr.mainConcept.title,
                subConcept: sub,
              });
            }
            sortPendingTasks();
            pumpWorkers();

            emitEvent('page_completed', {
              pageNumber: pageCurr.pageNumber,
              processedPages,
              totalPages: totalMeaningfulPages,
            });
          }
        }

        pass1Finished = true;
        checkAllDone();
        await allDonePromise;

        if (signal.aborted) {
          return;
        }

        // Persist final structured PageUnit[] + legacy SourceAnalysis so Study Brief / Profile stay complete
        const legacyPages: PageUnit[] = extractedPages
          .sort((a, b) => a.pageNumber - b.pageNumber)
          .map((pc) => ({
            pageNumber: pc.pageNumber,
            mainTopics: [pc.mainConcept.title],
            subTopics: pc.subConcepts.map((sc) => ({
              unitId: sc.id,
              pageNumber: sc.pageNumber,
              orderIndex: sc.orderInPage,
              title: sc.title,
              conceptSummary: sc.explanation,
              keywordsPrimary: [sc.title, ...(sc.technicalTerms ?? [])].slice(0, 6),
              keywordsEnglish: (sc.technicalTerms && sc.technicalTerms.length > 0
                ? sc.technicalTerms
                : contextProfile.requiredContextAnchors
              ).slice(0, 6),
              searchQueries: {
                [contextProfile.userTargetLanguage]:
                  sc.searchQueries ?? buildContextAnchoredQueries(sc, pc.mainConcept.title, contextProfile),
              },
            })),
          }));

        const derivedAnalysis = deriveLegacySourceAnalysisFromPages({
          title: workingTitle,
          pages: legacyPages,
          language:
            contextProfile.userTargetLanguage === 'ar'
              ? 'ar'
              : contextProfile.userTargetLanguage === 'en'
                ? 'en'
                : 'mixed',
          summary: contextProfile.documentSummary,
          difficulty: 'INTERMEDIATE',
        });

        persistProgressiveRecommendations();

        const emptyReason =
          discoveredItems.length > 0
            ? null
            : sawProviderUnconfigured
              ? 'VIDEO_PROVIDER_NOT_CONFIGURED'
              : sawApiNotEnabled
                ? 'VIDEO_API_NOT_ENABLED'
                : sawKeyInvalid
                  ? 'VIDEO_KEY_INVALID'
                  : sawKeyRestricted
                    ? 'VIDEO_KEY_RESTRICTED'
                    : sawQuotaExhausted
                      ? 'VIDEO_QUOTA_EXCEEDED'
                      : sawNetworkError
                        ? 'VIDEO_NETWORK_ERROR'
                        : sawApiError
                          ? 'VIDEO_SEARCH_INTERRUPTED'
                          : rejectedCount > 0
                            ? 'VIDEO_FILTERED_OUT'
                            : 'VIDEO_NO_MATCHING_RESULTS';

        const isDegradedCompletion =
          emptyReason !== null &&
          emptyReason !== 'VIDEO_NO_MATCHING_RESULTS' &&
          emptyReason !== 'VIDEO_FILTERED_OUT';

        dbStore.updateSession(sessionId, {
          status: isDegradedCompletion ? 'PARTIAL_DEGRADED' : 'READY',
          analysis: derivedAnalysis,
          degradedReason: emptyReason,
        });

        // Persist ONLY sanitized post-AI-analysis outputs to Cloud Firestore (ZERO raw files or raw text)
        if (dbStore === store && firestoreAdmin.isAvailable()) {
          const firestoreUid = req.firebaseUid ?? req.userId!;
          const freshSourceForSync = dbStore.getSourceById(source.id) ?? source;
          const docId = freshSourceForSync.contentHash || sha256Hex(`${workingTitle}:${source.id}`);
          const conceptSummaries = flattenPageCurriculaToConcepts(extractedPages);
          const keywords = extractKeywordsFromAnalysis(contextProfile, conceptSummaries);
          const localVaultKeyId =
            parsedBody.data.localVaultKeyId || `${firestoreUid}::${docId}`;

          void firestoreAdmin.saveAnalyzedDocument(firestoreUid, {
            docId,
            title: workingTitle,
            sourceFormat: parsedBody.data.sourceFormat ?? inferSourceFormat(workingTitle),
            fileSizeBytes: parsedBody.data.fileSizeBytes ?? 0,
            pageCount: freshSourceForSync.pageCount ?? Math.max(1, totalMeaningfulPages),
            language: freshSourceForSync.detectedLanguage,
            localVaultKeyId,
            contextProfile,
            keywords,
            concepts: conceptSummaries,
          });

          void firestoreAdmin.saveStudySession(firestoreUid, {
            sessionId,
            docId,
            sourceTitle: workingTitle,
            targetLanguage: contextProfile.userTargetLanguage,
            status: isDegradedCompletion ? 'PARTIAL_DEGRADED' : 'READY',
            lastActiveIndex: 0,
            reelRefs: discoveredItems.map((item) => ({
              videoId: item.video.id,
              provider: item.video.provider,
              externalVideoId: item.video.externalVideoId,
              title: item.video.title,
              channelTitle: item.video.channelTitle,
              durationSeconds: item.video.durationSeconds,
              thumbnailUrl: item.video.thumbnailUrl,
              matchScore: item.matchScore,
              subConceptId: item.subConceptId,
              pageNumber: item.pageNumber,
            })),
          });
        }

        emitEvent('completed', {
          totalPages: totalMeaningfulPages,
          processedPages,
          totalSubConcepts,
          discoveredVideosCount: discoveredItems.length,
          rejectedCount,
          emptyReason,
          diagnosticDetail: discoveredItems.length > 0 ? null : lastDiagnosticDetail,
        });
        safeEnd();
      } catch (err) {
        if (signal.aborted || streamClosed) {
          return;
        }
        const message = redactSensitiveText(
          err instanceof Error ? err.message : 'Progressive discovery failed.',
          180,
        );
        emitEvent('error', { message });
      } finally {
        clearInterval(heartbeat);
        cleanupAbortListener?.();
        res.off('close', onResClose);
        req.off('aborted', handleDisconnect);
        activeSseClosers.delete(forceCloseForShutdown);
        const remaining = (activeSseCountByUser.get(userKey) ?? 1) - 1;
        if (remaining <= 0) {
          activeSseCountByUser.delete(userKey);
        } else {
          activeSseCountByUser.set(userKey, remaining);
        }
        safeEnd();
      }
    },
  );

  // API-026: Hard delete session & source while preserving explicitly saved videos (DEC-009)
  router.delete('/sessions/:sessionId', authGuard, (req: AppRequest, res) => {
    const sessionId = String(req.params.sessionId);
    if (!isValidRouteId(sessionId)) {
      sendError(req, res, 'VALIDATION_ERROR');
      return;
    }
    const deleted = dbStore.deleteSessionAndSourceForUser(req.userId!, sessionId);
    if (!deleted) {
      sendError(req, res, 'NOT_FOUND');
      return;
    }
    sendSuccess(req, res, { deleted: true });
  });

  return router;
}

